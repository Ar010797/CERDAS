import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eraser,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import { RaporSignatureRecord } from '../../lib/raporTypes';
import {
  DEFAULT_SIG_REMOVAL_OPTIONS,
  SignatureRemovalOptions,
  readFileAsDataUrl,
  removeSignatureBackground,
} from '../../lib/signatureProcessor';

interface SignatureBgRemoverUploaderProps {
  title: string;
  subtitle: string;
  roleDefaultLabel: string;
  recordId: string;
  recordType: RaporSignatureRecord['type'];
  classId?: string;
  initialRecord?: RaporSignatureRecord | null;
  fallbackName?: string;
  fallbackNip?: string;
  onSave: (record: RaporSignatureRecord) => Promise<void>;
  onDeleteImage: (recordId: string) => Promise<void>;
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)',
  backgroundSize: '14px 14px',
  backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0px',
  backgroundColor: '#f8fafc',
};

export const SignatureBgRemoverUploader: React.FC<SignatureBgRemoverUploaderProps> = ({
  title,
  subtitle,
  roleDefaultLabel,
  recordId,
  recordType,
  classId,
  initialRecord,
  fallbackName = '',
  fallbackNip = '',
  onSave,
  onDeleteImage,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [ownerName, setOwnerName] = useState(initialRecord?.ownerName || fallbackName);
  const [ownerNip, setOwnerNip] = useState(initialRecord?.ownerNip || fallbackNip);
  const [roleLabel, setRoleLabel] = useState(initialRecord?.roleLabel || roleDefaultLabel);
  const [widthMm, setWidthMm] = useState(initialRecord?.widthMm || 36);
  const [heightMm, setHeightMm] = useState(initialRecord?.heightMm || 24);
  const [lockAspect, setLockAspect] = useState(true);
  const [offsetX, setOffsetX] = useState(initialRecord?.offsetX || 0);
  const [offsetY, setOffsetY] = useState(initialRecord?.offsetY || 0);
  const [aspectRatio, setAspectRatio] = useState(initialRecord?.aspectRatio || 1.8);
  const [consentConfirmed, setConsentConfirmed] = useState<boolean>(
    initialRecord?.consentConfirmed ?? true
  );

  // Gambar tersimpan saat ini vs gambar baru yang sedang diproses
  const [savedImageUrl, setSavedImageUrl] = useState(initialRecord?.imageUrl || '');
  const [rawUploadedUrl, setRawUploadedUrl] = useState<string>('');
  const [processedUrl, setProcessedUrl] = useState<string>('');
  const [useProcessed, setUseProcessed] = useState(true);
  const [bgRemovedFlag, setBgRemovedFlag] = useState<boolean>(initialRecord?.bgRemoved ?? false);
  const [inkCoverage, setInkCoverage] = useState<number | null>(null);
  const [alreadyTransparent, setAlreadyTransparent] = useState(false);

  const [options, setOptions] = useState<SignatureRemovalOptions>(DEFAULT_SIG_REMOVAL_OPTIONS);
  const [processing, setProcessing] = useState(false);
  const [processError, setProcessError] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Sinkronkan state ketika recordId / kelas berubah
  useEffect(() => {
    setOwnerName(initialRecord?.ownerName || fallbackName);
    setOwnerNip(initialRecord?.ownerNip || fallbackNip);
    setRoleLabel(initialRecord?.roleLabel || roleDefaultLabel);
    setWidthMm(initialRecord?.widthMm || 36);
    setHeightMm(initialRecord?.heightMm || 24);
    setOffsetX(initialRecord?.offsetX || 0);
    setOffsetY(initialRecord?.offsetY || 0);
    setAspectRatio(initialRecord?.aspectRatio || 1.8);
    setConsentConfirmed(initialRecord?.consentConfirmed ?? true);
    setSavedImageUrl(initialRecord?.imageUrl || '');
    setBgRemovedFlag(initialRecord?.bgRemoved ?? false);
    setRawUploadedUrl('');
    setProcessedUrl('');
    setProcessError('');
    setStatusMsg(null);
    setConfirmDelete(false);
  }, [recordId, initialRecord?.updatedAt, initialRecord?.imageUrl, fallbackName, fallbackNip, roleDefaultLabel]);

  const runRemoval = async (source: string, nextOpts: SignatureRemovalOptions) => {
    if (!source) return;
    setProcessing(true);
    setProcessError('');
    const result = await removeSignatureBackground(source, nextOpts);
    setProcessing(false);

    if (result.success && result.dataUrl) {
      setProcessedUrl(result.dataUrl);
      setUseProcessed(true);
      setBgRemovedFlag(true);
      setAlreadyTransparent(Boolean(result.alreadyTransparent));
      setInkCoverage(result.inkCoveragePercent ?? null);
      if (result.aspectRatio) {
        setAspectRatio(result.aspectRatio);
        setHeightMm(Math.max(8, Math.min(26, Math.round((widthMm / result.aspectRatio) * 10) / 10)));
      }
    } else {
      // Aturan wajib: JANGAN simpan hasil rusak; pertahankan gambar asli & beri notifikasi
      setProcessedUrl('');
      setUseProcessed(false);
      setBgRemovedFlag(false);
      setInkCoverage(result.inkCoveragePercent ?? null);
      setProcessError(
        result.error || 'Penghapusan background otomatis gagal. Gambar asli dipertahankan.'
      );
    }
  };

  // Jalankan ulang pemrosesan otomatis ketika slider pengaturan diubah pada gambar baru
  useEffect(() => {
    if (!rawUploadedUrl) return;
    const t = setTimeout(() => {
      runRemoval(rawUploadedUrl, options);
    }, 140);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawUploadedUrl, options]);

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const allowed = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    if (!allowed.includes(file.type.toLowerCase())) {
      setStatusMsg({ type: 'error', text: 'Format berkas harus PNG, JPG, atau JPEG.' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setStatusMsg({ type: 'error', text: 'Ukuran berkas maksimal 5 MB.' });
      return;
    }

    try {
      setStatusMsg(null);
      setProcessError('');
      const dataUrl = await readFileAsDataUrl(file);
      setOptions(DEFAULT_SIG_REMOVAL_OPTIONS);
      setRawUploadedUrl(dataUrl);
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'Gagal membaca gambar.' });
    }
  };

  const handleReprocessSaved = () => {
    if (!savedImageUrl) return;
    setRawUploadedUrl(savedImageUrl);
  };

  const activePreviewUrl = rawUploadedUrl
    ? useProcessed && processedUrl
      ? processedUrl
      : rawUploadedUrl
    : savedImageUrl;

  const handleSaveClick = async () => {
    if (!ownerName.trim()) {
      setStatusMsg({ type: 'error', text: 'Nama pemilik tanda tangan wajib diisi.' });
      return;
    }
    if (activePreviewUrl && !consentConfirmed) {
      setStatusMsg({
        type: 'error',
        text: 'Centang konfirmasi persetujuan penggunaan tanda tangan terlebih dahulu.',
      });
      return;
    }
    if (rawUploadedUrl && processError && useProcessed && !processedUrl) {
      setStatusMsg({
        type: 'error',
        text: 'Hasil penghapusan background belum valid. Sesuaikan sensitivitas, unggah ulang, atau pilih pertahankan gambar asli.',
      });
      return;
    }

    setSaving(true);
    setStatusMsg(null);
    try {
      const payload: RaporSignatureRecord = {
        id: recordId,
        type: recordType,
        ...(classId ? { classId } : {}),
        ownerName: ownerName.trim(),
        ownerNip: ownerNip.trim(),
        roleLabel: roleLabel.trim() || roleDefaultLabel,
        imageUrl: activePreviewUrl || '',
        bgRemoved: rawUploadedUrl ? Boolean(useProcessed && processedUrl) : bgRemovedFlag,
        widthMm,
        heightMm: Math.round((widthMm / Math.max(0.3, aspectRatio)) * 10) / 10,
        offsetX,
        offsetY,
        aspectRatio,
        consentConfirmed,
      };
      await onSave(payload);
      setSavedImageUrl(payload.imageUrl);
      setRawUploadedUrl('');
      setProcessedUrl('');
      setProcessError('');
      setStatusMsg({
        type: 'success',
        text: 'Tanda tangan dan identitas berhasil disimpan permanen ke server.',
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'Gagal menyimpan tanda tangan ke server.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDeleteImage = async () => {
    setSaving(true);
    try {
      await onDeleteImage(recordId);
      setSavedImageUrl('');
      setRawUploadedUrl('');
      setProcessedUrl('');
      setProcessError('');
      setConfirmDelete(false);
      setStatusMsg({ type: 'success', text: 'Gambar tanda tangan berhasil dihapus.' });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'Gagal menghapus tanda tangan.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 md:p-6 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>
        </div>
        {savedImageUrl && (
          <div className="text-xs text-slate-500 dark:text-slate-400 shrink-0">
            Status: <span className="font-semibold text-emerald-700 dark:text-emerald-400">Tersimpan</span>
            {bgRemovedFlag ? ' · PNG Transparan' : ' · Gambar Asli'}
          </div>
        )}
      </div>

      {/* Identitas Pemilik Tanda Tangan */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            Nama Lengkap &amp; Gelar <span className="text-rose-600">*</span>
          </label>
          <input
            type="text"
            value={ownerName}
            onChange={(e) => setOwnerName(e.target.value)}
            placeholder="Contoh: Kendar Setiawan, S.Pd."
            className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            NIP (Opsional)
          </label>
          <input
            type="text"
            value={ownerNip}
            onChange={(e) => setOwnerNip(e.target.value)}
            placeholder="Kosongkan jika tidak ada"
            className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
            Label Jabatan di Rapor
          </label>
          <input
            type="text"
            value={roleLabel}
            onChange={(e) => setRoleLabel(e.target.value)}
            placeholder={roleDefaultLabel}
            className="w-full px-3.5 py-2.5 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
      </div>

      {/* Area Upload */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
              Unggah Gambar Tanda Tangan (Hapus Background Otomatis)
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Mendukung foto kamera HP di atas kertas putih, hasil scan, kertas berwarna, bayangan ringan, dan PNG transparan.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/jpg,image/webp"
              onChange={handleFilePick}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              <span>{savedImageUrl || rawUploadedUrl ? 'Unggah Ulang' : 'Pilih Gambar'}</span>
            </button>
            {savedImageUrl && !rawUploadedUrl && (
              <button
                type="button"
                onClick={handleReprocessSaved}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Eraser className="w-4 h-4" />
                <span>Proses Ulang Latar</span>
              </button>
            )}
            {(savedImageUrl || rawUploadedUrl) && !confirmDelete && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-4 h-4" />
                <span>Hapus</span>
              </button>
            )}
          </div>
        </div>

        {confirmDelete && (
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-sm">
            <span className="text-rose-800 dark:text-rose-200 font-medium">
              Yakin ingin menghapus gambar tanda tangan ini?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="px-3 py-1.5 text-xs font-medium bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-md cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteImage}
                disabled={saving}
                className="px-3 py-1.5 text-xs font-medium bg-rose-600 hover:bg-rose-700 text-white rounded-md cursor-pointer disabled:opacity-50"
              >
                Ya, Hapus Gambar
              </button>
            </div>
          </div>
        )}

        {/* Panel Pemrosesan Penghapusan Background Otomatis (jika baru unggah atau proses ulang) */}
        {rawUploadedUrl && (
          <div className="border border-slate-200 dark:border-slate-700 rounded-lg p-4 space-y-4 bg-slate-50/70 dark:bg-slate-950/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                <Eraser className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>Penghapus Background Otomatis (PNG Alpha Transparan)</span>
              </div>
              {processing && (
                <span className="inline-flex items-center gap-1.5 text-xs text-indigo-600 dark:text-indigo-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Memproses piksel gambar...
                </span>
              )}
              {!processing && processedUrl && (
                <span className="text-xs text-emerald-700 dark:text-emerald-400 font-medium tabular-nums">
                  {alreadyTransparent
                    ? 'PNG sudah memiliki latar transparan'
                    : `Background dihapus · Tinta terdeteksi ${inkCoverage ?? 0}%`}
                </span>
              )}
            </div>

            {processError && (
              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <div>
                  <p className="font-semibold">Proses otomatis perlu penyesuaian — gambar asli tetap aman</p>
                  <p className="mt-0.5">{processError}</p>
                </div>
              </div>
            )}

            {/* Perbandingan Asli vs Hasil Transparan */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Gambar Asli Diunggah
                </p>
                <div className="h-32 rounded-lg border border-slate-200 dark:border-slate-700 bg-white flex items-center justify-center p-2 overflow-hidden">
                  <img
                    src={rawUploadedUrl}
                    alt="Tanda tangan asli"
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Hasil Transparan (Pola Kotak = Bening)
                </p>
                <div
                  style={CHECKERBOARD_STYLE}
                  className="h-32 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center p-2 overflow-hidden relative"
                >
                  {processedUrl ? (
                    <img
                      src={processedUrl}
                      alt="Hasil tanda tangan transparan"
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : (
                    <span className="text-xs text-slate-500 text-center px-3">
                      {processing ? 'Memproses...' : 'Belum ada hasil valid — sesuaikan sensitivitas di bawah'}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Kontrol Penyesuaian Halus */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
              <div>
                <div className="flex justify-between text-xs text-slate-600 dark:text-slate-300 mb-1">
                  <span>Sensitivitas Latar</span>
                  <span className="tabular-nums font-medium">{options.sensitivity}</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={88}
                  value={options.sensitivity}
                  onChange={(e) => setOptions((o) => ({ ...o, sensitivity: Number(e.target.value) }))}
                  className="w-full accent-indigo-600"
                />
                <p className="text-[11px] text-slate-500 mt-0.5">Naikkan jika bayangan kertas masih tersisa.</p>
              </div>
              <div>
                <div className="flex justify-between text-xs text-slate-600 dark:text-slate-300 mb-1">
                  <span>Kehalusan Tepi</span>
                  <span className="tabular-nums font-medium">{options.feather}</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={40}
                  value={options.feather}
                  onChange={(e) => setOptions((o) => ({ ...o, feather: Number(e.target.value) }))}
                  className="w-full accent-indigo-600"
                />
                <p className="text-[11px] text-slate-500 mt-0.5">Menjaga tepi goresan tinta tetap halus.</p>
              </div>
              <div>
                <div className="flex justify-between text-xs text-slate-600 dark:text-slate-300 mb-1">
                  <span>Ketajaman Tinta</span>
                  <span className="tabular-nums font-medium">{options.inkBoost}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={options.inkBoost}
                  onChange={(e) => setOptions((o) => ({ ...o, inkBoost: Number(e.target.value) }))}
                  className="w-full accent-indigo-600"
                />
                <p className="text-[11px] text-slate-500 mt-0.5">Memperjelas goresan pena yang tipis.</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200/80 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
                <div className="inline-flex items-center gap-1 p-0.5 bg-slate-200/70 dark:bg-slate-800 rounded-md">
                  <button
                    type="button"
                    onClick={() => setOptions((o) => ({ ...o, inkMode: 'original' }))}
                    className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                      options.inkMode === 'original'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Tinta Asli
                  </button>
                  <button
                    type="button"
                    onClick={() => setOptions((o) => ({ ...o, inkMode: 'black' }))}
                    className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                      options.inkMode === 'black'
                        ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Hitam Resmi (Cetak B&amp;W)
                  </button>
                </div>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={options.autoTrim}
                    onChange={(e) => setOptions((o) => ({ ...o, autoTrim: e.target.checked }))}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>Pangkas tepi kosong</span>
                </label>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={options.despeckle}
                    onChange={(e) => setOptions((o) => ({ ...o, despeckle: e.target.checked }))}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>Bersihkan bintik debu</span>
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOptions(DEFAULT_SIG_REMOVAL_OPTIONS)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 rounded-md cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" /> Reset
                </button>
                {processedUrl && (
                  <button
                    type="button"
                    onClick={() => setUseProcessed((v) => !v)}
                    className="px-2.5 py-1 text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 rounded-md cursor-pointer"
                  >
                    {useProcessed ? 'Pakai Gambar Asli Saja' : 'Pakai Hasil Transparan'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Pengaturan Ukuran & Posisi + Simulasi Nyata di Rapor */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2 border-t border-slate-100 dark:border-slate-800">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Pengaturan Ukuran &amp; Posisi pada Dokumen Rapor
            </p>
            <button
              type="button"
              onClick={() => {
                setWidthMm(36);
                setHeightMm(24);
                setOffsetX(0);
                setOffsetY(0);
              }}
              className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              Reset Posisi
            </button>
          </div>

          {/* Preset Ukuran Nyata */}
          <div className="grid grid-cols-4 gap-1.5">
            {[
              { label: 'Kecil', w: 24, h: 16 },
              { label: 'Normal', w: 34, h: 22 },
              { label: 'Besar', w: 46, h: 30 },
              { label: 'Nyata', w: 58, h: 36 },
            ].map((p) => {
              const isSelected = Math.abs(widthMm - p.w) <= 2;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setWidthMm(p.w);
                    setHeightMm(
                      lockAspect
                        ? Math.min(44, Math.max(10, Math.round(p.w / Math.max(0.5, aspectRatio))))
                        : p.h
                    );
                  }}
                  className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                  }`}
                >
                  <div>{p.label}</div>
                  <div className={`text-[9px] font-normal ${isSelected ? 'text-indigo-100' : 'text-slate-400'}`}>
                    {p.w} mm
                  </div>
                </button>
              );
            })}
          </div>

          <div>
            <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
              <span>Lebar Tanda Tangan</span>
              <span className="tabular-nums font-semibold text-slate-800 dark:text-slate-200">{widthMm} mm</span>
            </div>
            <input
              type="range"
              min={16}
              max={75}
              step={1}
              value={widthMm}
              onChange={(e) => {
                const nextW = Number(e.target.value);
                setWidthMm(nextW);
                if (lockAspect) {
                  setHeightMm(
                    Math.min(44, Math.max(10, Math.round(nextW / Math.max(0.5, aspectRatio))))
                  );
                }
              }}
              className="w-full accent-indigo-600"
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
              <span>Tinggi Maksimal</span>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1 text-[10px] text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={lockAspect}
                    onChange={(e) => setLockAspect(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  Proporsional
                </label>
                <span className="tabular-nums font-semibold text-slate-800 dark:text-slate-200">{heightMm} mm</span>
              </div>
            </div>
            <input
              type="range"
              min={10}
              max={44}
              step={1}
              value={heightMm}
              onChange={(e) => {
                const nextH = Number(e.target.value);
                setHeightMm(nextH);
                if (lockAspect) {
                  setWidthMm(
                    Math.min(75, Math.max(16, Math.round(nextH * Math.max(0.5, aspectRatio))))
                  );
                }
              }}
              className="w-full accent-indigo-600"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
                <span>Geser Kiri / Kanan</span>
                <span className="tabular-nums font-medium">{offsetX > 0 ? `+${offsetX}` : offsetX} mm</span>
              </div>
              <input
                type="range"
                min={-20}
                max={20}
                step={0.5}
                value={offsetX}
                onChange={(e) => setOffsetX(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </div>
            <div>
              <div className="flex justify-between text-xs text-slate-600 dark:text-slate-400 mb-1">
                <span>Geser Atas / Bawah</span>
                <span className="tabular-nums font-medium">{offsetY > 0 ? `+${offsetY}` : offsetY} mm</span>
              </div>
              <input
                type="range"
                min={-18}
                max={18}
                step={0.5}
                value={offsetY}
                onChange={(e) => setOffsetY(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </div>
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Tips: Geser vertikal ke nilai positif (+2 s.d. +6 mm) agar goresan tanda tangan sedikit menyentuh garis/nama seperti tanda tangan asli.
          </p>

          <label className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400 pt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={consentConfirmed}
              onChange={(e) => setConsentConfirmed(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-indigo-600"
            />
            <span>
              Tanda tangan digital ini diunggah dan digunakan pada dokumen rapor resmi atas persetujuan pemiliknya.
            </span>
          </label>
        </div>

        {/* Simulasi Kolom Pengesahan Rapor (Kertas Putih Hitam-Putih — Tanpa Terpotong) */}
        <div>
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
            Pratinjau Nyata pada Kolom Tanda Tangan Rapor
          </p>
          <div
            className="bg-white text-black border border-slate-300 rounded-lg px-5 py-7 flex flex-col items-center justify-center text-center overflow-hidden"
            style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}
          >
            <div className="text-xs font-semibold">{roleLabel || roleDefaultLabel}</div>
            <div className="h-[22mm] w-full flex items-end justify-center relative overflow-visible">
              {activePreviewUrl ? (
                <img
                  src={activePreviewUrl}
                  alt="Simulasi tanda tangan"
                  style={{
                    width: `${widthMm}mm`,
                    maxHeight: `${heightMm}mm`,
                    maxWidth: 'none',
                    objectFit: 'contain',
                    background: 'transparent',
                    position: 'absolute',
                    bottom: 0,
                    left: '50%',
                    transform: `translate(calc(-50% + ${offsetX}mm), ${offsetY}mm)`,
                    pointerEvents: 'none',
                    zIndex: 2,
                  }}
                />
              ) : (
                <span className="text-[11px] text-neutral-400 italic mb-4">
                  (Belum ada gambar tanda tangan)
                </span>
              )}
            </div>
            <div className="w-44 border-b border-dotted border-black relative z-[1]" />
            <div className="text-xs font-bold mt-1">{ownerName || 'Nama Pemilik TTD'}</div>
            {ownerNip.trim() && (
              <div className="text-[10px] text-neutral-800">NIP. {ownerNip.trim()}</div>
            )}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
            *Periksa bahwa tidak ada kotak putih/abu-abu di belakang tanda tangan sebelum menyimpan.
          </p>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`flex items-center gap-2 p-3 rounded-lg text-xs font-medium ${
            statusMsg.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800'
              : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800'
          }`}
        >
          {statusMsg.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
        <button
          type="button"
          onClick={handleSaveClick}
          disabled={saving || processing}
          className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg transition-colors cursor-pointer"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          <span>{saving ? 'Menyimpan...' : 'Simpan Permanen ke Server'}</span>
        </button>
      </div>
    </div>
  );
};

export default SignatureBgRemoverUploader;
