import React, { useState, useEffect, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { collection, doc, setDoc, query, where, onSnapshot, writeBatch } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import {
  FileDown,
  Save,
  Edit2,
  X,
  Plus,
  Minus,
  Trash2,
  Filter,
  Settings,
  RefreshCw,
  Sparkles,
  Camera,
  BookOpen,
  FileText,
  Table2,
  Users,
  CheckCircle2,
  AlertCircle,
  ClipboardList,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { useAuth } from '../../contexts/AuthContext';
import { logActivity } from '../../lib/activity';
import {
  GradeSemester,
  OnlineAssessmentMetaEntry,
  extractSemesterGrades,
  buildSemesterGradeWriteFields,
  resolveActiveSchoolSemester,
  syncAllClassAssignmentGrades,
} from '../../lib/gradeSync';
import {
  areSubjectNamesEquivalent,
  computeStudentSubjectFinalScore,
  syncSubjectAddedToAll,
  syncSubjectRemovedFromClass,
} from '../../lib/raporService';
import { OfflineAssessmentMetaEntry } from '../../lib/offlineGraderUtils';
import { formatScoreId } from '../../lib/raporTypes';
import RaporPreviewModal, { RaporStudentInfo } from '../../components/RaporPreviewModal';
import {
  ALL_AVAILABLE_CLASSES,
  getClassVariants,
  getPrincipalForClass,
  sortStudentsAlphabetically,
} from '../../lib/schoolClasses';

interface Student {
  id: string;
  nisn: string;
  absen_number: string;
  name: string;
  classId: string;
}

interface GradeSubject {
  tugas: string[];
  ulanganHarian: string[];
  pts: string;
  pas: string;
}

const CLASSES_LIST = ALL_AVAILABLE_CLASSES;
const SEMESTER_STORAGE_KEY = 'cerdas_input_nilai_semester';

function normalizeSubjectEntry(raw: any): GradeSubject {
  const toArr = (v: any): string[] => {
    if (Array.isArray(v)) return v.map((item) => String(item ?? '').trim());
    if (v !== undefined && v !== null && String(v).trim() !== '') return [String(v).trim()];
    return [];
  };
  return {
    tugas: toArr(raw?.tugas),
    ulanganHarian: toArr(raw?.ulanganHarian),
    pts: raw?.pts !== undefined && raw?.pts !== null ? String(raw.pts) : (raw?.uts !== undefined && raw?.uts !== null ? String(raw.uts) : ''),
    pas: raw?.pas !== undefined && raw?.pas !== null ? String(raw.pas) : (raw?.uas !== undefined && raw?.uas !== null ? String(raw.uas) : ''),
  };
}

function cleanScoreArray(arr: string[]): string[] {
  const trimmed = arr.map((s) => String(s ?? '').replace(',', '.').trim());
  // Pertahankan posisi indeks non-kosong agar slot tugas/UH tidak bergeser, pangkas kosong di ekor
  let lastFilled = trimmed.length - 1;
  while (lastFilled >= 0 && trimmed[lastFilled] === '') {
    lastFilled--;
  }
  return lastFilled >= 0 ? trimmed.slice(0, lastFilled + 1) : [];
}

function sanitizeScoreInput(val: string): string {
  const normalized = val.replace(',', '.');
  if (normalized === '') return '';
  if (!/^\d{0,3}(\.\d{0,2})?$/.test(normalized)) return normalized;
  const num = parseFloat(normalized);
  if (Number.isFinite(num) && num > 100) return '100';
  return normalized;
}

type AssessmentSourceTag = 'Online' | 'Foto' | 'Manual';

interface SavedSlotMetaInfo {
  title: string;
  source: AssessmentSourceTag;
  date: string;
  filledCount: number;
  avgScore: number | null;
}

interface PendingColumnDelete {
  field: 'tugas' | 'ulanganHarian' | 'pts' | 'pas';
  colIdx?: number;
  label: string;
  title?: string;
  filledCount: number;
}

function resolveSubjectKeyInMap<T>(
  map: Record<string, T> | undefined,
  targetSubj: string
): string | null {
  if (!map || !targetSubj) return null;
  if (Object.prototype.hasOwnProperty.call(map, targetSubj)) return targetSubj;
  const exactLower = targetSubj.trim().toLowerCase();
  for (const key of Object.keys(map)) {
    if (key.trim().toLowerCase() === exactLower) return key;
  }
  for (const key of Object.keys(map)) {
    if (areSubjectNamesEquivalent(key, targetSubj)) return key;
  }
  return null;
}

function inferOfflineMetaSemester(entry: OfflineAssessmentMetaEntry): GradeSemester {
  if (entry.semester === '2') return '2';
  if (entry.semester === '1') return '1';
  if (typeof entry.slotKey === 'string' && entry.slotKey.toLowerCase().startsWith('s2__')) {
    return '2';
  }
  return '1';
}

function formatShortDateId(raw?: string): string {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1].slice(2)}`;
  const d = new Date(str);
  if (!Number.isNaN(d.getTime())) {
    return d.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }
  return '';
}

function getSourceBadgeClasses(source: AssessmentSourceTag): string {
  if (source === 'Online') {
    return 'bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800';
  }
  if (source === 'Foto') {
    return 'bg-violet-100 dark:bg-violet-950/70 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800';
  }
  return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700';
}

export default function GradesGuru() {
  const { userData } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = userData?.role === 'Admin';
  const rolePrefix = isAdmin ? 'admin' : 'guru';

  const paramClass = searchParams.get('class');
  const paramSemester = searchParams.get('semester');

  const [selectedClass, setSelectedClass] = useState(() => {
    if (paramClass && isAdmin && CLASSES_LIST.includes(paramClass)) return paramClass;
    if (!isAdmin && userData?.assigned_class) return userData.assigned_class;
    return paramClass || (isAdmin ? 'Kelas 1 A' : (userData?.assigned_class || 'Kelas 1 A'));
  });

  const [activeSemester, setActiveSemester] = useState<GradeSemester>(() => {
    if (paramSemester === '1' || paramSemester === '2') return paramSemester;
    try {
      const saved = sessionStorage.getItem(SEMESTER_STORAGE_KEY);
      if (saved === '1' || saved === '2') return saved;
    } catch {
      // ignore storage errors
    }
    return '1';
  });

  const [viewMode, setViewMode] = useState<'per_mapel' | 'per_siswa'>('per_mapel');
  const [selectedSubject, setSelectedSubject] = useState<string>('');

  const [students, setStudents] = useState<Student[]>([]);
  const [rawGradeDocs, setRawGradeDocs] = useState<Record<string, Record<string, any>>>({});
  const [subjects, setSubjects] = useState<string[]>([]);
  const [kkmMap, setKkmMap] = useState<Record<string, number>>({});
  const [classKkmGlobal, setClassKkmGlobal] = useState<number | null>(null);
  const [schoolSettings, setSchoolSettings] = useState<any>({
    namaSekolah: 'CERDAS',
    namaKepalaSekolah: '',
    nipKepalaSekolah: '',
    kkmGlobal: '75',
  });
  const [previewStudent, setPreviewStudent] = useState<RaporStudentInfo | null>(null);
  const [loading, setLoading] = useState(true);

  // Per-mapel spreadsheet draft state
  const [gridDraft, setGridDraft] = useState<Record<string, GradeSubject>>({});
  const [dirtyStudentIds, setDirtyStudentIds] = useState<Set<string>>(new Set());
  const [extraTugasCols, setExtraTugasCols] = useState<number>(0);
  const [extraUhCols, setExtraUhCols] = useState<number>(0);
  const [savingGrid, setSavingGrid] = useState(false);
  const [confirmDeleteCol, setConfirmDeleteCol] = useState<PendingColumnDelete | null>(null);
  const [deletingCol, setDeletingCol] = useState(false);
  const [showSavedBar, setShowSavedBar] = useState(true);

  // Modal Edit All Subjects for 1 Student
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [tempGrades, setTempGrades] = useState<Record<string, GradeSubject>>({});
  const [saving, setSaving] = useState(false);

  // Modal KKM
  const [isKkmModalOpen, setIsKkmModalOpen] = useState(false);
  const [savingKkm, setSavingKkm] = useState(false);

  // Modal Kelola Mapel (2-way synced with Rapor & Settings)
  const [isSubjectsModalOpen, setIsSubjectsModalOpen] = useState(false);
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newSubjectKkm, setNewSubjectKkm] = useState('75');
  const [newSubjectGroup, setNewSubjectGroup] = useState<'auto' | 'kd' | 'ck'>('auto');
  const [savingSubject, setSavingSubject] = useState(false);
  const [confirmDeleteSubj, setConfirmDeleteSubj] = useState<string | null>(null);

  // Sync & Notice Banner
  const [syncingAssignments, setSyncingAssignments] = useState(false);
  const [notice, setNotice] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);

  const showNotice = (text: string, type: 'success' | 'error' | 'info' = 'success', durationMs = 5000) => {
    setNotice({ text, type });
    if (durationMs > 0) {
      setTimeout(() => {
        setNotice((prev) => (prev?.text === text ? null : prev));
      }, durationMs);
    }
  };

  // Auto-resolve school active semester on initial mount if URL param & sessionStorage absent
  useEffect(() => {
    if (paramSemester === '1' || paramSemester === '2') {
      setActiveSemester(paramSemester);
      return;
    }
    try {
      const saved = sessionStorage.getItem(SEMESTER_STORAGE_KEY);
      if (saved === '1' || saved === '2') return;
    } catch {
      // ignore
    }
    resolveActiveSchoolSemester().then((sem) => {
      setActiveSemester(sem);
    });
  }, [paramSemester]);

  // Sync class if URL param changes for admin
  useEffect(() => {
    if (paramClass && isAdmin) {
      setSelectedClass(paramClass);
    }
  }, [paramClass, isAdmin]);

  const handleSemesterChange = (nextSem: GradeSemester) => {
    if (dirtyStudentIds.size > 0) {
      showNotice(
        'Ada perubahan yang belum disimpan di tab saat ini. Klik "Simpan Semua Nilai Mapel" dulu atau abaikan dengan menekan semester lagi.',
        'info',
        3500
      );
    }
    setActiveSemester(nextSem);
    setDirtyStudentIds(new Set());
    setExtraTugasCols(0);
    setExtraUhCols(0);
    setConfirmDeleteCol(null);
    try {
      sessionStorage.setItem(SEMESTER_STORAGE_KEY, nextSem);
    } catch {
      // ignore
    }
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('semester', nextSem);
    setSearchParams(nextParams, { replace: true });
  };

  const getSubjectKKM = (subj: string): number => {
    if (kkmMap && kkmMap[subj] !== undefined && Number(kkmMap[subj]) > 0) {
      return Number(kkmMap[subj]);
    }
    if (classKkmGlobal !== null && classKkmGlobal > 0) {
      return classKkmGlobal;
    }
    if (schoolSettings?.kkmMap?.[subj] !== undefined && Number(schoolSettings.kkmMap[subj]) > 0) {
      return Number(schoolSettings.kkmMap[subj]);
    }
    return Number(schoolSettings?.kkmGlobal) || 75;
  };

  // Firestore realtime subscriptions
  useEffect(() => {
    setLoading(true);

    const variants = getClassVariants(selectedClass);
    const qStudents =
      variants.length === 1
        ? query(collection(db, 'students'), where('classId', '==', variants[0]))
        : query(
            collection(db, 'students'),
            where('classId', 'in', variants.length > 0 ? variants.slice(0, 10) : [selectedClass])
          );
    const unsubStudents = onSnapshot(qStudents, (snap) => {
      const studentsData = sortStudentsAlphabetically(
        snap.docs.map((d) => ({ id: d.id, ...d.data() } as Student))
      );
      setStudents(studentsData);
    });

    const unsubGrades = onSnapshot(collection(db, 'grades'), (snap) => {
      const docsMap: Record<string, Record<string, any>> = {};
      snap.forEach((d) => {
        const data = d.data() || {};
        const sid = String(data.studentId || d.id || '').trim();
        if (sid) docsMap[sid] = data;
      });
      setRawGradeDocs(docsMap);
      setLoading(false);
    });

    const unsubSubjects = onSnapshot(doc(db, 'mata_pelajaran', selectedClass), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data() || {};
        const list = Array.isArray(data.subjects)
          ? data.subjects.map((s: any) => String(s || '').trim()).filter(Boolean)
          : [];
        setSubjects(list);
        setKkmMap({
          ...(data.kkm && typeof data.kkm === 'object' ? data.kkm : {}),
          ...(data.kkmMap && typeof data.kkmMap === 'object' ? data.kkmMap : {}),
        });
        if (data.kkmGlobal !== undefined && data.kkmGlobal !== null && Number(data.kkmGlobal) > 0) {
          setClassKkmGlobal(Number(data.kkmGlobal));
        } else {
          setClassKkmGlobal(null);
        }
      } else {
        setSubjects([]);
        setKkmMap({});
        setClassKkmGlobal(null);
      }
    });

    const unsubSchool = onSnapshot(doc(db, 'pengaturan_sekolah', 'utama'), (docSnap) => {
      if (docSnap.exists()) {
        setSchoolSettings(docSnap.data() as any);
      }
    });

    return () => {
      unsubStudents();
      unsubGrades();
      unsubSubjects();
      unsubSchool();
    };
  }, [selectedClass]);

  // Keep selectedSubject valid when class/subjects change
  useEffect(() => {
    if (subjects.length === 0) {
      setSelectedSubject('');
    } else if (!selectedSubject || !subjects.includes(selectedSubject)) {
      setSelectedSubject(subjects[0]);
      setDirtyStudentIds(new Set());
      setExtraTugasCols(0);
      setExtraUhCols(0);
      setConfirmDeleteCol(null);
    }
  }, [subjects, selectedSubject]);

  // Extract semester-scoped normalized grades per student
  const grades = useMemo<Record<string, Record<string, GradeSubject>>>(() => {
    const out: Record<string, Record<string, GradeSubject>> = {};
    for (const [sid, rawDoc] of Object.entries(rawGradeDocs)) {
      const semMap = extractSemesterGrades(rawDoc, activeSemester);
      const normMap: Record<string, GradeSubject> = {};
      for (const [subj, g] of Object.entries(semMap)) {
        normMap[subj] = normalizeSubjectEntry(g);
      }
      out[sid] = normMap;
    }
    return out;
  }, [rawGradeDocs, activeSemester]);

  const getResolvedStudentSubject = (
    studentId: string,
    targetSubj: string
  ): GradeSubject | undefined => {
    const map = grades[studentId];
    const key = resolveSubjectKeyInMap(map, targetSubj);
    return key ? map[key] : undefined;
  };

  // Sync per-mapel spreadsheet draft when DB/semester/subject changes (preserve dirty rows!)
  useEffect(() => {
    if (!selectedSubject) {
      setGridDraft({});
      return;
    }
    setGridDraft((prev) => {
      const next: Record<string, GradeSubject> = {};
      for (const st of students) {
        if (dirtyStudentIds.has(st.id) && prev[st.id]) {
          next[st.id] = prev[st.id];
        } else {
          const map = grades[st.id];
          const resolvedKey = resolveSubjectKeyInMap(map, selectedSubject);
          const g = resolvedKey ? map[resolvedKey] : undefined;
          next[st.id] = g
            ? {
                tugas: [...g.tugas],
                ulanganHarian: [...g.ulanganHarian],
                pts: g.pts,
                pas: g.pas,
              }
            : { tugas: [], ulanganHarian: [], pts: '', pas: '' };
        }
      }
      return next;
    });
  }, [students, grades, selectedSubject, activeSemester, dirtyStudentIds]);

  // Dynamic column counts for per-mapel spreadsheet
  const tugasColCount = useMemo(() => {
    let max = 1;
    for (const st of students) {
      const len = gridDraft[st.id]?.tugas?.length || 0;
      if (len > max) max = len;
    }
    return Math.min(12, Math.max(max, 1 + extraTugasCols));
  }, [students, gridDraft, extraTugasCols]);

  const uhColCount = useMemo(() => {
    let max = 1;
    for (const st of students) {
      const len = gridDraft[st.id]?.ulanganHarian?.length || 0;
      if (len > max) max = len;
    }
    return Math.min(10, Math.max(max, 1 + extraUhCols));
  }, [students, gridDraft, extraUhCols]);

  // Metadata kolom tersimpan (judul tugas, sumber Online/Foto/Manual, tanggal, jumlah terisi, rata-rata)
  const subjectColumnMeta = useMemo(() => {
    const tugasMeta: Record<number, { title: string; source: AssessmentSourceTag; date: string }> = {};
    const uhMeta: Record<number, { title: string; source: AssessmentSourceTag; date: string }> = {};
    let ptsMeta: { title: string; source: AssessmentSourceTag; date: string } | null = null;
    let pasMeta: { title: string; source: AssessmentSourceTag; date: string } | null = null;

    if (selectedSubject) {
      for (const st of students) {
        const rawDoc = rawGradeDocs[st.id];
        if (!rawDoc) continue;

        // 1. Metadata Tugas / Kuis Online (object map)
        const onlineMap = rawDoc.onlineAssessmentsMeta;
        if (onlineMap && typeof onlineMap === 'object' && !Array.isArray(onlineMap)) {
          for (const entry of Object.values(onlineMap) as OnlineAssessmentMetaEntry[]) {
            if (!entry || typeof entry !== 'object') continue;
            if ((entry.semester || '1') !== activeSemester) continue;
            if (!areSubjectNamesEquivalent(entry.subject || '', selectedSubject)) continue;
            const info = {
              title: String(entry.title || '').trim(),
              source: 'Online' as AssessmentSourceTag,
              date: formatShortDateId(entry.updatedAtIso),
            };
            if (entry.category === 'tugas' && typeof entry.arrayIndex === 'number' && entry.arrayIndex >= 0) {
              if (!tugasMeta[entry.arrayIndex] || (!tugasMeta[entry.arrayIndex].title && info.title)) {
                tugasMeta[entry.arrayIndex] = info;
              }
            } else if (
              entry.category === 'ulanganHarian' &&
              typeof entry.arrayIndex === 'number' &&
              entry.arrayIndex >= 0
            ) {
              if (!uhMeta[entry.arrayIndex] || (!uhMeta[entry.arrayIndex].title && info.title)) {
                uhMeta[entry.arrayIndex] = info;
              }
            } else if (entry.category === 'pts' && (!ptsMeta || (!ptsMeta.title && info.title))) {
              ptsMeta = info;
            } else if (entry.category === 'pas' && (!pasMeta || (!pasMeta.title && info.title))) {
              pasMeta = info;
            }
          }
        }

        // 2. Metadata Koreksi Foto Offline (array)
        const offlineArr = rawDoc.offlineAssessmentsMeta;
        if (Array.isArray(offlineArr)) {
          for (const entry of offlineArr as OfflineAssessmentMetaEntry[]) {
            if (!entry || typeof entry !== 'object') continue;
            if (inferOfflineMetaSemester(entry) !== activeSemester) continue;
            if (!areSubjectNamesEquivalent(entry.subject || '', selectedSubject)) continue;
            const info = {
              title: String(entry.title || '').trim(),
              source: 'Foto' as AssessmentSourceTag,
              date: formatShortDateId(entry.assessmentDate || entry.updatedAtIso || entry.savedAtIso),
            };
            if (entry.category === 'tugas' && typeof entry.arrayIndex === 'number' && entry.arrayIndex >= 0) {
              if (!tugasMeta[entry.arrayIndex] || (!tugasMeta[entry.arrayIndex].title && info.title)) {
                tugasMeta[entry.arrayIndex] = info;
              }
            } else if (
              entry.category === 'ulanganHarian' &&
              typeof entry.arrayIndex === 'number' &&
              entry.arrayIndex >= 0
            ) {
              if (!uhMeta[entry.arrayIndex] || (!uhMeta[entry.arrayIndex].title && info.title)) {
                uhMeta[entry.arrayIndex] = info;
              }
            } else if (entry.category === 'pts' && (!ptsMeta || (!ptsMeta.title && info.title))) {
              ptsMeta = info;
            } else if (entry.category === 'pas' && (!pasMeta || (!pasMeta.title && info.title))) {
              pasMeta = info;
            }
          }
        }
      }
    }

    const computeStats = (vals: string[]): { filledCount: number; avgScore: number | null } => {
      let sum = 0;
      let count = 0;
      for (const v of vals) {
        const clean = String(v ?? '').replace(',', '.').trim();
        if (!clean) continue;
        const n = parseFloat(clean);
        if (Number.isFinite(n)) {
          sum += n;
          count++;
        }
      }
      return {
        filledCount: count,
        avgScore: count > 0 ? Math.round(((sum / count) + Number.EPSILON) * 100) / 100 : null,
      };
    };

    const tugas: SavedSlotMetaInfo[] = Array.from({ length: tugasColCount }).map((_, i) => {
      const stats = computeStats(students.map((st) => gridDraft[st.id]?.tugas?.[i] ?? ''));
      const m = tugasMeta[i];
      return {
        title: m?.title || '',
        source: m?.source || 'Manual',
        date: m?.date || '',
        ...stats,
      };
    });

    const ulanganHarian: SavedSlotMetaInfo[] = Array.from({ length: uhColCount }).map((_, i) => {
      const stats = computeStats(students.map((st) => gridDraft[st.id]?.ulanganHarian?.[i] ?? ''));
      const m = uhMeta[i];
      return {
        title: m?.title || '',
        source: m?.source || 'Manual',
        date: m?.date || '',
        ...stats,
      };
    });

    const ptsStats = computeStats(students.map((st) => gridDraft[st.id]?.pts ?? ''));
    const pasStats = computeStats(students.map((st) => gridDraft[st.id]?.pas ?? ''));

    const pts: SavedSlotMetaInfo = {
      title: ptsMeta?.title || '',
      source: ptsMeta?.source || 'Manual',
      date: ptsMeta?.date || '',
      ...ptsStats,
    };

    const pas: SavedSlotMetaInfo = {
      title: pasMeta?.title || '',
      source: pasMeta?.source || 'Manual',
      date: pasMeta?.date || '',
      ...pasStats,
    };

    return { tugas, ulanganHarian, pts, pas };
  }, [selectedSubject, students, rawGradeDocs, activeSemester, gridDraft, tugasColCount, uhColCount]);

  // Daftar ringkas semua penilaian yang sudah memiliki nilai / metadata tersimpan pada mapel aktif
  const savedAssessmentChips = useMemo(() => {
    const chips: Array<{
      key: string;
      field: 'tugas' | 'ulanganHarian' | 'pts' | 'pas';
      colIdx?: number;
      label: string;
      accent: 'indigo' | 'emerald' | 'amber' | 'purple';
      meta: SavedSlotMetaInfo;
    }> = [];

    subjectColumnMeta.tugas.forEach((m, i) => {
      if (m.filledCount > 0 || m.title) {
        chips.push({
          key: `tugas-${i}`,
          field: 'tugas',
          colIdx: i,
          label: `Tugas ${i + 1}`,
          accent: 'indigo',
          meta: m,
        });
      }
    });
    subjectColumnMeta.ulanganHarian.forEach((m, i) => {
      if (m.filledCount > 0 || m.title) {
        chips.push({
          key: `uh-${i}`,
          field: 'ulanganHarian',
          colIdx: i,
          label: `UH ${i + 1}`,
          accent: 'emerald',
          meta: m,
        });
      }
    });
    if (subjectColumnMeta.pts.filledCount > 0 || subjectColumnMeta.pts.title) {
      chips.push({
        key: 'pts',
        field: 'pts',
        label: 'UTS',
        accent: 'amber',
        meta: subjectColumnMeta.pts,
      });
    }
    if (subjectColumnMeta.pas.filledCount > 0 || subjectColumnMeta.pas.title) {
      chips.push({
        key: 'pas',
        field: 'pas',
        label: 'UAS',
        accent: 'purple',
        meta: subjectColumnMeta.pas,
      });
    }
    return chips;
  }, [subjectColumnMeta]);

  // Helper metadata slot khusus 1 siswa (untuk modal Rekap per Siswa)
  const getStudentSlotMeta = (
    studentId: string,
    subj: string,
    field: 'tugas' | 'ulanganHarian' | 'pts' | 'pas',
    colIdx?: number
  ): { title: string; source: AssessmentSourceTag; date: string } | null => {
    const rawDoc = rawGradeDocs[studentId];
    if (!rawDoc) return null;

    const onlineMap = rawDoc.onlineAssessmentsMeta;
    if (onlineMap && typeof onlineMap === 'object' && !Array.isArray(onlineMap)) {
      for (const entry of Object.values(onlineMap) as OnlineAssessmentMetaEntry[]) {
        if (!entry || (entry.semester || '1') !== activeSemester) continue;
        if (!areSubjectNamesEquivalent(entry.subject || '', subj)) continue;
        if (entry.category !== field) continue;
        if ((field === 'tugas' || field === 'ulanganHarian') && entry.arrayIndex !== colIdx) continue;
        return {
          title: String(entry.title || '').trim(),
          source: 'Online',
          date: formatShortDateId(entry.updatedAtIso),
        };
      }
    }

    const offlineArr = rawDoc.offlineAssessmentsMeta;
    if (Array.isArray(offlineArr)) {
      for (const entry of offlineArr as OfflineAssessmentMetaEntry[]) {
        if (!entry || inferOfflineMetaSemester(entry) !== activeSemester) continue;
        if (!areSubjectNamesEquivalent(entry.subject || '', subj)) continue;
        if (entry.category !== field) continue;
        if ((field === 'tugas' || field === 'ulanganHarian') && entry.arrayIndex !== colIdx) continue;
        return {
          title: String(entry.title || '').trim(),
          source: 'Foto',
          date: formatShortDateId(entry.assessmentDate || entry.updatedAtIso || entry.savedAtIso),
        };
      }
    }

    return null;
  };

  // Helper: Unified Rapor average (flat average of ALL entered scores, max 2 decimals)
  const getSubjectAverage = (g?: GradeSubject | null): number | null => {
    if (!g) return null;
    return computeStudentSubjectFinalScore(g);
  };

  // Spreadsheet cell handlers
  const updateGridArrayCell = (
    studentId: string,
    field: 'tugas' | 'ulanganHarian',
    colIdx: number,
    rawVal: string
  ) => {
    const val = sanitizeScoreInput(rawVal);
    setGridDraft((prev) => {
      const cur = prev[studentId] || { tugas: [], ulanganHarian: [], pts: '', pas: '' };
      const arr = [...cur[field]];
      while (arr.length <= colIdx) arr.push('');
      arr[colIdx] = val;
      return {
        ...prev,
        [studentId]: { ...cur, [field]: arr },
      };
    });
    setDirtyStudentIds((prev) => {
      const n = new Set(prev);
      n.add(studentId);
      return n;
    });
  };

  const updateGridExamCell = (studentId: string, field: 'pts' | 'pas', rawVal: string) => {
    const val = sanitizeScoreInput(rawVal);
    setGridDraft((prev) => {
      const cur = prev[studentId] || { tugas: [], ulanganHarian: [], pts: '', pas: '' };
      return {
        ...prev,
        [studentId]: { ...cur, [field]: val },
      };
    });
    setDirtyStudentIds((prev) => {
      const n = new Set(prev);
      n.add(studentId);
      return n;
    });
  };

  const handleSaveGridSubject = async () => {
    if (!selectedSubject || dirtyStudentIds.size === 0) return;
    setSavingGrid(true);
    try {
      const targetIds = Array.from(dirtyStudentIds);
      const batch = writeBatch(db);
      let count = 0;

      for (const sid of targetIds) {
        const st = students.find((s) => s.id === sid);
        const draft = gridDraft[sid];
        if (!draft) continue;

        const existingDoc = rawGradeDocs[sid] || {};
        const prevSemMap = { ...extractSemesterGrades(existingDoc, activeSemester) };
        const aliasKey = resolveSubjectKeyInMap(prevSemMap, selectedSubject);
        if (aliasKey && aliasKey !== selectedSubject) {
          delete prevSemMap[aliasKey];
        }
        const cleanedEntry: GradeSubject = {
          tugas: cleanScoreArray(draft.tugas),
          ulanganHarian: cleanScoreArray(draft.ulanganHarian),
          pts: String(draft.pts ?? '').replace(',', '.').trim(),
          pas: String(draft.pas ?? '').replace(',', '.').trim(),
        };
        prevSemMap[selectedSubject] = cleanedEntry;

        const writeFields = buildSemesterGradeWriteFields(existingDoc, activeSemester, prevSemMap);
        batch.set(
          doc(db, 'grades', sid),
          {
            studentId: sid,
            studentName: st?.name || existingDoc.studentName || '',
            classId: st?.classId || selectedClass,
            ...writeFields,
            academicYearId: existingDoc.academicYearId || 'active',
            lastUpdatedAt: new Date().toISOString(),
            lastUpdatedSemester: activeSemester,
            lastUpdatedSubject: selectedSubject,
          },
          { merge: true }
        );
        count++;
      }

      await batch.commit();

      if (userData) {
        logActivity(
          userData.name,
          selectedClass,
          `Menyimpan nilai ${selectedSubject} Semester ${activeSemester} (${count} siswa)`
        ).catch(() => {});
      }

      setDirtyStudentIds(new Set());
      showNotice(
        `Berhasil menyimpan nilai "${selectedSubject}" Semester ${activeSemester} untuk ${count} siswa. Nilai rata-rata otomatis masuk ke Rapor!`,
        'success'
      );
    } catch (err: any) {
      console.error(err);
      showNotice(`Gagal menyimpan nilai: ${err?.message || 'Coba lagi.'}`, 'error');
    } finally {
      setSavingGrid(false);
    }
  };

  // Minta hapus / kurangi kolom Tugas, UH, atau kosongkan UTS/UAS
  const requestDeleteOrReduceColumn = (
    field: 'tugas' | 'ulanganHarian' | 'pts' | 'pas',
    colIdx?: number
  ) => {
    if (!selectedSubject) return;

    if (field === 'tugas' || field === 'ulanganHarian') {
      const totalCols = field === 'tugas' ? tugasColCount : uhColCount;
      const targetIdx = typeof colIdx === 'number' ? colIdx : totalCols - 1;
      if (targetIdx < 0) return;

      const meta =
        field === 'tugas'
          ? subjectColumnMeta.tugas[targetIdx]
          : subjectColumnMeta.ulanganHarian[targetIdx];
      const filledCount = meta?.filledCount || 0;
      const hasMeta = Boolean(meta?.title);
      const label = field === 'tugas' ? `Tugas ${targetIdx + 1}` : `UH ${targetIdx + 1}`;

      // Jika kolom paling kanan & benar-benar kosong (tanpa nilai & tanpa metadata), langsung kurangi tanpa konfirmasi
      if (targetIdx === totalCols - 1 && totalCols > 1 && filledCount === 0 && !hasMeta) {
        if (field === 'tugas') {
          setExtraTugasCols(Math.max(0, totalCols - 2));
        } else {
          setExtraUhCols(Math.max(0, totalCols - 2));
        }
        setGridDraft((prev) => {
          const next: Record<string, GradeSubject> = { ...prev };
          for (const st of students) {
            const cur = prev[st.id];
            if (!cur) continue;
            if (cur[field].length > targetIdx) {
              const arr = cur[field].slice(0, targetIdx);
              next[st.id] = { ...cur, [field]: arr };
            }
          }
          return next;
        });
        showNotice(`Kolom kosong ${label} dikurangi.`, 'info', 2500);
        return;
      }

      if (totalCols === 1 && filledCount === 0 && !hasMeta) {
        showNotice(`Minimal harus ada 1 kolom ${field === 'tugas' ? 'Tugas' : 'UH'} dan saat ini sudah kosong.`, 'info', 2500);
        return;
      }

      setConfirmDeleteCol({
        field,
        colIdx: targetIdx,
        label,
        title: meta?.title || undefined,
        filledCount,
      });
      return;
    }

    // UTS / UAS
    const meta = field === 'pts' ? subjectColumnMeta.pts : subjectColumnMeta.pas;
    const label = field === 'pts' ? 'UTS' : 'UAS';
    if ((meta?.filledCount || 0) === 0 && !meta?.title) {
      showNotice(`Nilai ${label} untuk ${selectedSubject} sudah kosong.`, 'info', 2500);
      return;
    }
    setConfirmDeleteCol({
      field,
      label,
      title: meta?.title || undefined,
      filledCount: meta?.filledCount || 0,
    });
  };

  // Eksekusi hapus permanen kolom penilaian + re-index metadata online & offline di Firestore
  const handleConfirmDeleteColumn = async () => {
    if (!confirmDeleteCol || !selectedSubject) return;
    const { field, colIdx, label, title } = confirmDeleteCol;
    setDeletingCol(true);
    try {
      const batch = writeBatch(db);
      let updatedDocs = 0;

      const nextDraft: Record<string, GradeSubject> = {};

      for (const st of students) {
        const curDraft = gridDraft[st.id] || { tugas: [], ulanganHarian: [], pts: '', pas: '' };
        let nextRow: GradeSubject;
        if ((field === 'tugas' || field === 'ulanganHarian') && typeof colIdx === 'number') {
          const arr = [...curDraft[field]];
          if (colIdx < arr.length) {
            arr.splice(colIdx, 1);
          }
          nextRow = { ...curDraft, [field]: arr };
        } else if (field === 'pts') {
          nextRow = { ...curDraft, pts: '' };
        } else {
          nextRow = { ...curDraft, pas: '' };
        }
        nextDraft[st.id] = nextRow;

        const existingDoc = rawGradeDocs[st.id];
        if (!existingDoc) continue;

        const prevSemMap = { ...extractSemesterGrades(existingDoc, activeSemester) };
        const resolvedKey = resolveSubjectKeyInMap(prevSemMap, selectedSubject);
        const existingSubj = resolvedKey ? normalizeSubjectEntry(prevSemMap[resolvedKey]) : null;

        let changed = false;
        const targetSubj: GradeSubject = existingSubj
          ? {
              tugas: [...existingSubj.tugas],
              ulanganHarian: [...existingSubj.ulanganHarian],
              pts: existingSubj.pts,
              pas: existingSubj.pas,
            }
          : { tugas: [], ulanganHarian: [], pts: '', pas: '' };

        if ((field === 'tugas' || field === 'ulanganHarian') && typeof colIdx === 'number') {
          if (colIdx < targetSubj[field].length) {
            targetSubj[field].splice(colIdx, 1);
            changed = true;
          }
        } else if (field === 'pts' && targetSubj.pts !== '') {
          targetSubj.pts = '';
          changed = true;
        } else if (field === 'pas' && targetSubj.pas !== '') {
          targetSubj.pas = '';
          changed = true;
        }

        // Re-index onlineAssessmentsMeta (Record<string, OnlineAssessmentMetaEntry>)
        let nextOnlineMeta: Record<string, OnlineAssessmentMetaEntry> | undefined;
        const rawOnline = existingDoc.onlineAssessmentsMeta;
        if (rawOnline && typeof rawOnline === 'object' && !Array.isArray(rawOnline)) {
          let metaChanged = false;
          const rebuilt: Record<string, OnlineAssessmentMetaEntry> = {};
          for (const [k, entry] of Object.entries(rawOnline) as Array<[string, OnlineAssessmentMetaEntry]>) {
            if (!entry || typeof entry !== 'object') continue;
            const sameScope =
              (entry.semester || '1') === activeSemester &&
              areSubjectNamesEquivalent(entry.subject || '', selectedSubject) &&
              entry.category === field;
            if (!sameScope) {
              rebuilt[k] = entry;
              continue;
            }
            if ((field === 'tugas' || field === 'ulanganHarian') && typeof colIdx === 'number') {
              if (entry.arrayIndex === colIdx) {
                metaChanged = true;
                continue; // hapus metadata slot yang dihapus
              }
              if (typeof entry.arrayIndex === 'number' && entry.arrayIndex > colIdx) {
                rebuilt[k] = { ...entry, arrayIndex: entry.arrayIndex - 1 };
                metaChanged = true;
                continue;
              }
              rebuilt[k] = entry;
            } else {
              // pts / pas dihapus
              metaChanged = true;
            }
          }
          if (metaChanged) {
            nextOnlineMeta = rebuilt;
            changed = true;
          }
        }

        // Re-index offlineAssessmentsMeta (OfflineAssessmentMetaEntry[])
        let nextOfflineMeta: OfflineAssessmentMetaEntry[] | undefined;
        const rawOffline = existingDoc.offlineAssessmentsMeta;
        if (Array.isArray(rawOffline)) {
          let metaChanged = false;
          const rebuilt: OfflineAssessmentMetaEntry[] = [];
          for (const entry of rawOffline as OfflineAssessmentMetaEntry[]) {
            if (!entry || typeof entry !== 'object') continue;
            const sameScope =
              inferOfflineMetaSemester(entry) === activeSemester &&
              areSubjectNamesEquivalent(entry.subject || '', selectedSubject) &&
              entry.category === field;
            if (!sameScope) {
              rebuilt.push(entry);
              continue;
            }
            if ((field === 'tugas' || field === 'ulanganHarian') && typeof colIdx === 'number') {
              if (entry.arrayIndex === colIdx) {
                metaChanged = true;
                continue;
              }
              if (typeof entry.arrayIndex === 'number' && entry.arrayIndex > colIdx) {
                rebuilt.push({ ...entry, arrayIndex: entry.arrayIndex - 1 });
                metaChanged = true;
                continue;
              }
              rebuilt.push(entry);
            } else {
              metaChanged = true;
            }
          }
          if (metaChanged) {
            nextOfflineMeta = rebuilt;
            changed = true;
          }
        }

        if (!changed) continue;

        if (resolvedKey && resolvedKey !== selectedSubject) {
          delete prevSemMap[resolvedKey];
        }
        prevSemMap[selectedSubject] = {
          tugas: cleanScoreArray(targetSubj.tugas),
          ulanganHarian: cleanScoreArray(targetSubj.ulanganHarian),
          pts: targetSubj.pts,
          pas: targetSubj.pas,
        };

        const writeFields = buildSemesterGradeWriteFields(existingDoc, activeSemester, prevSemMap);
        const payload: Record<string, any> = {
          studentId: st.id,
          studentName: st.name || existingDoc.studentName || '',
          classId: st.classId || selectedClass,
          ...writeFields,
          lastUpdatedAt: new Date().toISOString(),
          lastUpdatedSemester: activeSemester,
          lastUpdatedSubject: selectedSubject,
        };
        if (nextOnlineMeta !== undefined) payload.onlineAssessmentsMeta = nextOnlineMeta;
        if (nextOfflineMeta !== undefined) payload.offlineAssessmentsMeta = nextOfflineMeta;

        batch.set(doc(db, 'grades', st.id), payload, { merge: true });
        updatedDocs++;
      }

      if (updatedDocs > 0) {
        await batch.commit();
      }

      setGridDraft(nextDraft);
      setDirtyStudentIds(new Set());
      if (field === 'tugas') {
        setExtraTugasCols((c) => Math.max(0, Math.min(c, Math.max(0, tugasColCount - 2))));
      } else if (field === 'ulanganHarian') {
        setExtraUhCols((c) => Math.max(0, Math.min(c, Math.max(0, uhColCount - 2))));
      }

      if (userData && updatedDocs > 0) {
        logActivity(
          userData.name,
          selectedClass,
          `Menghapus kolom ${label}${title ? ` ("${title}")` : ''} pada ${selectedSubject} Semester ${activeSemester} (${updatedDocs} siswa)`
        ).catch(() => {});
      }

      setConfirmDeleteCol(null);
      showNotice(
        `${label}${title ? ` ("${title}")` : ''} berhasil ${field === 'pts' || field === 'pas' ? 'dikosongkan' : 'dihapus'} dari Input Nilai & Rapor otomatis diperbarui.`,
        'success'
      );
    } catch (err: any) {
      console.error('Delete column error:', err);
      showNotice(`Gagal menghapus ${label}: ${err?.message || 'Coba lagi.'}`, 'error');
    } finally {
      setDeletingCol(false);
    }
  };

  // Sync Online Assignments handler (semester-aware, anti-duplicate upsert)
  const handleSyncAssignments = async () => {
    setSyncingAssignments(true);
    try {
      const res = await syncAllClassAssignmentGrades(selectedClass, activeSemester);
      if (res.success) {
        if (res.totalSubmissionsSynced === 0) {
          showNotice(
            `Tidak ada nilai tugas/kuis online baru pada Semester ${activeSemester} untuk ${selectedClass}.`,
            'info'
          );
        } else {
          showNotice(
            `Berhasil menyinkronkan ${res.totalSubmissionsSynced} nilai tugas/kuis online (${res.syncedStudentsCount} siswa) ke Input Nilai Semester ${activeSemester} & Rapor otomatis!`,
            'success'
          );
        }
      } else {
        showNotice(`Pemberitahuan: ${res.error || 'Gagal menyinkronkan tugas online.'}`, 'error');
      }
    } catch (err: any) {
      showNotice(`Gagal menyinkronkan nilai tugas: ${err?.message || ''}`, 'error');
    } finally {
      setSyncingAssignments(false);
    }
  };

  // Per-student all-subjects modal handlers
  const openGradeModal = (student: Student) => {
    setEditingStudent(student);
    const initTemp: Record<string, GradeSubject> = {};
    subjects.forEach((subj) => {
      const g = getResolvedStudentSubject(student.id, subj) || {
        tugas: [],
        ulanganHarian: [],
        pts: '',
        pas: '',
      };
      initTemp[subj] = {
        tugas: g.tugas.length > 0 ? [...g.tugas] : [''],
        ulanganHarian: g.ulanganHarian.length > 0 ? [...g.ulanganHarian] : [''],
        pts: g.pts || '',
        pas: g.pas || '',
      };
    });
    setTempGrades(initTemp);
    setIsModalOpen(true);
  };

  const handleTempGradeChange = (subj: string, type: 'pts' | 'pas', value: string) => {
    const clean = sanitizeScoreInput(value);
    setTempGrades((prev) => ({
      ...prev,
      [subj]: { ...prev[subj], [type]: clean },
    }));
  };

  const handleTugasChange = (subj: string, index: number, value: string) => {
    const clean = sanitizeScoreInput(value);
    setTempGrades((prev) => {
      const newTugas = [...(prev[subj]?.tugas || [''])];
      newTugas[index] = clean;
      return { ...prev, [subj]: { ...prev[subj], tugas: newTugas } };
    });
  };

  const handleAddTugas = (subj: string) => {
    setTempGrades((prev) => ({
      ...prev,
      [subj]: { ...prev[subj], tugas: [...(prev[subj]?.tugas || []), ''] },
    }));
  };

  const handleRemoveTugas = (subj: string, index: number) => {
    setTempGrades((prev) => {
      const newTugas = [...(prev[subj]?.tugas || [])];
      newTugas.splice(index, 1);
      return { ...prev, [subj]: { ...prev[subj], tugas: newTugas.length > 0 ? newTugas : [''] } };
    });
  };

  const handleUlanganHarianChange = (subj: string, index: number, value: string) => {
    const clean = sanitizeScoreInput(value);
    setTempGrades((prev) => {
      const newUh = [...(prev[subj]?.ulanganHarian || [''])];
      newUh[index] = clean;
      return { ...prev, [subj]: { ...prev[subj], ulanganHarian: newUh } };
    });
  };

  const handleAddUlanganHarian = (subj: string) => {
    setTempGrades((prev) => ({
      ...prev,
      [subj]: { ...prev[subj], ulanganHarian: [...(prev[subj]?.ulanganHarian || []), ''] },
    }));
  };

  const handleRemoveUlanganHarian = (subj: string, index: number) => {
    setTempGrades((prev) => {
      const newUh = [...(prev[subj]?.ulanganHarian || [])];
      newUh.splice(index, 1);
      return {
        ...prev,
        [subj]: { ...prev[subj], ulanganHarian: newUh.length > 0 ? newUh : [''] },
      };
    });
  };

  const handleSaveGrades = async () => {
    if (!editingStudent) return;
    setSaving(true);
    try {
      const existingDoc = rawGradeDocs[editingStudent.id] || {};
      const nextSemMap: Record<string, any> = {
        ...extractSemesterGrades(existingDoc, activeSemester),
      };

      for (const [subj, g] of Object.entries(tempGrades)) {
        const aliasKey = resolveSubjectKeyInMap(nextSemMap, subj);
        if (aliasKey && aliasKey !== subj) {
          delete nextSemMap[aliasKey];
        }
        nextSemMap[subj] = {
          tugas: cleanScoreArray(g.tugas),
          ulanganHarian: cleanScoreArray(g.ulanganHarian),
          pts: String(g.pts ?? '').replace(',', '.').trim(),
          pas: String(g.pas ?? '').replace(',', '.').trim(),
        };
      }

      const writeFields = buildSemesterGradeWriteFields(existingDoc, activeSemester, nextSemMap);

      await setDoc(
        doc(db, 'grades', editingStudent.id),
        {
          studentId: editingStudent.id,
          studentName: editingStudent.name,
          classId: editingStudent.classId || selectedClass,
          ...writeFields,
          academicYearId: existingDoc.academicYearId || 'active',
          lastUpdatedAt: new Date().toISOString(),
          lastUpdatedSemester: activeSemester,
        },
        { merge: true }
      );

      if (userData) {
        logActivity(
          userData.name,
          selectedClass,
          `Memasukkan Nilai ${editingStudent.name} (Semester ${activeSemester})`
        ).catch(() => {});
      }

      setIsModalOpen(false);
      showNotice(
        `Nilai ${editingStudent.name} Semester ${activeSemester} berhasil disimpan & otomatis terisi di Rapor!`,
        'success'
      );
    } catch (error: any) {
      console.error(error);
      showNotice(`Gagal menyimpan nilai: ${error?.message || 'Coba lagi.'}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  // 2-Way Subject Management handlers
  const handleAddSubjectInModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSubjectName.trim();
    if (!trimmed) return;
    if (subjects.some((s) => s.toLowerCase() === trimmed.toLowerCase())) {
      showNotice(`Mapel "${trimmed}" sudah ada di ${selectedClass}.`, 'error');
      return;
    }
    setSavingSubject(true);
    try {
      const kkmVal = Math.min(100, Math.max(0, Number(newSubjectKkm) || 75));
      await syncSubjectAddedToAll({
        classId: selectedClass,
        subjectName: trimmed,
        kkm: kkmVal,
        group: newSubjectGroup === 'auto' ? undefined : newSubjectGroup,
        actorName: userData?.name || 'Guru',
        fallbackSubjects: subjects,
      });
      setNewSubjectName('');
      setNewSubjectKkm('75');
      setNewSubjectGroup('auto');
      setSelectedSubject(trimmed);
      showNotice(
        `Mapel "${trimmed}" ditambahkan & otomatis muncul di Input Nilai, Pengaturan Kelas, dan Rapor!`,
        'success'
      );
    } catch (err: any) {
      console.error(err);
      showNotice(`Gagal menambahkan mapel: ${err?.message || ''}`, 'error');
    } finally {
      setSavingSubject(false);
    }
  };

  const handleRemoveSubjectInModal = async (subj: string) => {
    setSavingSubject(true);
    try {
      await syncSubjectRemovedFromClass({
        classId: selectedClass,
        subjectName: subj,
        fallbackSubjects: subjects,
        actorName: userData?.name || 'Guru',
      });
      setConfirmDeleteSubj(null);
      showNotice(
        `Mapel "${subj}" dihapus dari ${selectedClass} & otomatis hilang dari tampilan Rapor kelas ini.`,
        'success'
      );
    } catch (err: any) {
      console.error(err);
      showNotice(`Gagal menghapus mapel: ${err?.message || ''}`, 'error');
    } finally {
      setSavingSubject(false);
    }
  };

  const exportPDF = (student: Student) => {
    const studentGrades = grades[student.id] || {};
    const pdf = new jsPDF();

    pdf.setFontSize(16);
    pdf.setFont('helvetica', 'bold');
    pdf.text((schoolSettings.namaSekolah || 'SEKOLAH').toUpperCase(), 105, 20, { align: 'center' });

    pdf.setFontSize(11);
    pdf.text(
      `REKAP NILAI SISWA — SEMESTER ${activeSemester === '1' ? '1 (GANJIL)' : '2 (GENAP)'}`,
      105,
      28,
      { align: 'center' }
    );

    pdf.setLineWidth(0.5);
    pdf.line(20, 32, 190, 32);

    pdf.setFontSize(10);
    pdf.setFont('helvetica', 'bold');
    pdf.text('Nama Peserta Didik', 20, 44);
    pdf.text(`: ${student.name}`, 65, 44);
    pdf.text('No. Absen / NISN', 20, 50);
    pdf.text(`: ${student.absen_number || '-'} / ${student.nisn || '-'}`, 65, 50);
    pdf.text('Kelas', 132, 44);
    pdf.text(`: ${student.classId || selectedClass}`, 158, 44);
    pdf.text('Semester', 132, 50);
    pdf.text(`: ${activeSemester} (${activeSemester === '1' ? 'Ganjil' : 'Genap'})`, 158, 50);

    let totalScore = 0;
    let filledCount = 0;

    const head = [['No', 'Mata Pelajaran', 'KKM', 'Tugas', 'UH', 'UTS', 'UAS', 'Nilai Rapor']];

    const tableBody = subjects.map((subj, idx) => {
      const resolvedKey = resolveSubjectKeyInMap(studentGrades, subj);
      const g = (resolvedKey ? studentGrades[resolvedKey] : undefined) || {
        tugas: [],
        ulanganHarian: [],
        pts: '',
        pas: '',
      };
      const avg = getSubjectAverage(g);
      if (avg !== null) {
        totalScore += avg;
        filledCount++;
      }
      const subjKKM = getSubjectKKM(subj);

      const tugasNums = (g.tugas || []).map((t) => parseFloat(String(t).replace(',', '.'))).filter(Number.isFinite);
      const tugasStr =
        tugasNums.length > 0
          ? formatScoreId(tugasNums.reduce((a, b) => a + b, 0) / tugasNums.length, 2)
          : '-';

      const uhNums = (g.ulanganHarian || []).map((t) => parseFloat(String(t).replace(',', '.'))).filter(Number.isFinite);
      const uhStr =
        uhNums.length > 0 ? formatScoreId(uhNums.reduce((a, b) => a + b, 0) / uhNums.length, 2) : '-';

      const ptsNum = parseFloat(String(g.pts || '').replace(',', '.'));
      const pasNum = parseFloat(String(g.pas || '').replace(',', '.'));

      return [
        (idx + 1).toString(),
        subj,
        subjKKM.toString(),
        tugasStr,
        uhStr,
        Number.isFinite(ptsNum) ? formatScoreId(ptsNum, 2) : '-',
        Number.isFinite(pasNum) ? formatScoreId(pasNum, 2) : '-',
        avg !== null ? formatScoreId(avg, 2) : '-',
      ];
    });

    if (tableBody.length === 0) {
      tableBody.push(['-', 'Belum ada mata pelajaran', '-', '-', '-', '-', '-', '-']);
    }

    const finalAvg = filledCount > 0 ? totalScore / filledCount : null;
    tableBody.push([
      '',
      'JUMLAH NILAI',
      '',
      '',
      '',
      '',
      '',
      filledCount > 0 ? formatScoreId(totalScore, 2) : '-',
    ]);
    tableBody.push([
      '',
      'RATA-RATA',
      '',
      '',
      '',
      '',
      '',
      finalAvg !== null ? formatScoreId(finalAvg, 2) : '-',
    ]);

    autoTable(pdf, {
      startY: 58,
      head,
      body: tableBody,
      theme: 'grid',
      headStyles: { fillColor: [79, 70, 229] },
      styles: { fontSize: 9 },
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 48 },
        2: { halign: 'center' },
        3: { halign: 'center' },
        4: { halign: 'center' },
        5: { halign: 'center' },
        6: { halign: 'center' },
        7: { halign: 'center', fontStyle: 'bold' },
      },
    });

    const finalY = (pdf as any).lastAutoTable?.finalY || 100;
    const signatureY = finalY > 230 ? (pdf.addPage(), 20) : finalY + 18;
    const principalInfo = getPrincipalForClass(selectedClass, schoolSettings);

    pdf.setFont('helvetica', 'normal');
    pdf.text('Mengetahui,', 40, signatureY, { align: 'center' });
    pdf.text(principalInfo.roleTitle, 40, signatureY + 6, { align: 'center' });

    if (principalInfo.signature) {
      try {
        pdf.addImage(principalInfo.signature, 'PNG', 22, signatureY + 7, 36, 20);
      } catch {
        // ignore image error
      }
    }
    if (principalInfo.stamp) {
      try {
        pdf.addImage(principalInfo.stamp, 'PNG', 16, signatureY + 6, 22, 22);
      } catch {
        // ignore image error
      }
    }

    pdf.setFont('helvetica', 'bold');
    pdf.text(principalInfo.name || '________________________', 40, signatureY + 29, { align: 'center' });
    pdf.setFont('helvetica', 'normal');
    pdf.text(
      principalInfo.nip && principalInfo.nip !== '-' ? `NIP. ${principalInfo.nip}` : 'NIP. __________________',
      40,
      signatureY + 34,
      { align: 'center' }
    );

    pdf.text(`${schoolSettings.namaSekolah || 'Sekolah'}, ${new Date().toLocaleDateString('id-ID')}`, 160, signatureY, {
      align: 'center',
    });
    pdf.text('Wali Kelas', 160, signatureY + 6, { align: 'center' });
    pdf.setFont('helvetica', 'bold');
    pdf.text(isAdmin ? '________________________' : userData?.name || '________________________', 160, signatureY + 29, {
      align: 'center',
    });
    pdf.setFont('helvetica', 'normal');
    pdf.text('NIP. __________________', 160, signatureY + 34, { align: 'center' });

    pdf.save(`Rekap_Nilai_Sem${activeSemester}_${student.name.replace(/\s+/g, '_')}.pdf`);
  };

  // Summary count of synced assessments in current semester & subject
  const subjectStats = useMemo(() => {
    if (!selectedSubject || students.length === 0) return { filled: 0, avg: null as number | null };
    let sum = 0;
    let count = 0;
    for (const st of students) {
      const avg = getSubjectAverage(gridDraft[st.id]);
      if (avg !== null) {
        sum += avg;
        count++;
      }
    }
    return {
      filled: count,
      avg: count > 0 ? Math.round(((sum / count) + Number.EPSILON) * 100) / 100 : null,
    };
  }, [selectedSubject, students, gridDraft]);

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-indigo-700 via-indigo-600 to-purple-700 rounded-3xl p-6 text-white shadow-lg flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Input Nilai (Semester 1 & 2)</h1>
          <p className="text-indigo-100 text-sm mt-1 max-w-2xl">
            Pusat input nilai <b>Tugas, UH, UTS, dan UAS</b>. Semua nilai (termasuk hasil <b>Tugas Online</b> &amp;{' '}
            <b>Koreksi Foto</b>) otomatis dihitung rata-ratanya menjadi <b>Nilai Angka Rapor</b>.
          </p>
        </div>

        {/* Semester 1 & 2 Switcher */}
        <div className="flex flex-col sm:items-end gap-1.5 shrink-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-100">
            Pilih Semester Aktif
          </span>
          <div className="inline-flex bg-white/15 backdrop-blur-xs p-1 rounded-2xl border border-white/25">
            <button
              type="button"
              onClick={() => handleSemesterChange('1')}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                activeSemester === '1'
                  ? 'bg-white text-indigo-700 shadow-sm'
                  : 'text-white hover:bg-white/10'
              }`}
            >
              Semester 1 (Ganjil)
            </button>
            <button
              type="button"
              onClick={() => handleSemesterChange('2')}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all cursor-pointer ${
                activeSemester === '2'
                  ? 'bg-white text-indigo-700 shadow-sm'
                  : 'text-white hover:bg-white/10'
              }`}
            >
              Semester 2 (Genap)
            </button>
          </div>
        </div>
      </div>

      {/* Info Banner & Quick Flow Links */}
      <div className="bg-gradient-to-r from-indigo-50 to-emerald-50 dark:from-indigo-950/40 dark:to-emerald-950/30 border border-indigo-200/80 dark:border-indigo-800/60 rounded-2xl p-4 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 text-xs">
        <div className="flex items-start sm:items-center gap-3">
          <div className="p-2 rounded-xl bg-indigo-600 text-white shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="space-y-0.5">
            <p className="font-bold text-slate-800 dark:text-slate-100 text-xs sm:text-sm">
              Alur Otomatis ke Rapor — Semester {activeSemester === '1' ? '1 (Ganjil)' : '2 (Genap)'}
            </p>
            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              Nilai <b>Tugas Online / Kuis</b> &amp; <b>Koreksi Foto Offline</b> otomatis masuk ke tabel ini tanpa duplikat.
              Rumus Rapor: <b>Rata-rata gabungan dari seluruh nilai</b> (Tugas + UH + UTS + UAS) yang terisi, maks. 2 angka di belakang koma.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <button
            type="button"
            onClick={handleSyncAssignments}
            disabled={syncingAssignments}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-bold rounded-xl shadow-xs flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-60"
            title="Tarik seluruh nilai tugas & kuis online Semester ini tanpa menimpa nilai manual atau koreksi foto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingAssignments ? 'animate-spin' : ''}`} />
            <span>{syncingAssignments ? 'Menyinkronkan...' : `Sinkron Tugas Sem ${activeSemester}`}</span>
          </button>
          <Link
            to={`/${rolePrefix}/rapor/cetak`}
            className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-xs flex items-center gap-1.5 transition-all"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Lihat Rapor (Sem {activeSemester})</span>
          </Link>
        </div>
      </div>

      {/* Main Card */}
      <div className="bg-white dark:bg-slate-850 rounded-3xl shadow-sm border border-slate-100 dark:border-slate-800 overflow-hidden transition-colors">
        {/* Toolbar */}
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col xl:flex-row items-start xl:items-center justify-between gap-3 bg-slate-50/50 dark:bg-slate-800/40">
          <div className="flex items-center gap-3 flex-wrap">
            {isAdmin ? (
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                <select
                  value={selectedClass}
                  onChange={(e) => {
                    setSelectedClass(e.target.value);
                    setDirtyStudentIds(new Set());
                  }}
                  className="px-3.5 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-semibold text-slate-700 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none shadow-2xs"
                >
                  {CLASSES_LIST.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 px-3 py-1.5 rounded-xl text-sm font-bold">
                {selectedClass}
              </div>
            )}

            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {students.length} Siswa · {subjects.length} Mapel
            </span>

            {/* Mode Switcher */}
            <div className="inline-flex bg-slate-200/70 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setViewMode('per_mapel')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  viewMode === 'per_mapel'
                    ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
                <span>Input Cepat per Mapel</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('per_siswa')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  viewMode === 'per_siswa'
                    ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Rekap per Siswa</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Link
              to={`/${rolePrefix}/koreksi-foto`}
              className="flex items-center gap-1.5 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 px-3 py-2 rounded-xl transition-colors font-bold text-xs shadow-2xs"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Koreksi Foto</span>
            </Link>
            <button
              type="button"
              onClick={() => {
                setConfirmDeleteSubj(null);
                setIsSubjectsModalOpen(true);
              }}
              className="flex items-center gap-1.5 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 px-3 py-2 rounded-xl transition-colors font-bold text-xs cursor-pointer shadow-2xs"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Kelola Mapel</span>
            </button>
            <button
              type="button"
              onClick={() => setIsKkmModalOpen(true)}
              className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 px-3 py-2 rounded-xl transition-colors font-semibold text-xs cursor-pointer shadow-2xs"
            >
              <Settings className="w-3.5 h-3.5 text-indigo-500" />
              <span>Atur KKM</span>
            </button>
          </div>
        </div>

        {/* Inline Notice Banner */}
        {notice && (
          <div
            className={`mx-4 mt-3 p-3 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 border ${
              notice.type === 'error'
                ? 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
                : notice.type === 'info'
                ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
            }`}
          >
            <span className="flex items-center gap-2">
              {notice.type === 'error' ? (
                <AlertCircle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              {notice.text}
            </span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="font-bold opacity-70 hover:opacity-100 px-1 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {loading ? (
          <div className="p-12 flex justify-center">
            <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : subjects.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <BookOpen className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
              Belum ada mata pelajaran untuk {selectedClass}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Tambahkan mata pelajaran terlebih dahulu. Mapel yang ditambahkan akan otomatis terhubung ke Rapor, Tugas Online, dan Koreksi Foto.
            </p>
            <button
              type="button"
              onClick={() => setIsSubjectsModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-xs cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Tambah Mata Pelajaran</span>
            </button>
          </div>
        ) : viewMode === 'per_mapel' ? (
          /* ===================== VIEW MODE 1: INPUT CEPAT PER MAPEL ===================== */
          <div className="space-y-0">
            {/* Subject Selector & Save Bar */}
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white dark:bg-slate-900/40">
              <div className="flex items-center gap-3 flex-wrap">
                <label className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  Mata Pelajaran:
                </label>
                <select
                  value={selectedSubject}
                  onChange={(e) => {
                    setSelectedSubject(e.target.value);
                    setDirtyStudentIds(new Set());
                    setExtraTugasCols(0);
                    setExtraUhCols(0);
                    setConfirmDeleteCol(null);
                  }}
                  className="px-3.5 py-2 bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 rounded-xl text-sm font-bold text-indigo-800 dark:text-indigo-200 outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  {subjects.map((subj) => (
                    <option key={subj} value={subj}>
                      {subj} (KKM {getSubjectKKM(subj)})
                    </option>
                  ))}
                </select>
                <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <span>
                    Terisi: <b className="text-slate-700 dark:text-slate-200">{subjectStats.filled}/{students.length}</b>
                  </span>
                  {subjectStats.avg !== null && (
                    <span>
                      · Rata-rata Kelas:{' '}
                      <b className="text-indigo-700 dark:text-indigo-300">{formatScoreId(subjectStats.avg, 2)}</b>
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <div className="inline-flex items-center rounded-xl border border-indigo-200 dark:border-indigo-800 overflow-hidden bg-indigo-50 dark:bg-indigo-950/60">
                  <button
                    type="button"
                    onClick={() => setExtraTugasCols((c) => Math.min(11, Math.max(c, tugasColCount - 1) + 1))}
                    disabled={tugasColCount >= 12}
                    className="px-2.5 py-1.5 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    title="Tambah kolom Tugas baru"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Tugas</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => requestDeleteOrReduceColumn('tugas')}
                    disabled={deletingCol}
                    className="px-2 py-1.5 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/60 border-l border-indigo-200 dark:border-indigo-800 flex items-center gap-0.5 cursor-pointer disabled:opacity-40"
                    title="Kurangi / hapus kolom Tugas terakhir"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="inline-flex items-center rounded-xl border border-emerald-200 dark:border-emerald-800 overflow-hidden bg-emerald-50 dark:bg-emerald-950/60">
                  <button
                    type="button"
                    onClick={() => setExtraUhCols((c) => Math.min(9, Math.max(c, uhColCount - 1) + 1))}
                    disabled={uhColCount >= 10}
                    className="px-2.5 py-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    title="Tambah kolom Ulangan Harian (UH) baru"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>UH</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => requestDeleteOrReduceColumn('ulanganHarian')}
                    disabled={deletingCol}
                    className="px-2 py-1.5 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/60 border-l border-emerald-200 dark:border-emerald-800 flex items-center gap-0.5 cursor-pointer disabled:opacity-40"
                    title="Kurangi / hapus kolom UH terakhir"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleSaveGridSubject}
                  disabled={savingGrid || dirtyStudentIds.size === 0}
                  className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-xs ${
                    dirtyStudentIds.size > 0
                      ? 'bg-indigo-600 hover:bg-indigo-700 text-white cursor-pointer'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                  }`}
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>
                    {savingGrid
                      ? 'Menyimpan...'
                      : dirtyStudentIds.size > 0
                      ? `Simpan Perubahan (${dirtyStudentIds.size} Siswa)`
                      : 'Semua Tersimpan'}
                  </span>
                </button>
              </div>
            </div>

            {/* Daftar Nilai Tersimpan (memudahkan guru mengingat & menghapus tugas/UH/UTS/UAS) */}
            <div className="px-4 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/30">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowSavedBar((v) => !v)}
                  className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer"
                >
                  <ClipboardList className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>
                    Daftar Nilai Tersimpan — {selectedSubject} ({savedAssessmentChips.length})
                  </span>
                  {showSavedBar ? (
                    <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  )}
                </button>
                <span className="text-[11px] text-slate-400 hidden sm:inline">
                  Klik ikon tempat sampah pada kartu atau header kolom untuk menghapus penilaian
                </span>
              </div>

              {showSavedBar && (
                <div className="mt-2">
                  {savedAssessmentChips.length === 0 ? (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 italic">
                      Belum ada nilai tersimpan untuk <b>{selectedSubject}</b> pada Semester {activeSemester}. Masukkan angka langsung di tabel di bawah, sinkronkan Tugas Online, atau gunakan Koreksi Foto.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {savedAssessmentChips.map((chip) => {
                        const borderClass =
                          chip.accent === 'indigo'
                            ? 'border-indigo-200 dark:border-indigo-800/80 bg-white dark:bg-slate-850'
                            : chip.accent === 'emerald'
                            ? 'border-emerald-200 dark:border-emerald-800/80 bg-white dark:bg-slate-850'
                            : chip.accent === 'amber'
                            ? 'border-amber-200 dark:border-amber-800/80 bg-white dark:bg-slate-850'
                            : 'border-purple-200 dark:border-purple-800/80 bg-white dark:bg-slate-850';
                        const labelClass =
                          chip.accent === 'indigo'
                            ? 'text-indigo-700 dark:text-indigo-300'
                            : chip.accent === 'emerald'
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : chip.accent === 'amber'
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-purple-700 dark:text-purple-300';
                        return (
                          <div
                            key={chip.key}
                            className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl border shadow-2xs text-[11px] ${borderClass}`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className={`font-extrabold ${labelClass}`}>{chip.label}</span>
                                <span
                                  className={`px-1.5 py-0.2 rounded-md border text-[9px] font-bold uppercase tracking-wide ${getSourceBadgeClasses(
                                    chip.meta.source
                                  )}`}
                                >
                                  {chip.meta.source}
                                </span>
                                {chip.meta.date && (
                                  <span className="text-[10px] text-slate-400">{chip.meta.date}</span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-600 dark:text-slate-300 truncate max-w-[200px]">
                                {chip.meta.title ? (
                                  <span className="font-semibold" title={chip.meta.title}>
                                    {chip.meta.title} ·{' '}
                                  </span>
                                ) : null}
                                <span>
                                  {chip.meta.filledCount}/{students.length} siswa
                                  {chip.meta.avgScore !== null
                                    ? ` · Rata ${formatScoreId(chip.meta.avgScore, 2)}`
                                    : ''}
                                </span>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={deletingCol}
                              onClick={() => requestDeleteOrReduceColumn(chip.field, chip.colIdx)}
                              className="p-1 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer shrink-0"
                              title={`Hapus nilai ${chip.label}${chip.meta.title ? ` (${chip.meta.title})` : ''}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Banner Konfirmasi Inline Hapus Kolom Penilaian (tanpa window.confirm) */}
            {confirmDeleteCol && (
              <div className="mx-4 my-3 p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="flex items-start gap-2.5 text-rose-900 dark:text-rose-200">
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">
                      {confirmDeleteCol.field === 'pts' || confirmDeleteCol.field === 'pas'
                        ? `Kosongkan nilai ${confirmDeleteCol.label}`
                        : `Hapus kolom ${confirmDeleteCol.label}`}
                      {confirmDeleteCol.title ? ` ("${confirmDeleteCol.title}")` : ''}?
                    </p>
                    <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-0.5">
                      {confirmDeleteCol.filledCount > 0
                        ? `${confirmDeleteCol.filledCount} siswa di ${selectedClass} memiliki nilai di kolom ini. Penghapusan bersifat permanen dan nilai Rapor akan dihitung ulang otomatis.`
                        : `Metadata kolom ini akan dihapus dari ${selectedSubject} Semester ${activeSemester}.`}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 pl-6 sm:pl-0">
                  <button
                    type="button"
                    disabled={deletingCol}
                    onClick={() => setConfirmDeleteCol(null)}
                    className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold text-[11px] hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={deletingCol}
                    onClick={handleConfirmDeleteColumn}
                    className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] flex items-center gap-1 shadow-xs cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{deletingCol ? 'Menghapus...' : 'Ya, Hapus Permanen'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* Spreadsheet Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 align-top">
                    <th className="px-3 py-3 font-bold text-center w-10 sticky left-0 bg-slate-50 dark:bg-slate-800 z-10 align-middle">
                      No
                    </th>
                    <th className="px-3 py-3 font-bold min-w-[170px] sticky left-10 bg-slate-50 dark:bg-slate-800 z-10 border-r border-slate-200 dark:border-slate-700 align-middle">
                      Nama Siswa
                    </th>
                    {Array.from({ length: tugasColCount }).map((_, i) => {
                      const meta = subjectColumnMeta.tugas[i];
                      const canDelete = tugasColCount > 1 || (meta?.filledCount || 0) > 0 || Boolean(meta?.title);
                      return (
                        <th
                          key={`th-t-${i}`}
                          className="px-2 py-2.5 font-bold text-center min-w-[92px] text-indigo-700 dark:text-indigo-300"
                        >
                          <div className="flex items-center justify-center gap-1">
                            <span>Tugas {i + 1}</span>
                            {canDelete && (
                              <button
                                type="button"
                                disabled={deletingCol}
                                onClick={() => requestDeleteOrReduceColumn('tugas', i)}
                                className="p-0.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
                                title={`Hapus kolom Tugas ${i + 1}`}
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                          {meta && (meta.title || meta.source !== 'Manual') && (
                            <div className="mt-0.5 flex flex-col items-center gap-0.5 font-normal">
                              {meta.title && (
                                <span
                                  className="text-[9px] text-slate-500 dark:text-slate-400 truncate max-w-[86px] block"
                                  title={meta.title}
                                >
                                  {meta.title}
                                </span>
                              )}
                              {meta.source !== 'Manual' && (
                                <span
                                  className={`px-1 rounded border text-[8px] font-bold uppercase ${getSourceBadgeClasses(
                                    meta.source
                                  )}`}
                                >
                                  {meta.source}
                                </span>
                              )}
                            </div>
                          )}
                        </th>
                      );
                    })}
                    {Array.from({ length: uhColCount }).map((_, i) => {
                      const meta = subjectColumnMeta.ulanganHarian[i];
                      const canDelete = uhColCount > 1 || (meta?.filledCount || 0) > 0 || Boolean(meta?.title);
                      return (
                        <th
                          key={`th-uh-${i}`}
                          className="px-2 py-2.5 font-bold text-center min-w-[92px] text-emerald-700 dark:text-emerald-300"
                        >
                          <div className="flex items-center justify-center gap-1">
                            <span>UH {i + 1}</span>
                            {canDelete && (
                              <button
                                type="button"
                                disabled={deletingCol}
                                onClick={() => requestDeleteOrReduceColumn('ulanganHarian', i)}
                                className="p-0.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
                                title={`Hapus kolom UH ${i + 1}`}
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                          {meta && (meta.title || meta.source !== 'Manual') && (
                            <div className="mt-0.5 flex flex-col items-center gap-0.5 font-normal">
                              {meta.title && (
                                <span
                                  className="text-[9px] text-slate-500 dark:text-slate-400 truncate max-w-[86px] block"
                                  title={meta.title}
                                >
                                  {meta.title}
                                </span>
                              )}
                              {meta.source !== 'Manual' && (
                                <span
                                  className={`px-1 rounded border text-[8px] font-bold uppercase ${getSourceBadgeClasses(
                                    meta.source
                                  )}`}
                                >
                                  {meta.source}
                                </span>
                              )}
                            </div>
                          )}
                        </th>
                      );
                    })}
                    <th className="px-2 py-2.5 font-bold text-center min-w-[84px] text-amber-700 dark:text-amber-300">
                      <div className="flex items-center justify-center gap-1">
                        <span>UTS</span>
                        {(subjectColumnMeta.pts.filledCount > 0 || subjectColumnMeta.pts.title) && (
                          <button
                            type="button"
                            disabled={deletingCol}
                            onClick={() => requestDeleteOrReduceColumn('pts')}
                            className="p-0.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
                            title="Kosongkan nilai UTS"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      {(subjectColumnMeta.pts.title || subjectColumnMeta.pts.source !== 'Manual') && (
                        <div className="mt-0.5 flex flex-col items-center gap-0.5 font-normal">
                          {subjectColumnMeta.pts.title && (
                            <span
                              className="text-[9px] text-slate-500 dark:text-slate-400 truncate max-w-[80px] block"
                              title={subjectColumnMeta.pts.title}
                            >
                              {subjectColumnMeta.pts.title}
                            </span>
                          )}
                          {subjectColumnMeta.pts.source !== 'Manual' && (
                            <span
                              className={`px-1 rounded border text-[8px] font-bold uppercase ${getSourceBadgeClasses(
                                subjectColumnMeta.pts.source
                              )}`}
                            >
                              {subjectColumnMeta.pts.source}
                            </span>
                          )}
                        </div>
                      )}
                    </th>
                    <th className="px-2 py-2.5 font-bold text-center min-w-[84px] text-purple-700 dark:text-purple-300">
                      <div className="flex items-center justify-center gap-1">
                        <span>UAS</span>
                        {(subjectColumnMeta.pas.filledCount > 0 || subjectColumnMeta.pas.title) && (
                          <button
                            type="button"
                            disabled={deletingCol}
                            onClick={() => requestDeleteOrReduceColumn('pas')}
                            className="p-0.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
                            title="Kosongkan nilai UAS"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      {(subjectColumnMeta.pas.title || subjectColumnMeta.pas.source !== 'Manual') && (
                        <div className="mt-0.5 flex flex-col items-center gap-0.5 font-normal">
                          {subjectColumnMeta.pas.title && (
                            <span
                              className="text-[9px] text-slate-500 dark:text-slate-400 truncate max-w-[80px] block"
                              title={subjectColumnMeta.pas.title}
                            >
                              {subjectColumnMeta.pas.title}
                            </span>
                          )}
                          {subjectColumnMeta.pas.source !== 'Manual' && (
                            <span
                              className={`px-1 rounded border text-[8px] font-bold uppercase ${getSourceBadgeClasses(
                                subjectColumnMeta.pas.source
                              )}`}
                            >
                              {subjectColumnMeta.pas.source}
                            </span>
                          )}
                        </div>
                      )}
                    </th>
                    <th className="px-3 py-3 font-bold text-center min-w-[100px] bg-emerald-50/80 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-l border-emerald-200 dark:border-emerald-800 align-middle">
                      Nilai Rapor
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {students.map((student, idx) => {
                    const row = gridDraft[student.id] || { tugas: [], ulanganHarian: [], pts: '', pas: '' };
                    const avg = getSubjectAverage(row);
                    const kkm = getSubjectKKM(selectedSubject);
                    const isDirty = dirtyStudentIds.has(student.id);

                    return (
                      <tr
                        key={student.id}
                        className={`transition-colors ${
                          isDirty
                            ? 'bg-indigo-50/40 dark:bg-indigo-950/20'
                            : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="px-3 py-2 text-center font-semibold text-slate-400 tabular-nums sticky left-0 bg-white dark:bg-slate-850 z-10">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2 sticky left-10 bg-white dark:bg-slate-850 z-10 border-r border-slate-100 dark:border-slate-800">
                          <div className="font-semibold text-slate-800 dark:text-white flex items-center gap-1.5">
                            <span className="truncate max-w-[155px]">{student.name}</span>
                            {isDirty && (
                              <span
                                className="w-2 h-2 rounded-full bg-indigo-500 shrink-0"
                                title="Belum disimpan"
                              />
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400">NISN: {student.nisn || '-'}</div>
                        </td>
                        {Array.from({ length: tugasColCount }).map((_, i) => (
                          <td key={`t-${student.id}-${i}`} className="px-1.5 py-1.5 text-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={row.tugas[i] ?? ''}
                              onChange={(e) => updateGridArrayCell(student.id, 'tugas', i, e.target.value)}
                              placeholder="-"
                              className="w-16 px-2 py-1.5 text-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-800 dark:text-white focus:ring-2 focus:ring-indigo-500 focus:bg-white outline-none tabular-nums"
                            />
                          </td>
                        ))}
                        {Array.from({ length: uhColCount }).map((_, i) => (
                          <td key={`uh-${student.id}-${i}`} className="px-1.5 py-1.5 text-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={row.ulanganHarian[i] ?? ''}
                              onChange={(e) => updateGridArrayCell(student.id, 'ulanganHarian', i, e.target.value)}
                              placeholder="-"
                              className="w-16 px-2 py-1.5 text-center bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-800 dark:text-white focus:ring-2 focus:ring-emerald-500 focus:bg-white outline-none tabular-nums"
                            />
                          </td>
                        ))}
                        <td className="px-1.5 py-1.5 text-center">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={row.pts}
                            onChange={(e) => updateGridExamCell(student.id, 'pts', e.target.value)}
                            placeholder="-"
                            className="w-16 px-2 py-1.5 text-center bg-amber-50/50 dark:bg-slate-800 border border-amber-200/80 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-800 dark:text-white focus:ring-2 focus:ring-amber-500 focus:bg-white outline-none tabular-nums"
                          />
                        </td>
                        <td className="px-1.5 py-1.5 text-center">
                          <input
                            type="text"
                            inputMode="decimal"
                            value={row.pas}
                            onChange={(e) => updateGridExamCell(student.id, 'pas', e.target.value)}
                            placeholder="-"
                            className="w-16 px-2 py-1.5 text-center bg-purple-50/50 dark:bg-slate-800 border border-purple-200/80 dark:border-slate-700 rounded-lg text-xs font-semibold text-slate-800 dark:text-white focus:ring-2 focus:ring-purple-500 focus:bg-white outline-none tabular-nums"
                          />
                        </td>
                        <td className="px-3 py-2 text-center bg-emerald-50/40 dark:bg-emerald-950/20 border-l border-emerald-100 dark:border-emerald-900/50">
                          {avg !== null ? (
                            <span
                              className={`inline-block px-2.5 py-1 rounded-lg font-extrabold tabular-nums ${
                                avg >= kkm
                                  ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200'
                                  : 'bg-red-100 dark:bg-red-900/60 text-red-700 dark:text-red-200'
                              }`}
                            >
                              {formatScoreId(avg, 2)}
                            </span>
                          ) : (
                            <span className="text-slate-300 dark:text-slate-600 font-semibold">-</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {students.length === 0 && (
                    <tr>
                      <td
                        colSpan={tugasColCount + uhColCount + 5}
                        className="px-6 py-12 text-center text-slate-500 dark:text-slate-400"
                      >
                        Belum ada siswa di kelas {selectedClass}.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {students.length > 0 && dirtyStudentIds.size > 0 && (
              <div className="p-3 bg-indigo-50/80 dark:bg-indigo-950/50 border-t border-indigo-200 dark:border-indigo-800 flex items-center justify-between gap-3">
                <span className="text-xs font-semibold text-indigo-800 dark:text-indigo-200">
                  {dirtyStudentIds.size} siswa memiliki perubahan nilai <b>{selectedSubject}</b> (Sem {activeSemester}) yang belum disimpan.
                </span>
                <button
                  type="button"
                  onClick={handleSaveGridSubject}
                  disabled={savingGrid}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingGrid ? 'Menyimpan...' : 'Simpan Sekarang'}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          /* ===================== VIEW MODE 2: REKAP PER SISWA ===================== */
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[760px]">
              <thead>
                <tr className="bg-slate-50/50 dark:bg-slate-800/60 border-b border-slate-100 dark:border-slate-800 text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="px-5 py-3.5 font-bold w-14 text-center">No</th>
                  <th className="px-5 py-3.5 font-bold">Nama Siswa</th>
                  <th className="px-5 py-3.5 font-bold text-center">Mapel Terisi (Sem {activeSemester})</th>
                  <th className="px-5 py-3.5 font-bold text-center">Rata-Rata Rapor</th>
                  <th className="px-5 py-3.5 font-bold text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {students.map((student, index) => {
                  const studentGrades = grades[student.id] || {};
                  let sum = 0;
                  let count = 0;
                  subjects.forEach((s) => {
                    const resolvedKey = resolveSubjectKeyInMap(studentGrades, s);
                    const avg = getSubjectAverage(resolvedKey ? studentGrades[resolvedKey] : undefined);
                    if (avg !== null) {
                      sum += avg;
                      count++;
                    }
                  });
                  const finalAvg = count > 0 ? sum / count : null;

                  return (
                    <tr
                      key={student.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      <td className="px-5 py-3.5 text-sm font-semibold text-slate-400 text-center tabular-nums">
                        {index + 1}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="font-semibold text-slate-800 dark:text-white">{student.name}</div>
                        <div className="text-xs text-slate-400 font-medium mt-0.5">
                          NISN: {student.nisn || '-'}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-center text-xs font-bold text-slate-600 dark:text-slate-300 tabular-nums">
                        {count} / {subjects.length} Mapel
                      </td>
                      <td className="px-5 py-3.5 text-sm font-bold text-center tabular-nums">
                        {finalAvg !== null ? (
                          <span
                            className={`px-2.5 py-1 rounded-lg ${
                              finalAvg >= (Number(schoolSettings?.kkmGlobal) || 75)
                                ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300'
                            }`}
                          >
                            {formatScoreId(finalAvg, 2)}
                          </span>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right space-x-2">
                        <button
                          type="button"
                          onClick={() => openGradeModal(student)}
                          className="px-3 py-1.5 text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 rounded-xl transition-colors inline-flex items-center gap-1.5 text-xs font-bold cursor-pointer"
                          title="Input / Edit Semua Mapel Siswa"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                          <span>Input Nilai</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => exportPDF(student)}
                          className="px-3 py-1.5 text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl transition-colors inline-flex items-center gap-1 text-xs font-bold cursor-pointer"
                          title="Unduh Rekap Nilai PDF"
                        >
                          <FileDown className="w-3.5 h-3.5" />
                          <span className="hidden sm:inline">Rekap PDF</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {students.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-6 py-12 text-center text-slate-500 dark:text-slate-400">
                      Belum ada siswa di kelas ini.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal Input Nilai Semua Mapel (Per Siswa) */}
      {isModalOpen && editingStudent && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-850 rounded-3xl shadow-xl border border-slate-100 dark:border-slate-800 w-full max-w-4xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between p-5 border-b border-slate-100 dark:border-slate-800 shrink-0">
              <div>
                <h2 className="text-lg font-bold text-slate-800 dark:text-white">
                  Input Nilai: {editingStudent.name}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-0.5">
                  {editingStudent.classId || selectedClass} · Semester{' '}
                  <b>{activeSemester === '1' ? '1 (Ganjil)' : '2 (Genap)'}</b> · NISN {editingStudent.nisn || '-'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1 bg-slate-50 dark:bg-slate-900/50 space-y-4">
              {subjects.map((subj) => {
                const currentGrade = tempGrades[subj] || {
                  tugas: [''],
                  ulanganHarian: [''],
                  pts: '',
                  pas: '',
                };
                const liveAvg = getSubjectAverage(currentGrade);
                const kkm = getSubjectKKM(subj);
                return (
                  <div
                    key={subj}
                    className="bg-white dark:bg-slate-850 p-4 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3 pb-2.5 border-b border-slate-100 dark:border-slate-800">
                      <div className="flex items-center gap-2.5">
                        <div className="w-2 h-2 rounded-full bg-indigo-500" />
                        <h3 className="font-bold text-slate-800 dark:text-white text-sm sm:text-base">{subj}</h3>
                        <span className="text-[11px] font-semibold text-slate-400">KKM {kkm}</span>
                        {liveAvg !== null && (
                          <span
                            className={`text-xs font-extrabold px-2 py-0.5 rounded-lg tabular-nums ${
                              liveAvg >= kkm
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                            }`}
                          >
                            Rapor: {formatScoreId(liveAvg, 2)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleAddTugas(subj)}
                          className="text-xs font-semibold text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 px-2.5 py-1 rounded-lg flex items-center gap-1 border border-indigo-200 dark:border-indigo-800 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Tugas
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddUlanganHarian(subj)}
                          className="text-xs font-semibold text-emerald-600 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 px-2.5 py-1 rounded-lg flex items-center gap-1 border border-emerald-200 dark:border-emerald-800 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          UH
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                      <div className="md:col-span-8 space-y-3">
                        <div>
                          <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                            Nilai Tugas
                          </p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {currentGrade.tugas.map((t, index) => {
                              const slotMeta = getStudentSlotMeta(editingStudent.id, subj, 'tugas', index);
                              return (
                                <div key={`tugas-${index}`} className="relative">
                                  <div className="flex items-center justify-between gap-1 mb-0.5">
                                    <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                                      Tugas {index + 1}
                                    </label>
                                    {slotMeta && (
                                      <span
                                        className={`px-1 rounded border text-[8px] font-bold uppercase shrink-0 ${getSourceBadgeClasses(
                                          slotMeta.source
                                        )}`}
                                      >
                                        {slotMeta.source}
                                      </span>
                                    )}
                                  </div>
                                  {slotMeta?.title && (
                                    <p
                                      className="text-[10px] text-slate-400 truncate mb-0.5"
                                      title={`${slotMeta.title}${slotMeta.date ? ` (${slotMeta.date})` : ''}`}
                                    >
                                      {slotMeta.title}
                                    </p>
                                  )}
                                  <div className="relative flex items-center">
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      value={t}
                                      onChange={(e) => handleTugasChange(subj, index, e.target.value)}
                                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-white rounded-lg focus:ring-2 focus:ring-indigo-500 outline-none text-xs font-semibold pr-7"
                                      placeholder="0-100"
                                    />
                                    {(currentGrade.tugas.length > 1 || String(t).trim() !== '') && (
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveTugas(subj, index)}
                                        className="absolute right-1.5 text-slate-400 hover:text-red-500 p-0.5 cursor-pointer"
                                        title={
                                          currentGrade.tugas.length > 1
                                            ? `Hapus Tugas ${index + 1}`
                                            : `Kosongkan Tugas ${index + 1}`
                                        }
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                          <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                            Ulangan Harian (UH)
                          </p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {currentGrade.ulanganHarian.map((t, index) => {
                              const slotMeta = getStudentSlotMeta(editingStudent.id, subj, 'ulanganHarian', index);
                              return (
                                <div key={`uh-${index}`} className="relative">
                                  <div className="flex items-center justify-between gap-1 mb-0.5">
                                    <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                                      UH {index + 1}
                                    </label>
                                    {slotMeta && (
                                      <span
                                        className={`px-1 rounded border text-[8px] font-bold uppercase shrink-0 ${getSourceBadgeClasses(
                                          slotMeta.source
                                        )}`}
                                      >
                                        {slotMeta.source}
                                      </span>
                                    )}
                                  </div>
                                  {slotMeta?.title && (
                                    <p
                                      className="text-[10px] text-slate-400 truncate mb-0.5"
                                      title={`${slotMeta.title}${slotMeta.date ? ` (${slotMeta.date})` : ''}`}
                                    >
                                      {slotMeta.title}
                                    </p>
                                  )}
                                  <div className="relative flex items-center">
                                    <input
                                      type="text"
                                      inputMode="decimal"
                                      value={t}
                                      onChange={(e) => handleUlanganHarianChange(subj, index, e.target.value)}
                                      className="w-full px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-white rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none text-xs font-semibold pr-7"
                                      placeholder="0-100"
                                    />
                                    {(currentGrade.ulanganHarian.length > 1 || String(t).trim() !== '') && (
                                      <button
                                        type="button"
                                        onClick={() => handleRemoveUlanganHarian(subj, index)}
                                        className="absolute right-1.5 text-slate-400 hover:text-red-500 p-0.5 cursor-pointer"
                                        title={
                                          currentGrade.ulanganHarian.length > 1
                                            ? `Hapus UH ${index + 1}`
                                            : `Kosongkan UH ${index + 1}`
                                        }
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      <div className="md:col-span-4 border-t md:border-t-0 md:border-l border-slate-100 dark:border-slate-800 pt-3 md:pt-0 md:pl-4">
                        <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                          Ujian Semester
                        </p>
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            {(() => {
                              const ptsMeta = getStudentSlotMeta(editingStudent.id, subj, 'pts');
                              return (
                                <>
                                  <div className="flex items-center justify-between gap-1 mb-0.5">
                                    <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                      UTS (PTS)
                                    </label>
                                    {ptsMeta && (
                                      <span
                                        className={`px-1 rounded border text-[8px] font-bold uppercase ${getSourceBadgeClasses(
                                          ptsMeta.source
                                        )}`}
                                      >
                                        {ptsMeta.source}
                                      </span>
                                    )}
                                  </div>
                                  {ptsMeta?.title && (
                                    <p className="text-[10px] text-slate-400 truncate mb-0.5" title={ptsMeta.title}>
                                      {ptsMeta.title}
                                    </p>
                                  )}
                                </>
                              );
                            })()}
                            <input
                              type="text"
                              inputMode="decimal"
                              value={currentGrade.pts}
                              onChange={(e) => handleTempGradeChange(subj, 'pts', e.target.value)}
                              className="w-full px-2.5 py-1.5 bg-amber-50/50 dark:bg-slate-800 border border-amber-200 dark:border-slate-700 text-slate-800 dark:text-white rounded-lg focus:ring-2 focus:ring-amber-500 outline-none text-xs font-semibold"
                              placeholder="0-100"
                            />
                          </div>
                          <div>
                            {(() => {
                              const pasMeta = getStudentSlotMeta(editingStudent.id, subj, 'pas');
                              return (
                                <>
                                  <div className="flex items-center justify-between gap-1 mb-0.5">
                                    <label className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                      UAS (PAS)
                                    </label>
                                    {pasMeta && (
                                      <span
                                        className={`px-1 rounded border text-[8px] font-bold uppercase ${getSourceBadgeClasses(
                                          pasMeta.source
                                        )}`}
                                      >
                                        {pasMeta.source}
                                      </span>
                                    )}
                                  </div>
                                  {pasMeta?.title && (
                                    <p className="text-[10px] text-slate-400 truncate mb-0.5" title={pasMeta.title}>
                                      {pasMeta.title}
                                    </p>
                                  )}
                                </>
                              );
                            })()}
                            <input
                              type="text"
                              inputMode="decimal"
                              value={currentGrade.pas}
                              onChange={(e) => handleTempGradeChange(subj, 'pas', e.target.value)}
                              className="w-full px-2.5 py-1.5 bg-purple-50/50 dark:bg-slate-800 border border-purple-200 dark:border-slate-700 text-slate-800 dark:text-white rounded-lg focus:ring-2 focus:ring-purple-500 outline-none text-xs font-semibold"
                              placeholder="0-100"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-850 shrink-0 flex justify-end gap-2.5 rounded-b-3xl">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="px-5 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 rounded-xl font-bold text-xs cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSaveGrades}
                disabled={saving}
                className="flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-xs disabled:opacity-50 shadow-sm cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'Menyimpan...' : `Simpan Nilai Sem ${activeSemester}`}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Kelola Mata Pelajaran (Terhubung 2-Arah dengan Rapor & Pengaturan Kelas) */}
      {isSubjectsModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-100 dark:border-slate-800">
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-800 dark:text-white">
                  Kelola Mapel — {selectedClass}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Penambahan &amp; penghapusan mapel otomatis tersinkron ke <b>Rapor</b>, Pengaturan Kelas, Tugas Online, dan Koreksi Foto.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsSubjectsModalOpen(false)}
                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-slate-400 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddSubjectInModal} className="p-5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="text"
                  value={newSubjectName}
                  onChange={(e) => setNewSubjectName(e.target.value)}
                  placeholder="Nama mapel baru (mis. Informatika / Tajwid)"
                  className="sm:col-span-8 px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={newSubjectKkm}
                  onChange={(e) => setNewSubjectKkm(e.target.value)}
                  placeholder="KKM"
                  title="KKM Mapel"
                  className="sm:col-span-4 px-3 py-2 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <select
                  value={newSubjectGroup}
                  onChange={(e) => setNewSubjectGroup(e.target.value as 'auto' | 'kd' | 'ck')}
                  className="px-3 py-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 outline-none"
                >
                  <option value="auto">Kelompok Rapor: Otomatis</option>
                  <option value="kd">A. Kompetensi Dasar (Umum)</option>
                  <option value="ck">B. Ciri Khusus (PAI / Islami)</option>
                </select>
                <button
                  type="submit"
                  disabled={savingSubject || !newSubjectName.trim()}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{savingSubject ? 'Menyimpan...' : 'Tambah Mapel'}</span>
                </button>
              </div>
            </form>

            <div className="p-5 max-h-[45vh] overflow-y-auto space-y-2">
              {subjects.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">Belum ada mata pelajaran.</p>
              ) : (
                subjects.map((subj) => (
                  <div
                    key={subj}
                    className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-100 dark:border-slate-800"
                  >
                    <div>
                      <p className="text-xs font-bold text-slate-800 dark:text-white">{subj}</p>
                      <p className="text-[11px] text-slate-400">KKM: {getSubjectKKM(subj)}</p>
                    </div>
                    {confirmDeleteSubj === subj ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={savingSubject}
                          onClick={() => handleRemoveSubjectInModal(subj)}
                          className="px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white rounded-lg text-[11px] font-bold cursor-pointer"
                        >
                          Ya, Hapus
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSubj(null)}
                          className="px-2 py-1 bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg text-[11px] font-semibold cursor-pointer"
                        >
                          Batal
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteSubj(subj)}
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg transition-colors cursor-pointer"
                        title={`Hapus mapel ${subj}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 flex justify-end">
              <button
                type="button"
                onClick={() => setIsSubjectsModalOpen(false)}
                className="px-5 py-2 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold cursor-pointer"
              >
                Selesai
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Pengaturan KKM per Mata Pelajaran */}
      {isKkmModalOpen && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-100 dark:border-slate-800">
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-800 dark:text-white">
                  Target KKM {selectedClass}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Perubahan KKM langsung sinkron dengan tampilan Rapor kelas ini.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsKkmModalOpen(false)}
                className="p-2 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-slate-400 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 max-h-[60vh] overflow-y-auto space-y-3">
              <div className="p-3 bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/80 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-indigo-900 dark:text-indigo-200">Terapkan KKM Seragam</p>
                  <p className="text-[11px] text-indigo-600 dark:text-indigo-400">
                    Untuk seluruh mapel {selectedClass}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={50}
                    max={100}
                    defaultValue={classKkmGlobal || schoolSettings?.kkmGlobal || 75}
                    id="quickKkmInput"
                    className="w-16 px-2 py-1.5 text-center text-xs font-bold bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 rounded-xl text-indigo-700 dark:text-indigo-300 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const inputEl = document.getElementById('quickKkmInput') as HTMLInputElement;
                      const val = Number(inputEl?.value) || 75;
                      const updated: Record<string, number> = {};
                      subjects.forEach((s) => {
                        updated[s] = val;
                      });
                      setKkmMap(updated);
                    }}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold cursor-pointer shrink-0"
                  >
                    Terapkan
                  </button>
                </div>
              </div>

              {subjects.map((subj) => {
                const val = kkmMap[subj] !== undefined ? kkmMap[subj] : Number(schoolSettings?.kkmGlobal) || 75;
                return (
                  <div
                    key={subj}
                    className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-100 dark:border-slate-800"
                  >
                    <p className="text-xs font-bold text-slate-800 dark:text-white">{subj}</p>
                    <div className="flex items-center gap-1.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 py-1 rounded-xl">
                      <span className="text-[11px] font-bold text-slate-400">KKM:</span>
                      <input
                        type="number"
                        min={50}
                        max={100}
                        value={val}
                        onChange={(e) => {
                          const num = Number(e.target.value);
                          setKkmMap((prev) => ({ ...prev, [subj]: num }));
                        }}
                        className="w-12 text-center text-xs font-bold text-indigo-600 dark:text-indigo-400 outline-none bg-transparent"
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setIsKkmModalOpen(false)}
                className="px-4 py-2 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold cursor-pointer"
              >
                Tutup
              </button>
              <button
                type="button"
                disabled={savingKkm}
                onClick={async () => {
                  setSavingKkm(true);
                  try {
                    const inputEl = document.getElementById('quickKkmInput') as HTMLInputElement;
                    const quickVal = Number(inputEl?.value) || 75;
                    await setDoc(
                      doc(db, 'mata_pelajaran', selectedClass),
                      {
                        kkmMap,
                        kkm: kkmMap,
                        kkmGlobal: quickVal,
                        updatedAt: new Date().toISOString(),
                      },
                      { merge: true }
                    );
                    setIsKkmModalOpen(false);
                    showNotice(`Target KKM ${selectedClass} berhasil disimpan & sinkron ke Rapor!`, 'success');
                  } catch (err) {
                    console.error(err);
                    showNotice('Gagal menyimpan KKM.', 'error');
                  } finally {
                    setSavingKkm(false);
                  }
                }}
                className="flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingKkm ? 'Menyimpan...' : 'Simpan KKM'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Tinjau Cepat (backwards-compatible) */}
      {previewStudent && (
        <RaporPreviewModal
          isOpen={Boolean(previewStudent)}
          onClose={() => setPreviewStudent(null)}
          student={previewStudent}
          schoolSettings={schoolSettings}
          subjects={subjects}
          gradesData={grades[previewStudent.id || ''] || {}}
          kkmMap={kkmMap}
          classKkmGlobal={classKkmGlobal}
          academicYear={schoolSettings?.tahunAjaran || '2026/2027'}
          teacherName={userData?.name}
          isAdmin={isAdmin}
        />
      )}
    </div>
  );
}
