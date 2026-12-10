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

export function resolveServerGeminiApiKey(): string {
  const candidates = [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    process.env.GEMINI_KEY,
    process.env.GOOGLE_GEMINI_API_KEY,
    process.env.AI_API_KEY
  ];
  for (const val of candidates) {
    const trimmed = String(val || "").trim();
    if (trimmed && trimmed !== "MY_GEMINI_API_KEY") {
      return trimmed;
    }
  }
  return "";
}

export interface OfflineGraderInput {
  requestId?: string;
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
  recheckMode?: unknown;
  previousReadings?: unknown;
}

export interface OfflineGraderResponse {
  httpStatus: number;
  payload: Record<string, any>;
}

export type OfflineQualityStatus =
  | "good"
  | "blurry"
  | "cropped"
  | "too_dark"
  | "tilted"
  | "folded"
  | "obstructed";

export interface NormalizedKeyItem {
  number: number;
  type: "multiple_choice" | "essay";
  correctAnswer: string;
  points: number;
  notes: string;
}

export function roundScoreMax2(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function normalizeOptionList(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[\s,;/|&]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of arr) {
    const clean = String(entry ?? "").trim().toUpperCase();
    const m = clean.match(/^([A-E])$/) || clean.match(/\b([A-E])\b/);
    if (m && !seen.has(m[1])) {
      seen.add(m[1]);
      out.push(m[1]);
    }
  }
  return out;
}

export function reconcileMcqItem(
  keyItem: NormalizedKeyItem,
  aiItem: Record<string, any>,
  hasAiEntry: boolean
): {
  printedNumber: string;
  numberMismatch: boolean;
  activeMarks: string[];
  cancelledMarks: string[];
  markType: "X" | "O" | "mixed" | "none" | "unclear";
  detectedAnswer: string;
  detectionStatus: "clear" | "corrected" | "multiple_answers" | "unclear" | "empty";
  confidence: "high" | "medium" | "low";
  confidencePercent: number;
  needsVerification: boolean;
  isCorrect: boolean;
  earnedPoints: number;
  validationNotes: string[];
} {
  const validationNotes: string[] = [];
  const rawPrinted = String(aiItem?.printedNumber ?? "").trim();
  const printedDigitsMatch = rawPrinted.match(/\d{1,3}/);
  const parsedPrintedNum = printedDigitsMatch ? parseInt(printedDigitsMatch[0], 10) : NaN;
  const printedIsMissing =
    !hasAiEntry ||
    !rawPrinted ||
    rawPrinted === "?" ||
    rawPrinted.toLowerCase() === "tidak terbaca" ||
    rawPrinted.toLowerCase() === "unknown" ||
    !Number.isFinite(parsedPrintedNum);
  const numberMismatch =
    hasAiEntry && Number.isFinite(parsedPrintedNum) && parsedPrintedNum !== keyItem.number;

  const printedNumber = printedIsMissing
    ? hasAiEntry && aiItem?.printedNumber === undefined
      ? String(keyItem.number)
      : "?"
    : String(parsedPrintedNum);

  if (numberMismatch) {
    validationNotes.push(
      `Angka tercetak (${parsedPrintedNum}) berbeda dari No. ${keyItem.number} — kemungkinan bergeser.`
    );
  } else if (hasAiEntry && aiItem?.printedNumber !== undefined && printedIsMissing) {
    validationNotes.push(`Angka nomor soal No. ${keyItem.number} tidak terbaca jelas pada foto.`);
  }

  const rawCancelled = normalizeOptionList(aiItem?.cancelledMarks);
  const rawActiveAll = normalizeOptionList(aiItem?.activeMarks);
  const rawStatus = String(aiItem?.detectionStatus || "").toLowerCase().trim();
  const rawDetected = String(aiItem?.detectedAnswer ?? "TIDAK_JELAS").trim();
  const upperDetected = rawDetected.toUpperCase();

  const rawMarkType = String(aiItem?.markType || "").toUpperCase().trim();
  const markType: "X" | "O" | "mixed" | "none" | "unclear" =
    rawMarkType === "X"
      ? "X"
      : rawMarkType === "O"
        ? "O"
        : rawMarkType === "MIXED"
          ? "mixed"
          : rawMarkType === "NONE"
            ? "none"
            : "unclear";

  // Remove any explicitly cancelled option from activeMarks so a thicker cancelled X NEVER overrides the new X
  const cancelledSet = new Set(rawCancelled);
  let activeMarks = rawActiveAll.filter((opt) => !cancelledSet.has(opt));

  // If AI omitted activeMarks array (backward compatibility) but provided single A-E in detectedAnswer
  if (
    activeMarks.length === 0 &&
    aiItem?.activeMarks === undefined &&
    /^[A-E]$/.test(upperDetected) &&
    !cancelledSet.has(upperDetected)
  ) {
    activeMarks = [upperDetected];
  }

  const confRaw = String(aiItem?.confidence || "medium").toLowerCase().trim();
  let confidence: "high" | "medium" | "low" =
    confRaw === "high" || confRaw === "low" ? confRaw : "medium";

  const rawPct = Number(aiItem?.confidencePercent);
  let confidencePercent = Number.isFinite(rawPct)
    ? Math.min(99, Math.max(5, Math.round(rawPct)))
    : confidence === "high"
      ? 92
      : confidence === "medium"
        ? 74
        : 42;

  if (confidencePercent >= 85) confidence = "high";
  else if (confidencePercent < 65) confidence = "low";

  const isBlankText =
    !rawDetected ||
    upperDetected === "KOSONG" ||
    upperDetected === "-" ||
    upperDetected === "NONE" ||
    upperDetected === "EMPTY";

  const isMultipleDeclared =
    rawStatus === "multiple_answers" ||
    upperDetected === "GANDA" ||
    upperDetected.includes("GANDA") ||
    upperDetected.includes("DOUBLE");

  const isUnclearDeclared =
    !hasAiEntry ||
    rawStatus === "unclear" ||
    upperDetected === "TIDAK_JELAS" ||
    upperDetected === "TIDAK TERBACA" ||
    upperDetected.includes("TIDAK JELAS") ||
    upperDetected.includes("RAGU");

  let detectedAnswer = "TIDAK_JELAS";
  let detectionStatus: "clear" | "corrected" | "multiple_answers" | "unclear" | "empty" = "unclear";
  let needsVerification = Boolean(aiItem?.needsVerification);
  let isCorrect = false;
  let earnedPoints = 0;

  if (!hasAiEntry) {
    detectionStatus = "unclear";
    detectedAnswer = "TIDAK_JELAS";
    confidence = "low";
    confidencePercent = Math.min(confidencePercent, 25);
    needsVerification = true;
    validationNotes.push("Nomor soal tidak muncul pada hasil pembacaan AI.");
  } else if (activeMarks.length >= 2 || (isMultipleDeclared && activeMarks.length !== 1)) {
    detectionStatus = "multiple_answers";
    detectedAnswer = "GANDA";
    confidence = "low";
    confidencePercent = Math.min(confidencePercent, 48);
    needsVerification = true;
    validationNotes.push(
      activeMarks.length >= 2
        ? `Ditemukan ${activeMarks.length} tanda X aktif tanpa pembatalan jelas (${activeMarks.join(" & ")}).`
        : "Terdeteksi lebih dari satu tanda jawaban aktif tanpa pembatalan."
    );
  } else if (isUnclearDeclared && activeMarks.length === 0) {
    detectionStatus = "unclear";
    detectedAnswer = "TIDAK_JELAS";
    confidence = "low";
    confidencePercent = Math.min(confidencePercent, 45);
    needsVerification = true;
    if (rawCancelled.length > 0) {
      validationNotes.push(
        `Tanda pada ${rawCancelled.join(", ")} tampak dicoret, namun jawaban pengganti tidak jelas.`
      );
    } else {
      validationNotes.push("Tanda jawaban tidak jelas / coretan meragukan — jangan menebak.");
    }
  } else if (activeMarks.length === 0 && rawCancelled.length > 0) {
    // Student crossed out an answer without a clearly detected replacement mark
    detectionStatus = "unclear";
    detectedAnswer = "TIDAK_JELAS";
    confidence = "low";
    confidencePercent = Math.min(confidencePercent, 50);
    needsVerification = true;
    validationNotes.push(
      `Tanda X pada ${rawCancelled.join(", ")} dibatalkan tanpa tanda X pengganti yang jelas.`
    );
  } else if (activeMarks.length === 0 && (isBlankText || rawStatus === "empty")) {
    detectionStatus = "empty";
    detectedAnswer = "KOSONG";
    if (confidence === "low" || confidencePercent < 65) {
      needsVerification = true;
    }
  } else if (activeMarks.length === 1) {
    const finalLetter = activeMarks[0];
    detectedAnswer = finalLetter;
    if (rawCancelled.length > 0 || rawStatus === "corrected") {
      detectionStatus = "corrected";
      if (rawCancelled.length > 0) {
        validationNotes.push(
          `X pada ${rawCancelled.join(", ")} dibatalkan; jawaban aktif akhir ${finalLetter}.`
        );
      }
      if (confidence === "low" || confidencePercent < 70) {
        needsVerification = true;
      }
    } else {
      detectionStatus = "clear";
      if (isUnclearDeclared || confidence === "low" || confidencePercent < 68) {
        needsVerification = true;
      }
    }

    const targetKey = keyItem.correctAnswer.trim().toUpperCase().slice(0, 1);
    if (finalLetter === targetKey) {
      isCorrect = true;
      earnedPoints = keyItem.points;
    } else {
      isCorrect = false;
      earnedPoints = 0;
    }
  } else {
    detectionStatus = "unclear";
    detectedAnswer = "TIDAK_JELAS";
    confidence = "low";
    confidencePercent = Math.min(confidencePercent, 40);
    needsVerification = true;
    validationNotes.push("Pola tanda tidak dapat dipastikan ke opsi A–E.");
  }

  if (numberMismatch || (hasAiEntry && aiItem?.printedNumber !== undefined && printedIsMissing)) {
    needsVerification = true;
    confidencePercent = Math.min(confidencePercent, 58);
    if (confidence === "high") confidence = "medium";
  }

  // KOSONG & GANDA & TIDAK_JELAS are never counted as correct
  if (
    detectedAnswer === "KOSONG" ||
    detectedAnswer === "GANDA" ||
    detectedAnswer === "TIDAK_JELAS"
  ) {
    isCorrect = false;
    earnedPoints = 0;
  }

  return {
    printedNumber,
    numberMismatch,
    activeMarks,
    cancelledMarks: rawCancelled,
    markType,
    detectedAnswer,
    detectionStatus,
    confidence,
    confidencePercent,
    needsVerification,
    isCorrect,
    earnedPoints,
    validationNotes
  };
}

/**
 * Deterministic spatial validator: flags duplicate/overlapping bounding boxes and
 * non-monotonic vertical row jumps within the same column without ever silently shifting answers.
 */
export function validateRowAlignmentAndShift<
  T extends {
    number: number;
    bbox: { ymin: number; xmin: number; ymax: number; xmax: number };
    needsVerification: boolean;
    verifiedByTeacher: boolean;
    confidence: "high" | "medium" | "low";
    confidencePercent: number;
    shiftWarning?: string;
    feedback: string;
  }
>(items: T[]): T[] {
  if (items.length < 2) return items;

  const isFallbackFullBox = (b: { ymin: number; xmin: number; ymax: number; xmax: number }) =>
    b.xmax - b.xmin > 850 && b.ymax - b.ymin > 850;

  const valid = items.filter((it) => it.bbox && !isFallbackFullBox(it.bbox));
  const warnings = new Map<number, string>();

  // 1. Detect duplicate / nearly identical row centers (two numbers mapped to the same physical row)
  for (let i = 0; i < valid.length; i++) {
    const a = valid[i];
    const acx = (a.bbox.xmin + a.bbox.xmax) / 2;
    const acy = (a.bbox.ymin + a.bbox.ymax) / 2;
    const ah = Math.max(8, a.bbox.ymax - a.bbox.ymin);
    const aw = Math.max(20, a.bbox.xmax - a.bbox.xmin);

    for (let j = i + 1; j < valid.length; j++) {
      const b = valid[j];
      if (a.number === b.number) continue;
      const bcx = (b.bbox.xmin + b.bbox.xmax) / 2;
      const bcy = (b.bbox.ymin + b.bbox.ymax) / 2;
      const bh = Math.max(8, b.bbox.ymax - b.bbox.ymin);
      const minH = Math.min(ah, bh);
      const minW = Math.min(aw, Math.max(20, b.bbox.xmax - b.bbox.xmin));

      if (Math.abs(acx - bcx) < minW * 0.45 && Math.abs(acy - bcy) < Math.max(4, minH * 0.25)) {
        if (!warnings.has(a.number)) {
          warnings.set(
            a.number,
            `Posisi kotak tumpang tindih dengan No. ${b.number} — pastikan tidak bergeser/ganda.`
          );
        }
        if (!warnings.has(b.number)) {
          warnings.set(
            b.number,
            `Posisi kotak tumpang tindih dengan No. ${a.number} — pastikan tidak bergeser/ganda.`
          );
        }
      }
    }
  }

  // 2. Detect inverted vertical order for consecutive numbers inside the SAME column band
  const sorted = [...valid].sort((a, b) => a.number - b.number);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.number - prev.number !== 1) continue;

    const prevW = Math.max(40, prev.bbox.xmax - prev.bbox.xmin);
    const sameColumn = Math.abs(curr.bbox.xmin - prev.bbox.xmin) < prevW * 0.5;
    if (!sameColumn) continue; // natural column wrap (e.g. No. 10 -> No. 11 in next column)

    const prevCy = (prev.bbox.ymin + prev.bbox.ymax) / 2;
    const currCy = (curr.bbox.ymin + curr.bbox.ymax) / 2;
    const rowH = Math.max(10, (prev.bbox.ymax - prev.bbox.ymin + (curr.bbox.ymax - curr.bbox.ymin)) / 2);

    // Consecutive row in same column should move downward; strong upward inversion implies row swap/shift
    if (currCy < prevCy - rowH * 0.65) {
      if (!warnings.has(curr.number)) {
        warnings.set(
          curr.number,
          `Urutan baris tampak terbalik/bergeser terhadap No. ${prev.number} — wajib cek foto.`
        );
      }
      if (!warnings.has(prev.number)) {
        warnings.set(
          prev.number,
          `Urutan baris tampak terbalik/bergeser terhadap No. ${curr.number} — wajib cek foto.`
        );
      }
    }
  }

  if (warnings.size === 0) return items;

  return items.map((it) => {
    const w = warnings.get(it.number);
    if (!w) return it;
    const prevFeedback = String(it.feedback || "");
    const prevPct = typeof it.confidencePercent === "number" ? it.confidencePercent : 60;
    return {
      ...it,
      shiftWarning: w,
      needsVerification: true,
      verifiedByTeacher: false,
      confidence: it.confidence === "high" ? "medium" : it.confidence,
      confidencePercent: Math.min(prevPct, 60),
      feedback: prevFeedback.includes(w) ? prevFeedback : `${w} ${prevFeedback}`.trim()
    };
  });
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Column-wise robust bounding-box regularizer (Theil-Sen median slope regression).
 * Fixes subtle downward/upward drift in Gemini vision row coordinates on tabular MCQ grids
 * (e.g. No. 29 cropping No. 30's physical row) WITHOUT ever mutating detected answers.
 */
export function regularizeColumnRowBboxes<
  T extends {
    number: number;
    type?: "multiple_choice" | "essay" | string;
    bbox: { ymin: number; xmin: number; ymax: number; xmax: number };
    rawBbox?: { ymin: number; xmin: number; ymax: number; xmax: number };
  }
>(items: T[]): T[] {
  if (items.length < 4) return items;

  const isFallbackFullBox = (b?: { ymin: number; xmin: number; ymax: number; xmax: number }) =>
    !b ||
    b.xmax <= b.xmin ||
    b.ymax <= b.ymin ||
    (b.xmax - b.xmin > 850 && b.ymax - b.ymin > 850);

  // Only regularize multiple-choice (tabular) rows; essays have variable multi-line heights.
  const mcqValid = items
    .filter((it) => (it.type ?? "multiple_choice") === "multiple_choice" && !isFallbackFullBox(it.bbox))
    .sort((a, b) => a.number - b.number);

  if (mcqValid.length < 4) return items;

  const globalMedW = Math.max(30, medianOf(mcqValid.map((it) => it.bbox.xmax - it.bbox.xmin)));
  const globalMedH = Math.max(6, medianOf(mcqValid.map((it) => it.bbox.ymax - it.bbox.ymin)));

  // Split sequential MCQ numbers into vertical columns.
  // A new column starts when: gap in question numbers > 3, big horizontal jump, or strong upward wrap.
  const columns: T[][] = [];
  let currentCol: T[] = [];

  for (const it of mcqValid) {
    if (currentCol.length === 0) {
      currentCol.push(it);
      continue;
    }
    const prev = currentCol[currentCol.length - 1];
    const prevCy = (prev.bbox.ymin + prev.bbox.ymax) / 2;
    const currCy = (it.bbox.ymin + it.bbox.ymax) / 2;
    const prevCx = (prev.bbox.xmin + prev.bbox.xmax) / 2;
    const currCx = (it.bbox.xmin + it.bbox.xmax) / 2;

    const numGap = it.number - prev.number;
    const horizJump = Math.abs(currCx - prevCx) > globalMedW * 0.48 || Math.abs(it.bbox.xmin - prev.bbox.xmin) > globalMedW * 0.45;
    const wrappedUp = currCy < prevCy - globalMedH * 2.2;

    if (numGap <= 0 || numGap > 3 || horizJump || wrappedUp) {
      columns.push(currentCol);
      currentCol = [it];
    } else {
      currentCol.push(it);
    }
  }
  if (currentCol.length > 0) columns.push(currentCol);

  const correctedBoxes = new Map<
    number,
    { bbox: { ymin: number; xmin: number; ymax: number; xmax: number }; rawBbox: { ymin: number; xmin: number; ymax: number; xmax: number } }
  >();

  const clamp1000 = (n: number) => Math.max(0, Math.min(1000, Math.round(n)));

  for (const col of columns) {
    if (col.length < 4) continue;

    // Pairwise Theil-Sen slopes: dy / dNumber for distinct row numbers
    const slopes: number[] = [];
    for (let i = 0; i < col.length; i++) {
      const ci = (col[i].bbox.ymin + col[i].bbox.ymax) / 2;
      for (let j = i + 1; j < col.length; j++) {
        const dn = col[j].number - col[i].number;
        if (dn <= 0) continue;
        const cj = (col[j].bbox.ymin + col[j].bbox.ymax) / 2;
        const s = (cj - ci) / dn;
        if (s > 2 && s < 250) slopes.push(s);
      }
    }
    if (slopes.length < 3) continue;

    const slope = medianOf(slopes);
    if (!Number.isFinite(slope) || slope < 4) continue;

    // Verify column is genuinely regular-grid (majority of items fit near the line)
    const baseNum = col[0].number;
    const intercepts = col.map((it) => (it.bbox.ymin + it.bbox.ymax) / 2 - slope * (it.number - baseNum));
    const intercept = medianOf(intercepts);

    const residuals = col.map((it) => {
      const cy = (it.bbox.ymin + it.bbox.ymax) / 2;
      const predCy = intercept + slope * (it.number - baseNum);
      return Math.abs(cy - predCy);
    });
    const mad = medianOf(residuals);
    // If median deviation exceeds 0.45 row pitch, layout is irregular (e.g. non-tabular questions with stems) -> skip
    if (mad > slope * 0.45) continue;

    const colMedXmin = medianOf(col.map((it) => it.bbox.xmin));
    const colMedXmax = medianOf(col.map((it) => it.bbox.xmax));
    const colMedH = medianOf(col.map((it) => it.bbox.ymax - it.bbox.ymin));
    // Clamp row box height strictly inside its single row pitch so adjacent rows (e.g. No. 1/2, 9/10, 29/30) never bleed into the crop
    const targetH = Math.max(6, Math.min(colMedH * 0.98, slope * 0.96));
    const halfH = targetH / 2;

    // Also compute slight column slant (dx / dNumber) for mildly tilted camera photos
    const xSlopes: number[] = [];
    for (let i = 0; i < col.length; i++) {
      for (let j = i + 1; j < col.length; j++) {
        const dn = col[j].number - col[i].number;
        if (dn <= 0) continue;
        const xs = (col[j].bbox.xmin - col[i].bbox.xmin) / dn;
        if (Math.abs(xs) < 25) xSlopes.push(xs);
      }
    }
    const xSlope = xSlopes.length >= 3 ? medianOf(xSlopes) : 0;
    const xMinIntercept = medianOf(col.map((it) => it.bbox.xmin - xSlope * (it.number - baseNum)));
    const colWidth = Math.max(24, colMedXmax - colMedXmin);

    for (const it of col) {
      const idx = it.number - baseNum;
      const predCy = intercept + slope * idx;
      const rawCy = (it.bbox.ymin + it.bbox.ymax) / 2;
      const rawH = it.bbox.ymax - it.bbox.ymin;
      const driftedY = Math.abs(rawCy - predCy) > slope * 0.24;
      const bloatedH = rawH > slope * 1.35 || rawH < slope * 0.42;

      const predXmin = xMinIntercept + xSlope * idx;
      const predXmax = predXmin + colWidth;
      const driftedX =
        Math.abs(it.bbox.xmin - predXmin) > colWidth * 0.14 ||
        Math.abs(it.bbox.xmax - predXmax) > colWidth * 0.14;

      if (driftedY || bloatedH || driftedX) {
        const nextYmin = clamp1000(predCy - halfH);
        const nextYmax = clamp1000(Math.max(nextYmin + 4, predCy + halfH));
        const nextXmin = clamp1000(driftedX ? predXmin : Math.min(it.bbox.xmin, predXmin));
        const nextXmax = clamp1000(Math.max(nextXmin + 12, driftedX ? predXmax : Math.max(it.bbox.xmax, predXmax)));
        correctedBoxes.set(it.number, {
          bbox: { ymin: nextYmin, xmin: nextXmin, ymax: nextYmax, xmax: nextXmax },
          rawBbox: { ...it.bbox }
        });
      }
    }
  }

  if (correctedBoxes.size === 0) return items;

  return items.map((it) => {
    const fix = correctedBoxes.get(it.number);
    if (!fix) return it;
    return {
      ...it,
      rawBbox: it.rawBbox ?? fix.rawBbox,
      bbox: fix.bbox
    };
  });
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

function logCoreDiag(
  level: "info" | "warn" | "error",
  requestId: string,
  stage: string,
  meta: Record<string, unknown> = {}
) {
  const line = JSON.stringify({
    tag: "OfflineGraderCore",
    requestId,
    stage,
    ts: new Date().toISOString(),
    ...meta
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

/**
 * Safely inspect a Gemini `GenerateContentResponse` object across SDK/runtime variations.
 * Never calls `response.text()` as a function; falls back to `candidates[0].content.parts`
 * while ignoring thought-only parts, and reports `blockReason` / `finishReason` for diagnostics.
 */
export function extractGeminiResponseInfo(result: any): {
  text: string;
  candidateCount: number;
  partCount: number;
  finishReason: string;
  blockReason: string;
} {
  const blockReason = String(
    result?.promptFeedback?.blockReason ||
      result?.response?.promptFeedback?.blockReason ||
      ""
  ).trim();

  const candidates = Array.isArray(result?.candidates)
    ? result.candidates
    : Array.isArray(result?.response?.candidates)
      ? result.response.candidates
      : [];
  const candidateCount = candidates.length;
  const firstCandidate = candidateCount > 0 ? candidates[0] : null;
  const finishReason = String(firstCandidate?.finishReason || "").trim();
  const parts = Array.isArray(firstCandidate?.content?.parts)
    ? firstCandidate.content.parts
    : [];

  let directText = "";
  try {
    if (typeof result?.text === "string") {
      directText = result.text.trim();
    }
  } catch {
    // Some SDK versions throw inside `.text` getter when response is blocked/empty
    directText = "";
  }

  if (directText) {
    return {
      text: directText,
      candidateCount,
      partCount: parts.length,
      finishReason,
      blockReason
    };
  }

  // Fallback: collect non-thought text parts from candidates[0].content.parts
  const partTexts: string[] = [];
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    if (part.thought === true) continue;
    if (typeof part.text === "string" && part.text.trim()) {
      partTexts.push(part.text.trim());
    }
  }

  return {
    text: partTexts.join("\n").trim(),
    candidateCount,
    partCount: parts.length,
    finishReason,
    blockReason
  };
}

function getErrorCodeAndMsg(error: any): { status: number; msgLower: string; safeMsg: string } {
  const nested = error?.error && typeof error.error === "object" ? error.error : null;
  const rawStatus = Number(
    error?.status ||
      error?.statusCode ||
      error?.code ||
      nested?.code ||
      nested?.status ||
      0
  );

  let rawMessage = "";
  if (typeof error === "string") {
    rawMessage = error;
  } else if (typeof error?.message === "string" && error.message.trim()) {
    rawMessage = error.message;
  } else if (typeof nested?.message === "string" && nested.message.trim()) {
    rawMessage = nested.message;
  } else if (typeof error?.error === "string" && error.error.trim()) {
    rawMessage = error.error;
  } else if (error && typeof error === "object") {
    try {
      rawMessage = JSON.stringify(error).slice(0, 300);
    } catch {
      rawMessage = "Unknown error object";
    }
  }

  // If SDK stringified `{ "error": { "code": 404, "message": "..." } }`, pull inner details
  let status = Number.isFinite(rawStatus) ? rawStatus : 0;
  let safeMsg = rawMessage.trim();
  if (safeMsg.startsWith("{") && safeMsg.endsWith("}")) {
    try {
      const parsed = JSON.parse(safeMsg);
      const inner = parsed?.error && typeof parsed.error === "object" ? parsed.error : parsed;
      if (!status && Number(inner?.code)) status = Number(inner.code);
      if (typeof inner?.message === "string" && inner.message.trim()) {
        safeMsg = inner.message.trim();
      }
    } catch {
      // keep raw text
    }
  }

  const msgLower = `${rawMessage} ${safeMsg}`.toLowerCase();
  if (!status) {
    const codeMatch = rawMessage.match(/"code"\s*:\s*(\d{3})/) || rawMessage.match(/\b(400|401|403|404|413|429|500|502|503|504)\b/);
    if (codeMatch) status = Number(codeMatch[1]);
  }

  return {
    status,
    msgLower,
    safeMsg: safeMsg.slice(0, 260) || "Unknown error"
  };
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
  hasEssays = false,
  itemCount = 20,
  requestId = "og_local"
): Promise<{ response: any; text: string; modelUsed: string; finishReason: string; blockReason: string; candidateCount: number }> {
  // Gunakan model aktif non-berbayar resmi (@google/genai) dengan batas waktu realistis
  // agar lembar 25–40 soal tidak terputus di tengah sebelum respons JSON selesai.
  const isLargeSheet = itemCount > 25;
  const isMediumSheet = itemCount > 15;
  const liteTimeoutMs = isLargeSheet ? 28000 : isMediumSheet ? 20000 : 15000;
  const hydrogenTimeoutMs = isLargeSheet ? 28000 : isMediumSheet ? 22000 : 18000;

  const baseSchedule: Array<{ model: string; useLowThinking: boolean; timeoutMs: number }> = hasEssays
    ? [
        { model: "gemini-4-hydrogen", useLowThinking: true, timeoutMs: hydrogenTimeoutMs + 2000 },
        { model: "gemini-3.1-flash-lite", useLowThinking: false, timeoutMs: liteTimeoutMs }
      ]
    : [
        { model: "gemini-3.1-flash-lite", useLowThinking: false, timeoutMs: liteTimeoutMs },
        { model: "gemini-4-hydrogen", useLowThinking: true, timeoutMs: hydrogenTimeoutMs }
      ];

  const now = Date.now();
  const healthySteps = baseSchedule.filter((s) => (modelCooldownUntil.get(s.model) || 0) <= now);
  // Sort cooled models by earliest expiry so transient 503 models are retried BEFORE 429 quota-capped ones
  const cooledSteps = baseSchedule
    .filter((s) => (modelCooldownUntil.get(s.model) || 0) > now)
    .sort((a, b) => (modelCooldownUntil.get(a.model) || 0) - (modelCooldownUntil.get(b.model) || 0));
  const firstPass = [...healthySteps, ...cooledSteps];

  const overallDeadline = Date.now() + 54000;
  let lastError: any = null;
  const quotaBlockedThisCall = new Set<string>();
  const transient503Models: Array<{ model: string; useLowThinking: boolean; timeoutMs: number }> = [];

  const attemptStep = async (
    step: { model: string; useLowThinking: boolean; timeoutMs: number },
    label: string
  ): Promise<any | null> => {
    const effectiveTimeout = Math.min(step.timeoutMs, overallDeadline - Date.now());
    if (effectiveTimeout < 4000) return null;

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
      const stepStarted = Date.now();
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

      const info = extractGeminiResponseInfo(result);
      logCoreDiag("info", requestId, "gemini_response", {
        label,
        model: step.model,
        durationMs: Date.now() - stepStarted,
        candidateCount: info.candidateCount,
        partCount: info.partCount,
        finishReason: info.finishReason || null,
        blockReason: info.blockReason || null,
        textLength: info.text.length
      });

      if (info.text) {
        modelCooldownUntil.delete(step.model);
        return {
          response: result,
          text: info.text,
          modelUsed: step.model,
          finishReason: info.finishReason,
          blockReason: info.blockReason,
          candidateCount: info.candidateCount
        };
      }

      if (
        info.blockReason ||
        info.finishReason === "SAFETY" ||
        info.finishReason === "PROHIBITED_CONTENT" ||
        info.finishReason === "BLOCKLIST"
      ) {
        lastError = Object.assign(
          new Error(`AI response blocked (${info.blockReason || info.finishReason})`),
          { code: "AI_BLOCKED" }
        );
      } else {
        lastError = new Error(
          `Empty response from ${step.model} (candidates=${info.candidateCount}, finish=${info.finishReason || "none"})`
        );
      }
      return null;
    } catch (err: any) {
      lastError = err;
      const { status, msgLower, safeMsg } = getErrorCodeAndMsg(err);
      const isTimeout = msgLower.includes("timeout");
      if (status === 429 || msgLower.includes("resource_exhausted") || msgLower.includes("quota")) {
        quotaBlockedThisCall.add(step.model);
        modelCooldownUntil.set(step.model, Date.now() + 180_000);
      } else if (
        status === 503 ||
        msgLower.includes("unavailable") ||
        msgLower.includes("high demand") ||
        msgLower.includes("overloaded")
      ) {
        transient503Models.push(step);
        modelCooldownUntil.set(step.model, Date.now() + 25_000);
      } else if (isTimeout) {
        transient503Models.push(step);
      } else if (status === 404) {
        modelCooldownUntil.set(step.model, Date.now() + 600_000);
      }

      logCoreDiag("info", requestId, "gemini_attempt_retry", {
        label,
        model: step.model,
        httpStatus: status || null,
        reason: safeMsg.slice(0, 180)
      });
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
      const waitMs = Math.min(120, Math.max(0, remainingMs - 5000));
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    }
    const ok = await attemptStep(firstPass[i], `Pass1 ${i + 1}/${firstPass.length}`);
    if (ok) return ok;
  }

  // Percobaan ulang cepat pada model tercepat non-429 bila sempat terjadi 503/timeout singkat dan sisa waktu cukup
  const secondPassCandidates = [
    ...transient503Models.filter((s) => s.model === "gemini-3.1-flash-lite"),
    ...transient503Models.filter((s) => s.model !== "gemini-3.1-flash-lite")
  ]
    .filter((s, idx, arr) => !quotaBlockedThisCall.has(s.model) && arr.findIndex((x) => x.model === s.model) === idx)
    .slice(0, 2);

  for (let j = 0; j < secondPassCandidates.length; j++) {
    const remainingMs = overallDeadline - Date.now();
    if (remainingMs < 7000) break;
    await new Promise((r) => setTimeout(r, j === 0 ? 450 : 750));
    const ok = await attemptStep(secondPassCandidates[j], `Pass2 ${j + 1}/${secondPassCandidates.length}`);
    if (ok) return ok;
  }

  logCoreDiag("error", requestId, "gemini_all_attempts_exhausted", {
    itemCount,
    hasEssays,
    reason: getErrorCodeAndMsg(lastError).safeMsg.slice(0, 180)
  });
  throw lastError || new Error("Layanan AI sedang sibuk. Silakan coba beberapa saat lagi.");
}

export async function runOfflinePhotoGrading(input: OfflineGraderInput): Promise<OfflineGraderResponse> {
  const requestId =
    String(input.requestId || "").trim() ||
    `og_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  try {
    const fileBuffer = input.fileBuffer;
    const mimeType = normalizeUploadedMimeType(input.mimeType);

    if (!fileBuffer || fileBuffer.length === 0) {
      logCoreDiag("warn", requestId, "validate_failed", { reason: "empty_file_buffer", mimeType });
      return {
        httpStatus: 200,
        payload: {
          success: false,
          requestId,
          errorCode: "EMPTY_PHOTO",
          retryable: false,
          error: "Foto gagal dikirim (berkas kosong). Silakan pilih ulang foto lembar jawaban lalu coba lagi."
        }
      };
    }

    if (fileBuffer.length > MAX_OFFLINE_IMAGE_BYTES) {
      logCoreDiag("warn", requestId, "validate_failed", {
        reason: "file_too_large",
        imageBytes: fileBuffer.length
      });
      return {
        httpStatus: 200,
        payload: {
          success: false,
          requestId,
          errorCode: "PAYLOAD_TOO_LARGE",
          retryable: false,
          error: "Ukuran foto terlalu besar (maksimal 20 MB). Silakan gunakan foto dengan ukuran lebih kecil."
        }
      };
    }

    if (!ALLOWED_OFFLINE_MIME_TYPES.has(mimeType)) {
      logCoreDiag("warn", requestId, "validate_failed", { reason: "unsupported_mime", mimeType });
      return {
        httpStatus: 200,
        payload: {
          success: false,
          requestId,
          errorCode: "BAD_IMAGE",
          retryable: false,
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
      logCoreDiag("warn", requestId, "validate_failed", { reason: "empty_answer_key" });
      return {
        httpStatus: 200,
        payload: {
          success: false,
          requestId,
          errorCode: "EMPTY_KEY",
          retryable: false,
          error: "Kunci jawaban guru belum diisi. Silakan masukkan kunci jawaban terlebih dahulu."
        }
      };
    }

    if (rawAnswerKey.length > 100) {
      return {
        httpStatus: 200,
        payload: {
          success: false,
          requestId,
          errorCode: "TOO_MANY_QUESTIONS",
          retryable: false,
          error: "Jumlah soal maksimal adalah 100 butir per batch permintaan."
        }
      };
    }

    const apiKey = resolveServerGeminiApiKey();
    if (!apiKey) {
      logCoreDiag("error", requestId, "config_missing", { envVar: "GEMINI_API_KEY" });
      return {
        httpStatus: 200,
        payload: {
          success: false,
          requestId,
          errorCode: "AI_CONFIG",
          retryable: false,
          error:
            "Layanan pembaca foto AI belum aktif di server hosting ini karena kunci API server (GEMINI_API_KEY) belum terpasang. Gunakan tombol 'Koreksi Manual Sambil Lihat Foto' di bawah untuk mengisi nilai langsung, atau jalankan melalui URL publik Publish / pasang GEMINI_API_KEY di Vercel."
        }
      };
    }

    logCoreDiag("info", requestId, "validate_ok", {
      imageBytes: fileBuffer.length,
      mimeType,
      questionCount: rawAnswerKey.length,
      recheckMode: Boolean(input.recheckMode === true || String(input.recheckMode || "").toLowerCase() === "true")
    });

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
    const recheckMode =
      input.recheckMode === true ||
      String(input.recheckMode || "").toLowerCase() === "true";

    let previousReadingMap = new Map<number, string>();
    if (input.previousReadings) {
      let parsedPrev: any = input.previousReadings;
      if (typeof parsedPrev === "string") {
        try {
          parsedPrev = JSON.parse(parsedPrev);
        } catch {
          parsedPrev = null;
        }
      }
      if (Array.isArray(parsedPrev)) {
        parsedPrev.forEach((entry: any) => {
          const n = Number(entry?.number);
          const ans = String(entry?.detectedAnswer ?? "").trim().toUpperCase();
          if (Number.isFinite(n) && ans) previousReadingMap.set(Math.round(n), ans);
        });
      } else if (parsedPrev && typeof parsedPrev === "object") {
        Object.entries(parsedPrev).forEach(([k, v]) => {
          const n = Number(k);
          const ans = String(v ?? "").trim().toUpperCase();
          if (Number.isFinite(n) && ans) previousReadingMap.set(Math.round(n), ans);
        });
      }
    }

    const skipQualityCheck =
      recheckMode ||
      input.skipQualityCheck === true ||
      String(input.skipQualityCheck || "").toLowerCase() === "true";

    const sheetFirstNum = Number(input.sheetFirstNumber) || normalizedKey[0].number;
    const sheetLastNum =
      Number(input.sheetLastNumber) || normalizedKey[normalizedKey.length - 1].number;

    const mcqKeys = normalizedKey.filter((k) => k.type === "multiple_choice");
    const essayKeys = normalizedKey.filter((k) => k.type === "essay");

    // Do NOT include multiple-choice keys or previous answers in the vision prompt
    // to prevent confirmation bias; PG answers are scored deterministically below.
    const targetListDescription = [
      mcqKeys.length > 0
        ? `PILIHAN GANDA (opsi A–E, fokus TANDA SILANG X, baca murni visual tanpa menebak): Nomor ${mcqKeys.map((k) => k.number).join(", ")}`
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
${recheckMode ? "MODE PEMERIKSAAN ULANG INDEPENDEN: Periksa ulang HANYA nomor-nomor meragukan di bawah ini dengan fokus ekstra pada angka nomor tercetak, tanda X aktif, dan garis coretan pembatalan. Jangan menebak jika bukti kurang jelas." : ""}

ATURAN IDENTITAS (WAJIB):
- JANGAN membaca/mengekstrak nama siswa dari foto. Fokus 100% pada kualitas foto, nomor soal tercetak, dan pembacaan tanda jawaban.

DAFTAR NOMOR TARGET (${normalizedKey.length} butir):
${targetListDescription}

${
  skipQualityCheck
    ? `TAHAP 1 — KUALITAS FOTO:
- Kualitas foto sudah diverifikasi sebelumnya. Set 'isPhotoAcceptable': true, 'qualityStatus': 'good', 'qualityIssues': [], 'qualityFeedback': 'Foto layak dikoreksi.' lalu langsung baca seluruh nomor target.`
    : `TAHAP 1 — PEMERIKSAAN KUALITAS FOTO (REALISTIS UNTUK FOTO KAMERA HP GURU):
Periksa apakah area jawaban nomor ${sheetFirstNum} s.d. ${sheetLastNum} dapat dibaca dengan akurat:
- Set 'isPhotoAcceptable': false HANYA jika foto BENAR-BENAR tidak layak dibaca:
  (a) 'blurry': buram parah sehingga angka nomor atau tanda X tidak dapat dibedakan;
  (b) 'cropped': sebagian lembar/kolom nomor soal ${sheetFirstNum}–${sheetLastNum} terpotong keluar bingkai;
  (c) 'too_dark': pencahayaan terlalu gelap atau silau pekat menutup tanda jawaban;
  (d) 'tilted': sudut sangat miring/terbalik ekstrem (>30°);
  (e) 'folded': kertas terlipat/kusut parah sehingga menutupi baris soal atau opsi A–E;
  (f) 'obstructed': bayangan pekat, jari, pulpen, atau benda lain menutupi area jawaban;
  (g) screenshot UI layar HP yang memperkecil lembar jawaban hingga buram.
- JANGAN menolak foto normal kamera HP hanya karena di atas tumpukan kertas/meja, bayangan tipis, atau perspektif ringan selama nomor & tanda X masih jelas terbaca.
- Jika 'isPhotoAcceptable' = false, kembalikan 'items': [].`
}

TAHAP 2 — PEMBACAAN NOMOR SOAL TERCETAK (ANTI-GESER, PERHATIAN KHUSUS KOLOM PERTAMA NO. 1–10):
- Identifikasi terlebih dahulu jumlah kolom soal pada lembar ('layoutColumns': 1, 2, 3, 4, dst., misalnya 1 kolom 1–20, 2 kolom 1–10 & 11–20, atau 4 kolom 1–10, 11–20, 21–30, 31–40).
- WAJIB membaca ANGKA NOMOR YANG BENAR-BENAR TERCETAK pada setiap baris soal sebelum melihat pilihan A–E!
- Periksa baris pada kolom paling kiri (terutama No. 1 s.d. 10) baris demi baris sesuai garis pembatas horizontal tabel. Jangan menggabungkan baris judul header ("No | A | B | C | D") dengan No. 1, jangan menggeser tanda X ke baris di atas/bawahnya, dan jangan menganggap garis tepi kotak sebagai tanda silang atau GANDA.
- JANGAN membaca tanda dari atas ke bawah secara membabi-buta tanpa mengecek angka nomornya — jangan sampai No. 5 bergeser menjadi No. 6 atau tertukar kolom.
- Isi 'printedNumber' dengan angka tercetak pada baris tersebut (mis. "5"). Jika angka nomor tidak terbaca/terpotong/hilang, isi "?" dan set 'needsVerification': true. Jangan mengarang nomor!

TAHAP 3 — DETEKSI TANDA SILANG (X) & PEMBATALAN (PERIKSA SEMUA OPSI A–E):
Sistem WAJIB mengenali tanda silang (X) sebagai penanda utama (bukan mengandalkan centang; lingkaran O tegas juga boleh dikenali jika digunakan siswa). Periksa seluruh huruf A, B, C, D, (dan E bila ada) dalam satu baris nomor sebelum memutuskan:
1. BEDAKAN dengan cermat:
   - Tanda X AKTIF (baik TEBAL/gelap maupun TIPIS/pensil/abu-abu terang, rapi maupun agak miring/kurang rapi) -> masukkan ke 'activeMarks' (mis. ["B"]). PENTING: Tanda X yang tipis/berwarna abu-abu/pensil TANPA garis coretan pembatalan DAN tanpa tanda X lain pada baris itu adalah TANDA X AKTIF — JANGAN PERNAH memasukkannya ke 'cancelledMarks' hanya karena tipis atau warnanya lebih terang!
   - Tanda X DIBATALKAN -> HANYA masukkan ke 'cancelledMarks' (mis. ["A"]) apabila terlihat BUKTI CORETAN PEMBATALAN NYATA: tanda X yang dicoret 1 atau 2 garis horizontal/diagonal tambahan memotong X, ditimpa tanda sama dengan ('='), diblok/diarsir menutup X, atau bekas hapus yang jelas disertai tanda X baru pada opsi lain. JANGAN masukkan opsi yang dibatalkan ke 'activeMarks'!
   - ATURAN KRITIS PEMBATALAN: Jika X pada A dicoret 1–2 garis atau ditimpa '=' lalu ada X baru pada B, maka 'cancelledMarks': ["A"], 'activeMarks': ["B"], 'detectedAnswer': "B", 'detectionStatus': "corrected". JANGAN PERNAH mempertahankan A hanya karena tanda X di A lebih tebal, lebih gelap, atau lebih besar daripada X di B!
   - Coretan biasa / noda kertas / titik kecil / garis tepi kotak di luar tanda X: ABAIKAN (bukan tanda X dan bukan pembatalan). Namun jika coretan ambigu dan berpotensi disalahartikan sebagai pembatalan -> set 'needsVerification': true!
2. Klasifikasi 'detectionStatus' & 'detectedAnswer':
   - 'clear': Tepat 1 tanda aktif ('activeMarks': ["C"], 'cancelledMarks': []) -> 'detectedAnswer': "C", 'needsVerification': false (atau true jika sangat tipis/meragukan).
   - 'corrected': Ada pembatalan jelas ('cancelledMarks': ["A"]) + tepat 1 pengganti aktif ('activeMarks': ["B"]) -> 'detectedAnswer': "B". Set 'needsVerification': false jika pembatalan sangat tegas, atau true jika pembatalan agak samar.
   - 'multiple_answers': 2 atau lebih opsi memiliki tanda X aktif TANPA pembatalan jelas ('activeMarks': ["A","C"]) -> 'detectedAnswer': "GANDA", 'needsVerification': true, 'confidence': "low". DILARANG memilih salah satu!
   - 'unclear': Tanda terlalu samar, coretan pembatalan meragukan, atau X dibatalkan tanpa pengganti jelas -> 'detectedAnswer': "TIDAK_JELAS", 'needsVerification': true, 'confidence': "low". DILARANG MENEBAK!
   - 'empty': Tidak ada tanda jawaban pada semua opsi A–E ('activeMarks': [], 'cancelledMarks': []) -> 'detectedAnswer': "KOSONG", 'needsVerification': false.
3. Isi 'markType': "X" (silang), "O" (lingkaran), "mixed", "none" (kosong), atau "unclear".
4. Isi 'confidence': "high" / "medium" / "low" dan 'confidencePercent': integer 0–99 (jujur sesuai kejelasan bukti; jangan mengklaim 100%).
5. Isi 'bbox': { ymin, xmin, ymax, xmax } (integer 0–1000) secara KETAT & PRESISI melingkupi HANYA SATU baris soal tersebut (tepat di antara garis atas baris dan garis bawah baris itu saja, mencakup angka nomor tercetak di kiri sampai kotak opsi terakhir di kanan — DILARANG melebar ke baris atas atau baris bawahnya).
6. Jaga 'rawMarksObserved' SANGAT SINGKAT (maks 6 kata, mis. "X tipis di B", "X di A dicoret =, X di B", "2 X aktif A&C", "kosong", "noda di A, X di D").
7. Untuk soal Uraian/Isian: transkripsikan jawaban tulisan tangan siswa apa adanya (atau 'KOSONG'/'TIDAK_JELAS'), isi 'earnedPoints' & 'isCorrect'.
8. Wajib kembalikan TEPAT ${normalizedKey.length} item (tidak boleh terlewat atau ganda) untuk nomor: ${normalizedKey.map((k) => k.number).join(", ")}.`;

    const itemProperties: Record<string, any> = {
      number: { type: Type.INTEGER },
      printedNumber: { type: Type.STRING },
      activeMarks: {
        type: Type.ARRAY,
        items: { type: Type.STRING }
      },
      cancelledMarks: {
        type: Type.ARRAY,
        items: { type: Type.STRING }
      },
      markType: { type: Type.STRING },
      rawMarksObserved: { type: Type.STRING },
      detectedAnswer: { type: Type.STRING },
      detectionStatus: { type: Type.STRING },
      needsVerification: { type: Type.BOOLEAN },
      confidence: { type: Type.STRING },
      confidencePercent: { type: Type.INTEGER },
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
        layoutColumns: { type: Type.INTEGER },
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: itemProperties,
            required: [
              "number",
              "printedNumber",
              "activeMarks",
              "cancelledMarks",
              "markType",
              "rawMarksObserved",
              "detectedAnswer",
              "detectionStatus",
              "needsVerification",
              "confidence",
              "confidencePercent",
              "bbox"
            ]
          }
        }
      },
      required: [
        "isPhotoAcceptable",
        "qualityStatus",
        "qualityIssues",
        "qualityFeedback",
        "layoutColumns",
        "items"
      ]
    };

    const base64Data = fileBuffer.toString("base64");
    const aiOutcome = await generateVisionWithResilientRetry(
      ai,
      base64Data,
      mimeType,
      promptText,
      responseSchema,
      essayKeys.length > 0,
      normalizedKey.length,
      requestId
    );

    const parsed = parseOfflineGraderJson(aiOutcome.text);
    if (!parsed) {
      logCoreDiag("warn", requestId, "parse_json_failed", {
        modelUsed: aiOutcome.modelUsed,
        finishReason: aiOutcome.finishReason || null,
        textLength: aiOutcome.text.length
      });
      return {
        httpStatus: 200,
        payload: {
          success: false,
          requestId,
          errorCode: "PARSE_FAILED",
          retryable: true,
          error:
            "Respons AI tidak dapat dibaca secara lengkap. Silakan coba koreksi ulang atau unggah ulang foto yang lebih jelas."
        }
      };
    }

    const rawQualityStatus = String(parsed.qualityStatus || "good").toLowerCase().trim();
    const qualityStatus: OfflineQualityStatus =
      rawQualityStatus === "blurry" ||
      rawQualityStatus === "cropped" ||
      rawQualityStatus === "too_dark" ||
      rawQualityStatus === "tilted" ||
      rawQualityStatus === "folded" ||
      rawQualityStatus === "obstructed"
        ? rawQualityStatus
        : "good";

    const qualityIssues: string[] = Array.isArray(parsed.qualityIssues)
      ? parsed.qualityIssues.map((x: any) => String(x).trim()).filter(Boolean)
      : [];
    const qualityFeedback = String(parsed.qualityFeedback || "").trim();

    if (!skipQualityCheck && parsed.isPhotoAcceptable === false) {
      let rejectedStatus: OfflineQualityStatus = qualityStatus;
      if (rejectedStatus === "good") {
        const reasonBlob = `${qualityFeedback} ${qualityIssues.join(" ")}`.toLowerCase();
        if (reasonBlob.includes("gelap") || reasonBlob.includes("dark") || reasonBlob.includes("cahaya") || reasonBlob.includes("hitam")) {
          rejectedStatus = "too_dark";
        } else if (reasonBlob.includes("potong") || reasonBlob.includes("crop")) {
          rejectedStatus = "cropped";
        } else if (reasonBlob.includes("miring") || reasonBlob.includes("tilt") || reasonBlob.includes("terbalik")) {
          rejectedStatus = "tilted";
        } else if (reasonBlob.includes("lipat") || reasonBlob.includes("kusut") || reasonBlob.includes("fold")) {
          rejectedStatus = "folded";
        } else if (reasonBlob.includes("bayang") || reasonBlob.includes("halang") || reasonBlob.includes("tutup") || reasonBlob.includes("kosong")) {
          rejectedStatus = "obstructed";
        } else {
          rejectedStatus = "blurry";
        }
      }
      return {
        httpStatus: 200,
        payload: {
          success: true,
          photoRejected: true,
          qualityStatus: rejectedStatus,
          qualityIssues:
            qualityIssues.length > 0
              ? qualityIssues
              : [qualityFeedback || "Foto lembar jawaban kurang jelas atau terpotong."],
          qualityFeedback:
            qualityFeedback ||
            "Foto belum memenuhi syarat kejelasan (tidak buram, tidak terpotong, pencahayaan merata, tegak lurus dari atas, tidak terlipat/tertutup). Silakan ambil foto ulang."
        }
      };
    }

    if (!Array.isArray(parsed.items)) {
      return {
        httpStatus: 200,
        payload: {
          success: false,
          errorCode: "INVALID_STRUCTURE",
          retryable: true,
          error:
            "Struktur jawaban tidak terbaca pada foto. Pastikan foto jelas, tidak terpotong, dan tegak lurus dari atas."
        }
      };
    }

    // Deduplicate AI output per question number; flag if AI emitted conflicting duplicates for the same number
    const aiItemMap = new Map<number, any>();
    const duplicateNumbersFromAi = new Set<number>();
    parsed.items.forEach((it: any) => {
      const num = Number(it?.number);
      if (!Number.isFinite(num)) return;
      const rounded = Math.round(num);
      if (aiItemMap.has(rounded)) {
        duplicateNumbersFromAi.add(rounded);
      } else {
        aiItemMap.set(rounded, it);
      }
    });

    const rawLayoutCols = Number(parsed.layoutColumns);
    const layoutColumns =
      Number.isFinite(rawLayoutCols) && rawLayoutCols >= 1 && rawLayoutCols <= 8
        ? Math.round(rawLayoutCols)
        : 1;

    const clampCoord = (val: any, fallback: number) => {
      const n = Number(val);
      if (!Number.isFinite(n)) return fallback;
      return Math.min(1000, Math.max(0, Math.round(n)));
    };

    let gradedItems = normalizedKey.map((keyItem) => {
      const aiItem = aiItemMap.get(keyItem.number) || {};
      const hasAiEntry = aiItemMap.has(keyItem.number);
      const rawObserved = String(aiItem.rawMarksObserved || "").trim();

      const rawBbox = aiItem.bbox || {};
      const bbox = {
        ymin: clampCoord(rawBbox.ymin, 0),
        xmin: clampCoord(rawBbox.xmin, 0),
        ymax: clampCoord(rawBbox.ymax, 1000),
        xmax: clampCoord(rawBbox.xmax, 1000)
      };
      if (bbox.ymax <= bbox.ymin) bbox.ymax = Math.min(1000, bbox.ymin + 40);
      if (bbox.xmax <= bbox.xmin) bbox.xmax = Math.min(1000, bbox.xmin + 140);

      if (keyItem.type === "multiple_choice") {
        const rec = reconcileMcqItem(keyItem, aiItem, hasAiEntry);
        let {
          needsVerification,
          confidence,
          confidencePercent,
          detectedAnswer,
          detectionStatus,
          isCorrect,
          earnedPoints
        } = rec;
        const notes = [...rec.validationNotes];

        if (duplicateNumbersFromAi.has(keyItem.number)) {
          needsVerification = true;
          confidence = "low";
          confidencePercent = Math.min(confidencePercent, 50);
          notes.push("AI sempat mendeteksi nomor ini lebih dari sekali — periksa posisi baris.");
        }

        // Targeted recheck Pass 1 vs Pass 2 comparison
        let recheckDisagreed = false;
        let recheckNote = "";
        if (recheckMode && previousReadingMap.has(keyItem.number)) {
          const prevAns = previousReadingMap.get(keyItem.number)!;
          if (prevAns !== detectedAnswer) {
            recheckDisagreed = true;
            needsVerification = true;
            confidence = "low";
            confidencePercent = Math.min(confidencePercent, 48);
            recheckNote = `Pembacaan 1 (${prevAns}) ≠ Pembacaan 2 (${detectedAnswer}) — wajib diperiksa guru.`;
            notes.push(recheckNote);
          } else if (
            detectedAnswer !== "GANDA" &&
            detectedAnswer !== "TIDAK_JELAS" &&
            !rec.numberMismatch
          ) {
            recheckNote = `Cek ulang konsisten: ${detectedAnswer}.`;
            notes.push(recheckNote);
          } else {
            recheckNote = `Cek ulang tetap menandai ${detectedAnswer} — perlu verifikasi guru.`;
            notes.push(recheckNote);
          }
        }

        const defaultFeedback = needsVerification
          ? notes[0] || "Tanda meragukan/ganda — wajib diperiksa guru sebelum difinalisasi."
          : detectionStatus === "empty"
            ? "Tidak dijawab (kosong)."
            : detectionStatus === "corrected"
              ? `${rec.cancelledMarks.length > 0 ? `X di ${rec.cancelledMarks.join(", ")} dibatalkan, ` : ""}jawaban akhir ${detectedAnswer} (${isCorrect ? "Benar" : `Salah, Kunci: ${keyItem.correctAnswer}`}).`
              : isCorrect
                ? "Sesuai kunci jawaban guru."
                : `Belum sesuai kunci (Kunci: ${keyItem.correctAnswer}).`;

        return {
          number: keyItem.number,
          printedNumber: rec.printedNumber,
          numberMismatch: rec.numberMismatch,
          type: keyItem.type,
          correctAnswer: keyItem.correctAnswer,
          maxPoints: keyItem.points,
          activeMarks: rec.activeMarks,
          cancelledMarks: rec.cancelledMarks,
          markType: rec.markType,
          rawMarksObserved:
            rawObserved ||
            (!hasAiEntry
              ? "Nomor belum terbaca penuh — perlu diperiksa guru."
              : detectionStatus === "empty"
                ? "Tidak ada tanda jawaban."
                : detectionStatus === "multiple_answers"
                  ? `2+ tanda X aktif (${rec.activeMarks.join(" & ") || "ganda"}).`
                  : detectionStatus === "unclear"
                    ? "Tanda kurang jelas / meragukan."
                    : detectionStatus === "corrected"
                      ? `X di ${rec.cancelledMarks.join(",") || "opsi lama"} dicoret, X di ${detectedAnswer}.`
                      : `Tanda ${rec.markType === "O" ? "O" : "X"} di ${detectedAnswer}.`),
          initialDetectedAnswer: detectedAnswer,
          detectedAnswer,
          detectionStatus,
          needsVerification,
          verifiedByTeacher: !needsVerification,
          isCorrect,
          earnedPoints,
          confidence,
          confidencePercent,
          rechecked: recheckMode,
          recheckDisagreed,
          recheckNote,
          shiftWarning: "",
          bbox,
          feedback: notes.length > 1 ? notes.join(" ") : defaultFeedback
        };
      }

      // Essay item handling
      const rawPrinted = String(aiItem.printedNumber ?? keyItem.number).trim() || String(keyItem.number);
      const detectedEssay = String(aiItem.detectedAnswer ?? "TIDAK_JELAS").trim();
      const upperEssay = detectedEssay.toUpperCase();
      const isBlankEssay = !detectedEssay || upperEssay === "KOSONG" || upperEssay === "-";
      const isUnclearEssay = !hasAiEntry || upperEssay === "TIDAK_JELAS" || upperEssay.includes("TIDAK JELAS");
      const confRaw = String(aiItem.confidence || "medium").toLowerCase();
      const confidence: "high" | "medium" | "low" =
        isUnclearEssay ? "low" : confRaw === "high" || confRaw === "low" ? confRaw : "medium";
      const rawPct = Number(aiItem.confidencePercent);
      const confidencePercent = Number.isFinite(rawPct)
        ? Math.min(99, Math.max(5, Math.round(rawPct)))
        : confidence === "high"
          ? 88
          : confidence === "medium"
            ? 70
            : 40;
      const needsVerification =
        Boolean(aiItem.needsVerification) || isUnclearEssay || confidence === "low" || confidencePercent < 65;

      const rawPts = Number(aiItem.earnedPoints);
      const earnedPoints = isBlankEssay || isUnclearEssay
        ? 0
        : !Number.isFinite(rawPts)
          ? aiItem.isCorrect
            ? keyItem.points
            : 0
          : Math.min(keyItem.points, Math.max(0, roundScoreMax2(rawPts)));
      const isCorrect = !isBlankEssay && !isUnclearEssay && (Boolean(aiItem.isCorrect) || earnedPoints >= keyItem.points * 0.6);

      return {
        number: keyItem.number,
        printedNumber: rawPrinted,
        numberMismatch: false,
        type: keyItem.type,
        correctAnswer: keyItem.correctAnswer,
        maxPoints: keyItem.points,
        activeMarks: [],
        cancelledMarks: [],
        markType: isBlankEssay ? ("none" as const) : ("unclear" as const),
        rawMarksObserved: rawObserved || (isBlankEssay ? "Kosong" : "Tulisan tangan uraian"),
        initialDetectedAnswer: isBlankEssay ? "KOSONG" : detectedEssay,
        detectedAnswer: isBlankEssay ? "KOSONG" : detectedEssay,
        detectionStatus: isBlankEssay
          ? ("empty" as const)
          : isUnclearEssay
            ? ("unclear" as const)
            : ("clear" as const),
        needsVerification,
        verifiedByTeacher: !needsVerification,
        isCorrect,
        earnedPoints,
        confidence,
        confidencePercent,
        rechecked: recheckMode,
        recheckDisagreed: false,
        recheckNote: "",
        shiftWarning: "",
        bbox,
        feedback:
          String(aiItem.feedback || "").trim() ||
          (isBlankEssay
            ? "Tidak dijawab (kosong)."
            : needsVerification
              ? "Tulisan uraian perlu dicek guru."
              : isCorrect
                ? "Sesuai rubrik kunci guru."
                : "Belum memenuhi kriteria kunci jawaban.")
      };
    });

    // Skip cross-row spatial check in targeted sparse recheckMode (only a few non-consecutive rows)
    if (!recheckMode) {
      gradedItems = validateRowAlignmentAndShift(gradedItems);
      gradedItems = regularizeColumnRowBboxes(gradedItems);
    }

    // Authoritative totals calculation
    let correctCount = 0;
    let wrongCount = 0;
    let unansweredCount = 0;
    let doubleCount = 0;
    let cancelledCount = 0;
    let verificationRequiredCount = 0;
    let totalEarnedPoints = 0;
    let totalMaxPoints = 0;
    const weightSet = new Set<number>();

    gradedItems.forEach((it) => {
      weightSet.add(roundScoreMax2(it.maxPoints));
      totalMaxPoints += it.maxPoints;
      if (it.detectionStatus === "corrected" || it.cancelledMarks.length > 0) cancelledCount++;
      if (it.needsVerification) verificationRequiredCount++;

      if (it.detectionStatus === "empty" || it.detectedAnswer === "KOSONG") {
        unansweredCount++;
      } else if (it.detectionStatus === "multiple_answers" || it.detectedAnswer === "GANDA") {
        doubleCount++;
        wrongCount++;
      } else if (it.isCorrect) {
        correctCount++;
        totalEarnedPoints += it.earnedPoints;
      } else {
        wrongCount++;
        if (it.type === "essay") totalEarnedPoints += it.earnedPoints;
      }
    });

    const allMcqEqual = essayKeys.length === 0 && weightSet.size <= 1;
    const rawScore100 =
      gradedItems.length === 0
        ? 0
        : allMcqEqual
          ? (correctCount / gradedItems.length) * 100
          : totalMaxPoints > 0
            ? (totalEarnedPoints / totalMaxPoints) * 100
            : 0;
    const scoreScale100 = roundScoreMax2(Math.min(100, Math.max(0, rawScore100)));

    logCoreDiag("info", requestId, "grading_done", {
      modelUsed: aiOutcome.modelUsed,
      totalQuestions: gradedItems.length,
      correctCount,
      verificationRequiredCount,
      scoreScale100
    });

    return {
      httpStatus: 200,
      payload: {
        success: true,
        requestId,
        modelUsed: aiOutcome.modelUsed,
        photoRejected: false,
        recheckMode,
        result: {
          isPhotoAcceptable: true,
          qualityStatus,
          qualityIssues,
          qualityFeedback:
            qualityFeedback || "Foto jelas, pencahayaan cukup, dan layak dikoreksi.",
          layoutColumns,
          overallNotes: String(parsed.overallNotes || "").trim(),
          totalQuestions: gradedItems.length,
          correctCount,
          wrongCount,
          unansweredCount,
          doubleCount,
          cancelledCount,
          verificationRequiredCount,
          totalEarnedPoints: roundScoreMax2(totalEarnedPoints),
          totalMaxPoints: roundScoreMax2(totalMaxPoints),
          scoreScale100,
          items: gradedItems
        }
      }
    };
  } catch (error: any) {
    const { status: errStatus, msgLower: errMsgLower, safeMsg } = getErrorCodeAndMsg(error);

    let upstreamStatus = 500;
    let errorCode = "INTERNAL_ERROR";
    let retryable = true;
    let userMessage = "Koneksi AI gagal saat memproses koreksi foto. Silakan coba lagi.";

    if (error?.code === "AI_BLOCKED" || errMsgLower.includes("response blocked")) {
      upstreamStatus = 200;
      errorCode = "AI_BLOCKED";
      retryable = true;
      userMessage =
        "Respons AI diblokir sementara oleh filter keamanan. Pastikan foto hanya menampilkan lembar jawaban yang jelas lalu coba ulang.";
    } else if (errMsgLower.includes("gemini_api_key is missing")) {
      upstreamStatus = 500;
      errorCode = "AI_CONFIG";
      retryable = false;
      userMessage =
        "Konfigurasi API belum tersedia (GEMINI_API_KEY belum terpasang di Environment Variables Vercel / Settings > Secrets).";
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
        "Akses API koreksi AI ditolak atau API key tidak valid. Periksa GEMINI_API_KEY pada pengaturan hosting.";
    } else if (errStatus === 404 || errMsgLower.includes("not found for api version")) {
      upstreamStatus = 404;
      errorCode = "AI_MODEL_NOT_FOUND";
      retryable = false;
      userMessage =
        "Model AI tidak tersedia pada konfigurasi API hosting ini. Pastikan versi aplikasi terbaru sudah di-deploy.";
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
        "Koneksi AI gagal sementara karena server sedang padat. Tunggu beberapa detik lalu ketuk Coba Koreksi Ulang.";
    } else if (errMsgLower.includes("timeout") || errMsgLower.includes("deadline")) {
      upstreamStatus = 504;
      errorCode = "AI_TIMEOUT";
      retryable = true;
      userMessage =
        "Waktu analisis foto habis karena server AI sedang sibuk. Silakan ketuk Coba Koreksi Ulang.";
    } else if (
      errStatus === 413 ||
      errMsgLower.includes("payload size exceeds")
    ) {
      upstreamStatus = 413;
      errorCode = "PAYLOAD_TOO_LARGE";
      retryable = false;
      userMessage =
        "Ukuran foto terlalu besar untuk diproses AI. Gunakan foto dengan resolusi standar.";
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

    logCoreDiag("error", requestId, "fatal_error", {
      errorCode,
      upstreamStatus,
      retryable,
      reason: safeMsg
    });

    // Always return HTTP 200 JSON for API-level errors so reverse proxies / Vercel / WebViews
    // NEVER replace our clean Indonesian error payload with an HTML page or `{ error: { code, message } }` object.
    return {
      httpStatus: 200,
      payload: {
        success: false,
        requestId,
        error: userMessage,
        errorCode,
        retryable,
        upstreamStatus
      }
    };
  }
}
