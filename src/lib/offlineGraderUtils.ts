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
