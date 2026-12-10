import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../contexts/AuthContext';
import {
  CheckCircle2,
  Info,
  Loader2,
  ShieldCheck,
  Stamp,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  ALL_AVAILABLE_CLASSES,
  isMtsClass,
  normalizeClassName,
} from '../../lib/schoolClasses';
import {
  RaporSignatureRecord,
  buildWaliSignatureDocId,
} from '../../lib/raporTypes';
import {
  deleteRaporSignatureImage,
  saveRaporSignature,
  subscribeRaporSettings,
  subscribeRaporSignatures,
} from '../../lib/raporService';
import { optimizeSchoolImage } from '../../lib/signatureProcessor';
import SignatureBgRemoverUploader from '../../components/rapor/SignatureBgRemoverUploader';
import RaporTabsNav from '../../components/rapor/RaporTabsNav';

export default function RaporSettingsSignatures() {
  const { userData } = useAuth();
  const isAdmin = userData?.role === 'Admin';
  const basePath = isAdmin ? '/admin/rapor' : '/guru/rapor';
  const assignedClass = userData?.assigned_class || 'Kelas 1 A';

  const [activeTab, setActiveTab] = useState<'wali' | 'kepala'>('wali');
  const [selectedClass, setSelectedClass] = useState<string>(
    normalizeClassName(assignedClass)
  );
  const [principalLevel, setPrincipalLevel] = useState<'SD' | 'MTS'>(
    isMtsClass(assignedClass) ? 'MTS' : 'SD'
  );

  const [sigMap, setSigMap] = useState<Record<string, RaporSignatureRecord>>({});
  const [schoolRaw, setSchoolRaw] = useState<any>(null);
  const [registeredClasses, setRegisteredClasses] = useState<string[]>([]);
  const [teacherByClass, setTeacherByClass] = useState<Record<string, string>>({});
  const [savingStamp, setSavingStamp] = useState(false);
  const [stampToast, setStampToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const stampInputRef = useRef<HTMLInputElement>(null);

  const notifyStamp = (text: string, type: 'success' | 'error' = 'success') => {
    setStampToast({ text, type });
    setTimeout(() => setStampToast(null), 4000);
  };

  useEffect(() => {
    const unsubSigs = subscribeRaporSignatures(setSigMap);
    const unsubSettings = subscribeRaporSettings((_s, raw) => setSchoolRaw(raw));

    const unsubStudents = onSnapshot(collection(db, 'students'), (snap) => {
      const setCls = new Set<string>();
      snap.forEach((d) => {
        const c = d.data()?.classId;
        if (c) setCls.add(normalizeClassName(String(c)));
      });
      const list = Array.from(setCls).sort((a, b) =>
        a.localeCompare(b, 'id', { numeric: true, sensitivity: 'base' })
      );
      setRegisteredClasses(list);
    });

    const unsubUsers = onSnapshot(collection(db, 'users'), (snap) => {
      const map: Record<string, string> = {};
      snap.forEach((d) => {
        const u = d.data();
        if (u.role === 'Guru' && u.assigned_class && u.name) {
          map[normalizeClassName(String(u.assigned_class))] = String(u.name);
        }
      });
      setTeacherByClass(map);
    });

    return () => {
      unsubSigs();
      unsubSettings();
      unsubStudents();
      unsubUsers();
    };
  }, []);

  const classOptions = useMemo(() => {
    if (!isAdmin) return [normalizeClassName(assignedClass)];
    const merged = new Set<string>([...registeredClasses, ...ALL_AVAILABLE_CLASSES]);
    return Array.from(merged).sort((a, b) =>
      a.localeCompare(b, 'id', { numeric: true, sensitivity: 'base' })
    );
  }, [isAdmin, assignedClass, registeredClasses]);

  const waliDocId = buildWaliSignatureDocId(selectedClass);
  const existingWali = sigMap[waliDocId] || null;
  const fallbackWaliName =
    (!isAdmin ? userData?.name : teacherByClass[selectedClass]) || '';

  const principalDocId = principalLevel === 'MTS' ? 'kepala_mts' : 'kepala_sd';
  const existingPrincipal = sigMap[principalDocId] || null;
  const fallbackPrincipalName =
    principalLevel === 'MTS'
      ? schoolRaw?.namaKepalaSekolahMTS || ''
      : schoolRaw?.namaKepalaSekolahSD || schoolRaw?.namaKepalaSekolah || '';
  const fallbackPrincipalNip =
    principalLevel === 'MTS'
      ? schoolRaw?.nipKepalaSekolahMTS || ''
      : schoolRaw?.nipKepalaSekolahSD || schoolRaw?.nipKepalaSekolah || '';

  const currentStampUrl =
    principalLevel === 'MTS'
      ? schoolRaw?.stempelSekolahMTS || schoolRaw?.stempelSekolah || ''
      : schoolRaw?.stempelSekolahSD || schoolRaw?.stempelSekolah || '';

  const configuredWaliCount = Object.values(sigMap).filter(
    (s) => s.type === 'wali_kelas' && Boolean(s.imageUrl)
  ).length;

  const actorName = userData?.name || userData?.username || 'Pengguna';

  const saveOfficialStamp = async (stampBase64: string | null) => {
    setSavingStamp(true);
    try {
      const payload =
        principalLevel === 'MTS'
          ? { stempelSekolahMTS: stampBase64 || '' }
          : { stempelSekolahSD: stampBase64 || '', stempelSekolah: stampBase64 || '' };

      await setDoc(doc(db, 'pengaturan_sekolah', 'utama'), payload, { merge: true });
      await setDoc(doc(db, 'settings', 'school'), payload, { merge: true });
      setSchoolRaw((prev: any) => ({ ...(prev || {}), ...payload }));
      notifyStamp(
        stampBase64
          ? `Stempel resmi ${principalLevel === 'MTS' ? 'MTs' : 'SD'} berhasil disimpan.`
          : `Stempel resmi ${principalLevel === 'MTS' ? 'MTs' : 'SD'} dihapus.`
      );
    } catch (err: any) {
      notifyStamp(err?.message || 'Gagal memperbarui stempel resmi.', 'error');
    } finally {
      setSavingStamp(false);
    }
  };

  const handleStampFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSavingStamp(true);
    try {
      const opt = await optimizeSchoolImage(file, 480);
      await saveOfficialStamp(opt.dataUrl);
    } catch (err: any) {
      notifyStamp(err?.message || 'Gagal memproses gambar stempel.', 'error');
      setSavingStamp(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Rapor Siswa / Pengaturan Tanda Tangan
          </p>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1">
            Pengaturan Tanda Tangan &amp; Stempel Resmi
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Unggah tanda tangan asli dengan penghapusan background otomatis dan kelola stempel sekolah di satu tempat.
          </p>
        </div>

        <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          TTD Wali Kelas aktif: <span className="font-semibold text-slate-800 dark:text-slate-200">{configuredWaliCount}</span>
          {' · '}
          Kepala SD: <span className="font-semibold text-slate-800 dark:text-slate-200">{sigMap['kepala_sd']?.imageUrl ? 'Aktif' : 'Belum'}</span>
          {' · '}
          Kepala MTs: <span className="font-semibold text-slate-800 dark:text-slate-200">{sigMap['kepala_mts']?.imageUrl ? 'Aktif' : 'Belum'}</span>
        </div>
      </div>

      <RaporTabsNav basePath={basePath} active="tanda-tangan" />

      {/* Catatan Perlindungan Arsip Rapor Lama */}
      <div className="flex items-start gap-3 p-4 rounded-xl bg-slate-100/80 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
        <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <span className="font-semibold text-slate-900 dark:text-slate-100">Perlindungan Arsip:</span>{' '}
          Perubahan tanda tangan hanya berlaku untuk rapor draft dan rapor baru. Arsip rapor lama yang sudah difinalisasi tetap mempertahankan tanda tangan resminya kecuali diperbarui secara eksplisit melalui menu Arsip Rapor. Kolom orang tua/wali murid selalu disediakan kosong untuk tanda tangan manual.
        </p>
      </div>

      {/* Tab Switcher */}
      <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
        <button
          type="button"
          onClick={() => setActiveTab('wali')}
          className={`px-4 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
            activeTab === 'wali'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          A. Tanda Tangan Wali Kelas
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('kepala')}
          className={`px-4 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
            activeTab === 'kepala'
              ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          B. Kepala Sekolah &amp; Stempel
        </button>
      </div>

      {activeTab === 'wali' ? (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <label className="text-sm font-medium text-slate-700 dark:text-slate-300 shrink-0">
              Pilih Kelas Wali Kelas:
            </label>
            <select
              value={selectedClass}
              disabled={!isAdmin}
              onChange={(e) => setSelectedClass(e.target.value)}
              className="w-full sm:w-72 px-3.5 py-2 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg font-medium text-slate-900 dark:text-slate-100 disabled:opacity-70"
            >
              {classOptions.map((cls) => {
                const hasSig = Boolean(sigMap[buildWaliSignatureDocId(cls)]?.imageUrl);
                return (
                  <option key={cls} value={cls}>
                    {cls} {hasSig ? '— (TTD Tersimpan)' : ''}
                  </option>
                );
              })}
            </select>
            {!isAdmin && (
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Sesuai kelas binaan Anda ({selectedClass}).
              </span>
            )}
          </div>

          <SignatureBgRemoverUploader
            title={`Tanda Tangan Wali Kelas — ${selectedClass}`}
            subtitle="Otomatis tampil di atas nama Wali Kelas pada rapor siswa kelas ini dengan latar belakang transparan."
            roleDefaultLabel="Wali Kelas"
            recordId={waliDocId}
            recordType="wali_kelas"
            classId={selectedClass}
            initialRecord={existingWali}
            fallbackName={fallbackWaliName}
            onSave={(rec) => saveRaporSignature(rec, actorName)}
            onDeleteImage={(id) => deleteRaporSignatureImage(id, actorName)}
          />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <div className="inline-flex p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setPrincipalLevel('SD')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                  principalLevel === 'SD'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Kepala Sekolah SD / MI (Kelas 1–6)
              </button>
              <button
                type="button"
                onClick={() => setPrincipalLevel('MTS')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                  principalLevel === 'MTS'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Kepala Madrasah MTs (Kelas 7–9)
              </button>
            </div>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <Info className="w-3.5 h-3.5" />
              <span>Rapor &amp; dokumen resmi otomatis memilih pejabat SD atau MTs berdasarkan jenjang kelas siswa.</span>
            </div>
          </div>

          <SignatureBgRemoverUploader
            title={
              principalLevel === 'MTS'
                ? 'Tanda Tangan Kepala Madrasah (Jenjang MTs — Kelas 7–9)'
                : 'Tanda Tangan Kepala Sekolah (Jenjang SD / MI — Kelas 1–6)'
            }
            subtitle="Tersinkronisasi otomatis dengan pengaturan sekolah utama, absensi, RPP, dan seluruh rapor pada jenjang terkait."
            roleDefaultLabel={principalLevel === 'MTS' ? 'Kepala Madrasah' : 'Kepala Sekolah'}
            recordId={principalDocId}
            recordType={principalLevel === 'MTS' ? 'kepala_mts' : 'kepala_sd'}
            initialRecord={existingPrincipal}
            fallbackName={fallbackPrincipalName}
            fallbackNip={fallbackPrincipalNip}
            onSave={(rec) => saveRaporSignature(rec, actorName)}
            onDeleteImage={(id) => deleteRaporSignatureImage(id, actorName)}
          />

          {/* Stempel Resmi Satuan Pendidikan (SD / MTs) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
                  <Stamp className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Stempel Resmi Sekolah ({principalLevel === 'MTS' ? 'Jenjang MTs' : 'Jenjang SD'})
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Digunakan otomatis pada rekap presensi bulanan, daftar nilai PDF, dan surat resmi sekolah.
                  </p>
                </div>
              </div>
              {currentStampUrl && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Stempel Aktif</span>
                </span>
              )}
            </div>

            {stampToast && (
              <div
                className={`px-3.5 py-2.5 rounded-lg text-xs font-medium border ${
                  stampToast.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                }`}
              >
                {stampToast.text}
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-dashed border-slate-300 dark:border-slate-700">
              <div className="w-24 h-24 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-center p-2 shrink-0">
                {currentStampUrl ? (
                  <img
                    src={currentStampUrl}
                    alt={`Stempel ${principalLevel}`}
                    className="max-w-full max-h-full object-contain"
                  />
                ) : (
                  <span className="text-[11px] text-slate-400 text-center">Belum ada stempel</span>
                )}
              </div>

              <div className="flex-1 text-center sm:text-left space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Disarankan format PNG transparan berbentuk bulat atau oval agar terlihat rapi di atas dokumen PDF.
                </p>
                <div className="flex flex-wrap justify-center sm:justify-start gap-2">
                  <input
                    ref={stampInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/jpg,image/webp"
                    onChange={handleStampFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={savingStamp}
                    onClick={() => stampInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    {savingStamp ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>{currentStampUrl ? 'Ganti Stempel' : 'Unggah Stempel'}</span>
                  </button>
                  {currentStampUrl && (
                    <button
                      type="button"
                      disabled={savingStamp}
                      onClick={() => saveOfficialStamp(null)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Hapus</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
