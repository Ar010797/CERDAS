/**
 * Layanan Persistensi Firestore untuk Modul Rapor Siswa
 * Menggunakan database Firestore utama yang sudah aktif di aplikasi.
 * Koleksi yang digunakan:
 *  - rapor_settings/utama (Identitas, Logo, Watermark, Master Mapel, Predikat)
 *  - rapor_signatures/{key} (TTD Wali Kelas per kelas & Kepala Sekolah SD/MTs)
 *  - rapor_siswa/{year}__S{sem}__{studentId} (Dokumen rapor per siswa — cegah duplikasi)
 * Terhubung ke koleksi eksisting: students, grades, attendance, pengaturan_sekolah, mata_pelajaran
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { db } from './firebase';
import {
  DEFAULT_RAPOR_SETTINGS,
  RaporFinalSnapshot,
  RaporHistoryEntry,
  RaporRecord,
  RaporSemester,
  RaporSettingsData,
  RaporSignatureRecord,
  RaporStudentOption,
  buildRaporDocId,
  buildWaliSignatureDocId,
  flattenSubjectIds,
} from './raporTypes';
import { getClassVariants, isMtsClass, normalizeClassName } from './schoolClasses';

const RAPOR_SETTINGS_DOC = doc(db, 'rapor_settings', 'utama');
const SCHOOL_SETTINGS_DOC = doc(db, 'pengaturan_sekolah', 'utama');

/**
 * Gabungkan pengaturan rapor dengan fallback pengaturan_sekolah/utama yang sudah ada
 */
export function mergeRaporSettings(raw: any, schoolFallback?: any): RaporSettingsData {
  const base = DEFAULT_RAPOR_SETTINGS;
  const idRaw = raw?.identity || {};
  return {
    identity: {
      namaYayasan: idRaw.namaYayasan ?? schoolFallback?.namaYayasan ?? base.identity.namaYayasan,
      namaSekolah: idRaw.namaSekolah || schoolFallback?.namaSekolah || base.identity.namaSekolah,
      subLokasi: idRaw.subLokasi ?? base.identity.subLokasi,
      alamatSekolah:
        typeof idRaw.alamatSekolah === 'string' && idRaw.alamatSekolah.trim() !== ''
          ? idRaw.alamatSekolah
          : schoolFallback?.alamatSekolah || base.identity.alamatSekolah,
      // Nomor telepon ditiadakan pada kop rapor sesuai ketentuan sekolah
      nomorTelepon: '',
      emailSekolah: idRaw.emailSekolah ?? schoolFallback?.emailSekolah ?? base.identity.emailSekolah,
      slogan: idRaw.slogan ?? base.identity.slogan,
      tempatPenerbitan: idRaw.tempatPenerbitan || base.identity.tempatPenerbitan,
      tanggalPenerbitanGanjil: idRaw.tanggalPenerbitanGanjil || '',
      tanggalPenerbitanGenap: idRaw.tanggalPenerbitanGenap || '',
      defaultAcademicYear:
        idRaw.defaultAcademicYear || schoolFallback?.academicYear || schoolFallback?.tahunAjaran || base.identity.defaultAcademicYear,
      defaultSemester:
        idRaw.defaultSemester === '2'
          ? '2'
          : idRaw.defaultSemester === '1'
            ? '1'
            : String(schoolFallback?.semester || '').toLowerCase().includes('genap')
              ? '2'
              : '1',
    },
    logo: {
      ...base.logo,
      ...(raw?.logo || {}),
    },
    watermark: {
      ...base.watermark,
      ...(raw?.watermark || {}),
      colorMode: raw?.watermark?.colorMode || base.watermark.colorMode || 'original',
    },
    kompetensiDasar:
      Array.isArray(raw?.kompetensiDasar) && raw.kompetensiDasar.length > 0
        ? raw.kompetensiDasar
        : base.kompetensiDasar,
    ciriKhusus:
      Array.isArray(raw?.ciriKhusus) && raw.ciriKhusus.length > 0
        ? raw.ciriKhusus
        : base.ciriKhusus,
    akhlakAspects:
      Array.isArray(raw?.akhlakAspects) && raw.akhlakAspects.length > 0
        ? raw.akhlakAspects
        : base.akhlakAspects,
    hafalanAspects:
      Array.isArray(raw?.hafalanAspects) && raw.hafalanAspects.length > 0
        ? raw.hafalanAspects
        : base.hafalanAspects,
    includeKebersihan:
      typeof raw?.includeKebersihan === 'boolean' ? raw.includeKebersihan : base.includeKebersihan,
    predicateRules:
      Array.isArray(raw?.predicateRules) && raw.predicateRules.length > 0
        ? raw.predicateRules
        : base.predicateRules,
    aspectPredicates:
      Array.isArray(raw?.aspectPredicates) && raw.aspectPredicates.length > 0
        ? raw.aspectPredicates
        : base.aspectPredicates,
    updatedAt: raw?.updatedAt,
    updatedBy: raw?.updatedBy,
  };
}

/**
 * Listener realtime pengaturan rapor (tersinkronisasi antar perangkat)
 */
export function subscribeRaporSettings(
  onChange: (settings: RaporSettingsData, schoolRaw: any) => void
): () => void {
  let raporRaw: any = null;
  let schoolRaw: any = null;

  const emit = () => {
    onChange(mergeRaporSettings(raporRaw, schoolRaw), schoolRaw);
  };

  const unsubRapor = onSnapshot(
    RAPOR_SETTINGS_DOC,
    (snap) => {
      raporRaw = snap.exists() ? snap.data() : null;
      emit();
    },
    (err) => {
      console.warn('subscribeRaporSettings error:', err);
      emit();
    }
  );

  const unsubSchool = onSnapshot(
    SCHOOL_SETTINGS_DOC,
    (snap) => {
      schoolRaw = snap.exists() ? snap.data() : null;
      emit();
    },
    (err) => {
      console.warn('subscribeSchoolSettings error:', err);
    }
  );

  return () => {
    unsubRapor();
    unsubSchool();
  };
}

/**
 * Simpan pengaturan desain rapor (logo, watermark, identitas, master mapel, predikat)
 * sekaligus menyinkronkan identitas sekolah ke pengaturan_sekolah/utama
 */
export async function saveRaporSettings(
  settings: RaporSettingsData,
  actorName: string
): Promise<void> {
  const payload: RaporSettingsData = {
    ...settings,
    updatedAt: new Date().toISOString(),
    updatedBy: actorName,
  };
  await setDoc(RAPOR_SETTINGS_DOC, payload, { merge: true });

  // Sinkronkan identitas umum ke pengaturan_sekolah/utama agar konsisten seluruh aplikasi
  await setDoc(
    SCHOOL_SETTINGS_DOC,
    {
      namaSekolah: settings.identity.namaSekolah,
      namaYayasan: settings.identity.namaYayasan,
      alamatSekolah: settings.identity.alamatSekolah,
      nomorTelepon: settings.identity.nomorTelepon,
      emailSekolah: settings.identity.emailSekolah,
      academicYear: settings.identity.defaultAcademicYear,
      tahunAjaran: settings.identity.defaultAcademicYear,
      semester: settings.identity.defaultSemester === '2' ? 'Genap' : 'Ganjil',
      logoSekolah: settings.logo.imageUrl || '',
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );
}

/**
 * Listener realtime seluruh tanda tangan rapor
 */
export function subscribeRaporSignatures(
  onChange: (sigMap: Record<string, RaporSignatureRecord>) => void
): () => void {
  return onSnapshot(
    collection(db, 'rapor_signatures'),
    (snap) => {
      const map: Record<string, RaporSignatureRecord> = {};
      snap.forEach((d) => {
        map[d.id] = { id: d.id, ...(d.data() as any) } as RaporSignatureRecord;
      });
      onChange(map);
    },
    (err) => {
      console.warn('subscribeRaporSignatures error:', err);
    }
  );
}

/**
 * Simpan tanda tangan permanen di Firestore + sinkronkan jika kepala sekolah
 */
export async function saveRaporSignature(
  record: RaporSignatureRecord,
  actorName: string
): Promise<void> {
  const cleanPayload: RaporSignatureRecord = {
    ...record,
    updatedAt: new Date().toISOString(),
    updatedBy: actorName,
  };
  await setDoc(doc(db, 'rapor_signatures', record.id), cleanPayload, { merge: true });

  // Sinkronkan nama, NIP, dan gambar TTD kepala sekolah ke pengaturan_sekolah/utama
  if (record.id === 'kepala_sd') {
    await setDoc(
      SCHOOL_SETTINGS_DOC,
      {
        namaKepalaSekolah: record.ownerName,
        nipKepalaSekolah: record.ownerNip,
        namaKepalaSekolahSD: record.ownerName,
        nipKepalaSekolahSD: record.ownerNip,
        tandaTanganKepalaSekolah: record.imageUrl || '',
        tandaTanganKepalaSekolahSD: record.imageUrl || '',
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } else if (record.id === 'kepala_mts') {
    await setDoc(
      SCHOOL_SETTINGS_DOC,
      {
        namaKepalaSekolahMTS: record.ownerName,
        nipKepalaSekolahMTS: record.ownerNip,
        tandaTanganKepalaSekolahMTS: record.imageUrl || '',
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  }
}

export async function deleteRaporSignatureImage(
  sigId: string,
  actorName: string
): Promise<void> {
  const ref = doc(db, 'rapor_signatures', sigId);
  const snap = await getDoc(ref);
  if (snap.exists()) {
    await setDoc(
      ref,
      {
        imageUrl: '',
        bgRemoved: false,
        updatedAt: new Date().toISOString(),
        updatedBy: actorName,
      },
      { merge: true }
    );
  }
  if (sigId === 'kepala_sd') {
    await setDoc(
      SCHOOL_SETTINGS_DOC,
      { tandaTanganKepalaSekolah: '', tandaTanganKepalaSekolahSD: '' },
      { merge: true }
    );
  } else if (sigId === 'kepala_mts') {
    await setDoc(
      SCHOOL_SETTINGS_DOC,
      { tandaTanganKepalaSekolahMTS: '' },
      { merge: true }
    );
  }
}

/**
 * Ambil tanda tangan aktif untuk sebuah kelas (dengan fallback ke pengaturan_sekolah/utama untuk kepala sekolah)
 */
export function resolveActiveSignaturesForClass(
  classId: string,
  sigMap: Record<string, RaporSignatureRecord>,
  schoolRaw: any
): {
  wali: RaporSignatureRecord | null;
  principal: RaporSignatureRecord | null;
} {
  const norm = normalizeClassName(classId);
  const waliKey = buildWaliSignatureDocId(norm);
  const waliRawKey = buildWaliSignatureDocId(classId);
  const wali = sigMap[waliKey] || sigMap[waliRawKey] || null;

  const isMts = isMtsClass(classId);
  const principalKey = isMts ? 'kepala_mts' : 'kepala_sd';
  let principal = sigMap[principalKey] || null;

  if (!principal && schoolRaw) {
    const img = isMts
      ? schoolRaw.tandaTanganKepalaSekolahMTS || schoolRaw.tandaTanganKepalaSekolah || ''
      : schoolRaw.tandaTanganKepalaSekolahSD || schoolRaw.tandaTanganKepalaSekolah || '';
    const name = isMts
      ? schoolRaw.namaKepalaSekolahMTS || schoolRaw.namaKepalaSekolah || ''
      : schoolRaw.namaKepalaSekolahSD || schoolRaw.namaKepalaSekolah || '';
    const nip = isMts
      ? schoolRaw.nipKepalaSekolahMTS || schoolRaw.nipKepalaSekolah || ''
      : schoolRaw.nipKepalaSekolahSD || schoolRaw.nipKepalaSekolah || '';

    if (img || name) {
      principal = {
        id: principalKey,
        type: isMts ? 'kepala_mts' : 'kepala_sd',
        ownerName: name,
        ownerNip: nip,
        roleLabel: isMts ? 'Kepala Madrasah' : 'Kepala Sekolah',
        imageUrl: img,
        bgRemoved: true,
        widthMm: 30,
        heightMm: 16,
        offsetX: 0,
        offsetY: 0,
        aspectRatio: 1.9,
        consentConfirmed: true,
      };
    }
  }

  return { wali, principal };
}

/**
 * Buat objek rapor kosong baru (TANPA data contoh/mock sebagai nilai!)
 */
export function createEmptyRaporRecord(params: {
  student: RaporStudentOption;
  academicYear: string;
  semester: RaporSemester;
  settings: RaporSettingsData;
  waliSig?: RaporSignatureRecord | null;
  principalSig?: RaporSignatureRecord | null;
  fallbackTeacherName?: string;
}): RaporRecord {
  const { student, academicYear, semester, settings, waliSig, principalSig, fallbackTeacherName } = params;
  const id = buildRaporDocId(academicYear, semester, student.id);

  const scoresKD: Record<string, { kkm: number | ''; nilai: number | '' }> = {};
  for (const s of flattenSubjectIds(settings.kompetensiDasar)) {
    scoresKD[s.id] = { kkm: s.defaultKkm, nilai: '' };
  }

  const scoresCK: Record<string, { kkm: number | ''; nilai: number | '' }> = {};
  for (const s of flattenSubjectIds(settings.ciriKhusus)) {
    scoresCK[s.id] = { kkm: s.defaultKkm, nilai: '' };
  }

  const akhlak: Record<string, string> = {};
  for (const a of settings.akhlakAspects) akhlak[a] = '';

  const hafalan: Record<string, string> = {};
  for (const h of settings.hafalanAspects) hafalan[h] = '';
  if (settings.includeKebersihan) hafalan['Kebersihan'] = '';

  const defaultDate =
    semester === '2'
      ? settings.identity.tanggalPenerbitanGenap
      : settings.identity.tanggalPenerbitanGanjil;

  return {
    id,
    studentId: student.id,
    studentName: student.name,
    nisn: student.nisn || '',
    nomorInduk: student.nomorInduk || '',
    absenNumber: student.absen_number || '',
    classId: student.classId,
    semester,
    academicYear,
    status: 'draft',
    scoresKD,
    scoresCK,
    kehadiran: { sakit: '', izin: '', alpa: '' },
    akhlak,
    hafalan,
    catatanWaliKelas: student.catatanWaliKelas || '',
    keputusan: {
      status: '',
      kelasTujuan: '',
      keterangan: '',
    },
    pengesahan: {
      tempat: settings.identity.tempatPenerbitan || 'Kotayasa',
      tanggal: defaultDate || '',
      namaOrangTua: student.parentName || '',
      namaWaliKelas: waliSig?.ownerName || fallbackTeacherName || '',
      nipWaliKelas: waliSig?.ownerNip || '',
      namaKepalaSekolah: principalSig?.ownerName || '',
      nipKepalaSekolah: principalSig?.ownerNip || '',
    },
    finalSnapshot: null,
    history: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Simpan rapor sebagai draft atau update biasa dengan riwayat perubahan
 */
export async function saveRaporRecord(
  record: RaporRecord,
  options: {
    actorName: string;
    actorRole: string;
    action: RaporHistoryEntry['action'];
    summary: string;
  }
): Promise<RaporRecord> {
  const docId = buildRaporDocId(record.academicYear, record.semester, record.studentId);
  const now = new Date().toISOString();

  const newEntry: RaporHistoryEntry = {
    timestamp: now,
    actorName: options.actorName,
    actorRole: options.actorRole,
    action: options.action,
    summary: options.summary,
  };

  const nextHistory = [newEntry, ...(record.history || [])].slice(0, 50);

  // Aturan wajib: Semester 1 (Ganjil) tidak menyimpan keputusan kenaikan kelas
  const sanitizedKeputusan =
    record.semester === '1'
      ? { status: '' as const, kelasTujuan: '', keterangan: '' }
      : record.keputusan;

  const payload: RaporRecord = {
    ...record,
    id: docId,
    keputusan: sanitizedKeputusan,
    history: nextHistory,
    createdAt: record.createdAt || now,
    updatedAt: now,
    updatedBy: options.actorName,
  };

  await setDoc(doc(db, 'rapor_siswa', docId), payload, { merge: true });
  return payload;
}

/**
 * Finalisasi rapor — membuat snapshot permanen atas logo, watermark, identitas, master mapel,
 * dan tanda tangan saat ini sehingga perubahan pengaturan di masa depan TIDAK mengubah arsip lama.
 */
export async function finalizeRaporRecord(
  record: RaporRecord,
  params: {
    settings: RaporSettingsData;
    waliSig: RaporSignatureRecord | null;
    principalSig: RaporSignatureRecord | null;
    actorName: string;
    actorRole: string;
  }
): Promise<RaporRecord> {
  const { settings, waliSig, principalSig, actorName, actorRole } = params;
  const now = new Date().toISOString();

  const snapshot: RaporFinalSnapshot = {
    capturedAt: now,
    identity: { ...settings.identity },
    logo: { ...settings.logo },
    watermark: { ...settings.watermark },
    kompetensiDasar: JSON.parse(JSON.stringify(settings.kompetensiDasar)),
    ciriKhusus: JSON.parse(JSON.stringify(settings.ciriKhusus)),
    akhlakAspects: [...settings.akhlakAspects],
    hafalanAspects: [...settings.hafalanAspects],
    includeKebersihan: settings.includeKebersihan,
    predicateRules: JSON.parse(JSON.stringify(settings.predicateRules)),
    waliSignature: waliSig
      ? {
          imageUrl: waliSig.imageUrl || '',
          ownerName: record.pengesahan.namaWaliKelas || waliSig.ownerName,
          ownerNip: record.pengesahan.nipWaliKelas || waliSig.ownerNip,
          roleLabel: waliSig.roleLabel || 'Wali Kelas',
          widthMm: waliSig.widthMm,
          heightMm: waliSig.heightMm,
          offsetX: waliSig.offsetX,
          offsetY: waliSig.offsetY,
          aspectRatio: waliSig.aspectRatio || 1.9,
        }
      : null,
    principalSignature: principalSig
      ? {
          imageUrl: principalSig.imageUrl || '',
          ownerName: record.pengesahan.namaKepalaSekolah || principalSig.ownerName,
          ownerNip: record.pengesahan.nipKepalaSekolah || principalSig.ownerNip,
          roleLabel: principalSig.roleLabel || (isMtsClass(record.classId) ? 'Kepala Madrasah' : 'Kepala Sekolah'),
          widthMm: principalSig.widthMm,
          heightMm: principalSig.heightMm,
          offsetX: principalSig.offsetX,
          offsetY: principalSig.offsetY,
          aspectRatio: principalSig.aspectRatio || 1.9,
        }
      : null,
  };

  const finalized: RaporRecord = {
    ...record,
    status: 'final',
    finalSnapshot: snapshot,
    finalizedAt: now,
    finalizedBy: actorName,
  };

  return saveRaporRecord(finalized, {
    actorName,
    actorRole,
    action: 'finalisasi',
    summary: `Rapor difinalisasi & diarsipkan (Semester ${record.semester === '2' ? 'Genap' : 'Ganjil'} ${record.academicYear})`,
  });
}

/**
 * Buka kembali rapor yang sudah difinalisasi agar dapat diedit
 */
export async function reopenRaporRecord(
  record: RaporRecord,
  actorName: string,
  actorRole: string
): Promise<RaporRecord> {
  const now = new Date().toISOString();
  const reopened: RaporRecord = {
    ...record,
    status: 'draft',
    reopenedAt: now,
    reopenedBy: actorName,
  };
  return saveRaporRecord(reopened, {
    actorName,
    actorRole,
    action: 'buka_kembali',
    summary: `Rapor dibuka kembali dari status final untuk penyuntingan`,
  });
}

/**
 * Perbarui snapshot tanda tangan/desain arsip rapor secara resmi (hanya jika diminta eksplisit)
 */
export async function refreshFinalizedSnapshot(
  record: RaporRecord,
  params: {
    settings: RaporSettingsData;
    waliSig: RaporSignatureRecord | null;
    principalSig: RaporSignatureRecord | null;
    actorName: string;
    actorRole: string;
  }
): Promise<RaporRecord> {
  const updated = await finalizeRaporRecord(record, params);
  return saveRaporRecord(updated, {
    actorName: params.actorName,
    actorRole: params.actorRole,
    action: 'perbarui_ttd_arsip',
    summary: 'Pembaruan resmi desain/tanda tangan pada arsip rapor final',
  });
}

export async function deleteRaporRecord(docId: string): Promise<void> {
  await deleteDoc(doc(db, 'rapor_siswa', docId));
}

const parseNumericScore = (raw: unknown): number | null => {
  if (raw === '' || raw === null || raw === undefined) return null;
  const cleaned = String(raw).replace(',', '.').trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const collectScoresFromField = (field: unknown, out: number[]): void => {
  if (field === null || field === undefined || field === '') return;
  if (Array.isArray(field)) {
    for (const item of field) {
      const n = parseNumericScore(item);
      if (n !== null) out.push(n);
    }
    return;
  }
  const n = parseNumericScore(field);
  if (n !== null) out.push(n);
};

/**
 * Hitung nilai akhir rapor per mata pelajaran sebagai RATA-RATA DARI SEMUA NILAI
 * yang diinput guru (seluruh nilai tugas, seluruh UH, PTS/UTS, PAS/UAS).
 * Dibulatkan maksimal 2 angka di belakang koma.
 */
export function computeStudentSubjectFinalScore(g: any): number | null {
  if (!g || typeof g !== 'object') {
    const direct = parseNumericScore(g);
    return direct !== null ? Math.round((direct + Number.EPSILON) * 100) / 100 : null;
  }

  const allScores: number[] = [];
  collectScoresFromField(g.tugas, allScores);
  collectScoresFromField(g.ulanganHarian, allScores);

  // PTS / UTS (hindari penghitungan ganda jika keduanya ada)
  if (g.pts !== undefined && g.pts !== null && String(g.pts).trim() !== '') {
    collectScoresFromField(g.pts, allScores);
  } else if (g.uts !== undefined && g.uts !== null && String(g.uts).trim() !== '') {
    collectScoresFromField(g.uts, allScores);
  }

  // PAS / UAS (hindari penghitungan ganda jika keduanya ada)
  if (g.pas !== undefined && g.pas !== null && String(g.pas).trim() !== '') {
    collectScoresFromField(g.pas, allScores);
  } else if (g.uas !== undefined && g.uas !== null && String(g.uas).trim() !== '') {
    collectScoresFromField(g.uas, allScores);
  }

  if (allScores.length === 0) return null;
  const sum = allScores.reduce((acc, curr) => acc + curr, 0);
  return Math.round(((sum / allScores.length) + Number.EPSILON) * 100) / 100;
}

const normalizeSubjectKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const SUBJECT_ALIASES: Record<string, string[]> = {
  pendidikanagamaislamdanbudipekerti: ['pai', 'pendidikanagama', 'pendidikanagamadanbudipekerti', 'agamaislam'],
  pendidikanpancasila: ['ppkn', 'pkn', 'pancasiladankewarganegaraan', 'pancasila'],
  bahasaindonesia: ['bindo', 'bindonesia', 'bahasaindo'],
  matematika: ['mtk', 'math'],
  ilmupengetahuanalamdansosial: ['ipas', 'ipa', 'ips', 'ilmupengetahuanalam', 'ilmupengetahuansosial'],
  senirupa: ['sbdp', 'senibudaya', 'senibudayadanprakarya', 'seni'],
  pendidikanjasmaniolahragadankesehatan: ['pjok', 'penjas', 'penjasorkes', 'olahraga'],
  bahasajawa: ['bjawa', 'basajawa'],
  bahasainggris: ['binggris', 'bing', 'english'],
  budayabanyumasan: ['banyumasan', 'mulokbanyumasan'],
  alislam: ['alislam', 'aqidah', 'akidah', 'akidahakhlak', 'aqidahakhlak'],
  fiqih: ['fikih', 'fiqh'],
  tarikh: ['ski', 'sejarahkebudayaanislam', 'sejarahislam'],
  bahasaarab: ['barab', 'arab'],
  alquranhadits: ['quranhadits', 'qurdis', 'alquranhadis', 'tahfidz', 'tahfiz'],
};

/**
 * Petakan `gradesBySubject` dari koleksi `grades/{studentId}` ke map nilai Rapor (KD & Ciri Khusus)
 */
export function mapGradesBySubjectToRaporScores(
  bySubject: Record<string, any> | undefined | null,
  settings: RaporSettingsData
): {
  scoresKD: Record<string, number>;
  scoresCK: Record<string, number>;
  matchedCount: number;
} {
  if (!bySubject || typeof bySubject !== 'object') {
    return { scoresKD: {}, scoresCK: {}, matchedCount: 0 };
  }

  const sourceEntries = Object.entries(bySubject)
    .map(([k, v]) => ({
      rawKey: k,
      normKey: normalizeSubjectKey(k),
      score: computeStudentSubjectFinalScore(v),
    }))
    .filter((e): e is { rawKey: string; normKey: string; score: number } => e.score !== null && e.normKey.length > 0);

  if (sourceEntries.length === 0) {
    return { scoresKD: {}, scoresCK: {}, matchedCount: 0 };
  }

  const matchSubject = (targetName: string): number | null => {
    const tNorm = normalizeSubjectKey(targetName);
    if (!tNorm) return null;

    const exact = sourceEntries.find((e) => e.normKey === tNorm);
    if (exact) return exact.score;

    const aliasList = SUBJECT_ALIASES[tNorm] || [];
    const exactAlias = sourceEntries.find((e) => aliasList.includes(e.normKey));
    if (exactAlias) return exactAlias.score;

    const partial = sourceEntries.find(
      (e) =>
        (e.normKey.length >= 3 && tNorm.includes(e.normKey)) ||
        (tNorm.length >= 4 && e.normKey.includes(tNorm)) ||
        aliasList.some((a) => a.length >= 3 && e.normKey.includes(a))
    );
    return partial ? partial.score : null;
  };

  const scoresKD: Record<string, number> = {};
  const scoresCK: Record<string, number> = {};
  let matchedCount = 0;

  for (const s of flattenSubjectIds(settings.kompetensiDasar)) {
    const val = matchSubject(s.name);
    if (val !== null) {
      scoresKD[s.id] = val;
      matchedCount++;
    }
  }
  for (const s of flattenSubjectIds(settings.ciriKhusus)) {
    const val = matchSubject(s.name);
    if (val !== null) {
      scoresCK[s.id] = val;
      matchedCount++;
    }
  }

  return { scoresKD, scoresCK, matchedCount };
}

/**
 * Gabungkan nilai otomatis dari koleksi `grades` ke dokumen rapor draft secara live
 * (tidak mengubah dokumen rapor yang sudah berstatus `final`).
 * - Jika `overwriteExisting` true (default untuk sinkronisasi otomatis mapel tanpa edit manual),
 *   nilai terbaru dari rata-rata tugas/UH/PTS/PAS langsung tampil di rapor.
 */
export function mergeAutoGradesIntoRaporRecord(
  record: RaporRecord,
  bySubject: Record<string, any> | undefined | null,
  settings: RaporSettingsData,
  options?: { overwriteManual?: boolean }
): { record: RaporRecord; autoFilledCount: number; changed: boolean } {
  if (record.status === 'final') {
    return { record, autoFilledCount: 0, changed: false };
  }

  const mapped = mapGradesBySubjectToRaporScores(bySubject, settings);
  if (mapped.matchedCount === 0) {
    return { record, autoFilledCount: 0, changed: false };
  }

  const manualKeys = new Set<string>(
    options?.overwriteManual ? [] : ((record as any).manualOverrides || [])
  );

  const flatKD = flattenSubjectIds(settings.kompetensiDasar);
  const flatCK = flattenSubjectIds(settings.ciriKhusus);
  const kkmByKD = new Map(flatKD.map((s) => [s.id, s.defaultKkm]));
  const kkmByCK = new Map(flatCK.map((s) => [s.id, s.defaultKkm]));

  const nextKD = { ...(record.scoresKD || {}) };
  const nextCK = { ...(record.scoresCK || {}) };
  let changed = false;
  let autoFilledCount = 0;

  for (const [id, score] of Object.entries(mapped.scoresKD)) {
    if (manualKeys.has(`kd:${id}`)) continue;
    const prev = nextKD[id];
    const kkmVal = prev?.kkm !== '' && prev?.kkm !== undefined ? prev.kkm : (kkmByKD.get(id) ?? 70);
    if (prev?.nilai !== score || prev?.kkm !== kkmVal) {
      nextKD[id] = { kkm: kkmVal, nilai: score };
      changed = true;
    }
    autoFilledCount++;
  }

  for (const [id, score] of Object.entries(mapped.scoresCK)) {
    if (manualKeys.has(`ck:${id}`)) continue;
    const prev = nextCK[id];
    const kkmVal = prev?.kkm !== '' && prev?.kkm !== undefined ? prev.kkm : (kkmByCK.get(id) ?? 70);
    if (prev?.nilai !== score || prev?.kkm !== kkmVal) {
      nextCK[id] = { kkm: kkmVal, nilai: score };
      changed = true;
    }
    autoFilledCount++;
  }

  if (!changed) {
    return { record, autoFilledCount, changed: false };
  }

  return {
    record: {
      ...record,
      scoresKD: nextKD,
      scoresCK: nextCK,
    },
    autoFilledCount,
    changed: true,
  };
}

/**
 * Listener realtime seluruh dokumen `grades` agar nilai Tugas/UH/PTS/PAS/Koreksi Foto
 * langsung masuk otomatis ke modul rapor tanpa perlu klik tarik manual.
 */
export function subscribeGradesForRapor(
  onChange: (gradesByStudentId: Record<string, Record<string, any>>) => void
): () => void {
  return onSnapshot(
    collection(db, 'grades'),
    (snap) => {
      const map: Record<string, Record<string, any>> = {};
      snap.forEach((d) => {
        const data = d.data() || {};
        const sid = String(data.studentId || d.id || '').trim();
        if (sid && data.gradesBySubject && typeof data.gradesBySubject === 'object') {
          map[sid] = data.gradesBySubject;
        }
      });
      onChange(map);
    },
    (err) => {
      console.warn('subscribeGradesForRapor error:', err);
    }
  );
}

/**
 * Tarik nilai nyata dari koleksi `grades/{studentId}` yang sudah ada di aplikasi
 */
export async function pullGradesFromExistingDb(
  studentId: string,
  settings: RaporSettingsData
): Promise<{
  scoresKD: Record<string, number>;
  scoresCK: Record<string, number>;
  matchedCount: number;
}> {
  const snap = await getDoc(doc(db, 'grades', studentId));
  if (!snap.exists()) {
    return { scoresKD: {}, scoresCK: {}, matchedCount: 0 };
  }
  const bySubject: Record<string, any> = snap.data()?.gradesBySubject || {};
  return mapGradesBySubjectToRaporScores(bySubject, settings);
}

/**
 * Tarik rekap kehadiran nyata (Sakit, Izin, Alpa) dari koleksi `attendance`
 * Difilter sesuai rentang bulan semester & tahun pelajaran (Ganjil: Jul–Des, Genap: Jan–Jun)
 */
export async function pullAttendanceFromExistingDb(
  studentId: string,
  academicYear: string,
  semester: RaporSemester
): Promise<{ sakit: number; izin: number; alpa: number; totalRecords: number }> {
  const qAtt = query(collection(db, 'attendance'), where('studentId', '==', studentId));
  const snap = await getDocs(qAtt);

  const years = (academicYear || '').match(/(\d{4})\D+(\d{4})/);
  const startYear = years ? parseInt(years[1], 10) : null;
  const endYear = years ? parseInt(years[2], 10) : null;

  let sakit = 0;
  let izin = 0;
  let alpa = 0;
  let totalRecords = 0;

  let allSakit = 0;
  let allIzin = 0;
  let allAlpa = 0;
  let allCount = 0;

  snap.forEach((d) => {
    const item = d.data();
    const status = String(item.status || '').trim();
    const dateStr = String(item.date || '').trim();

    if (status === 'Sakit') allSakit++;
    else if (status === 'Izin') allIzin++;
    else if (status === 'Alpa') allAlpa++;
    if (status) allCount++;

    if (startYear && endYear && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      const y = parseInt(dateStr.slice(0, 4), 10);
      const m = parseInt(dateStr.slice(5, 7), 10);
      const inSemester =
        semester === '1'
          ? y === startYear && m >= 7 && m <= 12
          : y === endYear && m >= 1 && m <= 6;
      if (!inSemester) return;
    }

    totalRecords++;
    if (status === 'Sakit') sakit++;
    else if (status === 'Izin') izin++;
    else if (status === 'Alpa') alpa++;
  });

  // Jika filter tanggal semester kosong tetapi siswa punya catatan absensi lain, pakai total tercatat
  if (totalRecords === 0 && allCount > 0) {
    return { sakit: allSakit, izin: allIzin, alpa: allAlpa, totalRecords: allCount };
  }

  return { sakit, izin, alpa, totalRecords };
}

/**
 * Ambil daftar siswa untuk kelas tertentu (atau semua kelas)
 */
export function subscribeStudentsForRapor(
  classFilter: string,
  onChange: (students: RaporStudentOption[]) => void
): () => void {
  let qRef: any = collection(db, 'students');
  if (classFilter && classFilter !== 'Semua Kelas') {
    const variants = getClassVariants(classFilter);
    qRef =
      variants.length === 1
        ? query(collection(db, 'students'), where('classId', '==', variants[0]))
        : query(
            collection(db, 'students'),
            where('classId', 'in', variants.length > 0 ? variants.slice(0, 10) : [classFilter])
          );
  }

  return onSnapshot(
    qRef,
    (snap: any) => {
      const list: RaporStudentOption[] = snap.docs.map((d: any) => {
        const data = d.data();
        return {
          id: d.id,
          name: data.name || '',
          nisn: data.nisn || '',
          nomorInduk: data.nomorInduk || data.nis || '',
          absen_number: data.absen_number || '',
          gender: data.gender || 'L',
          classId: data.classId || '',
          parentName: data.parentName || data.namaWali || '',
          parentPhone: data.parentPhone || '',
          catatanWaliKelas: data.catatanWaliKelas || '',
        };
      });
      onChange(list);
    },
    (err: any) => {
      console.warn('subscribeStudentsForRapor error:', err);
    }
  );
}
