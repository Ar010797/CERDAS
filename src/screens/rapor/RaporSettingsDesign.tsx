import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  Eye,
  Image as ImageIcon,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Stamp,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import {
  ACADEMIC_YEAR_OPTIONS,
  DEFAULT_CIRI_KHUSUS,
  DEFAULT_KOMPETENSI_DASAR,
  DEFAULT_RAPOR_SETTINGS,
  RaporPaperSize,
  RaporRecord,
  RaporSemester,
  RaporSettingsData,
  RaporSignatureRecord,
  WatermarkColorMode,
  WatermarkType,
} from '../../lib/raporTypes';
import {
  resolveActiveSignaturesForClass,
  saveRaporSettings,
  subscribeRaporSettings,
  subscribeRaporSignatures,
} from '../../lib/raporService';
import { optimizeSchoolImage } from '../../lib/signatureProcessor';
import RaporDocumentView from '../../components/rapor/RaporDocumentView';

type DesignTab = 'identitas' | 'logo' | 'watermark' | 'mapel';

const WATERMARK_COLORS = [
  { label: 'Hijau Zamrud', hex: '#059669' },
  { label: 'Hijau Islami', hex: '#15803d' },
  { label: 'Teal Elegan', hex: '#0f766e' },
  { label: 'Biru Resmi', hex: '#1d4ed8' },
  { label: 'Biru Langit', hex: '#0284c7' },
  { label: 'Emas / Amber', hex: '#b45309' },
  { label: 'Ungu Akademik', hex: '#6d28d9' },
  { label: 'Merah Marun', hex: '#9f1239' },
  { label: 'Abu Muda Resmi', hex: '#9ca3af' },
];

export default function RaporSettingsDesign() {
  const { userData } = useAuth();
  const actorName = userData?.name || userData?.username || 'Admin';

  const [activeTab, setActiveTab] = useState<DesignTab>('identitas');
  const [settings, setSettings] = useState<RaporSettingsData>(DEFAULT_RAPOR_SETTINGS);
  const [schoolRaw, setSchoolRaw] = useState<any>(null);
  const [sigMap, setSigMap] = useState<Record<string, RaporSignatureRecord>>({});
  const [loaded, setLoaded] = useState(false);

  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingWm, setUploadingWm] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Live preview toggles
  const [showLivePreview, setShowLivePreview] = useState(true);
  const [previewPaper, setPreviewPaper] = useState<RaporPaperSize>('A4');
  const [previewSemester, setPreviewSemester] = useState<RaporSemester>('1');

  // Form tambah mapel baru
  const [newKdName, setNewKdName] = useState('');
  const [newKdKkm, setNewKdKkm] = useState(70);
  const [newMulokName, setNewMulokName] = useState('');
  const [newMulokKkm, setNewMulokKkm] = useState(70);
  const [newCkName, setNewCkName] = useState('');
  const [newCkKkm, setNewCkKkm] = useState(70);
  const [newAkhlak, setNewAkhlak] = useState('');
  const [newHafalan, setNewHafalan] = useState('');

  const logoInputRef = useRef<HTMLInputElement>(null);
  const wmInputRef = useRef<HTMLInputElement>(null);

  const notify = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => {
    const unsubSettings = subscribeRaporSettings((data, raw) => {
      setSettings(data);
      setSchoolRaw(raw);
      setLoaded(true);
    });
    const unsubSigs = subscribeRaporSignatures(setSigMap);
    return () => {
      unsubSettings();
      unsubSigs();
    };
  }, []);

  const handleSave = async () => {
    if (!settings.identity.namaSekolah.trim()) {
      notify('Nama sekolah wajib diisi.', 'error');
      return;
    }
    setSaving(true);
    try {
      await saveRaporSettings(settings, actorName);
      notify('Pengaturan desain rapor tersimpan permanen dan tersinkronisasi ke seluruh perangkat.');
    } catch (err: any) {
      notify(err?.message || 'Gagal menyimpan pengaturan desain rapor.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingLogo(true);
    try {
      const opt = await optimizeSchoolImage(file, 560);
      setSettings((prev) => ({
        ...prev,
        logo: {
          ...prev.logo,
          imageUrl: opt.dataUrl,
          aspectRatio: opt.aspectRatio,
          heightMm: Math.round((prev.logo.widthMm / Math.max(0.3, opt.aspectRatio)) * 10) / 10,
        },
      }));
      notify('Logo berhasil dimuat. Klik "Simpan Semua Pengaturan" untuk menyimpan permanen.');
    } catch (err: any) {
      notify(err?.message || 'Gagal memproses logo.', 'error');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleWatermarkImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingWm(true);
    try {
      const opt = await optimizeSchoolImage(file, 560);
      setSettings((prev) => ({
        ...prev,
        watermark: {
          ...prev.watermark,
          enabled: true,
          useSchoolLogo: false,
          customImageUrl: opt.dataUrl,
          type: prev.watermark.type === 'none' ? 'logo' : prev.watermark.type,
        },
      }));
      notify('Gambar watermark siap. Klik "Simpan Semua Pengaturan" untuk menyimpan permanen.');
    } catch (err: any) {
      notify(err?.message || 'Gagal memproses gambar watermark.', 'error');
    } finally {
      setUploadingWm(false);
    }
  };

  // Master Mapel Handlers
  const addKdSubject = () => {
    const name = newKdName.trim();
    if (!name) return;
    const id = `kd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setSettings((prev) => ({
      ...prev,
      kompetensiDasar: [...prev.kompetensiDasar, { id, name, defaultKkm: newKdKkm || 70 }],
    }));
    setNewKdName('');
  };

  const addMulokChild = () => {
    const name = newMulokName.trim();
    if (!name) return;
    setSettings((prev) => {
      const next = [...prev.kompetensiDasar];
      let grpIdx = next.findIndex((i) => i.isGroup);
      if (grpIdx === -1) {
        next.push({ id: 'kd_mulok', name: 'Muatan Lokal', defaultKkm: 70, isGroup: true, children: [] });
        grpIdx = next.length - 1;
      }
      const existingChildren = next[grpIdx].children || [];
      const letter = String.fromCharCode(97 + existingChildren.length);
      next[grpIdx] = {
        ...next[grpIdx],
        children: [
          ...existingChildren,
          { id: `kd_mulok_${Date.now()}`, label: letter, name, defaultKkm: newMulokKkm || 70 },
        ],
      };
      return { ...prev, kompetensiDasar: next };
    });
    setNewMulokName('');
  };

  const removeKdSubject = (id: string) => {
    setSettings((prev) => ({
      ...prev,
      kompetensiDasar: prev.kompetensiDasar.filter((i) => i.id !== id),
    }));
  };

  const removeMulokChild = (groupId: string, childId: string) => {
    setSettings((prev) => ({
      ...prev,
      kompetensiDasar: prev.kompetensiDasar.map((item) => {
        if (item.id !== groupId || !item.children) return item;
        const filtered = item.children
          .filter((c) => c.id !== childId)
          .map((c, idx) => ({ ...c, label: String.fromCharCode(97 + idx) }));
        return { ...item, children: filtered };
      }),
    }));
  };

  const addCkSubject = () => {
    const name = newCkName.trim();
    if (!name) return;
    const id = `ck_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setSettings((prev) => ({
      ...prev,
      ciriKhusus: [...prev.ciriKhusus, { id, name, defaultKkm: newCkKkm || 70 }],
    }));
    setNewCkName('');
  };

  const removeCkSubject = (id: string) => {
    setSettings((prev) => ({
      ...prev,
      ciriKhusus: prev.ciriKhusus.filter((i) => i.id !== id),
    }));
  };

  // Dokumen pratinjau template kosong (BUKAN data nilai palsu yang disimpan ke DB — khusus untuk mengecek kop, logo, watermark & garis)
  const previewTemplateRecord = useMemo<RaporRecord>(() => {
    const { wali, principal } = resolveActiveSignaturesForClass('Kelas 1 A', sigMap, schoolRaw);
    return {
      id: 'template-preview',
      studentId: 'preview',
      studentName: '(Nama Siswa Otomatis dari Database)',
      nisn: '-',
      nomorInduk: '-',
      absenNumber: '1',
      classId: 'Kelas 1',
      semester: previewSemester,
      academicYear: settings.identity.defaultAcademicYear || '2025/2026',
      status: 'draft',
      scoresKD: {},
      scoresCK: {},
      kehadiran: { sakit: '', izin: '', alpa: '' },
      akhlak: {},
      hafalan: {},
      catatanWaliKelas: 'Catatan perkembangan siswa akan tampil pada kotak ini setelah diisi wali kelas.',
      keputusan: { status: '', kelasTujuan: '', keterangan: '' },
      pengesahan: {
        tempat: settings.identity.tempatPenerbitan || 'Kotayasa',
        tanggal:
          previewSemester === '2'
            ? settings.identity.tanggalPenerbitanGenap
            : settings.identity.tanggalPenerbitanGanjil,
        namaOrangTua: '',
        namaWaliKelas: wali?.ownerName || 'Nama Wali Kelas',
        nipWaliKelas: wali?.ownerNip || '',
        namaKepalaSekolah: principal?.ownerName || 'Nama Kepala Sekolah',
        nipKepalaSekolah: principal?.ownerNip || '',
      },
      history: [],
    };
  }, [previewSemester, settings.identity, sigMap, schoolRaw]);

  const { wali: previewWaliSig, principal: previewPrincipalSig } = useMemo(
    () => resolveActiveSignaturesForClass('Kelas 1 A', sigMap, schoolRaw),
    [sigMap, schoolRaw]
  );

  if (!loaded) {
    return (
      <div className="py-16 flex flex-col items-center justify-center text-slate-500">
        <Loader2 className="w-6 h-6 animate-spin mb-2" />
        <span className="text-sm">Memuat pengaturan desain rapor...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Rapor Siswa / Pengaturan Desain Rapor
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1">
            Pengaturan Desain &amp; Master Rapor
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Atur identitas sekolah, logo, watermark halus, serta daftar mata pelajaran dan predikat rapor resmi hitam putih.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowLivePreview((v) => !v)}
            className="inline-flex items-center gap-2 px-3.5 py-2.5 text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <Eye className="w-4 h-4" />
            <span>{showLivePreview ? 'Sembunyikan Pratinjau' : 'Tampilkan Pratinjau'}</span>
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>{saving ? 'Menyimpan...' : 'Simpan Semua Pengaturan'}</span>
          </button>
        </div>
      </div>

      {toast && (
        <div
          className={`flex items-center gap-2.5 px-4 py-3 rounded-lg text-sm font-medium border ${
            toast.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
              : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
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

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg w-fit">
        {(
          [
            { id: 'identitas', label: 'Identitas Sekolah', icon: Building2 },
            { id: 'logo', label: 'Logo Sekolah', icon: ImageIcon },
            { id: 'watermark', label: 'Watermark Rapor', icon: Stamp },
            { id: 'mapel', label: 'Master Mapel & Predikat', icon: BookOpen },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Main Split: Form + Optional Live Template Preview */}
      <div className={`grid gap-6 ${showLivePreview ? 'xl:grid-cols-[1.1fr_0.9fr]' : 'grid-cols-1'}`}>
        {/* FORM PANEL */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 md:p-6 space-y-5">
          {activeTab === 'identitas' && (
            <>
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Identitas &amp; Kop Dokumen Rapor
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Perubahan otomatis diterapkan pada seluruh rapor baru/draft setelah disimpan.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Nama Yayasan (Opsional)
                  </label>
                  <input
                    type="text"
                    value={settings.identity.namaYayasan}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: { ...p.identity, namaYayasan: e.target.value },
                      }))
                    }
                    placeholder="Contoh: Yayasan Pendidikan Islam Miftahussalam"
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Nama Sekolah <span className="text-rose-600">*</span>
                  </label>
                  <input
                    type="text"
                    value={settings.identity.namaSekolah}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: { ...p.identity, namaSekolah: e.target.value },
                      }))
                    }
                    placeholder="Sekolah Islam Miftahussalam"
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Lokasi Kop (Baris ke-3 Judul)
                  </label>
                  <input
                    type="text"
                    value={settings.identity.subLokasi}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: { ...p.identity, subLokasi: e.target.value },
                      }))
                    }
                    placeholder="KOTAYASA"
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Alamat Lengkap Sekolah (Tampil di Header Kop & Identitas Rapor)
                  </label>
                  <textarea
                    rows={2}
                    value={settings.identity.alamatSekolah}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: { ...p.identity, alamatSekolah: e.target.value },
                      }))
                    }
                    placeholder="Jln. Dipawikrama Komplek Islamic Centre, Kotayasa RT 01/2, Sumbang"
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 resize-none"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Alamat ini otomatis tampil pada header kop rapor & bagian identitas. Nomor telepon ditiadakan agar kop rapor ringkas dan rapi.
                  </p>
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Email Sekolah (Opsional)
                  </label>
                  <input
                    type="email"
                    value={settings.identity.emailSekolah}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: { ...p.identity, emailSekolah: e.target.value },
                      }))
                    }
                    placeholder="Kosongkan jika tidak ditampilkan di kop rapor"
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Slogan / Motto Kaki Rapor
                  </label>
                  <input
                    type="text"
                    value={settings.identity.slogan}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: { ...p.identity, slogan: e.target.value },
                      }))
                    }
                    placeholder="Berilmu, Berakhlak, dan Berprestasi"
                    className="w-full px-3.5 py-2.5 text-sm italic bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Tahun Pelajaran Aktif
                  </label>
                  <select
                    value={settings.identity.defaultAcademicYear}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: { ...p.identity, defaultAcademicYear: e.target.value },
                      }))
                    }
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                  >
                    {ACADEMIC_YEAR_OPTIONS.map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Semester Aktif
                  </label>
                  <select
                    value={settings.identity.defaultSemester}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: {
                          ...p.identity,
                          defaultSemester: e.target.value === '2' ? '2' : '1',
                        },
                      }))
                    }
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                  >
                    <option value="1">Semester 1 (Ganjil)</option>
                    <option value="2">Semester 2 (Genap)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Tempat Penerbitan Rapor
                  </label>
                  <input
                    type="text"
                    value={settings.identity.tempatPenerbitan}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        identity: { ...p.identity, tempatPenerbitan: e.target.value },
                      }))
                    }
                    placeholder="Kotayasa"
                    className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Tgl. Rapor Sem. 1
                    </label>
                    <input
                      type="date"
                      value={settings.identity.tanggalPenerbitanGanjil}
                      onChange={(e) =>
                        setSettings((p) => ({
                          ...p,
                          identity: { ...p.identity, tanggalPenerbitanGanjil: e.target.value },
                        }))
                      }
                      className="w-full px-2.5 py-2.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Tgl. Rapor Sem. 2
                    </label>
                    <input
                      type="date"
                      value={settings.identity.tanggalPenerbitanGenap}
                      onChange={(e) =>
                        setSettings((p) => ({
                          ...p,
                          identity: { ...p.identity, tanggalPenerbitanGenap: e.target.value },
                        }))
                      }
                      className="w-full px-2.5 py-2.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {activeTab === 'logo' && (
            <>
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Pengaturan Logo Sekolah
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Mendukung PNG (termasuk transparan), JPG, dan JPEG. Rasio asli selalu dipertahankan agar logo tidak gepeng atau terpotong.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-5 p-4 border border-dashed border-slate-300 dark:border-slate-700 rounded-xl bg-slate-50/70 dark:bg-slate-950/60">
                <div className="w-28 h-28 bg-white border border-slate-200 rounded-lg flex items-center justify-center p-2 shrink-0">
                  {settings.logo.imageUrl ? (
                    <img
                      src={settings.logo.imageUrl}
                      alt="Pratinjau Logo Sekolah"
                      className="max-w-full max-h-full object-contain"
                    />
                  ) : (
                    <span className="text-[11px] text-slate-400 text-center">Belum ada logo</span>
                  )}
                </div>
                <div className="flex-1 space-y-2.5 text-center sm:text-left">
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-100">
                    {settings.logo.imageUrl ? 'Logo Sekolah Terpasang' : 'Unggah Logo Sekolah dari HP atau Komputer'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Resolusi disarankan minimal 300×300 px (PNG transparan) agar tajam saat dicetak A4 maupun F4.
                  </p>
                  <div className="flex flex-wrap justify-center sm:justify-start gap-2 pt-1">
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/jpg,image/webp"
                      onChange={handleLogoUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => logoInputRef.current?.click()}
                      disabled={uploadingLogo}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      {uploadingLogo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                      <span>{settings.logo.imageUrl ? 'Ganti Logo' : 'Upload Logo'}</span>
                    </button>
                    {settings.logo.imageUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setSettings((p) => ({
                            ...p,
                            logo: { ...p.logo, imageUrl: '' },
                          }))
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Hapus Logo</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Posisi Logo pada Kop Rapor
                  </label>
                  <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg">
                    {(
                      [
                        { id: 'left', label: 'Kiri Atas (Standar)' },
                        { id: 'center', label: 'Tengah Atas' },
                        { id: 'right', label: 'Kanan Atas' },
                      ] as const
                    ).map((pos) => (
                      <button
                        key={pos.id}
                        type="button"
                        onClick={() =>
                          setSettings((p) => ({
                            ...p,
                            logo: { ...p.logo, position: pos.id },
                          }))
                        }
                        className={`px-3.5 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                          settings.logo.position === pos.id
                            ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {pos.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
                    <span>Ukuran Lebar Logo (Rasio Asli Terkunci)</span>
                    <span className="tabular-nums font-semibold">{settings.logo.widthMm} mm</span>
                  </div>
                  <input
                    type="range"
                    min={14}
                    max={40}
                    step={1}
                    value={settings.logo.widthMm}
                    onChange={(e) => {
                      const w = Number(e.target.value);
                      setSettings((p) => ({
                        ...p,
                        logo: {
                          ...p.logo,
                          widthMm: w,
                          heightMm: Math.round((w / Math.max(0.3, p.logo.aspectRatio || 1)) * 10) / 10,
                        },
                      }));
                    }}
                    className="w-full accent-indigo-600"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Geser Horizontal</span>
                      <span className="tabular-nums">{settings.logo.offsetX} mm</span>
                    </div>
                    <input
                      type="range"
                      min={-15}
                      max={15}
                      step={1}
                      value={settings.logo.offsetX}
                      onChange={(e) =>
                        setSettings((p) => ({
                          ...p,
                          logo: { ...p.logo, offsetX: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-indigo-600"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
                      <span>Geser Vertikal</span>
                      <span className="tabular-nums">{settings.logo.offsetY} mm</span>
                    </div>
                    <input
                      type="range"
                      min={-10}
                      max={10}
                      step={1}
                      value={settings.logo.offsetY}
                      onChange={(e) =>
                        setSettings((p) => ({
                          ...p,
                          logo: { ...p.logo, offsetY: Number(e.target.value) },
                        }))
                      }
                      className="w-full accent-indigo-600"
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {activeTab === 'watermark' && (
            <>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    Pengaturan Watermark Rapor
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Watermark tampil berwarna lembut di lapisan belakang rapor (warna asli logo atau warna pilihan Anda) tanpa mengganggu keterbacaan teks &amp; tabel.
                  </p>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer shrink-0 pt-0.5">
                  <input
                    type="checkbox"
                    checked={settings.watermark.enabled}
                    onChange={(e) =>
                      setSettings((p) => ({
                        ...p,
                        watermark: {
                          ...p.watermark,
                          enabled: e.target.checked,
                          type:
                            e.target.checked && p.watermark.type === 'none'
                              ? 'logo'
                              : p.watermark.type,
                        },
                      }))
                    }
                    className="w-4 h-4 rounded text-indigo-600"
                  />
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    Aktifkan
                  </span>
                </label>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Jenis Watermark
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'none', label: 'Tanpa Watermark' },
                        { id: 'logo', label: 'Logo Sekolah / Gambar' },
                        { id: 'school_name', label: 'Tulisan Nama Sekolah' },
                        { id: 'custom_text', label: 'Tulisan Khusus' },
                        { id: 'logo_and_text', label: 'Logo dan Tulisan Sekaligus' },
                      ] as Array<{ id: WatermarkType; label: string }>
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          setSettings((p) => ({
                            ...p,
                            watermark: {
                              ...p.watermark,
                              type: opt.id,
                              enabled: opt.id !== 'none',
                            },
                          }))
                        }
                        className={`px-3.5 py-2.5 text-left text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                          (opt.id === 'none' && !settings.watermark.enabled) ||
                          (settings.watermark.enabled && settings.watermark.type === opt.id)
                            ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200'
                            : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {settings.watermark.enabled && settings.watermark.type !== 'none' && (
                  <>
                    {(settings.watermark.type === 'logo' || settings.watermark.type === 'logo_and_text') && (
                      <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950/50 space-y-3">
                        <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Sumber Gambar Watermark
                        </p>
                        <div className="flex flex-wrap gap-3 text-xs">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              checked={settings.watermark.useSchoolLogo}
                              onChange={() =>
                                setSettings((p) => ({
                                  ...p,
                                  watermark: { ...p.watermark, useSchoolLogo: true },
                                }))
                              }
                            />
                            <span>Gunakan logo sekolah tersimpan</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="radio"
                              checked={!settings.watermark.useSchoolLogo}
                              onChange={() =>
                                setSettings((p) => ({
                                  ...p,
                                  watermark: { ...p.watermark, useSchoolLogo: false },
                                }))
                              }
                            />
                            <span>Unggah gambar watermark khusus</span>
                          </label>
                        </div>

                        {!settings.watermark.useSchoolLogo && (
                          <div className="flex items-center gap-3">
                            <input
                              ref={wmInputRef}
                              type="file"
                              accept="image/png,image/jpeg,image/jpg,image/webp"
                              onChange={handleWatermarkImageUpload}
                              className="hidden"
                            />
                            <button
                              type="button"
                              onClick={() => wmInputRef.current?.click()}
                              disabled={uploadingWm}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-md cursor-pointer"
                            >
                              {uploadingWm ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                              <span>Unggah Gambar</span>
                            </button>
                            {settings.watermark.customImageUrl && (
                              <span className="text-xs text-emerald-700 dark:text-emerald-400">
                                Gambar watermark khusus terpasang
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {(settings.watermark.type === 'custom_text' ||
                      settings.watermark.type === 'logo_and_text') && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Teks Watermark Khusus
                        </label>
                        <input
                          type="text"
                          value={settings.watermark.customText}
                          onChange={(e) =>
                            setSettings((p) => ({
                              ...p,
                              watermark: { ...p.watermark, customText: e.target.value },
                            }))
                          }
                          placeholder="SEKOLAH ISLAM MIFTAHUSSALAM"
                          className="w-full px-3.5 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Posisi Watermark
                        </label>
                        <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg w-full">
                          <button
                            type="button"
                            onClick={() =>
                              setSettings((p) => ({
                                ...p,
                                watermark: { ...p.watermark, position: 'center', rotation: 0 },
                              }))
                            }
                            className={`flex-1 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                              settings.watermark.position === 'center'
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            Tengah (Datar)
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSettings((p) => ({
                                ...p,
                                watermark: { ...p.watermark, position: 'diagonal', rotation: -30 },
                              }))
                            }
                            className={`flex-1 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                              settings.watermark.position === 'diagonal'
                                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                                : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            Diagonal
                          </button>
                        </div>
                      </div>

                      {(settings.watermark.type === 'logo' || settings.watermark.type === 'logo_and_text') && (
                        <div className="sm:col-span-2">
                          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            Mode Warna Logo / Gambar Watermark
                          </label>
                          <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg w-full">
                            {(
                              [
                                { id: 'original', label: 'Warna Asli Logo (Lembut)' },
                                { id: 'tinted', label: 'Warnai Sesuai Pilihan' },
                                { id: 'grayscale', label: 'Abu-abu Resmi' },
                              ] as Array<{ id: WatermarkColorMode; label: string }>
                            ).map((mode) => (
                              <button
                                key={mode.id}
                                type="button"
                                onClick={() =>
                                  setSettings((p) => ({
                                    ...p,
                                    watermark: { ...p.watermark, colorMode: mode.id },
                                  }))
                                }
                                className={`flex-1 py-1.5 px-2 text-xs font-medium rounded-md cursor-pointer ${
                                  (settings.watermark.colorMode || 'original') === mode.id
                                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {mode.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                          Pilihan Warna Watermark
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          {WATERMARK_COLORS.map((c) => (
                            <button
                              key={c.hex}
                              type="button"
                              title={c.label}
                              onClick={() =>
                                setSettings((p) => ({
                                  ...p,
                                  watermark: {
                                    ...p.watermark,
                                    color: c.hex,
                                    colorMode:
                                      (p.watermark.type === 'logo' || p.watermark.type === 'logo_and_text') &&
                                      p.watermark.colorMode === 'grayscale'
                                        ? 'tinted'
                                        : p.watermark.colorMode || 'original',
                                  },
                                }))
                              }
                              className={`w-7 h-7 rounded-md border cursor-pointer transition-transform hover:scale-105 ${
                                settings.watermark.color === c.hex
                                  ? 'ring-2 ring-indigo-600 border-white'
                                  : 'border-slate-300'
                              }`}
                              style={{ backgroundColor: c.hex }}
                            />
                          ))}
                          <input
                            type="color"
                            value={settings.watermark.color || '#059669'}
                            onChange={(e) =>
                              setSettings((p) => ({
                                ...p,
                                watermark: { ...p.watermark, color: e.target.value },
                              }))
                            }
                            className="w-7 h-7 rounded border border-slate-300 cursor-pointer p-0"
                            title="Pilih warna kustom"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
                          <span>Ukuran</span>
                          <span className="tabular-nums font-medium">{settings.watermark.size} mm</span>
                        </div>
                        <input
                          type="range"
                          min={30}
                          max={135}
                          step={5}
                          value={settings.watermark.size}
                          onChange={(e) =>
                            setSettings((p) => ({
                              ...p,
                              watermark: { ...p.watermark, size: Number(e.target.value) },
                            }))
                          }
                          className="w-full accent-indigo-600"
                        />
                      </div>

                      <div>
                        <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
                          <span>Transparansi</span>
                          <span className="tabular-nums font-medium">
                            {Math.round((settings.watermark.opacity ?? 0.12) * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={3}
                          max={30}
                          step={1}
                          value={Math.round((settings.watermark.opacity ?? 0.12) * 100)}
                          onChange={(e) =>
                            setSettings((p) => ({
                              ...p,
                              watermark: { ...p.watermark, opacity: Number(e.target.value) / 100 },
                            }))
                          }
                          className="w-full accent-indigo-600"
                        />
                      </div>

                      <div>
                        <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
                          <span>Rotasi</span>
                          <span className="tabular-nums font-medium">{settings.watermark.rotation}°</span>
                        </div>
                        <input
                          type="range"
                          min={-60}
                          max={60}
                          step={5}
                          value={settings.watermark.rotation}
                          onChange={(e) =>
                            setSettings((p) => ({
                              ...p,
                              watermark: { ...p.watermark, rotation: Number(e.target.value) },
                            }))
                          }
                          className="w-full accent-indigo-600"
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>
            </>
          )}

          {activeTab === 'mapel' && (
            <div className="space-y-6">
              {/* A. Kompetensi Dasar */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    A. Pengembangan Kompetensi Dasar
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      setSettings((p) => ({ ...p, kompetensiDasar: DEFAULT_KOMPETENSI_DASAR }))
                    }
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-indigo-600 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Standar Sekolah
                  </button>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
                  {settings.kompetensiDasar.map((item, idx) => (
                    <div key={item.id} className="px-3.5 py-2.5 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-800 dark:text-slate-100">
                          {idx + 1}. {item.name}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          {!item.isGroup && (
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={item.defaultKkm}
                              onChange={(e) => {
                                const val = Number(e.target.value) || 0;
                                setSettings((p) => ({
                                  ...p,
                                  kompetensiDasar: p.kompetensiDasar.map((x) =>
                                    x.id === item.id ? { ...x, defaultKkm: val } : x
                                  ),
                                }));
                              }}
                              className="w-16 px-2 py-1 text-xs text-center tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded"
                              title="KKM Default"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => removeKdSubject(item.id)}
                            className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="Hapus mapel"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {item.isGroup && item.children && (
                        <div className="mt-2 pl-5 space-y-1.5">
                          {item.children.map((ch) => (
                            <div key={ch.id} className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                              <span>
                                {ch.label}. {ch.name}
                              </span>
                              <div className="flex items-center gap-2">
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  value={ch.defaultKkm}
                                  onChange={(e) => {
                                    const val = Number(e.target.value) || 0;
                                    setSettings((p) => ({
                                      ...p,
                                      kompetensiDasar: p.kompetensiDasar.map((g) =>
                                        g.id === item.id
                                          ? {
                                              ...g,
                                              children: (g.children || []).map((c) =>
                                                c.id === ch.id ? { ...c, defaultKkm: val } : c
                                              ),
                                            }
                                          : g
                                      ),
                                    }));
                                  }}
                                  className="w-14 px-1.5 py-0.5 text-xs text-center tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded"
                                />
                                <button
                                  type="button"
                                  onClick={() => removeMulokChild(item.id, ch.id)}
                                  className="p-0.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                          ))}
                          <div className="flex gap-2 pt-1.5">
                            <input
                              type="text"
                              value={newMulokName}
                              onChange={(e) => setNewMulokName(e.target.value)}
                              placeholder="Tambah sub-mapel Muatan Lokal..."
                              className="flex-1 px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md"
                            />
                            <input
                              type="number"
                              value={newMulokKkm}
                              onChange={(e) => setNewMulokKkm(Number(e.target.value))}
                              className="w-16 px-2 py-1.5 text-xs text-center tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md"
                            />
                            <button
                              type="button"
                              onClick={addMulokChild}
                              className="px-2.5 py-1.5 text-xs font-medium bg-slate-800 dark:bg-slate-700 text-white rounded-md cursor-pointer"
                            >
                              + Sub
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newKdName}
                    onChange={(e) => setNewKdName(e.target.value)}
                    placeholder="Tambah mata pelajaran umum..."
                    className="flex-1 px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                  />
                  <input
                    type="number"
                    value={newKdKkm}
                    onChange={(e) => setNewKdKkm(Number(e.target.value))}
                    className="w-20 px-2.5 py-2 text-xs text-center tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                    title="KKM"
                  />
                  <button
                    type="button"
                    onClick={addKdSubject}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Tambah
                  </button>
                </div>
              </div>

              {/* B. Ciri Khusus */}
              <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    B. Mata Pelajaran Ciri Khusus (PAI &amp; Budi Pekerti)
                  </h3>
                  <button
                    type="button"
                    onClick={() => setSettings((p) => ({ ...p, ciriKhusus: DEFAULT_CIRI_KHUSUS }))}
                    className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-indigo-600 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Standar Sekolah
                  </button>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
                  {settings.ciriKhusus.map((item, idx) => (
                    <div key={item.id} className="flex items-center justify-between px-3.5 py-2 text-sm">
                      <span>
                        {idx + 1}. {item.name}
                      </span>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={item.defaultKkm}
                          onChange={(e) => {
                            const val = Number(e.target.value) || 0;
                            setSettings((p) => ({
                              ...p,
                              ciriKhusus: p.ciriKhusus.map((x) =>
                                x.id === item.id ? { ...x, defaultKkm: val } : x
                              ),
                            }));
                          }}
                          className="w-16 px-2 py-1 text-xs text-center tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded"
                        />
                        <button
                          type="button"
                          onClick={() => removeCkSubject(item.id)}
                          className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newCkName}
                    onChange={(e) => setNewCkName(e.target.value)}
                    placeholder="Tambah mapel ciri khusus (misal: Tahfidz / Hadits)..."
                    className="flex-1 px-3 py-2 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                  />
                  <input
                    type="number"
                    value={newCkKkm}
                    onChange={(e) => setNewCkKkm(Number(e.target.value))}
                    className="w-20 px-2.5 py-2 text-xs text-center tabular-nums bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg"
                  />
                  <button
                    type="button"
                    onClick={addCkSubject}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Tambah
                  </button>
                </div>
              </div>

              {/* C. Aspek Akhlak & Hafalan */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Aspek Penilaian Akhlak
                  </h4>
                  <div className="space-y-1">
                    {settings.akhlakAspects.map((asp) => (
                      <div
                        key={asp}
                        className="flex items-center justify-between px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md"
                      >
                        <span>{asp}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setSettings((p) => ({
                              ...p,
                              akhlakAspects: p.akhlakAspects.filter((x) => x !== asp),
                            }))
                          }
                          className="text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newAkhlak}
                      onChange={(e) => setNewAkhlak(e.target.value)}
                      placeholder="Tambah aspek akhlak..."
                      className="flex-1 px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newAkhlak.trim()) return;
                        setSettings((p) => ({
                          ...p,
                          akhlakAspects: Array.from(new Set([...p.akhlakAspects, newAkhlak.trim()])),
                        }));
                        setNewAkhlak('');
                      }}
                      className="px-2.5 py-1.5 text-xs font-medium bg-slate-800 text-white rounded-md cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Aspek Penguasaan Hafalan Al-Qur&apos;an
                  </h4>
                  <div className="space-y-1">
                    {settings.hafalanAspects.map((asp) => (
                      <div
                        key={asp}
                        className="flex items-center justify-between px-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md"
                      >
                        <span>{asp}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setSettings((p) => ({
                              ...p,
                              hafalanAspects: p.hafalanAspects.filter((x) => x !== asp),
                            }))
                          }
                          className="text-slate-400 hover:text-rose-600 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 pt-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.includeKebersihan}
                      onChange={(e) =>
                        setSettings((p) => ({ ...p, includeKebersihan: e.target.checked }))
                      }
                      className="rounded text-indigo-600"
                    />
                    <span>Tampilkan baris Kebersihan &amp; Kerapian</span>
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newHafalan}
                      onChange={(e) => setNewHafalan(e.target.value)}
                      placeholder="Tambah aspek hafalan..."
                      className="flex-1 px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newHafalan.trim()) return;
                        setSettings((p) => ({
                          ...p,
                          hafalanAspects: Array.from(new Set([...p.hafalanAspects, newHafalan.trim()])),
                        }));
                        setNewHafalan('');
                      }}
                      className="px-2.5 py-1.5 text-xs font-medium bg-slate-800 text-white rounded-md cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>

              {/* D. Ketentuan Predikat Nilai */}
              <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Ketentuan Predikat Nilai Otomatis
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {settings.predicateRules.map((rule, idx) => (
                    <div
                      key={rule.grade}
                      className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950"
                    >
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        Predikat {rule.grade}
                      </div>
                      <div className="text-[11px] text-slate-500 mb-2">{rule.label}</div>
                      <label className="text-[11px] text-slate-600 dark:text-slate-400 block mb-1">
                        Nilai Minimal (≥)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={rule.minScore}
                        onChange={(e) => {
                          const v = Number(e.target.value) || 0;
                          setSettings((p) => ({
                            ...p,
                            predicateRules: p.predicateRules.map((r, i) =>
                              i === idx ? { ...r, minScore: v } : r
                            ),
                          }));
                        }}
                        className="w-full px-2 py-1 text-xs tabular-nums bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* LIVE DESIGN PREVIEW PANEL */}
        {showLivePreview && (
          <div className="bg-slate-100 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Pratinjau Template Resmi (Hitam Putih)
              </span>
              <div className="flex items-center gap-2">
                <div className="inline-flex p-0.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-xs">
                  <button
                    type="button"
                    onClick={() => setPreviewSemester('1')}
                    className={`px-2 py-1 rounded cursor-pointer ${
                      previewSemester === '1'
                        ? 'bg-slate-900 text-white dark:bg-indigo-600'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Sem. 1
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewSemester('2')}
                    className={`px-2 py-1 rounded cursor-pointer ${
                      previewSemester === '2'
                        ? 'bg-slate-900 text-white dark:bg-indigo-600'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Sem. 2
                  </button>
                </div>

                <div className="inline-flex p-0.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-xs">
                  <button
                    type="button"
                    onClick={() => setPreviewPaper('A4')}
                    className={`px-2 py-1 rounded cursor-pointer ${
                      previewPaper === 'A4'
                        ? 'bg-slate-900 text-white dark:bg-indigo-600'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    A4
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewPaper('F4')}
                    className={`px-2 py-1 rounded cursor-pointer ${
                      previewPaper === 'F4'
                        ? 'bg-slate-900 text-white dark:bg-indigo-600'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    F4
                  </button>
                </div>
              </div>
            </div>

            <div className="overflow-auto max-h-[76vh] pb-2 flex justify-center">
              <RaporDocumentView
                record={previewTemplateRecord}
                settings={settings}
                classAvgKD={{}}
                classAvgCK={{}}
                waliSignature={previewWaliSig}
                principalSignature={previewPrincipalSig}
                paperSize={previewPaper}
                respectFinalSnapshot={false}
                scale={0.56}
              />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
              Ukuran {previewPaper === 'F4' ? 'F4 (210 × 330 mm)' : 'A4 (210 × 297 mm)'} · Template{' '}
              {previewSemester === '1'
                ? 'Semester Ganjil (tanpa kotak keputusan kenaikan kelas)'
                : 'Semester Genap (dengan kotak E. Keputusan kenaikan kelas)'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
