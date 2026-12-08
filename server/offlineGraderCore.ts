import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";

export const ALLOWED_OFFLINE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "application/pdf"
]);

export const MAX_OFFLINE_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB decoded cap

export interface OfflineGraderInput {
  fileBuffer: Buffer | null;
  mimeType: string;
  rawAnswerKey: unknown;
  subject?: unknown;
  title?: unknown;
  assessmentCategory?: unknown;
  assessmentDate?: unknown;
  skipQualityCheck?: unknown;
  sheetFirstNumber?: unknown;
  sheetLastNumber?: unknown;
}

export interface OfflineGraderResponse {
  httpStatus: number;
  payload: Record<string, any>;
}

interface NormalizedKeyItem {
  number: number;
  type: "multiple_choice" | "essay";
  correctAnswer: string;
  points: number;
  notes: string;
}

export function normalizeUploadedMimeType(rawMime: string, fileName?: string): string {
  let mime = String(rawMime || "image/jpeg").toLowerCase().trim();
  if (mime === "image/jpg") mime = "image/jpeg";
  if (!mime || mime === "application/octet-stream") {
    const name = String(fileName || "").toLowerCase();
    if (name.endsWith(".png")) mime = "image/png";
    else if (name.endsWith(".webp")) mime = "image/webp";
    else if (name.endsWith(".heic") || name.endsWith(".heif")) mime = "image/heic";
    else if (name.endsWith(".pdf")) mime = "application/pdf";
    else mime = "image/jpeg";
  }
  return mime;
}

export function extractFileFromBase64Body(body: any): { fileBuffer: Buffer | null; mimeType: string } {
  let mimeType = "image/jpeg";
  if (!body?.imageBase64 || typeof body.imageBase64 !== "string") {
    return { fileBuffer: null, mimeType };
  }

  let cleanBase64 = body.imageBase64.trim();
  if (cleanBase64.includes("base64,")) {
    const [header, payload] = cleanBase64.split("base64,");
    const mimeMatch = header.match(/data:([^;]+);/i);
    if (mimeMatch) mimeType = mimeMatch[1].toLowerCase().trim();
    cleanBase64 = payload || "";
  }
  if (body.mimeType && typeof body.mimeType === "string") {
    mimeType = body.mimeType.toLowerCase().trim();
  }
  mimeType = normalizeUploadedMimeType(mimeType);
  const compactPayload = cleanBase64.replace(/\s+/g, "");
  if (!compactPayload) {
    return { fileBuffer: null, mimeType };
  }
  return {
    fileBuffer: Buffer.from(compactPayload, "base64"),
    mimeType
  };
}

export function parseOfflineGraderJson(rawText: string): any | null {
  const cleaned = String(rawText || "")
    .replace(/```(?:json)?/gi, "")
    .replace(/```/g, "")
    .trim();

  if (!cleaned) return null;

  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        // continue to truncated array salvage
      }
    }
  }

  // Truncated array salvage: keep every complete item object inside `"items": [ ...`
  const itemsKeyIdx = cleaned.indexOf('"items"');
  if (itemsKeyIdx !== -1) {
    const arrStart = cleaned.indexOf("[", itemsKeyIdx);
    if (arrStart !== -1) {
      const prefix = cleaned.slice(0, arrStart + 1);
      const body = cleaned.slice(arrStart + 1);
      const recoveredObjects: any[] = [];
      let depth = 0;
      let inStr = false;
      let escaped = false;
      let objStart = -1;

      for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === "\\") {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          inStr = !inStr;
          continue;
        }
        if (inStr) continue;
        if (ch === "{") {
          if (depth === 0) objStart = i;
          depth++;
        } else if (ch === "}") {
          depth--;
          if (depth === 0 && objStart !== -1) {
            const slice = body.slice(objStart, i + 1);
            try {
              recoveredObjects.push(JSON.parse(slice));
            } catch {
              // skip malformed slice
            }
            objStart = -1;
          }
        }
      }

      if (recoveredObjects.length > 0) {
        try {
          const headerObj = JSON.parse(`${prefix}]}`);
          return { ...headerObj, items: recoveredObjects };
        } catch {
          return {
            isPhotoAcceptable: true,
            qualityStatus: "good",
            qualityIssues: [],
            qualityFeedback: "Sebagian respons dipulihkan; mohon verifikasi nomor yang ditandai.",
            overallNotes: "",
            items: recoveredObjects
          };
        }
      }
    }
  }

  return null;
}

function getErrorCodeAndMsg(error: any): { status: number; msgLower: string } {
  const rawStatus = Number(error?.status || error?.code || error?.error?.code || 0);
  const rawMessage = String(error?.message || "");
  const msgLower = rawMessage.toLowerCase();

  let status = rawStatus;
  if (!status) {
    const codeMatch = rawMessage.match(/"code"\s*:\s*(\d{3})/);
    if (codeMatch) status = Number(codeMatch[1]);
  }
  return { status, msgLower };
}

function isNonRetryableAuthOrInputError(status: number, msgLower: string): boolean {
  if (
    status === 403 ||
    msgLower.includes("api_key_invalid") ||
    msgLower.includes("permission_denied") ||
    msgLower.includes("api key not valid")
  ) {
    return true;
  }
  if (
    status === 400 &&
    (msgLower.includes("unable to process input image") ||
      msgLower.includes("invalid image") ||
      msgLower.includes("unsupported mime") ||
      msgLower.includes("request payload size exceeds"))
  ) {
    return true;
  }
  return false;
}

// In-memory cooldown per model after 429/503 so consecutive batches and students skip
// temporarily congested/quota-exhausted models instead of stalling 10+ seconds on every request.
const modelCooldownUntil = new Map<string, number>();

async function generateVisionWithResilientRetry(
  ai: GoogleGenAI,
  base64Data: string,
  mimeType: string,
  promptText: string,
  responseSchema: Record<string, any>,
  hasEssays = false
): Promise<any> {
  // Primary active models first (gemini-4-hydrogen & gemini-3.1-flash-lite), with automatic
  // fallback to healthy Gemini 3.x vision pools when primary pools return 429/503.
  const baseSchedule: Array<{ model: string; useLowThinking: boolean; timeoutMs: number }> = hasEssays
    ? [
        { model: "gemini-4-hydrogen", useLowThinking: true, timeoutMs: 12000 },
        { model: "gemini-3.5-flash", useLowThinking: true, timeoutMs: 18000 },
        { model: "gemini-3.6-flash", useLowThinking: true, timeoutMs: 14000 },
        { model: "gemini-3.1-flash-lite", useLowThinking: false, timeoutMs: 10000 },
        { model: "gemini-3.5-flash-lite", useLowThinking: false, timeoutMs: 15000 },
        { model: "gemini-3.7-flash", useLowThinking: true, timeoutMs: 14000 },
        { model: "gemini-3.8-flash", useLowThinking: true, timeoutMs: 14000 }
      ]
    : [
        { model: "gemini-3.1-flash-lite", useLowThinking: false, timeoutMs: 7000 },
        { model: "gemini-4-hydrogen", useLowThinking: true, timeoutMs: 9000 },
        { model: "gemini-3.5-flash", useLowThinking: true, timeoutMs: 18000 },
        { model: "gemini-3.5-flash-lite", useLowThinking: false, timeoutMs: 15000 },
        { model: "gemini-3.6-flash", useLowThinking: true, timeoutMs: 14000 },
        { model: "gemini-3.7-flash", useLowThinking: true, timeoutMs: 14000 },
        { model: "gemini-3.8-flash", useLowThinking: true, timeoutMs: 14000 }
      ];

  const now = Date.now();
  const healthySteps = baseSchedule.filter((s) => (modelCooldownUntil.get(s.model) || 0) <= now);
  // Sort cooled models by earliest expiry so transient 503 models are retried BEFORE 429 quota-capped ones
  const cooledSteps = baseSchedule
    .filter((s) => (modelCooldownUntil.get(s.model) || 0) > now)
    .sort((a, b) => (modelCooldownUntil.get(a.model) || 0) - (modelCooldownUntil.get(b.model) || 0));
  const firstPass = [...healthySteps, ...cooledSteps.slice(0, 2)];

  const overallDeadline = Date.now() + 48000;
  let lastError: any = null;
  const quotaBlockedThisCall = new Set<string>();
  const transient503Models: Array<{ model: string; useLowThinking: boolean; timeoutMs: number }> = [];

  const attemptStep = async (
    step: { model: string; useLowThinking: boolean; timeoutMs: number },
    label: string
  ): Promise<any | null> => {
    const effectiveTimeout = Math.min(step.timeoutMs, overallDeadline - Date.now());
    if (effectiveTimeout < 3500) return null;

    const config: Record<string, any> = {
      responseMimeType: "application/json",
      responseSchema
    };
    if (step.useLowThinking && !step.model.includes("lite")) {
      config.thinkingConfig = {
        thinkingLevel: ThinkingLevel.LOW
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        ai.models.generateContent({
          model: step.model,
          contents: {
            parts: [
              {
                inlineData: {
                  data: base64Data,
                  mimeType
                }
              },
              {
                text: promptText
              }
            ]
          },
          config
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Timeout on model ${step.model} after ${effectiveTimeout}ms`)),
            effectiveTimeout
          );
        })
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      const text = String(result?.text || "").trim();
      if (text) {
        modelCooldownUntil.delete(step.model);
        return result;
      }
      lastError = new Error(`Empty response from ${step.model}`);
      return null;
    } catch (err: any) {
      lastError = err;
      const { status, msgLower } = getErrorCodeAndMsg(err);
      if (status === 429 || msgLower.includes("resource_exhausted") || msgLower.includes("quota")) {
        quotaBlockedThisCall.add(step.model);
        modelCooldownUntil.set(step.model, Date.now() + 180_000);
      } else if (
        status === 503 ||
        msgLower.includes("unavailable") ||
        msgLower.includes("high demand") ||
        msgLower.includes("overloaded") ||
        msgLower.includes("timeout")
      ) {
        transient503Models.push(step);
        modelCooldownUntil.set(step.model, Date.now() + 25_000);
      } else if (status === 404) {
        modelCooldownUntil.set(step.model, Date.now() + 600_000);
      }

      console.warn(
        `[OfflineGrader AI ${label}] ${step.model} failed (${status || "err"}): ${String(
          err?.message || err
        ).slice(0, 160)}`
      );
      if (isNonRetryableAuthOrInputError(status, msgLower)) {
        throw err;
      }
      return null;
    }
  };

  for (let i = 0; i < firstPass.length; i++) {
    const remainingMs = overallDeadline - Date.now();
    if (remainingMs < 4000) break;
    if (i > 0) {
      const waitMs = Math.min(i === 1 ? 80 : 150, Math.max(0, remainingMs - 5000));
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    }
    const ok = await attemptStep(firstPass[i], `Pass1 ${i + 1}/${firstPass.length}`);
    if (ok) return ok;
  }

  // Fast second pass on the most responsive non-429 pools (prefers Gemini 3.5 flash/lite) to absorb brief 503 blips
  const secondPassCandidates = [
    ...transient503Models.filter((s) => s.model.startsWith("gemini-3.5-")),
    ...transient503Models.filter((s) => !s.model.startsWith("gemini-3.5-"))
  ]
    .filter((s, idx, arr) => !quotaBlockedThisCall.has(s.model) && arr.findIndex((x) => x.model === s.model) === idx)
    .slice(0, 3);

  for (let j = 0; j < secondPassCandidates.length; j++) {
    const remainingMs = overallDeadline - Date.now();
    if (remainingMs < 5500) break;
    await new Promise((r) => setTimeout(r, j === 0 ? 550 : 900));
    const ok = await attemptStep(secondPassCandidates[j], `Pass2 ${j + 1}/${secondPassCandidates.length}`);
    if (ok) return ok;
  }

  throw lastError || new Error("Layanan AI sedang sibuk. Silakan coba beberapa saat lagi.");
}

export async function runOfflinePhotoGrading(input: OfflineGraderInput): Promise<OfflineGraderResponse> {
  try {
    const fileBuffer = input.fileBuffer;
    const mimeType = normalizeUploadedMimeType(input.mimeType);

    if (!fileBuffer || fileBuffer.length === 0) {
      return {
        httpStatus: 400,
        payload: {
          success: false,
          error: "Foto lembar jawaban siswa wajib diunggah terlebih dahulu."
        }
      };
    }

    if (fileBuffer.length > MAX_OFFLINE_IMAGE_BYTES) {
      return {
        httpStatus: 413,
        payload: {
          success: false,
          error: "Ukuran berkas foto melebihi batas 20 MB. Silakan gunakan foto dengan ukuran lebih kecil."
        }
      };
    }

    if (!ALLOWED_OFFLINE_MIME_TYPES.has(mimeType)) {
      return {
        httpStatus: 400,
        payload: {
          success: false,
          error: "Format berkas tidak didukung. Gunakan foto JPG, PNG, WebP, HEIC, atau PDF."
        }
      };
    }

    let rawAnswerKey = input.rawAnswerKey;
    if (typeof rawAnswerKey === "string") {
      try {
        rawAnswerKey = JSON.parse(rawAnswerKey);
      } catch {
        rawAnswerKey = [];
      }
    }

    if (!Array.isArray(rawAnswerKey) || rawAnswerKey.length === 0) {
      return {
        httpStatus: 400,
        payload: {
          success: false,
          error: "Kunci jawaban guru belum diisi. Silakan masukkan kunci jawaban terlebih dahulu."
        }
      };
    }

    if (rawAnswerKey.length > 100) {
      return {
        httpStatus: 400,
        payload: {
          success: false,
          error: "Jumlah soal maksimal adalah 100 butir per lembar penilaian."
        }
      };
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return {
        httpStatus: 500,
        payload: {
          success: false,
          error:
            "Layanan koreksi AI belum aktif pada server ini (GEMINI_API_KEY belum terpasang di Settings > Secrets / Environment Variables)."
        }
      };
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });

    const normalizedKey: NormalizedKeyItem[] = rawAnswerKey.map((item: any, idx: number) => {
      const parsedNum = Number(item?.number);
      const parsedPts = Number(item?.points);
      const isEssay = item?.type === "essay";
      const safePts =
        Number.isFinite(parsedPts) && parsedPts > 0
          ? Math.min(1000, Math.max(0.1, parsedPts))
          : isEssay
            ? 10
            : 1;
      return {
        number: Number.isFinite(parsedNum) && parsedNum > 0 ? Math.round(parsedNum) : idx + 1,
        type: isEssay ? "essay" : "multiple_choice",
        correctAnswer: String(item?.correctAnswer || "").trim().slice(0, 500),
        points: safePts,
        notes: String(item?.notes || "").trim().slice(0, 400)
      };
    });

    const subject = String(input.subject || "").trim().slice(0, 150);
    const title = String(input.title || "").trim().slice(0, 150);
    const assessmentCategory = String(input.assessmentCategory || "").trim().slice(0, 60);
    const assessmentDate = String(input.assessmentDate || "").trim().slice(0, 40);
    const skipQualityCheck =
      input.skipQualityCheck === true ||
      String(input.skipQualityCheck || "").toLowerCase() === "true";

    const sheetFirstNum = Number(input.sheetFirstNumber) || normalizedKey[0].number;
    const sheetLastNum =
      Number(input.sheetLastNumber) || normalizedKey[normalizedKey.length - 1].number;

    const mcqKeys = normalizedKey.filter((k) => k.type === "multiple_choice");
    const essayKeys = normalizedKey.filter((k) => k.type === "essay");

    // Do NOT include multiple-choice keys in the vision prompt to prevent confirmation bias;
    // PG answers are scored deterministically on the server below.
    const targetListDescription = [
      mcqKeys.length > 0
        ? `PILIHAN GANDA (opsi A–E, baca tanda visual murni tanpa menebak): Nomor ${mcqKeys.map((k) => k.number).join(", ")}`
        : "",
      ...essayKeys.map((k) => {
        const notePart = k.notes ? ` | Rubrik: ${k.notes}` : "";
        return `ISIAN/URAIAN No. ${k.number} (Bobot maks ${k.points} poin) — Kunci referensi: "${k.correctAnswer}"${notePart}`;
      })
    ]
      .filter(Boolean)
      .join("\n");

    const promptText = `Anda adalah sistem OMR & Koreksi Lembar Jawaban Offline berbasis visi komputer yang SANGAT TELITI, OBJEKTIF, dan ANTI-MENEBAK untuk sekolah/madrasah di Indonesia.
${title ? `Judul: ${title}` : ""}${subject ? ` | Mapel: ${subject}` : ""}${assessmentCategory ? ` | Jenis: ${assessmentCategory}` : ""}${assessmentDate ? ` | Tanggal: ${assessmentDate}` : ""}

ATURAN IDENTITAS (WAJIB):
- JANGAN membaca/mengekstrak nama siswa dari foto. Fokus 100% pada kualitas foto dan pembacaan tanda jawaban per nomor.

DAFTAR NOMOR YANG HARUS DIBACA PADA PERMINTAAN INI (${normalizedKey.length} butir):
${targetListDescription}

${
  skipQualityCheck
    ? `TAHAP 1 — KUALITAS FOTO:
- Kualitas foto sudah dinyatakan LAYAK pada tahap sebelumnya. Tetap set 'isPhotoAcceptable': true, 'qualityStatus': 'good', 'qualityIssues': [], 'qualityFeedback': 'Foto layak dikoreksi.' lalu langsung baca seluruh nomor target di atas.`
    : `TAHAP 1 — PEMERIKSAAN KUALITAS FOTO (REALISTIS UNTUK FOTO HP GURU):
Periksa apakah area jawaban untuk nomor ${sheetFirstNum} s.d. ${sheetLastNum} dapat dibaca:
- Set 'isPhotoAcceptable': false HANYA jika foto BENAR-BENAR tidak layak dibaca: (a) buram parah sehingga huruf/tanda X tidak bisa dibedakan, (b) kolom/nomor soal ${sheetFirstNum}–${sheetLastNum} terpotong keluar bingkai foto, (c) terlalu gelap atau silau pekat hingga tanda tertutup, (d) sudut sangat miring/terbalik ekstrem (>35°), atau (e) gambar berupa screenshot UI HP yang terlalu kecil/buram.
- JANGAN menolak foto normal kamera HP guru hanya karena lembar jawaban diletakkan di atas tumpukan kertas lain, ada bayangan meja tipis, pencahayaan ruangan biasa, atau sedikit kemiringan perspektif ringan selama kotak nomor & tanda jawaban masih terbaca jelas.
- Isi 'qualityStatus' dengan salah satu: 'good', 'blurry', 'cropped', 'too_dark', atau 'tilted'.
- Jika 'isPhotoAcceptable' = false, kembalikan 'items': [].`
}

TAHAP 2 — DETEKSI TANDA JAWABAN PER NOMOR (TANPA MENEBAK):
- Perhatikan tata letak tabel lembar jawaban terlebih dahulu! Lembar PAS/UAS Indonesia sering tersusun dalam beberapa kolom vertikal berdampingan (mis. 4 kolom: 1–10, 11–20, 21–30, 31–40 dengan kotak [No | A | B | C | D] atau [No | A | B | C | D | E]). Telusuri tiap nomor pada kolom & baris yang TEPAT agar tidak bergeser atau tertukar kolom.
- Periksa SEMUA opsi (A, B, C, D, E) pada baris nomor tersebut sebelum memutuskan:
  1. TUNGGAL JELAS ('clear'): Satu tanda silang (X), lingkaran (O), centang, atau arsiran tegas pada satu opsi -> detectedAnswer = 'A'/'B'/'C'/'D'/'E', needsVerification = false, confidence = 'high'.
  2. PERUBAHAN/PEMBATALAN JAWABAN ('corrected'):
     - Opsi lama dicoret/diblok lalu opsi lain disilang (X) / dilingkari (O) dengan jelas -> opsi lama dibatalkan, detectedAnswer = opsi pengganti.
     - Tanda X ditimpa tanda sama dengan ('=') yang jelas sebagai pembatalan, lalu opsi lain diberi tanda jelas -> detectedAnswer = opsi pengganti.
     - Jika pembatalannya sangat tegas: needsVerification = false; jika agak samar/tipis: needsVerification = true, confidence = 'medium'.
  3. JAWABAN GANDA ('multiple_answers'): DUA atau lebih opsi sama-sama bertanda jelas TANPA pembatalan/coretan/tanda '=' yang jelas -> detectedAnswer = 'GANDA', needsVerification = true, confidence = 'low'. DILARANG memilih salah satu!
  4. TIDAK JELAS / MERAGUKAN ('unclear'): Tanda terlalu tipis, setengah terhapus, coretan membingungkan, atau tertutup bayangan -> DILARANG MENEBAK! detectedAnswer = 'TIDAK_JELAS', needsVerification = true, confidence = 'low'.
  5. KOSONG ('empty'): Tidak ada tanda sama sekali pada baris tersebut -> detectedAnswer = 'KOSONG', needsVerification = false, confidence = 'high'.
- Untuk setiap nomor, isi 'bbox': { ymin, xmin, ymax, xmax } (integer 0–1000 relatif terhadap tinggi & lebar gambar) melingkupi nomor soal beserta seluruh opsi A–E / area tulisan nomor tersebut.
- Untuk soal Uraian/Isian: transkripsikan jawaban tulisan tangan siswa apa adanya (atau 'KOSONG' / 'TIDAK_JELAS'), dan isi 'earnedPoints' (0 s.d. bobot maks) serta 'isCorrect'.
- Jaga 'rawMarksObserved' SANGAT SINGKAT (maks 5 kata, misal: "X di B", "A dicoret, O di C", "X ditimpa =, X di D", "ganda A&C", "kosong") agar respons cepat.
- Wajib kembalikan TEPAT ${normalizedKey.length} item untuk nomor: ${normalizedKey.map((k) => k.number).join(", ")}.`;

    const itemProperties: Record<string, any> = {
      number: { type: Type.INTEGER },
      rawMarksObserved: { type: Type.STRING },
      detectedAnswer: { type: Type.STRING },
      detectionStatus: { type: Type.STRING },
      needsVerification: { type: Type.BOOLEAN },
      confidence: { type: Type.STRING },
      bbox: {
        type: Type.OBJECT,
        properties: {
          ymin: { type: Type.INTEGER },
          xmin: { type: Type.INTEGER },
          ymax: { type: Type.INTEGER },
          xmax: { type: Type.INTEGER }
        },
        required: ["ymin", "xmin", "ymax", "xmax"]
      }
    };

    if (essayKeys.length > 0) {
      itemProperties.isCorrect = { type: Type.BOOLEAN };
      itemProperties.earnedPoints = { type: Type.NUMBER };
      itemProperties.feedback = { type: Type.STRING };
    }

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        isPhotoAcceptable: { type: Type.BOOLEAN },
        qualityStatus: { type: Type.STRING },
        qualityIssues: {
          type: Type.ARRAY,
          items: { type: Type.STRING }
        },
        qualityFeedback: { type: Type.STRING },
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: itemProperties,
            required: [
              "number",
              "rawMarksObserved",
              "detectedAnswer",
              "detectionStatus",
              "needsVerification",
              "confidence",
              "bbox"
            ]
          }
        }
      },
      required: ["isPhotoAcceptable", "qualityStatus", "qualityIssues", "qualityFeedback", "items"]
    };

    const base64Data = fileBuffer.toString("base64");
    const response = await generateVisionWithResilientRetry(
      ai,
      base64Data,
      mimeType,
      promptText,
      responseSchema,
      essayKeys.length > 0
    );

    const parsed = parseOfflineGraderJson(response?.text || "");
    if (!parsed) {
      return {
        httpStatus: 200,
        payload: {
          success: false,
          error:
            "Sistem belum dapat membaca respons pemeriksaan foto secara lengkap. Silakan coba lagi atau unggah ulang foto yang lebih jelas."
        }
      };
    }

    const rawQualityStatus = String(parsed.qualityStatus || "good").toLowerCase();
    const qualityStatus: "good" | "blurry" | "cropped" | "too_dark" | "tilted" =
      rawQualityStatus === "blurry" ||
      rawQualityStatus === "cropped" ||
      rawQualityStatus === "too_dark" ||
      rawQualityStatus === "tilted"
        ? rawQualityStatus
        : "good";

    const qualityIssues: string[] = Array.isArray(parsed.qualityIssues)
      ? parsed.qualityIssues.map((x: any) => String(x).trim()).filter(Boolean)
      : [];
    const qualityFeedback = String(parsed.qualityFeedback || "").trim();

    if (!skipQualityCheck && parsed.isPhotoAcceptable === false) {
      return {
        httpStatus: 200,
        payload: {
          success: true,
          photoRejected: true,
          qualityStatus,
          qualityIssues:
            qualityIssues.length > 0
              ? qualityIssues
              : [qualityFeedback || "Foto lembar jawaban kurang jelas atau terpotong."],
          qualityFeedback:
            qualityFeedback ||
            "Foto belum memenuhi syarat kejelasan (tidak buram, tidak terpotong, pencahayaan cukup, tegak lurus dari atas). Silakan ambil foto ulang."
        }
      };
    }

    if (!Array.isArray(parsed.items)) {
      return {
        httpStatus: 200,
        payload: {
          success: false,
          error:
            "Struktur jawaban tidak terbaca pada foto. Pastikan foto jelas, tidak terpotong, dan tegak lurus dari atas."
        }
      };
    }

    const aiItemMap = new Map<number, any>();
    parsed.items.forEach((it: any) => {
      const num = Number(it?.number);
      if (Number.isFinite(num)) aiItemMap.set(Math.round(num), it);
    });

    let totalEarnedPoints = 0;
    let totalMaxPoints = 0;
    let correctCount = 0;
    let wrongCount = 0;
    let unansweredCount = 0;
    let verificationRequiredCount = 0;

    const gradedItems = normalizedKey.map((keyItem) => {
      const aiItem = aiItemMap.get(keyItem.number) || {};
      const hasAiEntry = aiItemMap.has(keyItem.number);
      const rawObserved = String(aiItem.rawMarksObserved || "").trim();
      let detected = String(aiItem.detectedAnswer ?? "TIDAK_JELAS").trim();
      const upperDetected = detected.toUpperCase();

      const rawStatus = String(aiItem.detectionStatus || "").toLowerCase();
      let detectionStatus: "clear" | "corrected" | "multiple_answers" | "unclear" | "empty" =
        rawStatus === "clear" ||
        rawStatus === "corrected" ||
        rawStatus === "multiple_answers" ||
        rawStatus === "unclear" ||
        rawStatus === "empty"
          ? rawStatus
          : "unclear";

      const confRaw = String(aiItem.confidence || "medium").toLowerCase();
      let confidence: "high" | "medium" | "low" =
        confRaw === "high" || confRaw === "low" ? confRaw : "medium";

      const isBlankText =
        !detected ||
        upperDetected === "KOSONG" ||
        upperDetected === "-" ||
        upperDetected === "NONE" ||
        upperDetected === "EMPTY";

      const isMultipleFlag =
        detectionStatus === "multiple_answers" ||
        upperDetected === "GANDA" ||
        upperDetected.includes("GANDA") ||
        upperDetected.includes("DOUBLE");

      const isUnclearFlag =
        !hasAiEntry ||
        detectionStatus === "unclear" ||
        upperDetected === "TIDAK_JELAS" ||
        upperDetected === "TIDAK TERBACA" ||
        upperDetected.includes("TIDAK JELAS") ||
        upperDetected.includes("RAGU");

      let needsVerification = Boolean(aiItem.needsVerification);
      let isCorrect = false;
      let earnedPoints = 0;

      if (isMultipleFlag) {
        detectionStatus = "multiple_answers";
        detected = "GANDA";
        confidence = "low";
        needsVerification = true;
        isCorrect = false;
        earnedPoints = 0;
        wrongCount++;
      } else if (isUnclearFlag) {
        detectionStatus = "unclear";
        detected = "TIDAK_JELAS";
        confidence = "low";
        needsVerification = true;
        isCorrect = false;
        earnedPoints = 0;
        wrongCount++;
      } else if (isBlankText || detectionStatus === "empty") {
        detectionStatus = "empty";
        detected = "KOSONG";
        isCorrect = false;
        earnedPoints = 0;
        unansweredCount++;
      } else if (keyItem.type === "multiple_choice") {
        const letterMatch =
          upperDetected.match(/\b([A-E])\b/) || upperDetected.match(/^([A-E])[\.\)\s]?$/);
        if (!letterMatch) {
          detectionStatus = "unclear";
          detected = "TIDAK_JELAS";
          confidence = "low";
          needsVerification = true;
          isCorrect = false;
          earnedPoints = 0;
          wrongCount++;
        } else {
          const cleanLetter = letterMatch[1];
          detected = cleanLetter;
          if (confidence === "low") {
            needsVerification = true;
          }
          const targetKey = keyItem.correctAnswer.trim().toUpperCase().slice(0, 1);
          if (cleanLetter === targetKey) {
            isCorrect = true;
            earnedPoints = keyItem.points;
            correctCount++;
          } else {
            isCorrect = false;
            earnedPoints = 0;
            wrongCount++;
          }
        }
      } else {
        if (confidence === "low") needsVerification = true;
        const rawPts = Number(aiItem.earnedPoints);
        const clampedPts = !Number.isFinite(rawPts)
          ? aiItem.isCorrect
            ? keyItem.points
            : 0
          : Math.min(keyItem.points, Math.max(0, Math.round(rawPts * 10) / 10));
        earnedPoints = clampedPts;
        isCorrect = Boolean(aiItem.isCorrect) || clampedPts >= keyItem.points * 0.6;
        if (isCorrect) correctCount++;
        else wrongCount++;
      }

      if (needsVerification) verificationRequiredCount++;
      totalMaxPoints += keyItem.points;
      totalEarnedPoints += earnedPoints;

      const rawBbox = aiItem.bbox || {};
      const clampCoord = (val: any, fallback: number) => {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(1000, Math.max(0, Math.round(n)));
      };
      const bbox = {
        ymin: clampCoord(rawBbox.ymin, 0),
        xmin: clampCoord(rawBbox.xmin, 0),
        ymax: clampCoord(rawBbox.ymax, 1000),
        xmax: clampCoord(rawBbox.xmax, 1000)
      };
      if (bbox.ymax <= bbox.ymin) bbox.ymax = Math.min(1000, bbox.ymin + 40);
      if (bbox.xmax <= bbox.xmin) bbox.xmax = Math.min(1000, bbox.xmin + 140);

      return {
        number: keyItem.number,
        type: keyItem.type,
        correctAnswer: keyItem.correctAnswer,
        maxPoints: keyItem.points,
        rawMarksObserved:
          rawObserved ||
          (!hasAiEntry
            ? "Nomor belum terbaca penuh — perlu diperiksa guru."
            : detectionStatus === "empty"
              ? "Tidak ada tanda jawaban."
              : detectionStatus === "multiple_answers"
                ? "Terdeteksi lebih dari satu jawaban tanpa pembatalan."
                : detectionStatus === "unclear"
                  ? "Tanda kurang jelas / meragukan."
                  : detectionStatus === "corrected"
                    ? `Perubahan jawaban terbaca ke ${detected}.`
                    : `Terbaca pilihan ${detected}.`),
        detectedAnswer: detected,
        detectionStatus,
        needsVerification,
        verifiedByTeacher: !needsVerification,
        isCorrect,
        earnedPoints,
        confidence,
        bbox,
        feedback:
          String(aiItem.feedback || "").trim() ||
          (needsVerification
            ? "Tanda meragukan/ganda — wajib diperiksa guru sebelum difinalisasi."
            : detectionStatus === "empty"
              ? "Tidak dijawab (kosong)."
              : isCorrect
                ? "Sesuai kunci jawaban guru."
                : `Belum sesuai kunci (Kunci: ${keyItem.correctAnswer}).`)
      };
    });

    const scoreScale100 =
      totalMaxPoints > 0 ? Math.round((totalEarnedPoints / totalMaxPoints) * 100) : 0;

    return {
      httpStatus: 200,
      payload: {
        success: true,
        photoRejected: false,
        result: {
          isPhotoAcceptable: true,
          qualityStatus,
          qualityIssues,
          qualityFeedback: qualityFeedback || "Foto jelas, pencahayaan cukup, dan layak dikoreksi.",
          overallNotes: String(parsed.overallNotes || "").trim(),
          totalQuestions: gradedItems.length,
          correctCount,
          wrongCount,
          unansweredCount,
          verificationRequiredCount,
          totalEarnedPoints: Math.round(totalEarnedPoints * 10) / 10,
          totalMaxPoints: Math.round(totalMaxPoints * 10) / 10,
          scoreScale100,
          items: gradedItems
        }
      }
    };
  } catch (error: any) {
    console.error("[Grade Offline Photo Error]:", error?.message || error);
    const { status: errStatus, msgLower: errMsgLower } = getErrorCodeAndMsg(error);

    let upstreamStatus = 500;
    let errorCode = "INTERNAL_ERROR";
    let retryable = true;
    let userMessage = "Gagal memproses koreksi foto lembar jawaban. Silakan coba lagi.";

    if (errMsgLower.includes("gemini_api_key is missing")) {
      upstreamStatus = 500;
      errorCode = "AI_CONFIG";
      retryable = false;
      userMessage =
        "Layanan koreksi AI belum aktif (GEMINI_API_KEY belum terpasang di Settings > Secrets).";
    } else if (
      errStatus === 403 ||
      errMsgLower.includes("permission_denied") ||
      errMsgLower.includes("api_key_invalid") ||
      errMsgLower.includes("api key not valid")
    ) {
      upstreamStatus = 403;
      errorCode = "AI_AUTH";
      retryable = false;
      userMessage =
        "Akses API koreksi AI ditolak atau API key tidak valid. Periksa pengaturan key di Settings > Secrets.";
    } else if (
      errStatus === 429 ||
      errMsgLower.includes("resource_exhausted") ||
      errMsgLower.includes("quota")
    ) {
      upstreamStatus = 429;
      errorCode = "AI_QUOTA";
      retryable = true;
      userMessage =
        "Kuota permintaan AI sementara penuh. Tunggu beberapa detik lalu coba koreksi ulang.";
    } else if (
      errStatus === 503 ||
      errMsgLower.includes("unavailable") ||
      errMsgLower.includes("high demand") ||
      errMsgLower.includes("overloaded")
    ) {
      upstreamStatus = 503;
      errorCode = "AI_OVERLOADED";
      retryable = true;
      userMessage =
        "Server AI sedang mengalami lonjakan trafik sementara. Tunggu beberapa detik lalu ketuk Coba Koreksi Ulang.";
    } else if (errMsgLower.includes("timeout") || errMsgLower.includes("deadline")) {
      upstreamStatus = 504;
      errorCode = "AI_TIMEOUT";
      retryable = true;
      userMessage =
        "Waktu analisis foto habis karena server AI sedang sibuk. Silakan ketuk Coba Koreksi Ulang.";
    } else if (
      errStatus === 400 &&
      (errMsgLower.includes("image") || errMsgLower.includes("mime"))
    ) {
      upstreamStatus = 400;
      errorCode = "BAD_IMAGE";
      retryable = false;
      userMessage =
        "Foto tidak dapat dibaca oleh sistem. Silakan ambil ulang foto dalam format JPG/PNG yang jelas.";
    }

    // Use HTTP 200 for upstream AI transient/5xx errors so reverse proxies (nginx/Cloud Run/mobile)
    // NEVER intercept 502/503/504 and replace this JSON payload with an HTML warmup/error page.
    const httpStatus = upstreamStatus === 400 || upstreamStatus === 403 ? upstreamStatus : 200;

    return {
      httpStatus,
      payload: {
        success: false,
        error: userMessage,
        errorCode,
        retryable,
        upstreamStatus
      }
    };
  }
}
