/**
 * Tipe Data, Konstanta Standar, dan Utilitas Perhitungan
 * Modul Rapor Siswa Profesional — Sekolah Islam Miftahussalam
 */

export type RaporSemester = '1' | '2';
export type RaporPaperSize = 'A4' | 'F4';
export type RaporStatus = 'draft' | 'final';

export interface RaporSubjectChild {
  id: string;
  label: string; // 'a', 'b', 'c', ...
  name: string;
  defaultKkm: number;
}

export interface RaporSubjectItem {
  id: string;
  name: string;
  defaultKkm: number;
  isGroup?: boolean;
  children?: RaporSubjectChild[];
}

export interface RaporPredicateRule {
  grade: string; // 'A', 'B', 'C', 'D'
  minScore: number;
  label: string;
}

export interface RaporAspectPredicate {
  code: string; // 'A', 'B', 'C', 'D'
  label: string; // 'Sangat Baik', 'Baik', 'Cukup', 'Kurang'
}

export interface RaporSchoolIdentity {
  namaYayasan: string;
  namaSekolah: string;
  subLokasi: string;
  alamatSekolah: string;
  nomorTelepon: string;
  emailSekolah: string;
  slogan: string;
  tempatPenerbitan: string;
  tanggalPenerbitanGanjil: string;
  tanggalPenerbitanGenap: string;
  defaultAcademicYear: string;
  defaultSemester: RaporSemester;
}

export interface RaporLogoConfig {
  imageUrl: string;
  widthMm: number; // 14 - 45 mm
  heightMm: number; // auto-scaled by aspect ratio when locked
  position: 'left' | 'center' | 'right';
  offsetX: number; // -20 to 20 mm
  offsetY: number; // -15 to 15 mm
  aspectRatio: number; // width / height
}

export type WatermarkType = 'none' | 'logo' | 'school_name' | 'custom_text' | 'logo_and_text';
export type WatermarkColorMode = 'original' | 'tinted' | 'grayscale';

export interface RaporWatermarkConfig {
  enabled: boolean;
  type: WatermarkType;
  useSchoolLogo: boolean;
  customImageUrl: string;
  customText: string;
  size: number; // 25 - 140 (mm for logo / scale % for text)
  position: 'center' | 'diagonal';
  opacity: number; // 0.02 - 0.30
  rotation: number; // -60 to 60 deg
  color: string; // hex e.g. '#059669'
  colorMode?: WatermarkColorMode; // 'original' = warna asli logo, 'tinted' = diwarnai sesuai pilihan, 'grayscale' = abu-abu
}

export interface RaporSettingsData {
  identity: RaporSchoolIdentity;
  logo: RaporLogoConfig;
  watermark: RaporWatermarkConfig;
  kompetensiDasar: RaporSubjectItem[];
  ciriKhusus: RaporSubjectItem[];
  akhlakAspects: string[];
  hafalanAspects: string[];
  includeKebersihan: boolean;
  predicateRules: RaporPredicateRule[];
  aspectPredicates: RaporAspectPredicate[];
  updatedAt?: string;
  updatedBy?: string;
}

export interface RaporSignatureRecord {
  id: string; // 'kepala_sd' | 'kepala_mts' | 'wali__<normClass>'
  type: 'wali_kelas' | 'kepala_sd' | 'kepala_mts';
  classId?: string;
  ownerName: string;
  ownerNip: string;
  roleLabel: string;
  imageUrl: string; // PNG base64 dengan alpha transparency
  bgRemoved: boolean;
  widthMm: number; // 16 - 52 mm
  heightMm: number; // 8 - 28 mm
  offsetX: number; // -15 to 15 mm
  offsetY: number; // -12 to 12 mm
  aspectRatio: number;
  consentConfirmed: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export interface RaporScoreEntry {
  kkm: number | '';
  nilai: number | '';
}

export interface RaporHistoryEntry {
  timestamp: string;
  actorName: string;
  actorRole: string;
  action: 'simpan_draft' | 'simpan' | 'finalisasi' | 'buka_kembali' | 'tarik_nilai' | 'tarik_absensi' | 'perbarui_ttd_arsip';
  summary: string;
}

export interface RaporFinalSnapshot {
  capturedAt: string;
  identity: RaporSchoolIdentity;
  logo: RaporLogoConfig;
  watermark: RaporWatermarkConfig;
  kompetensiDasar: RaporSubjectItem[];
  ciriKhusus: RaporSubjectItem[];
  akhlakAspects: string[];
  hafalanAspects: string[];
  includeKebersihan: boolean;
  predicateRules: RaporPredicateRule[];
  waliSignature?: {
    imageUrl: string;
    ownerName: string;
    ownerNip: string;
    roleLabel: string;
    widthMm: number;
    heightMm: number;
    offsetX: number;
    offsetY: number;
    aspectRatio: number;
  } | null;
  principalSignature?: {
    imageUrl: string;
    ownerName: string;
    ownerNip: string;
    roleLabel: string;
    widthMm: number;
    heightMm: number;
    offsetX: number;
    offsetY: number;
    aspectRatio: number;
  } | null;
}

export interface RaporRecord {
  id: string; // deterministic: `${yearKey}__${semester}__${studentId}`
  studentId: string;
  studentName: string;
  nisn: string;
  nomorInduk: string;
  absenNumber: string;
  classId: string;
  semester: RaporSemester;
  academicYear: string;
  status: RaporStatus;
  scoresKD: Record<string, RaporScoreEntry>; // keyed by subject id
  scoresCK: Record<string, RaporScoreEntry>; // keyed by subject id
  /** Daftar kunci mapel (misal "kd:matematika") yang diedit manual oleh wali kelas agar tidak tertimpa sinkronisasi otomatis */
  manualOverrides?: string[];
  kehadiran: {
    sakit: number | '';
    izin: number | '';
    alpa: number | '';
  };
  akhlak: Record<string, string>;
  hafalan: Record<string, string>;
  catatanWaliKelas: string;
  keputusan: {
    status: '' | 'naik' | 'tinggal';
    kelasTujuan: string;
    keterangan: string;
  };
  pengesahan: {
    tempat: string;
    tanggal: string;
    namaOrangTua: string;
    namaWaliKelas: string;
    nipWaliKelas: string;
    namaKepalaSekolah: string;
    nipKepalaSekolah: string;
  };
  finalSnapshot?: RaporFinalSnapshot | null;
  history: RaporHistoryEntry[];
  createdAt?: string;
  updatedAt?: string;
  updatedBy?: string;
  finalizedAt?: string;
  finalizedBy?: string;
  reopenedAt?: string;
  reopenedBy?: string;
}

export interface RaporStudentOption {
  id: string;
  name: string;
  nisn: string;
  nomorInduk?: string;
  absen_number: string;
  gender?: string;
  classId: string;
  parentName?: string;
  parentPhone?: string;
  catatanWaliKelas?: string;
}

export const DEFAULT_KOMPETENSI_DASAR: RaporSubjectItem[] = [
  { id: 'kd_pai', name: 'Pendidikan Agama Islam dan Budi Pekerti', defaultKkm: 70 },
  { id: 'kd_pancasila', name: 'Pendidikan Pancasila', defaultKkm: 70 },
  { id: 'kd_bindo', name: 'Bahasa Indonesia', defaultKkm: 70 },
  { id: 'kd_mtk', name: 'Matematika', defaultKkm: 70 },
  { id: 'kd_ipas', name: 'Ilmu Pengetahuan Alam dan Sosial', defaultKkm: 70 },
  { id: 'kd_seni', name: 'Seni Rupa', defaultKkm: 70 },
  { id: 'kd_pjok', name: 'Pendidikan Jasmani Olah Raga dan Kesehatan', defaultKkm: 70 },
  {
    id: 'kd_mulok',
    name: 'Muatan Lokal',
    defaultKkm: 70,
    isGroup: true,
    children: [
      { id: 'kd_mulok_jawa', label: 'a', name: 'Bahasa Jawa', defaultKkm: 70 },
      { id: 'kd_mulok_inggris', label: 'b', name: 'Bahasa Inggris', defaultKkm: 70 },
      { id: 'kd_mulok_banyumas', label: 'c', name: 'Budaya Banyumasan', defaultKkm: 70 },
    ],
  },
];

export const DEFAULT_CIRI_KHUSUS: RaporSubjectItem[] = [
  { id: 'ck_alislam', name: 'Al-Islam', defaultKkm: 70 },
  { id: 'ck_fiqih', name: 'Fiqih', defaultKkm: 70 },
  { id: 'ck_tarikh', name: 'Tarikh', defaultKkm: 70 },
  { id: 'ck_barab', name: 'Bahasa Arab', defaultKkm: 70 },
];

export const DEFAULT_AKHLAK_ASPECTS = [
  'Sikap',
  'Kedisiplinan',
  'Tanggung Jawab',
  'Kesopanan',
];

export const DEFAULT_HAFALAN_ASPECTS = [
  'Kelancaran',
  'Tajwid',
  'Makhraj',
  'Adab Membaca',
];

export const DEFAULT_PREDICATE_RULES: RaporPredicateRule[] = [
  { grade: 'A', minScore: 85, label: 'Sangat Baik' },
  { grade: 'B', minScore: 70, label: 'Baik' },
  { grade: 'C', minScore: 55, label: 'Cukup' },
  { grade: 'D', minScore: 0, label: 'Perlu Bimbingan' },
];

export const DEFAULT_ASPECT_PREDICATES: RaporAspectPredicate[] = [
  { code: 'A', label: 'Sangat Baik' },
  { code: 'B', label: 'Baik' },
  { code: 'C', label: 'Cukup' },
  { code: 'D', label: 'Perlu Bimbingan' },
];

export const DEFAULT_RAPOR_SETTINGS: RaporSettingsData = {
  identity: {
    namaYayasan: '',
    namaSekolah: 'Sekolah Islam Miftahussalam',
    subLokasi: 'KOTAYASA',
    alamatSekolah: 'Jln. Dipawikrama Komplek Islamic Centre, Kotayasa RT 01/2, Sumbang',
    nomorTelepon: '',
    emailSekolah: '',
    slogan: 'Berilmu, Berakhlak, dan Berprestasi',
    tempatPenerbitan: 'Kotayasa',
    tanggalPenerbitanGanjil: '',
    tanggalPenerbitanGenap: '',
    defaultAcademicYear: '2025/2026',
    defaultSemester: '1',
  },
  logo: {
    imageUrl: '',
    widthMm: 27,
    heightMm: 27,
    position: 'left',
    offsetX: 0,
    offsetY: 0,
    aspectRatio: 1,
  },
  watermark: {
    enabled: false,
    type: 'logo',
    useSchoolLogo: true,
    customImageUrl: '',
    customText: 'SEKOLAH ISLAM MIFTAHUSSALAM',
    size: 85,
    position: 'center',
    opacity: 0.12,
    rotation: 0,
    color: '#059669',
    colorMode: 'original',
  },
  kompetensiDasar: DEFAULT_KOMPETENSI_DASAR,
  ciriKhusus: DEFAULT_CIRI_KHUSUS,
  akhlakAspects: DEFAULT_AKHLAK_ASPECTS,
  hafalanAspects: DEFAULT_HAFALAN_ASPECTS,
  includeKebersihan: true,
  predicateRules: DEFAULT_PREDICATE_RULES,
  aspectPredicates: DEFAULT_ASPECT_PREDICATES,
};

export const ACADEMIC_YEAR_OPTIONS = [
  '2024/2025',
  '2025/2026',
  '2026/2027',
  '2027/2028',
  '2028/2029',
];

export const SAMPLE_WALI_NOTES = [
  'Alhamdulillah, Ananda menunjukkan perkembangan yang baik. Terus berlatih dan semangat belajar agar memperoleh hasil yang lebih optimal. Barakallahu fiik.',
  'Alhamdulillah, prestasi dan semangat belajar Ananda semester ini sangat membanggakan. Pertahankan kedisiplinan, adab, serta kebiasaan murojaah di rumah.',
  'Ananda memiliki potensi yang baik. Mohon dukungan orang tua untuk terus mendampingi belajar rutin dan menjaga kehadiran serta kerapian tugas di semester berikutnya.',
  'Alhamdulillah, Ananda semakin mandiri, sopan, dan menunjukkan kemajuan pada hafalan Al-Qur\'an. Terus tingkatkan ketelitian saat mengerjakan latihan soal.',
];

/**
 * Buat ID dokumen rapor yang deterministik agar tidak pernah terjadi data rapor ganda
 */
export function buildRaporDocId(academicYear: string, semester: RaporSemester, studentId: string): string {
  const safeYear = (academicYear || '2025-2026').replace(/[^a-zA-Z0-9]/g, '-');
  const safeSem = semester === '2' ? '2' : '1';
  const safeStudent = (studentId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safeYear}__S${safeSem}__${safeStudent}`;
}

export function buildWaliSignatureDocId(classId: string): string {
  const safe = (classId || 'umum').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return `wali__${safe}`;
}

/**
 * Hitung predikat nilai otomatis berdasarkan ketentuan sekolah
 */
export function computePredicate(score: number | '' | null | undefined, rules: RaporPredicateRule[] = DEFAULT_PREDICATE_RULES): string {
  if (score === '' || score === null || score === undefined) return '-';
  const num = Number(score);
  if (Number.isNaN(num)) return '-';
  const sorted = [...rules].sort((a, b) => b.minScore - a.minScore);
  for (const r of sorted) {
    if (num >= r.minScore) return r.grade;
  }
  return sorted[sorted.length - 1]?.grade || 'D';
}

/**
 * Bulatkan angka maksimal 2 angka di belakang koma tanpa galat floating-point
 */
export function roundMax2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

/**
 * Format angka rapor standar Indonesia dengan koma desimal, MAKSIMAL 2 angka setelah koma.
 * Angka nol berlebih di belakang koma dihapus otomatis (misal: 85 -> "85", 85.5 -> "85,5", 85.666 -> "85,67").
 */
export function formatScoreId(val: number | '' | null | undefined, maxDecimals = 2): string {
  if (val === '' || val === null || val === undefined) return '-';
  const num = typeof val === 'string' ? Number(String(val).replace(',', '.').trim()) : Number(val);
  if (!Number.isFinite(num)) return '-';
  const clampedDecimals = Math.max(0, Math.min(2, maxDecimals));
  const factor = Math.pow(10, clampedDecimals);
  const rounded = Math.round((num + Number.EPSILON) * factor) / factor;
  if (Object.is(rounded, -0) || rounded === 0) return '0';
  const fixed = rounded.toFixed(clampedDecimals).replace(/\.?0+$/, '');
  return fixed.replace('.', ',');
}

/**
 * Format angka rata-rata atau jumlah: maksimal 2 angka setelah koma dengan pemisah koma Indonesia
 */
export function formatSummaryScoreId(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '-';
  return formatScoreId(val, 2);
}

/**
 * Bersihkan NISN dari notasi ilmiah Excel bila ada (misal: 3.18E+09 -> string digit bersih)
 */
export function formatNisnClean(raw?: string | number | null): string {
  if (raw === null || raw === undefined) return '-';
  const s = String(raw).trim();
  if (!s) return '-';
  if (/^\d+(?:\.\d+)?e[+-]?\d+$/i.test(s)) {
    const n = Number(s);
    if (!Number.isNaN(n) && Number.isFinite(n)) {
      return n.toLocaleString('fullwide', { useGrouping: false });
    }
  }
  return s;
}

/**
 * Format label kelas bergaya rapor resmi: "Kelas 1 A" -> "1 A ( SATU )" atau "Kelas 7 MTs A" -> "7 MTs A ( TUJUH )"
 */
export function formatClassOfficialLabel(classId?: string): string {
  if (!classId) return '-';
  const clean = classId.replace(/^kelas\s*/i, '').trim();
  const numMatch = clean.match(/^(\d{1,2})\s*(.*)$/);
  if (!numMatch) return clean;
  const num = parseInt(numMatch[1], 10);
  const suffix = (numMatch[2] || '').trim();
  const words: Record<number, string> = {
    1: 'SATU',
    2: 'DUA',
    3: 'TIGA',
    4: 'EMPAT',
    5: 'LIMA',
    6: 'ENAM',
    7: 'TUJUH',
    8: 'DELAPAN',
    9: 'SEMBILAN',
    10: 'SEPULUH',
    11: 'SEBELAS',
    12: 'DUA BELAS',
  };
  const word = words[num];
  if (!word) return clean;
  return suffix ? `${num} ( ${word} ) ${suffix}` : `${num} ( ${word} )`;
}

/**
 * Format label semester resmi: '1' -> '1 ( Ganjil )', '2' -> '2 ( Genap )'
 */
export function formatSemesterOfficialLabel(semester: RaporSemester): string {
  return semester === '2' ? '2 ( Genap )' : '1 ( Ganjil )';
}

/**
 * Hitung daftar semua ID mapel leaf pada Pengembangan Kompetensi Dasar
 */
export function flattenSubjectIds(items: RaporSubjectItem[]): Array<{ id: string; name: string; defaultKkm: number; isChild?: boolean; parentName?: string }> {
  const result: Array<{ id: string; name: string; defaultKkm: number; isChild?: boolean; parentName?: string }> = [];
  for (const item of items) {
    if (item.isGroup && item.children && item.children.length > 0) {
      for (const ch of item.children) {
        result.push({
          id: ch.id,
          name: ch.name,
          defaultKkm: ch.defaultKkm,
          isChild: true,
          parentName: item.name,
        });
      }
    } else {
      result.push({ id: item.id, name: item.name, defaultKkm: item.defaultKkm });
    }
  }
  return result;
}

/**
 * Hitung jumlah & rata-rata dari map nilai siswa dan map rata-rata kelas
 */
export function computeTableTotals(
  items: RaporSubjectItem[],
  scores: Record<string, RaporScoreEntry>,
  classAvgMap: Record<string, number | null>,
  predicateRules: RaporPredicateRule[]
): {
  sumNilai: number | null;
  avgNilai: number | null;
  avgPredikat: string;
  filledCount: number;
  totalCount: number;
  sumClassAvg: number | null;
  avgClassAvg: number | null;
} {
  const flat = flattenSubjectIds(items);
  const validScores: number[] = [];
  const validClassAvgs: number[] = [];

  for (const subj of flat) {
    const entry = scores?.[subj.id];
    if (entry && entry.nilai !== '' && entry.nilai !== undefined && entry.nilai !== null) {
      const n = Number(entry.nilai);
      if (!Number.isNaN(n)) {
        validScores.push(n);
      }
    }
    const cAvg = classAvgMap[subj.id];
    if (cAvg !== undefined && cAvg !== null && !Number.isNaN(cAvg)) {
      validClassAvgs.push(cAvg);
    }
  }

  const sumNilai = validScores.length > 0 ? validScores.reduce((a, b) => a + b, 0) : null;
  const avgNilai = sumNilai !== null ? sumNilai / validScores.length : null;
  const avgPredikat = avgNilai !== null ? computePredicate(avgNilai, predicateRules) : '-';

  const sumClassAvg = validClassAvgs.length > 0 ? validClassAvgs.reduce((a, b) => a + b, 0) : null;
  const avgClassAvg = sumClassAvg !== null ? sumClassAvg / validClassAvgs.length : null;

  return {
    sumNilai,
    avgNilai,
    avgPredikat,
    filledCount: validScores.length,
    totalCount: flat.length,
    sumClassAvg,
    avgClassAvg,
  };
}

/**
 * Hitung rata-rata kelas per mata pelajaran dari dokumen rapor nyata di kelas yang sama
 */
export function computeClassAverages(
  classRapors: RaporRecord[],
  itemsKD: RaporSubjectItem[],
  itemsCK: RaporSubjectItem[]
): { kd: Record<string, number | null>; ck: Record<string, number | null> } {
  const kd: Record<string, number | null> = {};
  const ck: Record<string, number | null> = {};

  for (const subj of flattenSubjectIds(itemsKD)) {
    const vals: number[] = [];
    for (const r of classRapors) {
      const raw = r.scoresKD?.[subj.id]?.nilai;
      if (raw !== '' && raw !== undefined && raw !== null) {
        const n = Number(raw);
        if (!Number.isNaN(n)) vals.push(n);
      }
    }
    kd[subj.id] = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }

  for (const subj of flattenSubjectIds(itemsCK)) {
    const vals: number[] = [];
    for (const r of classRapors) {
      const raw = r.scoresCK?.[subj.id]?.nilai;
      if (raw !== '' && raw !== undefined && raw !== null) {
        const n = Number(raw);
        if (!Number.isNaN(n)) vals.push(n);
      }
    }
    ck[subj.id] = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  }

  return { kd, ck };
}

/**
 * Hitung saran kelas tujuan naik kelas
 */
export function suggestNextClass(currentClass: string): string {
  const match = (currentClass || '').match(/^(kelas\s*)?(\d{1,2})(.*)$/i);
  if (!match) return '';
  const num = parseInt(match[2], 10);
  const rest = match[3] || '';
  if (num === 6) return 'Lulus SD / MI';
  if (num === 9) return 'Lulus MTs / SMP';
  return `Kelas ${num + 1}${rest}`.replace(/\s+/g, ' ').trim();
}

/**
 * Format tanggal YYYY-MM-DD ke bahasa Indonesia: "19 Juni 2026"
 */
export function formatIndonesianDate(dateStr?: string): string {
  if (!dateStr || !dateStr.trim()) return '';
  const s = dateStr.trim();
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!isoMatch) return s;
  const months = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
  ];
  const y = isoMatch[1];
  const mIdx = parseInt(isoMatch[2], 10) - 1;
  const d = parseInt(isoMatch[3], 10);
  if (mIdx < 0 || mIdx > 11) return s;
  return `${d} ${months[mIdx]} ${y}`;
}

/**
 * Cek kelengkapan rapor untuk dashboard & validasi finalisasi
 */
export function evaluateRaporCompleteness(
  record: RaporRecord | null | undefined,
  settings: RaporSettingsData
): {
  percent: number;
  missingItems: string[];
  kdFilled: number;
  kdTotal: number;
  ckFilled: number;
  ckTotal: number;
  isReadyToFinalize: boolean;
} {
  const flatKD = flattenSubjectIds(settings.kompetensiDasar);
  const flatCK = flattenSubjectIds(settings.ciriKhusus);
  const hafalanList = settings.includeKebersihan
    ? [...settings.hafalanAspects, 'Kebersihan']
    : settings.hafalanAspects;

  if (!record) {
    return {
      percent: 0,
      missingItems: ['Rapor belum diisi'],
      kdFilled: 0,
      kdTotal: flatKD.length,
      ckFilled: 0,
      ckTotal: flatCK.length,
      isReadyToFinalize: false,
    };
  }

  let kdFilled = 0;
  for (const s of flatKD) {
    const v = record.scoresKD?.[s.id]?.nilai;
    if (v !== '' && v !== undefined && v !== null && !Number.isNaN(Number(v))) kdFilled++;
  }

  let ckFilled = 0;
  for (const s of flatCK) {
    const v = record.scoresCK?.[s.id]?.nilai;
    if (v !== '' && v !== undefined && v !== null && !Number.isNaN(Number(v))) ckFilled++;
  }

  const akhlakFilled = settings.akhlakAspects.filter((a) => Boolean(record.akhlak?.[a]?.trim())).length;
  const hafalanFilled = hafalanList.filter((h) => Boolean(record.hafalan?.[h]?.trim())).length;
  const hasAttendance =
    record.kehadiran?.sakit !== '' || record.kehadiran?.izin !== '' || record.kehadiran?.alpa !== '';
  const hasCatatan = Boolean(record.catatanWaliKelas?.trim());
  const needsKeputusan = record.semester === '2';
  const hasKeputusan = !needsKeputusan || record.keputusan?.status === 'naik' || record.keputusan?.status === 'tinggal';

  const missingItems: string[] = [];
  if (kdFilled === 0) missingItems.push('Nilai Pengembangan Kompetensi Dasar belum ada yang diisi');
  if (ckFilled === 0) missingItems.push('Nilai Mata Pelajaran Ciri Khusus belum ada yang diisi');
  if (akhlakFilled === 0) missingItems.push('Penilaian Akhlak belum diisi');
  if (hafalanFilled === 0) missingItems.push('Penilaian Penguasaan Hafalan belum diisi');
  if (!hasCatatan) missingItems.push('Catatan Wali Kelas belum diisi');
  if (needsKeputusan && !hasKeputusan) missingItems.push('Keputusan Kenaikan Kelas (Semester 2) belum dipilih');

  // Validasi rentang nilai 0-100
  for (const s of flatKD) {
    const v = record.scoresKD?.[s.id]?.nilai;
    if (v !== '' && v !== undefined && v !== null) {
      const n = Number(v);
      if (Number.isNaN(n) || n < 0 || n > 100) {
        missingItems.push(`Nilai ${s.name} di luar rentang 0–100`);
      }
    }
  }
  for (const s of flatCK) {
    const v = record.scoresCK?.[s.id]?.nilai;
    if (v !== '' && v !== undefined && v !== null) {
      const n = Number(v);
      if (Number.isNaN(n) || n < 0 || n > 100) {
        missingItems.push(`Nilai ${s.name} di luar rentang 0–100`);
      }
    }
  }

  const totalChecks = 5 + (needsKeputusan ? 1 : 0);
  let score = 0;
  if (kdFilled > 0) score += Math.min(1, kdFilled / Math.max(1, flatKD.length * 0.5));
  if (ckFilled > 0) score += Math.min(1, ckFilled / Math.max(1, flatCK.length * 0.5));
  if (hasAttendance) score += 0.5;
  if (akhlakFilled > 0) score += 0.5;
  if (hafalanFilled > 0) score += 1;
  if (hasCatatan) score += 1;
  if (needsKeputusan && hasKeputusan) score += 1;

  const percent = Math.min(100, Math.round((score / totalChecks) * 100));

  return {
    percent,
    missingItems,
    kdFilled,
    kdTotal: flatKD.length,
    ckFilled,
    ckTotal: flatCK.length,
    isReadyToFinalize: missingItems.length === 0,
  };
}
