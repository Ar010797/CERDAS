import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  CheckCircle2,
  Download,
  FileText,
  Loader2,
  Lock,
  Printer,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { useAuth } from '../../contexts/AuthContext';
import {
  DEFAULT_RAPOR_SETTINGS,
  RaporPaperSize,
  RaporRecord,
  RaporSettingsData,
  RaporSignatureRecord,
  computeClassAverages,
  formatIndonesianDate,
  formatSemesterOfficialLabel,
} from '../../lib/raporTypes';
import {
  resolveActiveSignaturesForClass,
  subscribeRaporSettings,
  subscribeRaporSignatures,
} from '../../lib/raporService';
import { isClassMatch } from '../../lib/schoolClasses';
import RaporDocumentView from '../../components/rapor/RaporDocumentView';
import { downloadRaporPdf } from '../../lib/raporPdfGenerator';

export default function WaliMuridRaporView() {
  const { userData } = useAuth();
  const [records, setRecords] = useState<RaporRecord[]>([]);
  const [classPeerRecords, setClassPeerRecords] = useState<RaporRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [loading, setLoading] = useState(true);

  const [settings, setSettings] = useState<RaporSettingsData>(DEFAULT_RAPOR_SETTINGS);
  const [schoolRaw, setSchoolRaw] = useState<any>(null);
  const [sigMap, setSigMap] = useState<Record<string, RaporSignatureRecord>>({});

  const [paperSize, setPaperSize] = useState<RaporPaperSize>('A4');
  const [zoom, setZoom] = useState<number>(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) return 0.44;
    if (typeof window !== 'undefined' && window.innerWidth < 1100) return 0.72;
    return 0.88;
  });
  const [downloading, setDownloading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const unsubSettings = subscribeRaporSettings((s, raw) => {
      setSettings(s);
      setSchoolRaw(raw);
    });
    const unsubSigs = subscribeRaporSignatures(setSigMap);
    return () => {
      unsubSettings();
      unsubSigs();
    };
  }, []);

  useEffect(() => {
    if (!userData?.uid) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const q = query(collection(db, 'rapor_siswa'), where('studentId', '==', userData.uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: RaporRecord[] = [];
        snap.forEach((d) => {
          const data = { id: d.id, ...(d.data() as any) } as RaporRecord;
          if (data.status === 'final') {
            list.push(data);
          }
        });
        list.sort((a, b) => {
          const yCmp = String(b.academicYear || '').localeCompare(String(a.academicYear || ''));
          if (yCmp !== 0) return yCmp;
          return String(b.semester || '').localeCompare(String(a.semester || ''));
        });
        setRecords(list);
        setSelectedId((prev) => {
          if (prev && list.some((r) => r.id === prev)) return prev;
          return list[0]?.id || '';
        });
        setLoading(false);
      },
      (err) => {
        console.warn('Error loading student rapor records:', err);
        setErrorMsg('Gagal memuat arsip rapor. Silakan muat ulang halaman.');
        setLoading(false);
      }
    );
    return () => unsub();
  }, [userData?.uid]);

  const selectedRecord = useMemo(
    () => records.find((r) => r.id === selectedId) || records[0] || null,
    [records, selectedId]
  );

  // Ambil data rapor teman sekelas pada tahun pelajaran & semester yang sama untuk rata-rata kelas asli
  useEffect(() => {
    if (!selectedRecord?.academicYear) {
      setClassPeerRecords([]);
      return;
    }
    const q = query(
      collection(db, 'rapor_siswa'),
      where('academicYear', '==', selectedRecord.academicYear)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const peers: RaporRecord[] = [];
        snap.forEach((d) => {
          const rec = { id: d.id, ...(d.data() as any) } as RaporRecord;
          if (
            rec.semester === selectedRecord.semester &&
            isClassMatch(rec.classId, selectedRecord.classId)
          ) {
            peers.push(rec);
          }
        });
        setClassPeerRecords(peers);
      },
      () => {
        setClassPeerRecords(selectedRecord ? [selectedRecord] : []);
      }
    );
    return () => unsub();
  }, [selectedRecord?.academicYear, selectedRecord?.semester, selectedRecord?.classId]);

  const effectiveKD = selectedRecord?.finalSnapshot?.kompetensiDasar || settings.kompetensiDasar;
  const effectiveCK = selectedRecord?.finalSnapshot?.ciriKhusus || settings.ciriKhusus;

  const { classAvgKD, classAvgCK } = useMemo(() => {
    if (!selectedRecord) {
      return {
        classAvgKD: {} as Record<string, number | null>,
        classAvgCK: {} as Record<string, number | null>,
      };
    }
    const source = classPeerRecords.length > 0 ? classPeerRecords : [selectedRecord];
    const result = computeClassAverages(source, effectiveKD, effectiveCK);
    return {
      classAvgKD: result.kd,
      classAvgCK: result.ck,
    };
  }, [classPeerRecords, selectedRecord, effectiveKD, effectiveCK]);

  const activeSigs = useMemo(() => {
    if (!selectedRecord) return { wali: null, principal: null };
    return resolveActiveSignaturesForClass(selectedRecord.classId, sigMap, schoolRaw);
  }, [selectedRecord, sigMap, schoolRaw]);

  const handlePrint = () => {
    const styleId = 'rapor-dynamic-page-size';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    const pageH = paperSize === 'F4' ? '330mm' : '297mm';
    styleEl.textContent = `@media print { @page { size: 210mm ${pageH}; margin: 0; } }`;
    setTimeout(() => window.print(), 80);
  };

  const handleDownloadPdf = async () => {
    if (!selectedRecord) return;
    setDownloading(true);
    setErrorMsg(null);
    try {
      await downloadRaporPdf({
        record: selectedRecord,
        settings,
        classAvgKD,
        classAvgCK,
        waliSignature: activeSigs.wali,
        principalSignature: activeSigs.principal,
        paperSize,
        respectFinalSnapshot: true,
      });
    } catch (err) {
      console.error('Download PDF rapor error:', err);
      setErrorMsg('Gagal membuat berkas PDF rapor. Silakan coba lagi.');
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-slate-500 dark:text-slate-400">
        <Loader2 className="w-7 h-7 animate-spin text-indigo-600 mb-3" />
        <p className="text-sm font-medium">Memuat rapor resmi siswa...</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header & Controls (hidden when printing) */}
      <div className="no-print bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <FileText className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
              <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                Rapor Resmi Siswa
              </h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Menampilkan dokumen rapor yang telah difinalisasi dan disahkan oleh Wali Kelas.
            </p>
          </div>

          {selectedRecord && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-800 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setPaperSize('A4')}
                  className={`px-3 py-2 transition-colors ${
                    paperSize === 'A4'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  A4
                </button>
                <button
                  type="button"
                  onClick={() => setPaperSize('F4')}
                  className={`px-3 py-2 transition-colors ${
                    paperSize === 'F4'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  F4
                </button>
              </div>

              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold transition-colors"
              >
                <Printer className="w-4 h-4" />
                <span>Cetak</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadPdf}
                disabled={downloading}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors shadow-xs"
              >
                {downloading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>{downloading ? 'Membuat PDF...' : `Unduh PDF (${paperSize})`}</span>
              </button>
            </div>
          )}
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {errorMsg}
          </div>
        )}

        {records.length > 0 && selectedRecord && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Pilih Periode:
              </label>
              <select
                value={selectedRecord.id}
                onChange={(e) => setSelectedId(e.target.value)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100"
              >
                {records.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.academicYear} — Semester {formatSemesterOfficialLabel(r.semester)} ({r.classId})
                  </option>
                ))}
              </select>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900 text-[11px] font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Final · {selectedRecord.finalizedAt ? formatIndonesianDate(selectedRecord.finalizedAt.slice(0, 10)) : 'Tersahkan'}
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.35, +(z - 0.1).toFixed(2)))}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                title="Perkecil"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="w-11 text-center font-mono text-[11px]">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.2, +(z + 0.1).toFixed(2)))}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                title="Perbesar"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Empty State */}
      {!selectedRecord ? (
        <div className="no-print bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto mb-3">
            <Lock className="w-6 h-6" />
          </div>
          <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
            Belum Ada Rapor Resmi yang Difinalisasi
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto mt-1.5 leading-relaxed">
            Rapor resmi akan tampil secara otomatis di halaman ini setelah Wali Kelas menyelesaikan pengisian dan mengesahkan rapor Ananda.
          </p>
        </div>
      ) : (
        <div className="rapor-print-container overflow-x-auto pb-8 print:overflow-visible print:pb-0">
          <RaporDocumentView
            id="walimurid-rapor-sheet"
            record={selectedRecord}
            settings={settings}
            classAvgKD={classAvgKD}
            classAvgCK={classAvgCK}
            waliSignature={activeSigs.wali}
            principalSignature={activeSigs.principal}
            paperSize={paperSize}
            respectFinalSnapshot={true}
            scale={zoom}
          />
        </div>
      )}
    </div>
  );
}
