import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../contexts/AuthContext';
import {
  AlertTriangle,
  Archive,
  Award,
  BookOpen,
  CalendarCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  Eye,
  FileText,
  HeartHandshake,
  History,
  Image as ImageIcon,
  LayoutDashboard,
  Loader2,
  Lock,
  MessageSquareText,
  PenTool,
  Printer,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  ALL_AVAILABLE_CLASSES,
  isClassMatch,
  normalizeClassName,
  sortStudentsAlphabetically,
} from '../../lib/schoolClasses';
import {
  ACADEMIC_YEAR_OPTIONS,
  DEFAULT_RAPOR_SETTINGS,
  RaporPaperSize,
  RaporRecord,
  RaporSemester,
  RaporSettingsData,
  RaporSignatureRecord,
  RaporStudentOption,
  SAMPLE_WALI_NOTES,
  buildRaporDocId,
  computeClassAverages,
  computePredicate,
  computeTableTotals,
  evaluateRaporCompleteness,
  formatIndonesianDate,
  formatNisnClean,
  formatScoreId,
  formatSummaryScoreId,
  suggestNextClass,
} from '../../lib/raporTypes';
import {
  createEmptyRaporRecord,
  deleteRaporRecord,
  finalizeRaporRecord,
  mergeAutoGradesIntoRaporRecord,
  pullAttendanceFromExistingDb,
  pullGradesFromExistingDb,
  refreshFinalizedSnapshot,
  reopenRaporRecord,
  resolveActiveSignaturesForClass,
  saveRaporRecord,
  subscribeGradesForRapor,
  subscribeRaporSettings,
  subscribeRaporSignatures,
  subscribeStudentsForRapor,
} from '../../lib/raporService';
import RaporDocumentView from '../../components/rapor/RaporDocumentView';
import { downloadRaporPdf } from '../../lib/raporPdfGenerator';

export type RaporSection =
  | 'dashboard'
  | 'data'
  | 'nilai'
  | 'kehadiran'
  | 'akhlak'
  | 'hafalan'
  | 'catatan'
  | 'kenaikan'
  | 'cetak'
  | 'arsip';

interface RaporModuleProps {
  section: RaporSection;
}

const SECTION_META: Record<
  RaporSection,
  { title: string; subtitle: string; shortLabel: string; icon: React.ComponentType<any> }
> = {
  dashboard: {
    title: 'Dashboard Rapor Siswa',
    subtitle: 'Ringkasan progres pengisian, status draft, dan rapor yang sudah difinalisasi.',
    shortLabel: 'Dashboard',
    icon: LayoutDashboard,
  },
  data: {
    title: 'Data Rapor Siswa',
    subtitle: 'Kelola seluruh dokumen rapor siswa per kelas, semester, dan tahun pelajaran.',
    shortLabel: 'Data Rapor',
    icon: FileText,
  },
  nilai: {
    title: 'Input Nilai Mata Pelajaran',
    subtitle: 'Pengembangan Kompetensi Dasar dan Mata Pelajaran Ciri Khusus dengan predikat & rata-rata kelas otomatis.',
    shortLabel: 'Input Nilai',
    icon: BookOpen,
  },
  kehadiran: {
    title: 'Kehadiran Siswa',
    subtitle: 'Catat rekap Sakit, Izin, dan Alpa atau tarik otomatis dari data absensi sekolah.',
    shortLabel: 'Kehadiran',
    icon: CalendarCheck,
  },
  akhlak: {
    title: 'Penilaian Akhlak dan Karakter',
    subtitle: 'Berikan predikat sikap, kedisiplinan, tanggung jawab, dan kesopanan siswa.',
    shortLabel: 'Akhlak',
    icon: HeartHandshake,
  },
  hafalan: {
    title: "Penilaian Hafalan Al-Qur'an",
    subtitle: 'Evaluasi kelancaran, tajwid, makhraj, adab membaca, dan kebersihan siswa.',
    shortLabel: 'Hafalan',
    icon: BookOpen,
  },
  catatan: {
    title: 'Catatan Wali Kelas & Pengesahan',
    subtitle: 'Tulis catatan perkembangan siswa serta lengkapi tempat, tanggal, dan nama penanda tangan.',
    shortLabel: 'Catatan',
    icon: MessageSquareText,
  },
  kenaikan: {
    title: 'Keputusan Kenaikan Kelas',
    subtitle: 'Khusus Semester 2 (Genap). Tidak ditampilkan pada rapor Semester 1 (Ganjil).',
    shortLabel: 'Kenaikan',
    icon: Award,
  },
  cetak: {
    title: 'Pratinjau & Cetak Rapor',
    subtitle: 'Dokumen resmi hitam putih siap cetak ukuran A4 (210×297 mm) dan F4 (210×330 mm).',
    shortLabel: 'Pratinjau & Cetak',
    icon: Printer,
  },
  arsip: {
    title: 'Arsip Rapor Final',
    subtitle: 'Koleksi rapor resmi yang telah difinalisasi dan dilindungi snapshot tanda tangan.',
    shortLabel: 'Arsip Rapor',
    icon: Archive,
  },
};

const STORAGE_CTX_KEY = 'cerdas_rapor_active_ctx';

function readStoredContext() {
  try {
    const raw = sessionStorage.getItem(STORAGE_CTX_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export default function RaporModule({ section }: RaporModuleProps) {
  const { userData } = useAuth();
  const navigate = useNavigate();
  const isAdmin = userData?.role === 'Admin';
  const basePath = isAdmin ? '/admin/rapor' : '/guru/rapor';
  const actorName = userData?.name || userData?.username || 'Wali Kelas';
  const actorRole = userData?.role || 'Guru';

  const cachedCtx = useMemo(() => readStoredContext(), []);

  const [settings, setSettings] = useState<RaporSettingsData>(DEFAULT_RAPOR_SETTINGS);
  const [schoolRaw, setSchoolRaw] = useState<any>(null);
  const [sigMap, setSigMap] = useState<Record<string, RaporSignatureRecord>>({});
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  // Filter utama pengisian rapor (persisten selama sesi pindah submenu)
  const [academicYear, setAcademicYear] = useState<string>(cachedCtx?.academicYear || '2025/2026');
  const [semester, setSemester] = useState<RaporSemester>(cachedCtx?.semester === '2' ? '2' : '1');
  const [selectedClass, setSelectedClass] = useState<string>(
    isAdmin
      ? cachedCtx?.selectedClass || 'Kelas 1 A'
      : normalizeClassName(userData?.assigned_class || 'Kelas 1 A')
  );
  const [selectedStudentId, setSelectedStudentId] = useState<string>(cachedCtx?.selectedStudentId || '');

  // Data siswa & rapor realtime dari Firestore
  const [allRegisteredClasses, setAllRegisteredClasses] = useState<string[]>([]);
  const [students, setStudents] = useState<RaporStudentOption[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(true);
  const [periodRapors, setPeriodRapors] = useState<RaporRecord[]>([]);
  const [allFinalRapors, setAllFinalRapors] = useState<RaporRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'empty' | 'draft' | 'final'>('all');

  // Draft form state untuk siswa yang sedang dipilih
  const [draft, setDraft] = useState<RaporRecord | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  // Nilai realtime dari koleksi `grades/{studentId}` untuk sinkronisasi otomatis ke rapor
  const [gradesByStudentMap, setGradesByStudentMap] = useState<Record<string, Record<string, any>>>({});

  // Pratinjau & Cetak options
  const [paperSize, setPaperSize] = useState<RaporPaperSize>('A4');
  const [previewScale, setPreviewScale] = useState<number>(0.78);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [archivePreviewRecord, setArchivePreviewRecord] = useState<RaporRecord | null>(null);

  // Modal konfirmasi (hapus / finalisasi / buka kembali / perbarui snapshot arsip)
  const [confirmModal, setConfirmModal] = useState<{
    type: 'delete' | 'finalize' | 'reopen' | 'refresh_snapshot';
    record: RaporRecord;
    missingItems?: string[];
  } | null>(null);

  // Toast feedback
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const notify = (text: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4200);
  };

  // Simpan konteks filter ke sessionStorage saat berpindah submenu
  useEffect(() => {
    try {
      sessionStorage.setItem(
        STORAGE_CTX_KEY,
        JSON.stringify({ academicYear, semester, selectedClass, selectedStudentId })
      );
    } catch {
      // abaikan
    }
  }, [academicYear, semester, selectedClass, selectedStudentId]);

  // Set skala pratinjau responsif sesuai lebar layar saat masuk halaman cetak
  useEffect(() => {
    if (section !== 'cetak') return;
    const calc = () => {
      const vw = window.innerWidth;
      if (vw < 520) setPreviewScale(0.42);
      else if (vw < 768) setPreviewScale(0.56);
      else if (vw < 1200) setPreviewScale(0.72);
      else setPreviewScale(0.86);
    };
    calc();
    window.addEventListener('resize', calc);
    return () => window.removeEventListener('resize', calc);
  }, [section]);

  // 1. Subscribe pengaturan rapor & tanda tangan
  useEffect(() => {
    const unsubSet = subscribeRaporSettings((data, raw) => {
      setSettings(data);
      setSchoolRaw(raw);
      if (!settingsLoaded) {
        if (!cachedCtx?.academicYear && data.identity.defaultAcademicYear) {
          setAcademicYear(data.identity.defaultAcademicYear);
        }
        if (!cachedCtx?.semester && data.identity.defaultSemester) {
          setSemester(data.identity.defaultSemester);
        }
        setSettingsLoaded(true);
      }
    });
    const unsubSig = subscribeRaporSignatures(setSigMap);

    // Daftar kelas terdaftar untuk admin
    const unsubAllStudents = onSnapshot(collection(db, 'students'), (snap) => {
      const clsSet = new Set<string>();
      snap.forEach((d) => {
        const c = d.data()?.classId;
        if (c) clsSet.add(normalizeClassName(String(c)));
      });
      const sorted = Array.from(clsSet).sort((a, b) =>
        a.localeCompare(b, 'id', { numeric: true, sensitivity: 'base' })
      );
      setAllRegisteredClasses(sorted);
      if (isAdmin && !cachedCtx?.selectedClass && sorted.length > 0) {
        setSelectedClass((prev) => (sorted.includes(prev) ? prev : sorted[0]));
      }
    });

    const unsubGrades = subscribeGradesForRapor(setGradesByStudentMap);

    return () => {
      unsubSet();
      unsubSig();
      unsubAllStudents();
      unsubGrades();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2. Subscribe siswa di kelas aktif (terurut abjad A–Z!)
  useEffect(() => {
    if (!selectedClass) return;
    setLoadingStudents(true);
    const unsub = subscribeStudentsForRapor(selectedClass, (list) => {
      const sorted = sortStudentsAlphabetically(list);
      setStudents(sorted);
      setLoadingStudents(false);
    });
    return () => unsub();
  }, [selectedClass]);

  // Pilih siswa pertama secara otomatis bila belum ada yang terpilih atau pindah kelas
  useEffect(() => {
    if (students.length === 0) {
      setSelectedStudentId('');
      return;
    }
    if (!students.some((s) => s.id === selectedStudentId)) {
      setSelectedStudentId(students[0].id);
    }
  }, [students, selectedStudentId]);

  // 3. Subscribe seluruh rapor pada tahun pelajaran + semester aktif
  useEffect(() => {
    const qRap = query(
      collection(db, 'rapor_siswa'),
      where('academicYear', '==', academicYear),
      where('semester', '==', semester)
    );
    const unsub = onSnapshot(
      qRap,
      (snap) => {
        const list: RaporRecord[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as any),
        }));
        setPeriodRapors(list);
      },
      (err) => console.warn('periodRapors snapshot error:', err)
    );
    return () => unsub();
  }, [academicYear, semester]);

  // 4. Subscribe seluruh arsip rapor final (untuk menu Arsip Rapor)
  useEffect(() => {
    if (section !== 'arsip') return;
    const qArch = query(collection(db, 'rapor_siswa'), where('status', '==', 'final'));
    const unsub = onSnapshot(
      qArch,
      (snap) => {
        const list: RaporRecord[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as any),
        }));
        list.sort((a, b) => (b.finalizedAt || b.updatedAt || '').localeCompare(a.finalizedAt || a.updatedAt || ''));
        setAllFinalRapors(list);
      },
      (err) => console.warn('archive snapshot error:', err)
    );
    return () => unsub();
  }, [section]);

  // Filter rapor khusus kelas yang sedang dibuka + gabungkan otomatis nilai Tugas/UH/PTS/PAS dari `grades`
  const classRapors = useMemo(() => {
    const rawClassRapors = periodRapors.filter((r) => isClassMatch(r.classId, selectedClass));
    const byId = new Map<string, RaporRecord>();
    for (const r of rawClassRapors) {
      const mergedRes = mergeAutoGradesIntoRaporRecord(r, gradesByStudentMap[r.studentId], settings);
      byId.set(r.studentId, mergedRes.record);
    }
    // Sertakan siswa yang belum punya dokumen `rapor_siswa` tetapi sudah punya nilai di `grades`
    // agar Dashboard, Data Rapor, dan Rata-Rata Kelas langsung menampilkan nilai otomatis!
    for (let idx = 0; idx < students.length; idx++) {
      const stu = students[idx];
      if (byId.has(stu.id)) continue;
      const stuGrades = gradesByStudentMap[stu.id];
      if (!stuGrades || Object.keys(stuGrades).length === 0) continue;
      const virtual = createEmptyRaporRecord({
        student: { ...stu, absen_number: String(idx + 1) },
        academicYear,
        semester,
        settings,
      });
      const mergedRes = mergeAutoGradesIntoRaporRecord(virtual, stuGrades, settings);
      if (mergedRes.autoFilledCount > 0) {
        byId.set(stu.id, mergedRes.record);
      }
    }
    return Array.from(byId.values());
  }, [periodRapors, selectedClass, gradesByStudentMap, settings, students, academicYear, semester]);

  const raporByStudentId = useMemo(() => {
    const m: Record<string, RaporRecord> = {};
    for (const r of periodRapors) {
      m[r.studentId] = mergeAutoGradesIntoRaporRecord(r, gradesByStudentMap[r.studentId], settings).record;
    }
    for (const r of classRapors) {
      if (!m[r.studentId]) {
        m[r.studentId] = r;
      }
    }
    return m;
  }, [periodRapors, classRapors, gradesByStudentMap, settings]);

  // Rata-rata kelas LIVE (hitung dari dokumen rapor + nilai otomatis `grades` + draft aktif siswa yang sedang diedit!)
  const classAverages = useMemo(() => {
    const merged: RaporRecord[] = classRapors.map((r) =>
      draft && r.studentId === draft.studentId ? draft : r
    );
    if (draft && !merged.some((r) => r.studentId === draft.studentId) && isClassMatch(draft.classId, selectedClass)) {
      merged.push(draft);
    }
    return computeClassAverages(merged, settings.kompetensiDasar, settings.ciriKhusus);
  }, [classRapors, draft, selectedClass, settings.kompetensiDasar, settings.ciriKhusus]);

  const activeSignatures = useMemo(
    () => resolveActiveSignaturesForClass(selectedClass, sigMap, schoolRaw),
    [selectedClass, sigMap, schoolRaw]
  );

  const selectedStudent = useMemo(
    () => students.find((s) => s.id === selectedStudentId) || null,
    [students, selectedStudentId]
  );

  const selectedStudentIdx = useMemo(
    () => students.findIndex((s) => s.id === selectedStudentId),
    [students, selectedStudentId]
  );

  const storedRaporForSelected = selectedStudent ? raporByStudentId[selectedStudent.id] || null : null;

  // Muat draft editor saat siswa / semester / tahun / dokumen tersimpan berubah (jangan timpa jika user sedang mengetik!)
  useEffect(() => {
    if (!selectedStudent) {
      setDraft(null);
      setIsDirty(false);
      return;
    }
    const targetDocId = buildRaporDocId(academicYear, semester, selectedStudent.id);
    if (draft && draft.id === targetDocId && isDirty) {
      return;
    }

    const stuGrades = gradesByStudentMap[selectedStudent.id];
    const storedPersisted = periodRapors.find((r) => r.studentId === selectedStudent.id) || null;

    if (storedPersisted) {
      // Pastikan identitas siswa tetap segar (kecuali jika sudah final)
      const isFinal = storedPersisted.status === 'final';
      const hydrated: RaporRecord = {
        ...storedPersisted,
        studentName: isFinal ? storedPersisted.studentName : selectedStudent.name,
        nisn: isFinal ? storedPersisted.nisn : selectedStudent.nisn || storedPersisted.nisn,
        classId: isFinal ? storedPersisted.classId : selectedStudent.classId,
        absenNumber: String(selectedStudentIdx >= 0 ? selectedStudentIdx + 1 : selectedStudent.absen_number || ''),
        scoresKD: storedPersisted.scoresKD || {},
        scoresCK: storedPersisted.scoresCK || {},
        manualOverrides: storedPersisted.manualOverrides || [],
        kehadiran: storedPersisted.kehadiran || { sakit: '', izin: '', alpa: '' },
        akhlak: storedPersisted.akhlak || {},
        hafalan: storedPersisted.hafalan || {},
        keputusan: storedPersisted.keputusan || { status: '', kelasTujuan: '', keterangan: '' },
        pengesahan: {
          tempat: storedPersisted.pengesahan?.tempat || settings.identity.tempatPenerbitan || 'Kotayasa',
          tanggal:
            storedPersisted.pengesahan?.tanggal ||
            (semester === '2'
              ? settings.identity.tanggalPenerbitanGenap
              : settings.identity.tanggalPenerbitanGanjil) ||
            '',
          namaOrangTua: storedPersisted.pengesahan?.namaOrangTua || selectedStudent.parentName || '',
          namaWaliKelas:
            storedPersisted.pengesahan?.namaWaliKelas ||
            activeSignatures.wali?.ownerName ||
            (!isAdmin ? userData?.name || '' : ''),
          nipWaliKelas:
            storedPersisted.pengesahan?.nipWaliKelas || activeSignatures.wali?.ownerNip || '',
          namaKepalaSekolah:
            storedPersisted.pengesahan?.namaKepalaSekolah ||
            activeSignatures.principal?.ownerName ||
            '',
          nipKepalaSekolah:
            storedPersisted.pengesahan?.nipKepalaSekolah ||
            activeSignatures.principal?.ownerNip ||
            '',
        },
        history: storedPersisted.history || [],
      };
      const synced = isFinal
        ? hydrated
        : mergeAutoGradesIntoRaporRecord(hydrated, stuGrades, settings).record;
      setDraft(synced);
      setIsDirty(false);
    } else {
      const emptyRec = createEmptyRaporRecord({
        student: {
          ...selectedStudent,
          absen_number: String(selectedStudentIdx >= 0 ? selectedStudentIdx + 1 : selectedStudent.absen_number || ''),
        },
        academicYear,
        semester,
        settings,
        waliSig: activeSignatures.wali,
        principalSig: activeSignatures.principal,
        fallbackTeacherName: !isAdmin ? userData?.name || '' : '',
      });
      const synced = mergeAutoGradesIntoRaporRecord(emptyRec, stuGrades, settings).record;
      setDraft(synced);
      setIsDirty(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedStudent?.id,
    academicYear,
    semester,
    storedRaporForSelected?.updatedAt,
    storedRaporForSelected?.status,
    gradesByStudentMap,
    settings.kompetensiDasar,
    settings.ciriKhusus,
  ]);

  const classOptions = useMemo(() => {
    if (!isAdmin) return [normalizeClassName(userData?.assigned_class || 'Kelas 1 A')];
    const s = new Set<string>([...allRegisteredClasses, ...ALL_AVAILABLE_CLASSES]);
    return Array.from(s).sort((a, b) =>
      a.localeCompare(b, 'id', { numeric: true, sensitivity: 'base' })
    );
  }, [isAdmin, userData?.assigned_class, allRegisteredClasses]);

  const isLocked = draft?.status === 'final';

  const updateDraft = (updater: (prev: RaporRecord) => RaporRecord) => {
    if (!draft || draft.status === 'final') return;
    setDraft((prev) => (prev ? updater(prev) : prev));
    setIsDirty(true);
  };

  // Simpan draft / simpan data
  const handleSave = async (asDraft = false, customSummary?: string) => {
    if (!draft) return;
    if (draft.status === 'final') {
      notify('Rapor sudah difinalisasi. Buka kembali terlebih dahulu untuk mengedit.', 'error');
      return;
    }

    setSaving(true);
    try {
      const saved = await saveRaporRecord(
        { ...draft, status: 'draft' },
        {
          actorName,
          actorRole,
          action: asDraft ? 'simpan_draft' : 'simpan',
          summary:
            customSummary ||
            (asDraft
              ? `Disimpan sebagai draft (${SECTION_META[section].shortLabel})`
              : `Data rapor disimpan (${SECTION_META[section].shortLabel})`),
        }
      );
      setDraft(saved);
      setIsDirty(false);
      notify(
        asDraft
          ? `Draft rapor ${draft.studentName} berhasil disimpan permanen.`
          : `Perubahan rapor ${draft.studentName} berhasil disimpan & tersinkronisasi.`
      );
    } catch (err: any) {
      notify(err?.message || 'Gagal menyimpan rapor.', 'error');
    } finally {
      setSaving(false);
    }
  };

  // Tarik nilai dari koleksi `grades/{studentId}`
  const handlePullGrades = async () => {
    if (!draft || isLocked) return;
    setPulling(true);
    try {
      const pulled = await pullGradesFromExistingDb(draft.studentId, settings);
      if (pulled.matchedCount === 0) {
        notify('Belum ada nilai mata pelajaran yang cocok di menu Penilaian untuk siswa ini.', 'info');
        return;
      }
      setDraft((prev) => {
        if (!prev) return prev;
        const nextKD = { ...prev.scoresKD };
        for (const [id, score] of Object.entries(pulled.scoresKD)) {
          nextKD[id] = { kkm: nextKD[id]?.kkm ?? 70, nilai: score };
        }
        const nextCK = { ...prev.scoresCK };
        for (const [id, score] of Object.entries(pulled.scoresCK)) {
          nextCK[id] = { kkm: nextCK[id]?.kkm ?? 70, nilai: score };
        }
        return { ...prev, scoresKD: nextKD, scoresCK: nextCK, manualOverrides: [] };
      });
      setIsDirty(true);
      notify(`Sinkronisasi ulang berhasil: ${pulled.matchedCount} nilai rata-rata (Tugas, UH, PTS, PAS) diperbarui. Klik Simpan untuk mengunci ke draft.`);
    } catch (err: any) {
      notify(err?.message || 'Gagal menarik nilai dari database.', 'error');
    } finally {
      setPulling(false);
    }
  };

  // Tarik rekap kehadiran dari koleksi `attendance`
  const handlePullAttendance = async () => {
    if (!draft || isLocked) return;
    setPulling(true);
    try {
      const att = await pullAttendanceFromExistingDb(draft.studentId, academicYear, semester);
      if (att.totalRecords === 0) {
        notify('Belum ada catatan absensi tersimpan di database untuk siswa ini.', 'info');
        return;
      }
      updateDraft((prev) => ({
        ...prev,
        kehadiran: { sakit: att.sakit, izin: att.izin, alpa: att.alpa },
      }));
      notify(
        `Berhasil menarik rekap absensi (${att.totalRecords} hari tercatat: S=${att.sakit}, I=${att.izin}, A=${att.alpa}). Klik Simpan.`
      );
    } catch (err: any) {
      notify(err?.message || 'Gagal menarik data absensi.', 'error');
    } finally {
      setPulling(false);
    }
  };

  // Trigger modal finalisasi dengan validasi
  const openFinalizeConfirm = (rec: RaporRecord) => {
    const check = evaluateRaporCompleteness(rec, settings);
    setConfirmModal({
      type: 'finalize',
      record: rec,
      missingItems: check.missingItems,
    });
  };

  const executeConfirmedAction = async () => {
    if (!confirmModal) return;
    setSaving(true);
    try {
      const { type, record } = confirmModal;
      const sigs = resolveActiveSignaturesForClass(record.classId, sigMap, schoolRaw);

      if (type === 'finalize') {
        const res = await finalizeRaporRecord(record, {
          settings,
          waliSig: sigs.wali,
          principalSig: sigs.principal,
          actorName,
          actorRole,
        });
        if (draft?.id === res.id) {
          setDraft(res);
          setIsDirty(false);
        }
        notify(`Rapor ${record.studentName} resmi difinalisasi & diarsipkan dengan snapshot tanda tangan.`);
      } else if (type === 'reopen') {
        const res = await reopenRaporRecord(record, actorName, actorRole);
        if (draft?.id === res.id) {
          setDraft(res);
          setIsDirty(false);
        }
        notify(`Rapor ${record.studentName} dibuka kembali ke status Draft.`);
      } else if (type === 'refresh_snapshot') {
        const res = await refreshFinalizedSnapshot(record, {
          settings,
          waliSig: sigs.wali,
          principalSig: sigs.principal,
          actorName,
          actorRole,
        });
        if (archivePreviewRecord?.id === res.id) setArchivePreviewRecord(res);
        notify(`Arsip rapor ${record.studentName} berhasil diperbarui secara resmi dengan desain/TTD terbaru.`);
      } else if (type === 'delete') {
        await deleteRaporRecord(record.id);
        if (draft?.id === record.id) {
          setIsDirty(false);
        }
        if (archivePreviewRecord?.id === record.id) setArchivePreviewRecord(null);
        notify(`Data rapor ${record.studentName} berhasil dihapus.`);
      }
      setConfirmModal(null);
    } catch (err: any) {
      notify(err?.message || 'Gagal memproses tindakan.', 'error');
    } finally {
      setSaving(false);
    }
  };

  // Unduh PDF A4 / F4 native vector
  const handleDownloadPdf = async (rec: RaporRecord, size: RaporPaperSize) => {
    setDownloadingPdf(true);
    try {
      const sigs = resolveActiveSignaturesForClass(rec.classId, sigMap, schoolRaw);
      // Pastikan nilai rata-rata kelas ikut menyertakan seluruh nilai otomatis dari `grades`
      const sameClassPeriod =
        rec.academicYear === academicYear &&
        rec.semester === semester &&
        isClassMatch(rec.classId, selectedClass)
          ? classRapors
          : periodRapors
              .filter(
                (r) =>
                  r.academicYear === rec.academicYear &&
                  r.semester === rec.semester &&
                  isClassMatch(r.classId, rec.classId)
              )
              .map((r) => mergeAutoGradesIntoRaporRecord(r, gradesByStudentMap[r.studentId], settings).record);
      const effectiveRec =
        rec.status === 'final'
          ? rec
          : mergeAutoGradesIntoRaporRecord(rec, gradesByStudentMap[rec.studentId], settings).record;
      const avgSrc = sameClassPeriod.length > 0 ? sameClassPeriod : [effectiveRec];
      const avgs = computeClassAverages(
        avgSrc.map((x) => (x.id === effectiveRec.id ? effectiveRec : x)),
        effectiveRec.finalSnapshot?.kompetensiDasar || settings.kompetensiDasar,
        effectiveRec.finalSnapshot?.ciriKhusus || settings.ciriKhusus
      );

      await downloadRaporPdf({
        record: effectiveRec,
        settings,
        classAvgKD: avgs.kd,
        classAvgCK: avgs.ck,
        waliSignature: sigs.wali,
        principalSignature: sigs.principal,
        paperSize: size,
        respectFinalSnapshot: true,
      });
      notify(`PDF Rapor ${rec.studentName} (${size}) berhasil diunduh.`);
    } catch (err: any) {
      notify(err?.message || 'Gagal membuat berkas PDF rapor.', 'error');
    } finally {
      setDownloadingPdf(false);
    }
  };

  // Cetak langsung dengan @page dinamis A4 / F4
  const handleDirectPrint = (size: RaporPaperSize) => {
    const styleId = 'dynamic-rapor-page-size';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    const h = size === 'F4' ? '330mm' : '297mm';
    styleEl.textContent = `@media print { @page { size: 210mm ${h}; margin: 0; } }`;
    setTimeout(() => window.print(), 80);
  };

  const goToStudent = (delta: number) => {
    if (students.length === 0) return;
    const nextIdx = selectedStudentIdx + delta;
    if (nextIdx >= 0 && nextIdx < students.length) {
      setIsDirty(false);
      setSelectedStudentId(students[nextIdx].id);
    }
  };

  const jumpToEditStudent = (studentId: string, target: RaporSection = 'nilai') => {
    setIsDirty(false);
    setSelectedStudentId(studentId);
    navigate(`${basePath}/${target}`);
  };

  // Statistik Dashboard
  const stats = useMemo(() => {
    let draftCount = 0;
    let finalCount = 0;
    let emptyCount = 0;
    let totalPercent = 0;

    for (const st of students) {
      const rec = raporByStudentId[st.id];
      if (!rec) {
        emptyCount++;
      } else {
        if (rec.status === 'final') finalCount++;
        else draftCount++;
        totalPercent += evaluateRaporCompleteness(rec, settings).percent;
      }
    }
    const avgProgress = students.length > 0 ? Math.round(totalPercent / students.length) : 0;
    return {
      total: students.length,
      draftCount,
      finalCount,
      emptyCount,
      avgProgress,
    };
  }, [students, raporByStudentId, settings]);

  // Daftar siswa terfilter untuk tabel Data Rapor
  const filteredStudentRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return students
      .map((st, idx) => {
        const rec = raporByStudentId[st.id] || null;
        const evalInfo = evaluateRaporCompleteness(rec, settings);
        const totKD = rec
          ? computeTableTotals(settings.kompetensiDasar, rec.scoresKD || {}, classAverages.kd, settings.predicateRules)
          : null;
        const totCK = rec
          ? computeTableTotals(settings.ciriKhusus, rec.scoresCK || {}, classAverages.ck, settings.predicateRules)
          : null;
        const status: 'empty' | 'draft' | 'final' = !rec ? 'empty' : rec.status;
        return { st, absenUrut: idx + 1, rec, evalInfo, totKD, totCK, status };
      })
      .filter((row) => {
        if (statusFilter !== 'all' && row.status !== statusFilter) return false;
        if (!q) return true;
        return (
          row.st.name.toLowerCase().includes(q) ||
          String(row.st.nisn || '').toLowerCase().includes(q) ||
          String(row.rec?.nomorInduk || row.st.nomorInduk || '').toLowerCase().includes(q)
        );
      });
  }, [students, raporByStudentId, settings, classAverages, searchQuery, statusFilter]);

  const filteredArchives = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allFinalRapors.filter((r) => {
      if (!isAdmin && !isClassMatch(r.classId, selectedClass)) return false;
      if (isAdmin && selectedClass !== 'Semua Kelas' && !isClassMatch(r.classId, selectedClass)) return false;
      if (!q) return true;
      return (
        r.studentName.toLowerCase().includes(q) ||
        r.classId.toLowerCase().includes(q) ||
        r.academicYear.toLowerCase().includes(q) ||
        String(r.nisn || '').toLowerCase().includes(q)
      );
    });
  }, [allFinalRapors, isAdmin, selectedClass, searchQuery]);

  const activeHafalanAspects = useMemo(
    () =>
      settings.includeKebersihan
        ? Array.from(new Set([...settings.hafalanAspects, 'Kebersihan']))
        : settings.hafalanAspects,
    [settings.hafalanAspects, settings.includeKebersihan]
  );

  const meta = SECTION_META[section];
  const isEditorSection = ['nilai', 'kehadiran', 'akhlak', 'hafalan', 'catatan', 'kenaikan', 'cetak'].includes(
    section
  );

  const currentCompleteness = useMemo(
    () => evaluateRaporCompleteness(draft, settings),
    [draft, settings]
  );

  const totalsKD = useMemo(
    () =>
      draft
        ? computeTableTotals(settings.kompetensiDasar, draft.scoresKD || {}, classAverages.kd, settings.predicateRules)
        : null,
    [draft, settings.kompetensiDasar, classAverages.kd, settings.predicateRules]
  );

  const totalsCK = useMemo(
    () =>
      draft
        ? computeTableTotals(settings.ciriKhusus, draft.scoresCK || {}, classAverages.ck, settings.predicateRules)
        : null,
    [draft, settings.ciriKhusus, classAverages.ck, settings.predicateRules]
  );

  const renderScoreInput = (
    group: 'kd' | 'ck',
    subjectId: string,
    defaultKkm: number
  ) => {
    if (!draft) return null;
    const map = group === 'kd' ? draft.scoresKD : draft.scoresCK;
    const entry = map?.[subjectId] || { kkm: defaultKkm, nilai: '' };
    const kkmVal = entry.kkm === undefined ? defaultKkm : entry.kkm;
    const nilaiVal = entry.nilai === undefined ? '' : entry.nilai;
    const pred = computePredicate(nilaiVal, settings.predicateRules);
    const cAvg = group === 'kd' ? classAverages.kd[subjectId] : classAverages.ck[subjectId];
    const isInvalid =
      nilaiVal !== '' && (Number.isNaN(Number(nilaiVal)) || Number(nilaiVal) < 0 || Number(nilaiVal) > 100);

    const setField = (field: 'kkm' | 'nilai', raw: string) => {
      const normalized = raw.replace(',', '.');
      const rawNum = parseFloat(normalized);
      const parsed: number | '' =
        normalized.trim() === ''
          ? ''
          : Number.isNaN(rawNum)
            ? ''
            : Math.round((Math.min(100, Math.max(0, rawNum)) + Number.EPSILON) * 100) / 100;
      updateDraft((prev) => {
        const curMap = group === 'kd' ? prev.scoresKD : prev.scoresCK;
        const curEntry = curMap?.[subjectId] || { kkm: defaultKkm, nilai: '' };
        const nextMap = {
          ...curMap,
          [subjectId]: { ...curEntry, [field]: raw.trim() === '' ? '' : parsed },
        };
        const overrideKey = `${group}:${subjectId}`;
        const prevOverrides = new Set(prev.manualOverrides || []);
        if (field === 'nilai') {
          if (raw.trim() === '') {
            prevOverrides.delete(overrideKey);
          } else {
            prevOverrides.add(overrideKey);
          }
        }
        return group === 'kd'
          ? { ...prev, scoresKD: nextMap, manualOverrides: Array.from(prevOverrides) }
          : { ...prev, scoresCK: nextMap, manualOverrides: Array.from(prevOverrides) };
      });
    };

    return (
      <>
        <td className="px-2 py-1.5 text-center border-r border-slate-200 dark:border-slate-800">
          <input
            type="number"
            min={0}
            max={100}
            disabled={isLocked}
            value={kkmVal}
            onChange={(e) => setField('kkm', e.target.value)}
            className="w-16 px-2 py-1.5 text-center text-sm tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-60"
          />
        </td>
        <td className="px-2 py-1.5 text-center border-r border-slate-200 dark:border-slate-800">
          <input
            type="number"
            step="0.01"
            min={0}
            max={100}
            disabled={isLocked}
            placeholder="-"
            value={nilaiVal}
            onChange={(e) => setField('nilai', e.target.value)}
            className={`w-20 px-2 py-1.5 text-center text-sm font-semibold tabular-nums rounded-md border focus:outline-none focus:ring-2 disabled:opacity-60 ${
              isInvalid
                ? 'border-rose-500 bg-rose-50 text-rose-700 focus:ring-rose-500'
                : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:ring-indigo-500'
            }`}
          />
        </td>
        <td className="px-2 py-1.5 text-center text-sm font-semibold border-r border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200">
          {pred}
        </td>
        <td className="px-2 py-1.5 text-center text-sm tabular-nums text-slate-600 dark:text-slate-400">
          {cAvg !== null && cAvg !== undefined ? formatScoreId(cAvg) : '-'}
        </td>
      </>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header Halaman (disembunyikan saat print) */}
      <div className="no-print flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Rapor Siswa / {meta.shortLabel}
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-0.5">
            {meta.title}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{meta.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Link
            to={`${basePath}/desain`}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>Desain &amp; Logo</span>
          </Link>
          <Link
            to={`${basePath}/tanda-tangan`}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
          >
            <PenTool className="w-3.5 h-3.5" />
            <span>Tanda Tangan</span>
          </Link>
        </div>
      </div>

      {/* Bilah Submenu Cepat (Desktop & Mobile Horizontal Scroll) */}
      <div className="no-print overflow-x-auto pb-1 -mx-1 px-1">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg min-w-max">
          {(Object.keys(SECTION_META) as RaporSection[]).map((key) => {
            const active = section === key;
            const disabledSem1 = key === 'kenaikan' && semester === '1';
            return (
              <button
                key={key}
                type="button"
                onClick={() => navigate(`${basePath}/${key}`)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : disabledSem1
                      ? 'text-slate-400 dark:text-slate-600 hover:text-slate-500'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {SECTION_META[key].shortLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bilah Konteks Alur Pengisian: Tahun Pelajaran -> Semester -> Kelas -> Siswa */}
      <div className="no-print bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
        <div className={`grid grid-cols-1 sm:grid-cols-2 ${isEditorSection ? 'lg:grid-cols-4' : 'lg:grid-cols-3'} gap-3`}>
          {section !== 'arsip' && (
            <>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  1. Tahun Pelajaran
                </label>
                <select
                  value={academicYear}
                  onChange={(e) => {
                    setIsDirty(false);
                    setAcademicYear(e.target.value);
                  }}
                  className="w-full px-3 py-2 text-sm font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 tabular-nums"
                >
                  {ACADEMIC_YEAR_OPTIONS.map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  2. Semester
                </label>
                <select
                  value={semester}
                  onChange={(e) => {
                    setIsDirty(false);
                    setSemester(e.target.value === '2' ? '2' : '1');
                  }}
                  className="w-full px-3 py-2 text-sm font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  <option value="1">1 (Ganjil) — Tanpa Kenaikan Kelas</option>
                  <option value="2">2 (Genap) — Dengan Kenaikan Kelas</option>
                </select>
              </div>
            </>
          )}

          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
              {section === 'arsip' ? 'Filter Kelas' : '3. Kelas / Rombel'}
            </label>
            <select
              value={selectedClass}
              disabled={!isAdmin}
              onChange={(e) => {
                setIsDirty(false);
                setSelectedClass(e.target.value);
              }}
              className="w-full px-3 py-2 text-sm font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 disabled:opacity-75"
            >
              {section === 'arsip' && isAdmin && <option value="Semua Kelas">Semua Kelas</option>}
              {classOptions.map((cls) => (
                <option key={cls} value={cls}>
                  {cls}
                </option>
              ))}
            </select>
          </div>

          {isEditorSection && (
            <div>
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                4. Pilih Siswa ({students.length} siswa)
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => goToStudent(-1)}
                  disabled={selectedStudentIdx <= 0}
                  className="p-2 border border-slate-200 dark:border-slate-700 rounded-lg bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                  title="Siswa sebelumnya"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <select
                  value={selectedStudentId}
                  onChange={(e) => {
                    setIsDirty(false);
                    setSelectedStudentId(e.target.value);
                  }}
                  className="flex-1 min-w-0 px-2.5 py-2 text-sm font-medium bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                >
                  {students.length === 0 ? (
                    <option value="">Belum ada siswa</option>
                  ) : (
                    students.map((st, idx) => {
                      const rec = raporByStudentId[st.id];
                      const mark = rec?.status === 'final' ? ' [Final]' : rec ? ' [Draft]' : '';
                      return (
                        <option key={st.id} value={st.id}>
                          {idx + 1}. {st.name}
                          {mark}
                        </option>
                      );
                    })
                  )}
                </select>
                <button
                  type="button"
                  onClick={() => goToStudent(1)}
                  disabled={selectedStudentIdx === -1 || selectedStudentIdx >= students.length - 1}
                  className="p-2 border border-slate-200 dark:border-slate-700 rounded-lg bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                  title="Siswa berikutnya"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {section === 'arsip' && (
            <div className="lg:col-span-2">
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Cari Arsip (Nama / NISN / Tahun)
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Ketik nama siswa, NISN, atau tahun pelajaran..."
                  className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                />
              </div>
            </div>
          )}
        </div>

        {/* Status Bar Siswa Aktif pada mode Editor */}
        {isEditorSection && draft && (
          <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {draft.studentName}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">NISN: {formatNisnClean(draft.nisn)}</span>
              <span aria-hidden="true">·</span>
              <span>
                Status:{' '}
                <strong
                  className={
                    draft.status === 'final'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : storedRaporForSelected
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-600 dark:text-slate-400'
                  }
                >
                  {draft.status === 'final'
                    ? 'Final (Terkunci)'
                    : storedRaporForSelected
                      ? 'Draft Tersimpan'
                      : 'Belum Disimpan'}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">Kelengkapan {currentCompleteness.percent}%</span>
              {isDirty && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-600 dark:text-amber-400 font-medium">
                    Ada perubahan belum disimpan
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {draft.history && draft.history.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHistoryModal(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                >
                  <History className="w-3.5 h-3.5" />
                  <span>Riwayat ({draft.history.length})</span>
                </button>
              )}

              {isLocked ? (
                <button
                  type="button"
                  onClick={() => setConfirmModal({ type: 'reopen', record: draft })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-md cursor-pointer"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Buka Kembali untuk Edit</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handleSave(true)}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 rounded-md cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Simpan Draft</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSave(false)}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-md cursor-pointer disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    <span>Simpan</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openFinalizeConfirm(draft)}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-md cursor-pointer disabled:opacity-50"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Finalisasi Rapor</span>
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Notifikasi Toast */}
      {toast && (
        <div
          className={`no-print flex items-center gap-2.5 px-4 py-3 rounded-lg text-sm font-medium border ${
            toast.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
              : toast.type === 'error'
                ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* ================================================================= */}
      {/* 1. DASHBOARD RAPOR                                                */}
      {/* ================================================================= */}
      {section === 'dashboard' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Siswa di {selectedClass}</p>
              <p className="text-3xl font-bold text-slate-900 dark:text-slate-100 tabular-nums mt-1">
                {stats.total}
              </p>
              <p className="text-xs text-slate-400 mt-1">Urut abjad A–Z</p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Draft Tersimpan</p>
              <p className="text-3xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1">
                {stats.draftCount}
              </p>
              <p className="text-xs text-slate-400 mt-1">Belum diisi: {stats.emptyCount}</p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Rapor Final</p>
              <p className="text-3xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-1">
                {stats.finalCount}
              </p>
              <p className="text-xs text-slate-400 mt-1">Siap cetak &amp; diarsipkan</p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Rata-rata Kelengkapan</p>
              <p className="text-3xl font-bold text-indigo-600 dark:text-indigo-400 tabular-nums mt-1">
                {stats.avgProgress}%
              </p>
              <div className="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden mt-2">
                <div
                  className="h-full bg-indigo-600 transition-all"
                  style={{ width: `${stats.avgProgress}%` }}
                />
              </div>
            </div>
          </div>

          {/* Kesiapan Desain & Tanda Tangan */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1 text-sm">
              <h2 className="font-semibold text-slate-900 dark:text-slate-100">
                Kesiapan Dokumen Resmi — {selectedClass} (Sem. {semester === '2' ? 'Genap' : 'Ganjil'} {academicYear})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Logo Sekolah:{' '}
                <strong className={settings.logo.imageUrl ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}>
                  {settings.logo.imageUrl ? 'Terpasang' : 'Belum diunggah'}
                </strong>
                {' · '}
                Watermark:{' '}
                <strong className="text-slate-700 dark:text-slate-200">
                  {settings.watermark.enabled && settings.watermark.type !== 'none' ? 'Aktif' : 'Nonaktif'}
                </strong>
                {' · '}
                TTD Wali Kelas:{' '}
                <strong className={activeSignatures.wali?.imageUrl ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}>
                  {activeSignatures.wali?.imageUrl ? 'Terpasang' : 'Belum diunggah'}
                </strong>
                {' · '}
                TTD Kepala Sekolah:{' '}
                <strong className={activeSignatures.principal?.imageUrl ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-600'}>
                  {activeSignatures.principal?.imageUrl ? 'Terpasang' : 'Belum diunggah'}
                </strong>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => navigate(`${basePath}/nilai`)}
                className="px-4 py-2 text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg cursor-pointer whitespace-nowrap"
              >
                Mulai / Lanjutkan Pengisian
              </button>
              <button
                type="button"
                onClick={() => navigate(`${basePath}/cetak`)}
                className="px-4 py-2 text-sm font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 rounded-lg cursor-pointer whitespace-nowrap"
              >
                Pratinjau &amp; Cetak
              </button>
            </div>
          </div>

          {/* Akses Cepat Langkah Pengisian */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(
              [
                { to: 'data', title: 'Data Rapor Siswa', desc: 'Lihat daftar seluruh siswa, status draft/final & unduh PDF' },
                { to: 'nilai', title: 'Input Nilai Mapel', desc: 'Kompetensi Dasar, Muatan Lokal & Ciri Khusus PAI' },
                { to: 'kehadiran', title: 'Kehadiran Siswa', desc: 'Sakit, Izin, Alpa atau tarik dari data presensi' },
                { to: 'akhlak', title: 'Akhlak & Karakter', desc: 'Sikap, kedisiplinan, tanggung jawab & kesopanan' },
                { to: 'hafalan', title: "Hafalan Al-Qur'an", desc: 'Kelancaran, tajwid, makhraj, adab & kebersihan' },
                { to: 'catatan', title: 'Catatan Wali Kelas', desc: 'Tulis catatan perkembangan & detail pengesahan' },
                {
                  to: 'kenaikan',
                  title: 'Keputusan Kenaikan',
                  desc: semester === '2' ? 'Aktif untuk Semester 2 (Genap)' : 'Hanya aktif pada Semester 2 (Genap)',
                },
                { to: 'arsip', title: 'Arsip Rapor', desc: 'Dokumen final terlindungi snapshot tanda tangan' },
              ] as Array<{ to: RaporSection; title: string; desc: string }>
            ).map((card) => (
              <button
                key={card.to}
                type="button"
                onClick={() => navigate(`${basePath}/${card.to}`)}
                className="text-left p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-400 dark:hover:border-indigo-600 rounded-xl transition-colors cursor-pointer"
              >
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {card.title}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                  {card.desc}
                </p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* 2. DATA RAPOR SISWA                                               */}
      {/* ================================================================= */}
      {section === 'data' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari nama siswa atau NISN..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
              />
            </div>

            <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
              {(
                [
                  { id: 'all', label: `Semua (${students.length})` },
                  { id: 'empty', label: `Kosong (${stats.emptyCount})` },
                  { id: 'draft', label: `Draft (${stats.draftCount})` },
                  { id: 'final', label: `Final (${stats.finalCount})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`px-2.5 py-1.5 rounded-md font-medium cursor-pointer whitespace-nowrap ${
                    statusFilter === f.id
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-400">
                  <th className="px-4 py-3 w-12 text-center">No</th>
                  <th className="px-4 py-3">Nama Siswa</th>
                  <th className="px-4 py-3">NISN / No. Induk</th>
                  <th className="px-4 py-3 text-center">Mapel Terisi</th>
                  <th className="px-4 py-3 text-center">Rata KD / CK</th>
                  <th className="px-4 py-3 text-center">Status</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {loadingStudents ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
                      Memuat daftar siswa {selectedClass}...
                    </td>
                  </tr>
                ) : filteredStudentRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                      Tidak ada data siswa ditemukan untuk filter ini.
                    </td>
                  </tr>
                ) : (
                  filteredStudentRows.map(({ st, absenUrut, rec, evalInfo, totKD, totCK, status }) => (
                    <tr
                      key={st.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="px-4 py-3 text-center tabular-nums text-slate-500">
                        {absenUrut}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                        {st.name}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                        {formatNisnClean(st.nisn)}
                        {(rec?.nomorInduk || st.nomorInduk) && (
                          <span className="block text-slate-400">
                            NI: {rec?.nomorInduk || st.nomorInduk}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center text-xs tabular-nums text-slate-600 dark:text-slate-300">
                        KD {evalInfo.kdFilled}/{evalInfo.kdTotal} · CK {evalInfo.ckFilled}/{evalInfo.ckTotal}
                      </td>
                      <td className="px-4 py-3 text-center text-xs tabular-nums font-medium text-slate-800 dark:text-slate-200">
                        {totKD?.avgNilai !== null && totKD?.avgNilai !== undefined
                          ? formatSummaryScoreId(totKD.avgNilai)
                          : '-'}{' '}
                        /{' '}
                        {totCK?.avgNilai !== null && totCK?.avgNilai !== undefined
                          ? formatSummaryScoreId(totCK.avgNilai)
                          : '-'}
                      </td>
                      <td className="px-4 py-3 text-center text-xs">
                        {status === 'final' ? (
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            Final · 100%
                          </span>
                        ) : status === 'draft' ? (
                          <span className="font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                            Draft · {evalInfo.percent}%
                          </span>
                        ) : (
                          <span className="text-slate-400">Belum diisi</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => jumpToEditStudent(st.id, 'nilai')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 rounded-md cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>{rec ? (status === 'final' ? 'Lihat' : 'Lanjutkan') : 'Isi Rapor'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => jumpToEditStudent(st.id, 'cetak')}
                            className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                            title="Pratinjau & Cetak"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          {rec && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleDownloadPdf(rec, paperSize)}
                                disabled={downloadingPdf}
                                className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                                title={`Unduh PDF ${paperSize}`}
                              >
                                <Download className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmModal({ type: 'delete', record: rec })}
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-md cursor-pointer"
                                title="Hapus data rapor"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* EMPTY STATE JIKA BELUM ADA SISWA */}
      {isEditorSection && !loadingStudents && students.length === 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-2">
          <p className="text-base font-semibold text-slate-800 dark:text-slate-100">
            Belum ada siswa terdaftar di {selectedClass}
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Tambahkan atau impor data siswa pada menu Data Siswa terlebih dahulu agar dapat mengisi rapor.
          </p>
        </div>
      )}

      {/* ================================================================= */}
      {/* 3. INPUT NILAI MATA PELAJARAN                                     */}
      {/* ================================================================= */}
      {section === 'nilai' && draft && (
        <div className="space-y-5">
          {/* Identitas Siswa Ringkas + Nomor Induk */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Nama Siswa</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                {draft.studentName}
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">NISN</span>
              <span className="font-medium text-slate-800 dark:text-slate-200 text-sm tabular-nums">
                {formatNisnClean(draft.nisn)}
              </span>
            </div>
            <div>
              <label className="text-slate-500 dark:text-slate-400 block mb-0.5">
                Nomor Induk (NIS)
              </label>
              <input
                type="text"
                disabled={isLocked}
                value={draft.nomorInduk}
                onChange={(e) => updateDraft((p) => ({ ...p, nomorInduk: e.target.value }))}
                placeholder="Isi nomor induk"
                className="w-full px-2.5 py-1 text-sm tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md disabled:opacity-60"
              />
            </div>
            <div className="flex flex-col items-start md:items-end justify-end gap-1">
              <button
                type="button"
                disabled={isLocked || pulling}
                onClick={handlePullGrades}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 rounded-lg cursor-pointer disabled:opacity-50"
              >
                {pulling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>Sinkron Ulang Semua Nilai</span>
              </button>
              <span className="text-[11px] text-emerald-700 dark:text-emerald-400">
                Otomatis terisi rata-rata semua nilai (Tugas, UH, PTS, PAS) · maks 2 desimal
              </span>
            </div>
          </div>

          {/* Tabel A: Pengembangan Kompetensi Dasar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                A. Pengembangan Kompetensi Dasar
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                Rentang nilai 0 – 100 (kosongkan jika mapel belum dinilai)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="px-3 py-2.5 w-12 text-center border-r border-slate-200 dark:border-slate-800">No</th>
                    <th className="px-3 py-2.5 border-r border-slate-200 dark:border-slate-800">Mata Pelajaran</th>
                    <th className="px-2 py-2.5 w-24 text-center border-r border-slate-200 dark:border-slate-800">KKM</th>
                    <th className="px-2 py-2.5 w-28 text-center border-r border-slate-200 dark:border-slate-800">Nilai Angka</th>
                    <th className="px-2 py-2.5 w-20 text-center border-r border-slate-200 dark:border-slate-800">Predikat</th>
                    <th className="px-2 py-2.5 w-28 text-center">Rata-rata Kelas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {settings.kompetensiDasar.map((item, idx) => {
                    if (item.isGroup && item.children && item.children.length > 0) {
                      return (
                        <React.Fragment key={item.id}>
                          <tr className="bg-slate-50/50 dark:bg-slate-950/40">
                            <td className="px-3 py-2 text-center tabular-nums border-r border-slate-200 dark:border-slate-800 font-medium">
                              {idx + 1}
                            </td>
                            <td colSpan={5} className="px-3 py-2 font-medium text-slate-800 dark:text-slate-200">
                              {item.name}
                            </td>
                          </tr>
                          {item.children.map((ch) => (
                            <tr key={ch.id}>
                              <td className="px-3 py-1.5 border-r border-slate-200 dark:border-slate-800" />
                              <td className="px-3 py-1.5 pl-6 border-r border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300">
                                {ch.label}. {ch.name}
                              </td>
                              {renderScoreInput('kd', ch.id, ch.defaultKkm)}
                            </tr>
                          ))}
                        </React.Fragment>
                      );
                    }
                    return (
                      <tr key={item.id}>
                        <td className="px-3 py-1.5 text-center tabular-nums border-r border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-1.5 border-r border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200">
                          {item.name}
                        </td>
                        {renderScoreInput('kd', item.id, item.defaultKkm)}
                      </tr>
                    );
                  })}

                  <tr className="bg-slate-50 dark:bg-slate-950 font-semibold text-sm border-t border-slate-200 dark:border-slate-700">
                    <td colSpan={2} className="px-3 py-2.5 text-center border-r border-slate-200 dark:border-slate-800">
                      Jumlah
                    </td>
                    <td className="border-r border-slate-200 dark:border-slate-800" />
                    <td className="px-2 py-2.5 text-center tabular-nums border-r border-slate-200 dark:border-slate-800">
                      {formatSummaryScoreId(totalsKD?.sumNilai)}
                    </td>
                    <td className="border-r border-slate-200 dark:border-slate-800" />
                    <td className="px-2 py-2.5 text-center tabular-nums">
                      {formatSummaryScoreId(totalsKD?.sumClassAvg)}
                    </td>
                  </tr>
                  <tr className="bg-slate-50 dark:bg-slate-950 font-semibold text-sm">
                    <td colSpan={2} className="px-3 py-2.5 text-center border-r border-slate-200 dark:border-slate-800">
                      Rata-rata
                    </td>
                    <td className="border-r border-slate-200 dark:border-slate-800" />
                    <td className="px-2 py-2.5 text-center tabular-nums border-r border-slate-200 dark:border-slate-800">
                      {formatSummaryScoreId(totalsKD?.avgNilai)}
                    </td>
                    <td className="px-2 py-2.5 text-center border-r border-slate-200 dark:border-slate-800">
                      {totalsKD?.avgPredikat || '-'}
                    </td>
                    <td className="px-2 py-2.5 text-center tabular-nums">
                      {formatSummaryScoreId(totalsKD?.avgClassAvg)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Tabel B: Mata Pelajaran Ciri Khusus */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                B. Mata Pelajaran Ciri Khusus (Pendidikan Agama Islam &amp; Budi Pekerti)
              </h2>
              <Link
                to={`${basePath}/desain`}
                className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Kelola Master Mapel
              </Link>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="px-3 py-2.5 w-12 text-center border-r border-slate-200 dark:border-slate-800">No</th>
                    <th className="px-3 py-2.5 border-r border-slate-200 dark:border-slate-800">Mata Pelajaran</th>
                    <th className="px-2 py-2.5 w-24 text-center border-r border-slate-200 dark:border-slate-800">KKM</th>
                    <th className="px-2 py-2.5 w-28 text-center border-r border-slate-200 dark:border-slate-800">Nilai Angka</th>
                    <th className="px-2 py-2.5 w-20 text-center border-r border-slate-200 dark:border-slate-800">Predikat</th>
                    <th className="px-2 py-2.5 w-28 text-center">Rata-rata Kelas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                  {settings.ciriKhusus.map((item, idx) => (
                    <tr key={item.id}>
                      <td className="px-3 py-1.5 text-center tabular-nums border-r border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                        {idx + 1}
                      </td>
                      <td className="px-3 py-1.5 border-r border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200">
                        {item.name}
                      </td>
                      {renderScoreInput('ck', item.id, item.defaultKkm)}
                    </tr>
                  ))}

                  <tr className="bg-slate-50 dark:bg-slate-950 font-semibold text-sm border-t border-slate-200 dark:border-slate-700">
                    <td colSpan={2} className="px-3 py-2.5 text-center border-r border-slate-200 dark:border-slate-800">
                      Jumlah
                    </td>
                    <td className="border-r border-slate-200 dark:border-slate-800" />
                    <td className="px-2 py-2.5 text-center tabular-nums border-r border-slate-200 dark:border-slate-800">
                      {formatSummaryScoreId(totalsCK?.sumNilai)}
                    </td>
                    <td className="border-r border-slate-200 dark:border-slate-800" />
                    <td className="px-2 py-2.5 text-center tabular-nums">
                      {formatSummaryScoreId(totalsCK?.sumClassAvg)}
                    </td>
                  </tr>
                  <tr className="bg-slate-50 dark:bg-slate-950 font-semibold text-sm">
                    <td colSpan={2} className="px-3 py-2.5 text-center border-r border-slate-200 dark:border-slate-800">
                      Rata-rata
                    </td>
                    <td className="border-r border-slate-200 dark:border-slate-800" />
                    <td className="px-2 py-2.5 text-center tabular-nums border-r border-slate-200 dark:border-slate-800">
                      {formatSummaryScoreId(totalsCK?.avgNilai)}
                    </td>
                    <td className="px-2 py-2.5 text-center border-r border-slate-200 dark:border-slate-800">
                      {totalsCK?.avgPredikat || '-'}
                    </td>
                    <td className="px-2 py-2.5 text-center tabular-nums">
                      {formatSummaryScoreId(totalsCK?.avgClassAvg)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex justify-between items-center">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Ketentuan Predikat:{' '}
              {settings.predicateRules.map((r) => `${r.grade} ≥ ${r.minScore}`).join(' · ')}
            </span>
            <button
              type="button"
              onClick={() => navigate(`${basePath}/kehadiran`)}
              className="inline-flex items-center gap-1 text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              <span>Lanjut ke Kehadiran</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* 4. KEHADIRAN SISWA                                                */}
      {/* ================================================================= */}
      {section === 'kehadiran' && draft && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 md:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Rekap Ketidakhadiran — {draft.studentName}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Jumlah hari Sakit, Izin, dan Alpa selama Semester {semester === '2' ? 'Genap' : 'Ganjil'} {academicYear}.
              </p>
            </div>
            <button
              type="button"
              disabled={isLocked || pulling}
              onClick={handlePullAttendance}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 rounded-lg cursor-pointer disabled:opacity-50"
            >
              {pulling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              <span>Tarik Otomatis dari Absensi</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {(
              [
                { key: 'sakit', label: 'Sakit (hari)' },
                { key: 'izin', label: 'Izin (hari)' },
                { key: 'alpa', label: 'Tanpa Keterangan / Alpa (hari)' },
              ] as const
            ).map((item) => (
              <div
                key={item.key}
                className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
              >
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">
                  {item.label}
                </label>
                <input
                  type="number"
                  min={0}
                  max={200}
                  disabled={isLocked}
                  placeholder="0"
                  value={draft.kehadiran?.[item.key] ?? ''}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    updateDraft((p) => ({
                      ...p,
                      kehadiran: {
                        ...p.kehadiran,
                        [item.key]: v === '' ? '' : Math.max(0, parseInt(v, 10) || 0),
                      },
                    }));
                  }}
                  className="w-full px-3.5 py-2.5 text-xl font-bold tabular-nums text-center bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-60"
                />
              </div>
            ))}
          </div>

          <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => navigate(`${basePath}/nilai`)}
              className="inline-flex items-center gap-1 text-sm text-slate-600 dark:text-slate-400 hover:underline cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" /> Kembali ke Nilai
            </button>
            <button
              type="button"
              onClick={() => navigate(`${basePath}/akhlak`)}
              className="inline-flex items-center gap-1 text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              Lanjut ke Akhlak <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* 5. PENILAIAN AKHLAK DAN KARAKTER                                  */}
      {/* ================================================================= */}
      {section === 'akhlak' && draft && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 md:p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Penilaian Akhlak &amp; Karakter — {draft.studentName}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Pilih predikat untuk setiap aspek akhlak ({settings.aspectPredicates.map((p) => `${p.code} = ${p.label}`).join(', ')}).
            </p>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            {settings.akhlakAspects.map((asp) => {
              const current = draft.akhlak?.[asp] || '';
              return (
                <div
                  key={asp}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5"
                >
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-100">
                    {asp}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {settings.aspectPredicates.map((pred) => (
                      <button
                        key={pred.code}
                        type="button"
                        disabled={isLocked}
                        onClick={() =>
                          updateDraft((p) => ({
                            ...p,
                            akhlak: { ...p.akhlak, [asp]: current === pred.code ? '' : pred.code },
                          }))
                        }
                        className={`px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
                          current === pred.code
                            ? 'bg-indigo-600 border-indigo-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {pred.code} · {pred.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => navigate(`${basePath}/kehadiran`)}
              className="inline-flex items-center gap-1 text-sm text-slate-600 dark:text-slate-400 hover:underline cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" /> Kembali ke Kehadiran
            </button>
            <button
              type="button"
              onClick={() => navigate(`${basePath}/hafalan`)}
              className="inline-flex items-center gap-1 text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              Lanjut ke Hafalan Al-Qur&apos;an <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* 6. PENILAIAN HAFALAN AL-QUR'AN                                    */}
      {/* ================================================================= */}
      {section === 'hafalan' && draft && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 md:p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Penguasaan Hafalan Al-Qur&apos;an — {draft.studentName}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Pilih predikat kelancaran, tajwid, makhraj, adab membaca{settings.includeKebersihan ? ', serta kebersihan & kerapian' : ''}.
            </p>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            {activeHafalanAspects.map((asp) => {
              const current = draft.hafalan?.[asp] || '';
              return (
                <div
                  key={asp}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3.5"
                >
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-100">
                    {asp}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {settings.aspectPredicates.map((pred) => (
                      <button
                        key={pred.code}
                        type="button"
                        disabled={isLocked}
                        onClick={() =>
                          updateDraft((p) => ({
                            ...p,
                            hafalan: { ...p.hafalan, [asp]: current === pred.code ? '' : pred.code },
                          }))
                        }
                        className={`px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer disabled:opacity-60 ${
                          current === pred.code
                            ? 'bg-indigo-600 border-indigo-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {pred.code} · {pred.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => navigate(`${basePath}/akhlak`)}
              className="inline-flex items-center gap-1 text-sm text-slate-600 dark:text-slate-400 hover:underline cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" /> Kembali ke Akhlak
            </button>
            <button
              type="button"
              onClick={() => navigate(`${basePath}/catatan`)}
              className="inline-flex items-center gap-1 text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              Lanjut ke Catatan Wali Kelas <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* 7. CATATAN WALI KELAS & PENGESAHAN                                */}
      {/* ================================================================= */}
      {section === 'catatan' && draft && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 md:p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                D. Catatan Wali Kelas — {draft.studentName}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Tulis catatan perkembangan siswa. Dapat diedit kapan saja sebelum rapor difinalisasi.
              </p>
            </div>

            <textarea
              rows={4}
              disabled={isLocked}
              value={draft.catatanWaliKelas}
              onChange={(e) => updateDraft((p) => ({ ...p, catatanWaliKelas: e.target.value }))}
              placeholder="Contoh: Alhamdulillah, Ananda menunjukkan perkembangan yang baik. Terus berlatih dan semangat belajar agar memperoleh hasil yang lebih optimal. Barakallahu fiik."
              className="w-full px-4 py-3 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-60"
            />

            {!isLocked && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Klik salah satu saran kalimat untuk mengisi cepat:
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {SAMPLE_WALI_NOTES.map((txt, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => updateDraft((p) => ({ ...p, catatanWaliKelas: txt }))}
                      className="text-left p-2.5 text-xs italic text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 border border-slate-200 dark:border-slate-800 rounded-lg cursor-pointer transition-colors"
                    >
                      &ldquo;{txt}&rdquo;
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Bagian G. Pengesahan */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 md:p-6 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Data Pengesahan &amp; Tanda Tangan
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Otomatis mengambil data dari Pengaturan Desain &amp; Pengaturan Tanda Tangan. Dapat disesuaikan per rapor jika perlu.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Tempat Penerbitan
                </label>
                <input
                  type="text"
                  disabled={isLocked}
                  value={draft.pengesahan.tempat}
                  onChange={(e) =>
                    updateDraft((p) => ({
                      ...p,
                      pengesahan: { ...p.pengesahan, tempat: e.target.value },
                    }))
                  }
                  placeholder="Kotayasa"
                  className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Tanggal Penerbitan
                </label>
                <input
                  type="date"
                  disabled={isLocked}
                  value={draft.pengesahan.tanggal}
                  onChange={(e) =>
                    updateDraft((p) => ({
                      ...p,
                      pengesahan: { ...p.pengesahan, tanggal: e.target.value },
                    }))
                  }
                  className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Nama Orang Tua / Wali Murid (Opsional)
                </label>
                <input
                  type="text"
                  disabled={isLocked}
                  value={draft.pengesahan.namaOrangTua}
                  onChange={(e) =>
                    updateDraft((p) => ({
                      ...p,
                      pengesahan: { ...p.pengesahan, namaOrangTua: e.target.value },
                    }))
                  }
                  placeholder="Kosongkan untuk diisi manual"
                  className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Nama Wali Kelas
                </label>
                <input
                  type="text"
                  disabled={isLocked}
                  value={draft.pengesahan.namaWaliKelas}
                  onChange={(e) =>
                    updateDraft((p) => ({
                      ...p,
                      pengesahan: { ...p.pengesahan, namaWaliKelas: e.target.value },
                    }))
                  }
                  placeholder="Nama Wali Kelas, S.Pd."
                  className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  NIP Wali Kelas (Opsional)
                </label>
                <input
                  type="text"
                  disabled={isLocked}
                  value={draft.pengesahan.nipWaliKelas}
                  onChange={(e) =>
                    updateDraft((p) => ({
                      ...p,
                      pengesahan: { ...p.pengesahan, nipWaliKelas: e.target.value },
                    }))
                  }
                  className="w-full px-3 py-2 text-sm tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-60"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Nama Kepala Sekolah / Madrasah
                </label>
                <input
                  type="text"
                  disabled={isLocked}
                  value={draft.pengesahan.namaKepalaSekolah}
                  onChange={(e) =>
                    updateDraft((p) => ({
                      ...p,
                      pengesahan: { ...p.pengesahan, namaKepalaSekolah: e.target.value },
                    }))
                  }
                  placeholder="Nama Kepala Sekolah, S.Pd."
                  className="w-full px-3 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-60"
                />
              </div>
            </div>

            <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => navigate(`${basePath}/hafalan`)}
                className="inline-flex items-center gap-1 text-sm text-slate-600 dark:text-slate-400 hover:underline cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" /> Kembali ke Hafalan
              </button>
              <button
                type="button"
                onClick={() => navigate(`${basePath}/${semester === '2' ? 'kenaikan' : 'cetak'}`)}
                className="inline-flex items-center gap-1 text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
              >
                {semester === '2' ? 'Lanjut ke Keputusan Kenaikan' : 'Lanjut ke Pratinjau & Cetak'}{' '}
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* 8. KEPUTUSAN KENAIKAN KELAS (KHUSUS SEMESTER 2 / GENAP)           */}
      {/* ================================================================= */}
      {section === 'kenaikan' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          {semester === '1' ? (
            <div className="max-w-lg mx-auto py-8 text-center space-y-3">
              <Award className="w-10 h-10 text-slate-400 mx-auto" />
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Tidak Berlaku untuk Semester 1 (Ganjil)
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                Sesuai ketentuan rapor sekolah, bagian Keputusan Kenaikan Kelas hanya tersedia dan dicetak pada <strong>Semester 2 (Genap)</strong>. Rapor Semester Ganjil otomatis menyesuaikan tata letak tanpa ruang kosong.
              </p>
              <div className="flex justify-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsDirty(false);
                    setSemester('2');
                  }}
                  className="px-4 py-2 text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg cursor-pointer"
                >
                  Pindah ke Semester 2 (Genap)
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`${basePath}/cetak`)}
                  className="px-4 py-2 text-sm font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-lg cursor-pointer"
                >
                  Pratinjau Rapor Sem. 1
                </button>
              </div>
            </div>
          ) : draft ? (
            <div className="space-y-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  E. Keputusan Kenaikan Kelas (Semester 2 / Genap) — {draft.studentName}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Tentukan status kenaikan kelas, kelas tujuan, dan keterangan tambahan untuk dicetak pada rapor Semester 2.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() =>
                    updateDraft((p) => ({
                      ...p,
                      keputusan: {
                        ...p.keputusan,
                        status: 'naik',
                        kelasTujuan: p.keputusan.kelasTujuan || suggestNextClass(p.classId),
                      },
                    }))
                  }
                  className={`p-4 text-left rounded-xl border transition-colors cursor-pointer disabled:opacity-60 ${
                    draft.keputusan.status === 'naik'
                      ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="w-4 h-4 rounded-full border-2 border-slate-700 dark:border-slate-300 flex items-center justify-center">
                      {draft.keputusan.status === 'naik' && (
                        <span className="w-2 h-2 rounded-full bg-indigo-600" />
                      )}
                    </span>
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Naik Kelas
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 pl-6">
                    Siswa dinyatakan naik ke tingkat kelas berikutnya / lulus.
                  </p>
                </button>

                <button
                  type="button"
                  disabled={isLocked}
                  onClick={() =>
                    updateDraft((p) => ({
                      ...p,
                      keputusan: {
                        ...p.keputusan,
                        status: 'tinggal',
                        kelasTujuan: p.classId,
                      },
                    }))
                  }
                  className={`p-4 text-left rounded-xl border transition-colors cursor-pointer disabled:opacity-60 ${
                    draft.keputusan.status === 'tinggal'
                      ? 'border-rose-600 bg-rose-50/70 dark:bg-rose-950/40'
                      : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="w-4 h-4 rounded-full border-2 border-slate-700 dark:border-slate-300 flex items-center justify-center">
                      {draft.keputusan.status === 'tinggal' && (
                        <span className="w-2 h-2 rounded-full bg-rose-600" />
                      )}
                    </span>
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Tinggal di Kelas
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 pl-6">
                    Siswa mengulang pembelajaran di kelas saat ini.
                  </p>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Kelas Tujuan
                  </label>
                  <input
                    type="text"
                    disabled={isLocked}
                    value={draft.keputusan.kelasTujuan}
                    onChange={(e) =>
                      updateDraft((p) => ({
                        ...p,
                        keputusan: { ...p.keputusan, kelasTujuan: e.target.value },
                      }))
                    }
                    placeholder={suggestNextClass(draft.classId) || 'Contoh: Kelas 2 A'}
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Keterangan Keputusan (Opsional)
                  </label>
                  <input
                    type="text"
                    disabled={isLocked}
                    value={draft.keputusan.keterangan}
                    onChange={(e) =>
                      updateDraft((p) => ({
                        ...p,
                        keputusan: { ...p.keputusan, keterangan: e.target.value },
                      }))
                    }
                    placeholder="Contoh: Baik / Dengan pendampingan"
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="flex justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => navigate(`${basePath}/catatan`)}
                  className="inline-flex items-center gap-1 text-sm text-slate-600 dark:text-slate-400 hover:underline cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" /> Kembali ke Catatan
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`${basePath}/cetak`)}
                  className="inline-flex items-center gap-1 text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                >
                  Lanjut ke Pratinjau &amp; Cetak <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* ================================================================= */}
      {/* 9. PRATINJAU DAN CETAK RAPOR (A4 & F4)                            */}
      {/* ================================================================= */}
      {section === 'cetak' && draft && (
        <div className="space-y-4">
          <div className="no-print bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {/* Pilihan Ukuran Kertas */}
              <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setPaperSize('A4')}
                  className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer ${
                    paperSize === 'A4'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  A4 (210 × 297 mm)
                </button>
                <button
                  type="button"
                  onClick={() => setPaperSize('F4')}
                  className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer ${
                    paperSize === 'F4'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  F4 (210 × 330 mm)
                </button>
              </div>

              {/* Zoom */}
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <span>Zoom</span>
                <input
                  type="range"
                  min={40}
                  max={105}
                  step={5}
                  value={Math.round(previewScale * 100)}
                  onChange={(e) => setPreviewScale(Number(e.target.value) / 100)}
                  className="w-24 accent-indigo-600"
                />
                <span className="tabular-nums w-9">{Math.round(previewScale * 100)}%</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleDirectPrint(paperSize)}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-4 h-4" />
                <span>Cetak Langsung</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownloadPdf(draft, paperSize)}
                disabled={downloadingPdf}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg cursor-pointer whitespace-nowrap"
              >
                {downloadingPdf ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>Unduh PDF ({paperSize})</span>
              </button>
            </div>
          </div>

          {/* Info template aktif */}
          <p className="no-print text-xs text-slate-500 dark:text-slate-400 text-center">
            Pratinjau identik dengan PDF vektor · Kertas <strong>{paperSize}</strong> Portrait · Template{' '}
            <strong>
              {draft.semester === '2'
                ? 'Semester 2 (Genap) — menampilkan E. Keputusan'
                : 'Semester 1 (Ganjil) — tanpa E. Keputusan'}
            </strong>
            {draft.status === 'final' && ' · Menggunakan arsip snapshot tanda tangan resmi'}
          </p>

          {/* Kanvas Pratinjau Kertas Rapor */}
          <div className="rapor-print-container overflow-x-auto py-4 px-2 bg-slate-200/70 dark:bg-slate-900/80 rounded-xl print:bg-white print:p-0 print:overflow-visible">
            <RaporDocumentView
              id="rapor-active-print-sheet"
              record={draft}
              settings={settings}
              classAvgKD={classAverages.kd}
              classAvgCK={classAverages.ck}
              waliSignature={activeSignatures.wali}
              principalSignature={activeSignatures.principal}
              paperSize={paperSize}
              respectFinalSnapshot={true}
              scale={previewScale}
            />
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* 10. ARSIP RAPOR FINAL                                             */}
      {/* ================================================================= */}
      {section === 'arsip' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>
              Total <strong className="text-slate-900 dark:text-slate-100 tabular-nums">{filteredArchives.length}</strong> rapor final tersimpan permanen
            </span>
            <span>Arsip dilindungi snapshot logo &amp; tanda tangan saat finalisasi</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-400">
                  <th className="px-4 py-3">Siswa</th>
                  <th className="px-4 py-3">Kelas</th>
                  <th className="px-4 py-3">Periode</th>
                  <th className="px-4 py-3">Tanggal Finalisasi</th>
                  <th className="px-4 py-3 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {filteredArchives.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-12 text-center text-slate-500">
                      Belum ada rapor yang difinalisasi untuk filter ini.
                    </td>
                  </tr>
                ) : (
                  filteredArchives.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {rec.studentName}
                        </div>
                        <div className="text-xs text-slate-500 tabular-nums">
                          NISN: {formatNisnClean(rec.nisn)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-300">
                        {rec.classId}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                        {rec.academicYear} · Sem. {rec.semester === '2' ? '2 (Genap)' : '1 (Ganjil)'}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {rec.finalizedAt
                          ? `${formatIndonesianDate(rec.finalizedAt.slice(0, 10))} · ${rec.finalizedBy || ''}`
                          : '-'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex flex-wrap justify-end items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setArchivePreviewRecord(rec)}
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                          >
                            Pratinjau
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadPdf(rec, 'A4')}
                            disabled={downloadingPdf}
                            className="px-2.5 py-1.5 text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 rounded-md cursor-pointer"
                          >
                            PDF A4
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadPdf(rec, 'F4')}
                            disabled={downloadingPdf}
                            className="px-2.5 py-1.5 text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 rounded-md cursor-pointer"
                          >
                            PDF F4
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmModal({ type: 'refresh_snapshot', record: rec })}
                            className="p-1.5 text-slate-400 hover:text-indigo-600 rounded-md cursor-pointer"
                            title="Perbarui TTD/desain arsip secara resmi"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmModal({ type: 'reopen', record: rec })}
                            className="p-1.5 text-slate-400 hover:text-amber-600 rounded-md cursor-pointer"
                            title="Buka kembali ke Draft"
                          >
                            <Unlock className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmModal({ type: 'delete', record: rec })}
                            className="p-1.5 text-slate-400 hover:text-rose-600 rounded-md cursor-pointer"
                            title="Hapus arsip rapor"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL PRATINJAU ARSIP RAPOR                                       */}
      {/* ================================================================= */}
      {archivePreviewRecord && (
        <div className="no-print fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 md:p-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Arsip Rapor — {archivePreviewRecord.studentName} ({archivePreviewRecord.classId})
                </h3>
                <p className="text-xs text-slate-500">
                  {archivePreviewRecord.academicYear} · Semester{' '}
                  {archivePreviewRecord.semester === '2' ? 'Genap' : 'Ganjil'} · Snapshot Final
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPaperSize((p) => (p === 'A4' ? 'F4' : 'A4'))}
                  className="px-3 py-1.5 text-xs font-medium bg-slate-100 dark:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Kertas: {paperSize}
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadPdf(archivePreviewRecord, paperSize)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-indigo-600 text-white rounded-lg cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Unduh PDF {paperSize}
                </button>
                <button
                  type="button"
                  onClick={() => setArchivePreviewRecord(null)}
                  className="p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4 bg-slate-200/70 dark:bg-slate-950">
              <RaporDocumentView
                record={archivePreviewRecord}
                settings={settings}
                classAvgKD={
                  computeClassAverages(
                    [archivePreviewRecord],
                    archivePreviewRecord.finalSnapshot?.kompetensiDasar || settings.kompetensiDasar,
                    archivePreviewRecord.finalSnapshot?.ciriKhusus || settings.ciriKhusus
                  ).kd
                }
                classAvgCK={
                  computeClassAverages(
                    [archivePreviewRecord],
                    archivePreviewRecord.finalSnapshot?.kompetensiDasar || settings.kompetensiDasar,
                    archivePreviewRecord.finalSnapshot?.ciriKhusus || settings.ciriKhusus
                  ).ck
                }
                paperSize={paperSize}
                respectFinalSnapshot={true}
                scale={0.72}
              />
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL RIWAYAT PERUBAHAN NILAI                                     */}
      {/* ================================================================= */}
      {showHistoryModal && draft && (
        <div className="no-print fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full max-h-[80vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Riwayat Perubahan Rapor — {draft.studentName}
              </h3>
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {(draft.history || []).map((h, i) => (
                <div key={i} className="py-2.5 text-xs space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-100">
                      {h.actorName} ({h.actorRole})
                    </span>
                    <span className="text-slate-400 tabular-nums inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {new Date(h.timestamp).toLocaleString('id-ID')}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">{h.summary}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* MODAL KONFIRMASI (FINALISASI / REOPEN / REFRESH SNAPSHOT / HAPUS) */}
      {/* ================================================================= */}
      {confirmModal && (
        <div className="no-print fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {confirmModal.type === 'finalize' && 'Finalisasi & Arsipkan Rapor'}
              {confirmModal.type === 'reopen' && 'Buka Kembali Rapor Final'}
              {confirmModal.type === 'refresh_snapshot' && 'Perbarui Tanda Tangan & Desain Arsip'}
              {confirmModal.type === 'delete' && 'Hapus Data Rapor'}
            </h3>

            {confirmModal.type === 'finalize' && (
              <div className="space-y-3 text-sm text-slate-600 dark:text-slate-300">
                <p>
                  Rapor <strong>{confirmModal.record.studentName}</strong> (Semester{' '}
                  {confirmModal.record.semester === '2' ? 'Genap' : 'Ganjil'}{' '}
                  {confirmModal.record.academicYear}) akan dikunci dan menyimpan snapshot permanen atas logo, watermark, dan tanda tangan saat ini.
                </p>
                {confirmModal.missingItems && confirmModal.missingItems.length > 0 && (
                  <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                    <p className="font-semibold">Periksa kelengkapan sebelum finalisasi:</p>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {confirmModal.missingItems.map((m, idx) => (
                        <li key={idx}>{m}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {confirmModal.type === 'reopen' && (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Rapor <strong>{confirmModal.record.studentName}</strong> akan dikembalikan ke status <strong>Draft</strong> agar dapat disunting kembali. Riwayat pembukaan kembali akan dicatat otomatis.
              </p>
            )}

            {confirmModal.type === 'refresh_snapshot' && (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Ini akan memperbarui logo, identitas, watermark, dan tanda tangan pada arsip final{' '}
                <strong>{confirmModal.record.studentName}</strong> sesuai pengaturan terbaru saat ini. Nilai siswa tidak berubah.
              </p>
            )}

            {confirmModal.type === 'delete' && (
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Yakin ingin menghapus data rapor <strong>{confirmModal.record.studentName}</strong> ({confirmModal.record.academicYear} Sem. {confirmModal.record.semester}) secara permanen? Data siswa dan nilai di menu Penilaian utama tidak terhapus.
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmModal(null)}
                className="px-4 py-2 text-sm font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-lg cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={executeConfirmedAction}
                disabled={
                  saving ||
                  (confirmModal.type === 'finalize' &&
                    Boolean(confirmModal.missingItems?.some((m) => m.includes('di luar rentang'))))
                }
                className={`px-4 py-2 text-sm font-medium text-white rounded-lg cursor-pointer disabled:opacity-50 ${
                  confirmModal.type === 'delete'
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : confirmModal.type === 'reopen'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {saving
                  ? 'Memproses...'
                  : confirmModal.type === 'finalize'
                    ? confirmModal.missingItems && confirmModal.missingItems.length > 0
                      ? 'Tetap Finalisasi'
                      : 'Ya, Finalisasi'
                    : confirmModal.type === 'reopen'
                      ? 'Ya, Buka Kembali'
                      : confirmModal.type === 'refresh_snapshot'
                        ? 'Perbarui Arsip'
                        : 'Ya, Hapus'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
