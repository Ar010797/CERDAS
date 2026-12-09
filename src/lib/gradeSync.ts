import { doc, getDoc, setDoc, getDocs, collection, query, where, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase';

export type GradeSemester = '1' | '2';
export type GradeCategory = 'tugas' | 'ulanganHarian' | 'pts' | 'pas';

export interface OnlineAssessmentMetaEntry {
  assignmentId: string;
  semester: GradeSemester;
  subject: string;
  category: GradeCategory;
  title: string;
  score: number;
  arrayIndex?: number;
  updatedAtIso: string;
}

/**
 * Normalisasi kode semester ('1' = Ganjil, '2' = Genap)
 */
export function normalizeGradeSemester(raw: unknown): GradeSemester {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === '2' || s.includes('genap') || s === 'ii' || s === 's2') return '2';
  return '1';
}

/**
 * Normalisasi kategori penilaian tugas/ulangan/ujian
 */
export function normalizeGradeCategory(raw: unknown): GradeCategory {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'ulanganharian' || s === 'uh' || s.includes('harian') || s.includes('kuis harian')) {
    return 'ulanganHarian';
  }
  if (s === 'pts' || s === 'uts' || s.includes('tengah semester')) return 'pts';
  if (s === 'pas' || s === 'uas' || s.includes('akhir semester')) return 'pas';
  return 'tugas';
}

/**
 * Ekstrak map `gradesBySubject` sesuai semester aktif secara non-destruktif.
 * - Semester 1: memakai `gradesBySemester['1']` jika sudah ada, atau fallback ke legacy `gradesBySubject`.
 * - Semester 2: memakai `gradesBySemester['2']` (terpisah bersih dari Semester 1).
 */
export function extractSemesterGrades(
  gradeDoc: Record<string, any> | null | undefined,
  semester: GradeSemester = '1'
): Record<string, any> {
  if (!gradeDoc || typeof gradeDoc !== 'object') return {};
  const sem: GradeSemester = semester === '2' ? '2' : '1';
  const bySem = gradeDoc.gradesBySemester;
  if (bySem && typeof bySem === 'object' && bySem[sem] && typeof bySem[sem] === 'object') {
    return bySem[sem];
  }
  if (sem === '1' && gradeDoc.gradesBySubject && typeof gradeDoc.gradesBySubject === 'object') {
    return gradeDoc.gradesBySubject;
  }
  return {};
}

/**
 * Bangun payload pembaruan Firestore agar `gradesBySemester[sem]` selalu terisi
 * dan `gradesBySubject` tetap sinkron dengan Semester 1 untuk kompatibilitas mundur.
 */
export function buildSemesterGradeWriteFields(
  existingData: Record<string, any> | null | undefined,
  semester: GradeSemester,
  updatedSemesterMap: Record<string, any>
): {
  gradesBySemester: Record<string, Record<string, any>>;
  gradesBySubject?: Record<string, any>;
} {
  const sem: GradeSemester = semester === '2' ? '2' : '1';
  const prevBySem =
    existingData?.gradesBySemester && typeof existingData.gradesBySemester === 'object'
      ? { ...existingData.gradesBySemester }
      : {};

  // Pastikan data legacy Semester 1 ikut tersimpan aman saat guru mulai mengisi Semester 2
  if (sem === '2' && !prevBySem['1'] && existingData?.gradesBySubject && typeof existingData.gradesBySubject === 'object') {
    prevBySem['1'] = existingData.gradesBySubject;
  }

  prevBySem[sem] = updatedSemesterMap;

  if (sem === '1') {
    return {
      gradesBySemester: prevBySem,
      gradesBySubject: updatedSemesterMap,
    };
  }
  return {
    gradesBySemester: prevBySem,
  };
}

/**
 * Ambil semester aktif sekolah dari `rapor_settings/utama` (fallback `pengaturan_sekolah/utama`, default '1')
 */
export async function resolveActiveSchoolSemester(): Promise<GradeSemester> {
  try {
    const raporSnap = await getDoc(doc(db, 'rapor_settings', 'utama'));
    if (raporSnap.exists()) {
      const def = raporSnap.data()?.identity?.defaultSemester;
      if (def === '1' || def === '2') return def;
    }
    const schoolSnap = await getDoc(doc(db, 'pengaturan_sekolah', 'utama'));
    if (schoolSnap.exists()) {
      const sem = schoolSnap.data()?.semester;
      if (sem) return normalizeGradeSemester(sem);
    }
  } catch (err) {
    console.warn('[resolveActiveSchoolSemester]:', err);
  }
  return '1';
}

/**
 * Menghitung nilai skala 0-100 dari skor yang didapat berdasarkan skor maksimal (maks 2 desimal)
 */
export function normalizeScore(score: number, maxScore: number = 100): number {
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  if (!maxScore || maxScore <= 0) return Math.min(100, Math.max(0, round2(score)));
  const normalized = (score / maxScore) * 100;
  return Math.min(100, Math.max(0, round2(normalized)));
}

/**
 * Format angka nilai ke string penyimpanan bersih (maks 2 desimal, titik desimal)
 */
function scoreToStorageString(score: number): string {
  const rounded = Math.round((score + Number.EPSILON) * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Upsert satu nilai tugas online ke `gradesBySubject` menggunakan slot `onlineAssessmentsMeta`
 * agar penilaian ulang memperbarui slot lama (TANPA DUPLIKAT) dan TIDAK menghapus nilai manual/koreksi foto.
 */
function upsertOnlineAssignmentIntoMap(params: {
  semesterGrades: Record<string, any>;
  existingMeta: Record<string, OnlineAssessmentMetaEntry>;
  semester: GradeSemester;
  subject: string;
  category: GradeCategory;
  score: number;
  assignmentId: string;
  assignmentTitle: string;
  nowIso: string;
}): {
  updatedSemesterGrades: Record<string, any>;
  updatedMeta: Record<string, OnlineAssessmentMetaEntry>;
} {
  const {
    semesterGrades,
    existingMeta,
    semester,
    subject,
    category,
    score,
    assignmentId,
    assignmentTitle,
    nowIso,
  } = params;

  const metaKey = `${semester}__${assignmentId}`;
  const prevEntry = existingMeta[metaKey];
  const scoreStr = scoreToStorageString(score);

  const toStringArr = (raw: any): string[] => {
    if (Array.isArray(raw)) return raw.map((v) => String(v ?? '').trim());
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') return [String(raw).trim()];
    return [];
  };

  const curSub = {
    tugas: toStringArr(semesterGrades[subject]?.tugas),
    ulanganHarian: toStringArr(semesterGrades[subject]?.ulanganHarian),
    pts: semesterGrades[subject]?.pts ?? '',
    pas: semesterGrades[subject]?.pas ?? '',
    ...(semesterGrades[subject] || {}),
  };

  // Pastikan field array selalu array bersih
  curSub.tugas = toStringArr(curSub.tugas);
  curSub.ulanganHarian = toStringArr(curSub.ulanganHarian);

  let assignedIndex: number | undefined;

  if (category === 'pts') {
    curSub.pts = scoreStr;
  } else if (category === 'pas') {
    curSub.pas = scoreStr;
  } else {
    const fieldName: 'tugas' | 'ulanganHarian' = category === 'ulanganHarian' ? 'ulanganHarian' : 'tugas';
    const arr = [...curSub[fieldName]];

    const canReuseSlot =
      prevEntry &&
      prevEntry.subject === subject &&
      prevEntry.category === category &&
      typeof prevEntry.arrayIndex === 'number' &&
      prevEntry.arrayIndex >= 0 &&
      prevEntry.arrayIndex < arr.length;

    if (canReuseSlot) {
      arr[prevEntry.arrayIndex!] = scoreStr;
      assignedIndex = prevEntry.arrayIndex!;
    } else {
      arr.push(scoreStr);
      assignedIndex = arr.length - 1;
    }
    curSub[fieldName] = arr;
  }

  const nextEntry: OnlineAssessmentMetaEntry = {
    assignmentId,
    semester,
    subject,
    category,
    title: assignmentTitle || prevEntry?.title || 'Tugas Online',
    score,
    updatedAtIso: nowIso,
    ...(assignedIndex !== undefined ? { arrayIndex: assignedIndex } : {}),
  };

  return {
    updatedSemesterGrades: {
      ...semesterGrades,
      [subject]: curSub,
    },
    updatedMeta: {
      ...existingMeta,
      [metaKey]: nextEntry,
    },
  };
}

/**
 * Menghitung rata-rata nilai tugas baik dari string[], string tunggal, atau number
 */
export function calculateAverageTugas(tugas: string[] | string | number | undefined | null): number | null {
  if (tugas === undefined || tugas === null) return null;
  const parseNum = (v: unknown) => parseFloat(String(v).replace(',', '.').trim());

  if (Array.isArray(tugas)) {
    const validScores = tugas
      .map(parseNum)
      .filter((n) => Number.isFinite(n) && n >= 0);
    if (validScores.length === 0) return null;
    const sum = validScores.reduce((acc, curr) => acc + curr, 0);
    return Math.round(((sum / validScores.length) + Number.EPSILON) * 100) / 100;
  }

  const num = parseNum(tugas);
  return Number.isFinite(num) ? Math.round((num + Number.EPSILON) * 100) / 100 : null;
}

/**
 * Format tampilan nilai tugas untuk tabel rapot dan cetak PDF (maks 2 angka desimal)
 */
export function formatTugasDisplay(tugas: string[] | string | number | undefined | null): string {
  if (tugas === undefined || tugas === null) return '-';
  const fmt = (n: number) =>
    (Math.round((n + Number.EPSILON) * 100) / 100)
      .toFixed(2)
      .replace(/\.?0+$/, '')
      .replace('.', ',');
  if (Array.isArray(tugas)) {
    const valid = tugas.filter((t) => String(t).trim() !== '');
    if (valid.length === 0) return '-';
    if (valid.length === 1) {
      const n = parseFloat(String(valid[0]).replace(',', '.').trim());
      return Number.isFinite(n) ? fmt(n) : String(valid[0]).trim();
    }
    const avg = calculateAverageTugas(tugas);
    return `${avg !== null ? fmt(avg) : valid[0]} (${valid.length} tugas)`;
  }
  const s = String(tugas).trim();
  if (!s) return '-';
  const n = parseFloat(s.replace(',', '.'));
  return Number.isFinite(n) ? fmt(n) : s;
}

/**
 * Sinkronisasi otomatis nilai tugas online / kuis siswa ke dokumen `grades/{studentId}`
 * pada semester & kategori yang sesuai (anti-duplikat berdasarkan assignmentId).
 * Dipanggil secara otomatis ketika:
 * 1. Guru memberikan/mengubah nilai pada lembar tugas siswa (Assignments.tsx)
 * 2. Siswa menyelesaikan kuis online dan mendapatkan skor otomatis (OnlineQuizTakerModal.tsx)
 */
export async function syncAssignmentGradeToRapot(params: {
  studentId: string;
  studentName?: string;
  classId?: string;
  subject: string;
  score: number;
  maxScore?: number;
  assignmentId?: string;
  assignmentTitle?: string;
  semester?: GradeSemester | string;
  category?: GradeCategory | string;
}): Promise<{ success: boolean; newScore: number; semester?: GradeSemester; error?: string }> {
  const {
    studentId,
    subject,
    score,
    maxScore = 100,
    classId,
    studentName,
    assignmentId,
    assignmentTitle,
  } = params;

  if (!studentId || !subject) {
    return { success: false, newScore: score, error: 'studentId atau subject tidak valid' };
  }

  const normalizedScore = normalizeScore(score, maxScore);
  const targetCategory: GradeCategory = params.category ? normalizeGradeCategory(params.category) : 'tugas';

  try {
    const targetSemester: GradeSemester = params.semester
      ? normalizeGradeSemester(params.semester)
      : await resolveActiveSchoolSemester();

    const gradeDocRef = doc(db, 'grades', studentId);
    const gradeSnap = await getDoc(gradeDocRef);
    const existingData: any = gradeSnap.exists() ? gradeSnap.data() || {} : {};

    const semesterGrades = { ...extractSemesterGrades(existingData, targetSemester) };
    const existingMeta: Record<string, OnlineAssessmentMetaEntry> =
      existingData.onlineAssessmentsMeta && typeof existingData.onlineAssessmentsMeta === 'object'
        ? { ...existingData.onlineAssessmentsMeta }
        : {};

    const effectiveAssignmentId =
      String(assignmentId || '').trim() ||
      `title_${String(assignmentTitle || subject)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .slice(0, 48)}`;

    const { updatedSemesterGrades, updatedMeta } = upsertOnlineAssignmentIntoMap({
      semesterGrades,
      existingMeta,
      semester: targetSemester,
      subject,
      category: targetCategory,
      score: normalizedScore,
      assignmentId: effectiveAssignmentId,
      assignmentTitle: assignmentTitle || 'Tugas Online',
      nowIso: new Date().toISOString(),
    });

    const writeFields = buildSemesterGradeWriteFields(existingData, targetSemester, updatedSemesterGrades);

    await setDoc(
      gradeDocRef,
      {
        studentId,
        studentName: studentName || existingData.studentName || '',
        classId: classId || existingData.classId || '',
        ...writeFields,
        onlineAssessmentsMeta: updatedMeta,
        academicYearId: existingData.academicYearId || 'active',
        lastUpdatedFromAssignment: serverTimestamp(),
        lastUpdatedSubject: subject,
        lastUpdatedSemester: targetSemester,
      },
      { merge: true }
    );

    return { success: true, newScore: normalizedScore, semester: targetSemester };
  } catch (err: any) {
    console.warn('[Sync Grade to Rapot Error]:', err);
    return {
      success: false,
      newScore: normalizedScore,
      error: err.message || 'Gagal menyinkronkan ke Input Nilai & Rapor',
    };
  }
}

/**
 * Sinkronisasi massal seluruh nilai tugas online terkirim untuk satu kelas ke Input Nilai & Rapor.
 * Menggunakan upsert per assignmentId sehingga TIDAK pernah menimpa/menghapus nilai manual atau koreksi foto!
 */
export async function syncAllClassAssignmentGrades(
  classId: string,
  semester?: GradeSemester | string
): Promise<{
  success: boolean;
  syncedStudentsCount: number;
  totalSubmissionsSynced: number;
  semester?: GradeSemester;
  error?: string;
}> {
  try {
    const defaultSem: GradeSemester = semester
      ? normalizeGradeSemester(semester)
      : await resolveActiveSchoolSemester();

    // 1. Ambil seluruh tugas di kelas tersebut
    const qAssignments = query(collection(db, 'tugas'), where('classId', '==', classId));
    const snapAssignments = await getDocs(qAssignments);
    const assignmentMap: Record<
      string,
      { subject: string; maxScore: number; title: string; semester: GradeSemester; category: GradeCategory }
    > = {};

    snapAssignments.forEach((d) => {
      const data = d.data();
      assignmentMap[d.id] = {
        subject: data.subject || 'Umum',
        maxScore: Number(data.maxScore) || 100,
        title: data.title || 'Tugas Online',
        semester: data.semester ? normalizeGradeSemester(data.semester) : defaultSem,
        category: data.assessmentCategory ? normalizeGradeCategory(data.assessmentCategory) : 'tugas',
      };
    });

    // 2. Ambil seluruh pengumpulan tugas di kelas yang memiliki score
    const qSubmissions = query(collection(db, 'pengumpulan_tugas'), where('classId', '==', classId));
    const snapSubmissions = await getDocs(qSubmissions);

    type PendingSub = {
      assignmentId: string;
      subject: string;
      title: string;
      score: number;
      semester: GradeSemester;
      category: GradeCategory;
    };

    const studentPending: Record<string, { name: string; items: PendingSub[] }> = {};
    let totalGradedSubmissions = 0;

    snapSubmissions.forEach((docSnap) => {
      const sub = docSnap.data();
      if (sub.score !== undefined && sub.score !== null && String(sub.score).trim() !== '' && sub.studentId) {
        const asgInfo = assignmentMap[sub.assignmentId];
        const targetSem = semester ? defaultSem : asgInfo?.semester || defaultSem;
        // Jika guru menyinkronkan semester tertentu, sertakan tugas semester tsb (atau tugas lama tanpa field semester)
        if (semester && asgInfo && snapAssignments.size > 0 && asgInfo.semester !== defaultSem) {
          return;
        }
        const subject = asgInfo?.subject || sub.subject || 'Umum';
        const maxScore = asgInfo?.maxScore || 100;
        const normScore = normalizeScore(Number(sub.score), maxScore);
        if (!Number.isFinite(normScore)) return;

        if (!studentPending[sub.studentId]) {
          studentPending[sub.studentId] = { name: sub.studentName || '', items: [] };
        }
        studentPending[sub.studentId].items.push({
          assignmentId: String(sub.assignmentId || docSnap.id),
          subject,
          title: asgInfo?.title || sub.assignmentTitle || 'Tugas Online',
          score: normScore,
          semester: targetSem,
          category: asgInfo?.category || 'tugas',
        });
        totalGradedSubmissions++;
      }
    });

    // 3. Upsert aman ke masing-masing dokumen `grades/{studentId}` (anti-duplikat & preserve nilai manual/foto)
    let syncedStudentsCount = 0;
    const nowIso = new Date().toISOString();

    for (const [studentId, info] of Object.entries(studentPending)) {
      const gradeDocRef = doc(db, 'grades', studentId);
      const gradeSnap = await getDoc(gradeDocRef);
      const existingData: any = gradeSnap.exists() ? gradeSnap.data() || {} : {};

      const workingBySem: Record<GradeSemester, Record<string, any>> = {
        '1': { ...extractSemesterGrades(existingData, '1') },
        '2': { ...extractSemesterGrades(existingData, '2') },
      };
      let workingMeta: Record<string, OnlineAssessmentMetaEntry> =
        existingData.onlineAssessmentsMeta && typeof existingData.onlineAssessmentsMeta === 'object'
          ? { ...existingData.onlineAssessmentsMeta }
          : {};

      const touchedSems = new Set<GradeSemester>();
      for (const item of info.items) {
        const res = upsertOnlineAssignmentIntoMap({
          semesterGrades: workingBySem[item.semester],
          existingMeta: workingMeta,
          semester: item.semester,
          subject: item.subject,
          category: item.category,
          score: item.score,
          assignmentId: item.assignmentId,
          assignmentTitle: item.title,
          nowIso,
        });
        workingBySem[item.semester] = res.updatedSemesterGrades;
        workingMeta = res.updatedMeta;
        touchedSems.add(item.semester);
      }

      const payload: Record<string, any> = {
        studentId,
        studentName: info.name || existingData.studentName || '',
        classId,
        gradesBySemester: {
          ...(existingData.gradesBySemester || {}),
          '1': workingBySem['1'],
          '2': workingBySem['2'],
        },
        onlineAssessmentsMeta: workingMeta,
        academicYearId: existingData.academicYearId || 'active',
        lastSyncedAllAssignmentsAt: serverTimestamp(),
      };
      if (touchedSems.has('1')) {
        payload.gradesBySubject = workingBySem['1'];
      }

      await setDoc(gradeDocRef, payload, { merge: true });
      syncedStudentsCount++;
    }

    return {
      success: true,
      syncedStudentsCount,
      totalSubmissionsSynced: totalGradedSubmissions,
      semester: defaultSem,
    };
  } catch (err: any) {
    console.error('syncAllClassAssignmentGrades error:', err);
    return {
      success: false,
      syncedStudentsCount: 0,
      totalSubmissionsSynced: 0,
      error: err.message || 'Gagal sinkronisasi nilai tugas',
    };
  }
}
