export type GraderAssessmentCategory = 'tugas' | 'ulanganHarian' | 'pts' | 'pas';

export type GraderDetectionStatus =
  | 'clear'
  | 'corrected'
  | 'multiple_answers'
  | 'unclear'
  | 'empty';

export type DisplayAnswerStatus =
  | 'BENAR'
  | 'SALAH'
  | 'KOSONG'
  | 'GANDA'
  | 'DIBATALKAN'
  | 'PERLU VERIFIKASI';

export interface RevisionLogEntry {
  editedAtIso: string;
  editedBy: string;
  previousScore: number;
  newScore: number;
  action: 'simpan_awal' | 'perbarui_hasil' | 'edit_riwayat';
  reason: string;
  changes: string[];
}

export interface OfflineAssessmentMetaEntry {
  historyId: string;
  slotKey?: string;
  semester?: '1' | '2';
  subject: string;
  category: GraderAssessmentCategory;
  title: string;
  assessmentDate: string;
  score: number;
  arrayIndex?: number;
  savedAtIso: string;
  updatedAtIso?: string;
}

export interface MinimalGradedItem {
  number: number;
  type: 'multiple_choice' | 'essay';
  correctAnswer: string;
  maxPoints: number;
  detectedAnswer: string;
  initialDetectedAnswer?: string;
  detectionStatus: GraderDetectionStatus;
  manualStatusOverride?: DisplayAnswerStatus | '';
  activeMarks?: string[];
  cancelledMarks?: string[];
  needsVerification: boolean;
  verifiedByTeacher: boolean;
  isCorrect: boolean;
  earnedPoints: number;
}

export function roundScoreMax2(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function formatGraderScoreId(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '-';
  const rounded = roundScoreMax2(val);
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(2).replace(/\.?0+$/, '').replace('.', ',');
}

export function slugPart(val: string): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

/**
 * Deterministic slot key to identify the SAME assessment for a student
 * so re-saving or editing updates the old record instead of creating duplicates.
 */
export function buildAssessmentSlotKey(
  subject: string,
  category: GraderAssessmentCategory,
  title: string,
  assessmentDate: string
): string {
  return [
    slugPart(subject || 'mapel'),
    category,
    slugPart(title || 'penilaian_offline'),
    slugPart(assessmentDate || 'nodate')
  ].join('__');
}

export function isItemPendingVerification(item: MinimalGradedItem): boolean {
  const ans = String(item.detectedAnswer || '').trim().toUpperCase();
  if (item.manualStatusOverride === 'PERLU VERIFIKASI') return true;
  if (item.needsVerification && !item.verifiedByTeacher) return true;
  if (ans === 'TIDAK_JELAS' && !item.verifiedByTeacher) return true;
  // GANDA requires teacher check first; once teacher explicitly confirms GANDA (wrong/0) or chooses A-E, allow finalizing!
  if (ans === 'GANDA' && !item.verifiedByTeacher) return true;
  return false;
}

export function resolveDisplayAnswerStatus(item: MinimalGradedItem): DisplayAnswerStatus {
  if (item.manualStatusOverride) return item.manualStatusOverride;
  if (isItemPendingVerification(item)) return 'PERLU VERIFIKASI';
  const ans = String(item.detectedAnswer || '').trim().toUpperCase();
  if (item.detectionStatus === 'multiple_answers' || ans === 'GANDA') return 'GANDA';
  if (item.detectionStatus === 'empty' || !ans || ans === 'KOSONG') return 'KOSONG';
  if (item.detectionStatus === 'corrected' || (item.cancelledMarks && item.cancelledMarks.length > 0)) {
    return 'DIBATALKAN';
  }
  return item.isCorrect ? 'BENAR' : 'SALAH';
}

export function computeGraderSummaryTotals<T extends MinimalGradedItem>(
  items: T[],
  manualFinalScoreOverride?: number | null
): {
  totalQuestions: number;
  correctCount: number;
  wrongCount: number;
  unansweredCount: number;
  doubleCount: number;
  cancelledCount: number;
  verificationRequiredCount: number;
  totalEarnedPoints: number;
  totalMaxPoints: number;
  computedScoreScale100: number;
  scoreScale100: number;
  usesEqualWeights: boolean;
} {
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let doubleCount = 0;
  let cancelledCount = 0;
  let totalEarnedPoints = 0;
  let totalMaxPoints = 0;
  let verificationRequiredCount = 0;

  const uniqueWeights = new Set<number>();

  items.forEach((it) => {
    const maxPts = Math.max(0, Number(it.maxPoints) || 0);
    uniqueWeights.add(Math.round(maxPts * 100) / 100);
    totalMaxPoints += maxPts;

    const ans = String(it.detectedAnswer || '').trim().toUpperCase();
    const isBlank = !ans || ans === 'KOSONG' || it.detectionStatus === 'empty';
    const isDouble = ans === 'GANDA' || it.detectionStatus === 'multiple_answers';
    const isCancelled =
      it.detectionStatus === 'corrected' ||
      (Array.isArray(it.cancelledMarks) && it.cancelledMarks.length > 0);

    if (isCancelled) cancelledCount++;
    if (isItemPendingVerification(it)) verificationRequiredCount++;

    if (isBlank) {
      unansweredCount++;
      // KOSONG is never scored as correct
    } else if (isDouble) {
      doubleCount++;
      wrongCount++;
      // GANDA is never scored as correct
    } else if (it.isCorrect) {
      correctCount++;
      totalEarnedPoints += Math.min(maxPts, Math.max(0, Number(it.earnedPoints) || 0));
    } else {
      wrongCount++;
      if (it.type === 'essay') {
        totalEarnedPoints += Math.min(maxPts, Math.max(0, Number(it.earnedPoints) || 0));
      }
    }
  });

  const allMcq = items.length > 0 && items.every((it) => it.type === 'multiple_choice');
  const usesEqualWeights = allMcq && uniqueWeights.size <= 1;

  // Rumus dasar: (Jumlah Benar ÷ Jumlah Soal) × 100 bila bobot seragam; pertahankan bobot kustom jika ada
  const rawScore =
    items.length === 0
      ? 0
      : usesEqualWeights
        ? (correctCount / items.length) * 100
        : totalMaxPoints > 0
          ? (totalEarnedPoints / totalMaxPoints) * 100
          : 0;

  const computedScoreScale100 = roundScoreMax2(Math.min(100, Math.max(0, rawScore)));
  const hasOverride =
    manualFinalScoreOverride !== null &&
    manualFinalScoreOverride !== undefined &&
    Number.isFinite(manualFinalScoreOverride);
  const scoreScale100 = hasOverride
    ? roundScoreMax2(Math.min(100, Math.max(0, Number(manualFinalScoreOverride))))
    : computedScoreScale100;

  return {
    totalQuestions: items.length,
    correctCount,
    wrongCount,
    unansweredCount,
    doubleCount,
    cancelledCount,
    verificationRequiredCount,
    totalEarnedPoints: roundScoreMax2(totalEarnedPoints),
    totalMaxPoints: roundScoreMax2(totalMaxPoints),
    computedScoreScale100,
    scoreScale100,
    usesEqualWeights
  };
}

/**
 * Updates `grades/{studentId}.gradesBySubject[subject]` WITHOUT creating duplicate entries
 * when a teacher re-saves or edits an existing offline grading result.
 */
export function upsertSubjectGradeNoDuplicate(
  currentSubj: any,
  existingMeta: OfflineAssessmentMetaEntry[],
  params: {
    historyId: string;
    slotKey: string;
    semester?: '1' | '2';
    subject: string;
    category: GraderAssessmentCategory;
    title: string;
    assessmentDate: string;
    score: number;
    nowIso: string;
  }
): {
  updatedSubj: Record<string, any>;
  updatedMeta: OfflineAssessmentMetaEntry[];
  wasUpdated: boolean;
  previousScore: number | null;
} {
  const safeSubj = {
    tugas: [] as string[],
    ulanganHarian: [] as string[],
    pts: '',
    pas: '',
    ...(currentSubj || {})
  };
  const metaList = Array.isArray(existingMeta) ? [...existingMeta] : [];
  const scoreStr = String(roundScoreMax2(params.score));

  const matchIdx = metaList.findIndex(
    (m) =>
      m &&
      (m.historyId === params.historyId ||
        (m.slotKey && m.slotKey === params.slotKey) ||
        (m.subject === params.subject &&
          m.category === params.category &&
          slugPart(m.title) === slugPart(params.title) &&
          String(m.assessmentDate || '') === String(params.assessmentDate || '')))
  );

  const prevMeta = matchIdx >= 0 ? metaList[matchIdx] : null;
  const previousScore = prevMeta && Number.isFinite(Number(prevMeta.score)) ? Number(prevMeta.score) : null;
  let wasUpdated = matchIdx >= 0;
  let storedArrayIndex: number | undefined = prevMeta?.arrayIndex;

  if (params.category === 'tugas' || params.category === 'ulanganHarian') {
    const rawArr = safeSubj[params.category];
    const list: string[] = Array.isArray(rawArr)
      ? rawArr.map((x: any) => String(x ?? '').trim()).filter((x) => x !== '')
      : rawArr !== undefined && rawArr !== null && String(rawArr).trim() !== ''
        ? [String(rawArr).trim()]
        : [];

    if (prevMeta) {
      const prevScoreStr = String(roundScoreMax2(Number(prevMeta.score)));
      if (
        typeof prevMeta.arrayIndex === 'number' &&
        prevMeta.arrayIndex >= 0 &&
        prevMeta.arrayIndex < list.length
      ) {
        list[prevMeta.arrayIndex] = scoreStr;
        storedArrayIndex = prevMeta.arrayIndex;
      } else {
        // Fallback: replace the last matching old score entry if index shifted
        const lastMatchPos = list.lastIndexOf(prevScoreStr);
        if (lastMatchPos >= 0) {
          list[lastMatchPos] = scoreStr;
          storedArrayIndex = lastMatchPos;
        } else {
          storedArrayIndex = list.length;
          list.push(scoreStr);
        }
      }
    } else {
      storedArrayIndex = list.length;
      list.push(scoreStr);
    }
    safeSubj[params.category] = list;
  } else if (params.category === 'pts') {
    if (safeSubj.pts !== '' && safeSubj.pts !== undefined && safeSubj.pts !== null) {
      wasUpdated = true;
    }
    safeSubj.pts = scoreStr;
  } else if (params.category === 'pas') {
    if (safeSubj.pas !== '' && safeSubj.pas !== undefined && safeSubj.pas !== null) {
      wasUpdated = true;
    }
    safeSubj.pas = scoreStr;
  }

  const nextEntry: OfflineAssessmentMetaEntry = {
    historyId: params.historyId,
    slotKey: params.slotKey,
    ...(params.semester ? { semester: params.semester } : {}),
    subject: params.subject,
    category: params.category,
    title: params.title,
    assessmentDate: params.assessmentDate,
    score: roundScoreMax2(params.score),
    ...(typeof storedArrayIndex === 'number' ? { arrayIndex: storedArrayIndex } : {}),
    savedAtIso: prevMeta?.savedAtIso || params.nowIso,
    updatedAtIso: params.nowIso
  };

  if (matchIdx >= 0) {
    metaList[matchIdx] = nextEntry;
  } else {
    metaList.push(nextEntry);
  }

  return {
    updatedSubj: safeSubj,
    updatedMeta: metaList.slice(-100),
    wasUpdated,
    previousScore
  };
}

/**
 * Generates concise Indonesian revision change summaries for audit history.
 */
export function buildRevisionDiff(
  prevItems: Array<{ number: number; detectedAnswer: string; isCorrect: boolean; earnedPoints: number; detectionStatus?: string }>,
  nextItems: Array<{ number: number; detectedAnswer: string; isCorrect: boolean; earnedPoints: number; detectionStatus?: string; manualStatusOverride?: string }>,
  prevScore: number,
  nextScore: number
): string[] {
  const changes: string[] = [];
  const prevByNum = new Map<number, (typeof prevItems)[number]>();
  (prevItems || []).forEach((it) => prevByNum.set(Number(it.number), it));

  nextItems.forEach((next) => {
    const prev = prevByNum.get(Number(next.number));
    if (!prev) {
      changes.push(`No. ${next.number}: ditambahkan (${next.detectedAnswer || '-'})`);
      return;
    }
    const prevAns = String(prev.detectedAnswer || '').trim();
    const nextAns = String(next.detectedAnswer || '').trim();
    if (prevAns !== nextAns) {
      changes.push(`No. ${next.number}: ${prevAns || '-'} → ${nextAns || '-'}`);
    } else if (prev.isCorrect !== next.isCorrect || Number(prev.earnedPoints) !== Number(next.earnedPoints)) {
      changes.push(
        `No. ${next.number}: status/poin ${prev.isCorrect ? 'Benar' : 'Salah'} (${prev.earnedPoints}) → ${next.isCorrect ? 'Benar' : 'Salah'} (${next.earnedPoints})`
      );
    } else if (next.manualStatusOverride) {
      changes.push(`No. ${next.number}: status diubah ke ${next.manualStatusOverride}`);
    }
  });

  if (roundScoreMax2(prevScore) !== roundScoreMax2(nextScore)) {
    changes.push(`Nilai akhir: ${formatGraderScoreId(prevScore)} → ${formatGraderScoreId(nextScore)}`);
  }

  return changes.slice(0, 25);
}

const USELESS_OBJECT_STRING_RE = /^\[object\s+[^\]]+\]$/i;

function isMeaningfulText(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return trimmed.length > 0 && !USELESS_OBJECT_STRING_RE.test(trimmed);
}

/**
 * Safely extract a readable plain-text message from ANY unknown error value:
 * Error instances, nested Vercel/Gemini JSON objects (`{ error: { code, message, details } }`),
 * ProgressEvent/DOMException objects, JSON strings, or plain strings.
 * NEVER outputs `[object Object]` and NEVER runs JSON.parse on an already-parsed object.
 */
export function extractReadableErrorMessage(
  input: unknown,
  fallback = 'Terjadi kesalahan saat memproses koreksi foto. Silakan coba lagi.',
  depth = 0
): string {
  if (depth > 5 || input === null || input === undefined) return fallback;

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed || USELESS_OBJECT_STRING_RE.test(trimmed)) return fallback;
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmed);
        const extracted = extractReadableErrorMessage(parsed, '', depth + 1);
        if (isMeaningfulText(extracted)) return extracted;
      } catch {
        // Not valid JSON; treat as regular text
      }
    }
    return trimmed;
  }

  if (typeof input === 'number' || typeof input === 'boolean') {
    return String(input);
  }

  if (Array.isArray(input)) {
    const parts = input
      .map((item) => extractReadableErrorMessage(item, '', depth + 1))
      .filter((s) => isMeaningfulText(s));
    if (parts.length > 0) return Array.from(new Set(parts)).join('; ');
    return fallback;
  }

  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;

    // DOM / WebView Event or ProgressEvent (FileReader/Image/XHR errors)
    if (typeof obj.type === 'string' && 'target' in obj && !('message' in obj) && !('error' in obj)) {
      if (obj.type === 'timeout') return 'Waktu tunggu koneksi habis. Silakan coba lagi.';
      if (obj.type === 'abort') return 'Proses dibatalkan sebelum selesai.';
      return `Koneksi atau pembacaan berkas gagal (${obj.type}).`;
    }

    // Priority extraction fields (error.message, error.error, error.details, statusText, etc.)
    const primaryKeys = [
      'message',
      'error',
      'errorMessage',
      'detail',
      'details',
      'reason',
      'description',
      'title',
      'statusText',
      'cause'
    ];

    const collected: string[] = [];
    for (const key of primaryKeys) {
      if (!(key in obj)) continue;
      const val = obj[key];
      if (val === undefined || val === null || val === input) continue;
      const text = extractReadableErrorMessage(val, '', depth + 1);
      if (isMeaningfulText(text)) {
        collected.push(text);
        // Prefer crisp single primary message unless we also have distinct concise detail
        if (key === 'message' || key === 'error') {
          const detailText =
            key === 'message' && obj.details !== undefined
              ? extractReadableErrorMessage(obj.details, '', depth + 1)
              : '';
          if (isMeaningfulText(detailText) && !text.includes(detailText) && detailText.length <= 140) {
            return `${text} (${detailText})`;
          }
          return text;
        }
      }
    }

    if (collected.length > 0) {
      return collected[0];
    }

    // Check error code + HTTP status combo
    const codeVal = isMeaningfulText(obj.errorCode)
      ? obj.errorCode.trim()
      : isMeaningfulText(obj.code)
        ? obj.code.trim()
        : typeof obj.code === 'number'
          ? String(obj.code)
          : '';
    const statusVal =
      typeof obj.status === 'number' && obj.status > 0
        ? `HTTP ${obj.status}`
        : isMeaningfulText(obj.status)
          ? obj.status.trim()
          : '';
    if (codeVal && statusVal && codeVal !== statusVal) {
      return `Kesalahan server (${codeVal}, ${statusVal}).`;
    }
    if (codeVal) return `Kesalahan server (${codeVal}).`;
    if (statusVal) return `Kesalahan server (${statusVal}).`;

    // Safe JSON fallback for unknown structured objects
    try {
      const json = JSON.stringify(obj);
      if (json && json !== '{}' && json !== '[]') {
        return json.length > 220 ? `${json.slice(0, 220)}...` : json;
      }
    } catch {
      // ignore circular structure
    }
  }

  return fallback;
}

/**
 * Translate a parsed JSON error payload (including Vercel's `{ error: { code, message } }`,
 * Gemini API errors, or our own `{ success: false, error, errorCode, requestId }`)
 * into a clear, teacher-friendly Indonesian message.
 */
export function formatHostingErrorPayload(
  data: unknown,
  httpStatus?: number,
  statusText?: string,
  rawText?: string
): { message: string; code: string; requestId: string; retryable: boolean; needsReload: boolean } {
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, any>) : null;
  const nestedErr =
    obj?.error && typeof obj.error === 'object' && !Array.isArray(obj.error)
      ? (obj.error as Record<string, any>)
      : null;

  const requestId = isMeaningfulText(obj?.requestId) ? obj.requestId.trim() : '';
  const rawCode = String(
    obj?.errorCode || nestedErr?.code || obj?.code || nestedErr?.status || ''
  )
    .trim()
    .toUpperCase();

  const rawExtracted = extractReadableErrorMessage(
    obj ? obj.error ?? obj.message ?? obj.details ?? obj : rawText,
    ''
  );
  const lowerMsg = rawExtracted.toLowerCase();
  const status = Number(httpStatus || nestedErr?.status || obj?.status || 0);
  const statusSuffix = status > 0 ? ` (HTTP ${status}${isMeaningfulText(statusText) ? ` ${statusText.trim()}` : ''})` : '';
  const idSuffix = requestId ? ` [ID: ${requestId}]` : '';

  // Map Vercel platform errors (`{ error: { code, message } }`) directly to actionable Indonesian messages
  if (
    rawCode.includes('PAYLOAD_TOO_LARGE') ||
    rawCode.includes('BODY_TOO_LARGE') ||
    status === 413 ||
    lowerMsg.includes('entity too large') ||
    lowerMsg.includes('payload too large')
  ) {
    return {
      message: `Ukuran foto terlalu besar untuk dikirim ke server hosting (maksimal 4 MB). Ambil ulang foto dengan resolusi standar lalu coba lagi.${idSuffix}`,
      code: rawCode || 'PAYLOAD_TOO_LARGE',
      requestId,
      retryable: true,
      needsReload: false
    };
  }

  if (
    rawCode.includes('FUNCTION_INVOCATION_TIMEOUT') ||
    rawCode === 'AI_TIMEOUT' ||
    rawCode === 'BODY_TIMEOUT' ||
    status === 504 ||
    lowerMsg.includes('invocation timeout') ||
    lowerMsg.includes('timed out')
  ) {
    return {
      message: `Koneksi AI gagal karena waktu proses server habis${statusSuffix}. Coba koreksi ulang dengan foto yang jelas dan koneksi stabil.${idSuffix}`,
      code: rawCode || 'AI_TIMEOUT',
      requestId,
      retryable: true,
      needsReload: false
    };
  }

  if (
    rawCode.includes('FUNCTION_INVOCATION_FAILED') ||
    (nestedErr && (rawCode === '500' || status === 500) && lowerMsg.includes('server error has occurred'))
  ) {
    return {
      message: `Server API koreksi di hosting mengalami error internal${statusSuffix}. Pastikan deploy Vercel terbaru sudah terpasang dan variabel GEMINI_API_KEY aktif, lalu coba lagi.${idSuffix}`,
      code: rawCode || 'FUNCTION_INVOCATION_FAILED',
      requestId,
      retryable: true,
      needsReload: false
    };
  }

  if (rawCode === 'AI_CONFIG' || lowerMsg.includes('gemini_api_key')) {
    return {
      message:
        rawExtracted && lowerMsg.includes('belum')
          ? `${rawExtracted}${idSuffix}`
          : `Konfigurasi API belum tersedia di server hosting (GEMINI_API_KEY belum terpasang di Environment Variables Vercel).${idSuffix}`,
      code: 'AI_CONFIG',
      requestId,
      retryable: false,
      needsReload: false
    };
  }

  if (
    rawCode === 'AI_AUTH' ||
    status === 403 ||
    lowerMsg.includes('api_key_invalid') ||
    lowerMsg.includes('permission_denied')
  ) {
    return {
      message:
        isMeaningfulText(obj?.error) && lowerMsg.includes('ditolak')
          ? `${obj.error.trim()}${idSuffix}`
          : `Konfigurasi API ditolak atau API Key tidak valid${statusSuffix}. Periksa GEMINI_API_KEY pada pengaturan hosting.${idSuffix}`,
      code: rawCode || 'AI_AUTH',
      requestId,
      retryable: false,
      needsReload: false
    };
  }

  if (rawCode === 'AI_MODEL_NOT_FOUND' || (rawCode === 'NOT_FOUND' && lowerMsg.includes('model'))) {
    return {
      message: `Model AI yang diminta tidak tersedia pada konfigurasi API hosting ini. Pastikan deploy terbaru aktif.${idSuffix}`,
      code: 'AI_MODEL_NOT_FOUND',
      requestId,
      retryable: false,
      needsReload: false
    };
  }

  if (status === 404 || rawCode === 'NOT_FOUND') {
    return {
      message: `Endpoint API koreksi foto tidak ditemukan di alamat hosting ini${statusSuffix}. Pastikan folder API ikut ter-deploy di Vercel.${idSuffix}`,
      code: rawCode || 'NOT_FOUND',
      requestId,
      retryable: false,
      needsReload: false
    };
  }

  if (rawCode === 'AI_QUOTA' || status === 429 || lowerMsg.includes('quota') || lowerMsg.includes('resource_exhausted')) {
    return {
      message: `Kuota permintaan AI sementara penuh${statusSuffix}. Tunggu beberapa detik lalu ketuk Coba Koreksi Ulang.${idSuffix}`,
      code: rawCode || 'AI_QUOTA',
      requestId,
      retryable: true,
      needsReload: false
    };
  }

  if (rawCode === 'AI_OVERLOADED' || status === 503 || status === 502) {
    return {
      message: `Koneksi AI gagal sementara karena server sedang sibuk${statusSuffix}. Tunggu beberapa detik lalu ketuk Coba Koreksi Ulang.${idSuffix}`,
      code: rawCode || 'AI_OVERLOADED',
      requestId,
      retryable: true,
      needsReload: false
    };
  }

  if (rawCode === 'PARSE_FAILED' || rawCode === 'INVALID_STRUCTURE' || rawCode === 'AI_BLOCKED') {
    return {
      message: isMeaningfulText(rawExtracted)
        ? `${rawExtracted}${idSuffix}`
        : `Respons AI tidak dapat dibaca. Silakan coba koreksi ulang atau unggah ulang foto yang lebih jelas.${idSuffix}`,
      code: rawCode,
      requestId,
      retryable: true,
      needsReload: false
    };
  }

  // Our own clean Indonesian backend error string or any other readable error message
  if (isMeaningfulText(rawExtracted)) {
    const alreadyHasId = requestId && rawExtracted.includes(requestId);
    const isGenericEnglish = /^a server error has occurred$/i.test(rawExtracted.trim());
    const base = isGenericEnglish
      ? `Terjadi kesalahan pada server hosting${statusSuffix}. Periksa log Vercel dan pastikan GEMINI_API_KEY aktif.`
      : rawExtracted;
    return {
      message: `${base}${alreadyHasId ? '' : idSuffix}`,
      code: rawCode || (status ? `HTTP_${status}` : 'API_ERROR'),
      requestId,
      retryable: obj?.retryable !== false && status !== 400 && status !== 403 && status !== 404,
      needsReload: status === 401
    };
  }

  return {
    message: `Gagal memproses koreksi foto${statusSuffix}. Silakan ketuk Coba Koreksi Ulang.${idSuffix}`,
    code: rawCode || (status ? `HTTP_${status}` : 'UNKNOWN_ERROR'),
    requestId,
    retryable: obj?.retryable !== false,
    needsReload: false
  };
}
