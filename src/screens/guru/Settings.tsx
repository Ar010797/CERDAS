import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  doc,
  updateDoc,
  collection,
  writeBatch,
  query,
  where,
  getDocs,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAuth } from '../../contexts/AuthContext';
import {
  BookOpen,
  Building,
  AlertTriangle,
  Trash2,
  Save,
  Users,
  CheckCircle,
  PenTool,
  ArrowRight,
  SlidersHorizontal,
} from 'lucide-react';
import ClassSelectWithCustom from '../../components/ClassSelectWithCustom';

export default function SettingsGuru() {
  const { userData, login } = useAuth();
  const assignedClass = userData?.assigned_class || 'Kelas 1';

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  // --- Assigned Class State ---
  const [kelasName, setKelasName] = useState(assignedClass);
  const [waliName, setWaliName] = useState(userData?.name || '');
  const [tahunAjaran, setTahunAjaran] = useState(userData?.academicYear || '2026/2027 - Ganjil');
  const [savingKelas, setSavingKelas] = useState(false);

  const handleSaveKelas = async () => {
    if (!kelasName.trim() || !waliName.trim() || !userData?.uid) return;
    setSavingKelas(true);
    try {
      await updateDoc(doc(db, 'users', userData.uid), {
        assigned_class: kelasName,
        name: waliName,
        academicYear: tahunAjaran,
      });
      login({
        ...userData,
        assigned_class: kelasName,
        name: waliName,
        academicYear: tahunAjaran,
      });
      showToast('Identitas kelas berhasil diperbarui!', 'success');
    } catch (error) {
      console.error(error);
      showToast('Gagal memperbarui identitas kelas.', 'error');
    } finally {
      setSavingKelas(false);
    }
  };

  const [isResetModalOpen, setIsResetModalOpen] = useState(false);
  const [resetConfirmationText, setResetConfirmationText] = useState('');
  const [resetting, setResetting] = useState(false);

  const executeDangerReset = async () => {
    if (resetConfirmationText !== `RESET-${assignedClass}`.toUpperCase()) {
      showToast(`Konfirmasi teks tidak cocok. Ketik RESET-${assignedClass}`, 'error');
      return;
    }

    setResetting(true);
    try {
      const qStudents = query(collection(db, 'students'), where('classId', '==', assignedClass));
      const snapStudents = await getDocs(qStudents);
      const studentIds = snapStudents.docs.map((d) => d.id);

      let batch = writeBatch(db);
      let count = 0;

      for (const d of snapStudents.docs) {
        batch.delete(d.ref);
        count++;
      }

      for (const id of studentIds) {
        batch.delete(doc(db, 'grades', id));
        count++;
        if (count >= 480) {
          await batch.commit();
          batch = writeBatch(db);
          count = 0;
        }
      }

      for (const id of studentIds) {
        const qAtt = query(collection(db, 'attendance'), where('studentId', '==', id));
        const snapAtt = await getDocs(qAtt);
        for (const docAtt of snapAtt.docs) {
          batch.delete(docAtt.ref);
          count++;
          if (count >= 480) {
            await batch.commit();
            batch = writeBatch(db);
            count = 0;
          }
        }
      }

      if (userData?.uid) {
        const qLP = query(collection(db, 'lesson_plans'), where('teacherId', '==', userData.uid));
        const snapLP = await getDocs(qLP);
        for (const docLP of snapLP.docs) {
          batch.delete(docLP.ref);
          count++;
          if (count >= 480) {
            await batch.commit();
            batch = writeBatch(db);
            count = 0;
          }
        }
      }

      if (count > 0) {
        await batch.commit();
      }

      showToast(`Berhasil menghapus seluruh data siswa, nilai, absensi, dan RPP di ${assignedClass}!`, 'success');
      setIsResetModalOpen(false);
      setResetConfirmationText('');
    } catch (error: any) {
      console.error(error);
      showToast(`Gagal menghapus data: ${error.message || 'Terjadi kesalahan'}`, 'error');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-8 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">Pengaturan Kelas</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Kelola identitas wali kelas dan pemeliharaan data untuk {assignedClass}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Identitas Kelas */}
        <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800">
          <h3 className="text-lg font-bold text-slate-800 dark:text-white mb-4 flex items-center space-x-2">
            <Users className="w-5 h-5 text-indigo-500" />
            <span>Identitas Kelas</span>
          </h3>
          <div className="space-y-4">
            <div>
              <ClassSelectWithCustom
                label="Nama Kelas yang Anda Pegang"
                value={kelasName}
                onChange={(val) => setKelasName(val)}
                className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all font-semibold dark:text-white"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                Nama Wali Kelas (beserta gelar)
              </label>
              <input
                type="text"
                placeholder="Contoh: Ahmad Budi, S.Pd."
                value={waliName}
                onChange={(e) => setWaliName(e.target.value)}
                className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all dark:text-white"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                Tahun Ajaran &amp; Semester
              </label>
              <input
                type="text"
                placeholder="Contoh: 2026/2027 - Ganjil"
                value={tahunAjaran}
                onChange={(e) => setTahunAjaran(e.target.value)}
                className="w-full px-4 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none transition-all dark:text-white"
              />
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-2">
                Nama wali kelas dan kelas binaan otomatis dipakai pada E-RPP dan E-Rapor.
              </p>
            </div>
            <button
              onClick={handleSaveKelas}
              disabled={savingKelas || !kelasName.trim() || !waliName.trim()}
              className="flex items-center justify-center space-x-2 w-full bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2.5 rounded-xl transition-colors font-medium text-sm disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>{savingKelas ? 'Menyimpan...' : 'Simpan Identitas Kelas'}</span>
            </button>
          </div>
        </div>

        {/* Kolom Kanan: Akses Pengaturan Terpadu & Danger Zone */}
        <div className="space-y-8">
          <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800 space-y-4">
            <h3 className="text-lg font-bold text-slate-800 dark:text-white flex items-center space-x-2">
              <SlidersHorizontal className="w-5 h-5 text-indigo-500" />
              <span>Pengaturan Terpusat Lainnya</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Agar tidak ada menu ganda, pengaturan sekolah, tanda tangan, dan mata pelajaran dikelola langsung dari masing-masing modul utamanya:
            </p>

            <div className="space-y-2.5">
              <Link
                to="/guru/rapor/desain"
                className="flex items-center justify-between p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 border border-slate-200/80 dark:border-slate-700 transition-colors group"
              >
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 border border-slate-200/70 dark:border-slate-700">
                    <Building className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-800 dark:text-white">Nama, Alamat &amp; Desain Rapor</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Atur identitas sekolah, kop, logo, &amp; watermark</p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-indigo-600 group-hover:translate-x-0.5 transition-all" />
              </Link>

              <Link
                to="/guru/rapor/tanda-tangan"
                className="flex items-center justify-between p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 border border-slate-200/80 dark:border-slate-700 transition-colors group"
              >
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 border border-slate-200/70 dark:border-slate-700">
                    <PenTool className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-800 dark:text-white">Tanda Tangan &amp; Stempel Resmi</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">TTD wali kelas, kepala sekolah, &amp; stempel PDF</p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-indigo-600 group-hover:translate-x-0.5 transition-all" />
              </Link>

              <Link
                to="/guru/grades"
                className="flex items-center justify-between p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 border border-slate-200/80 dark:border-slate-700 transition-colors group"
              >
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 border border-slate-200/70 dark:border-slate-700">
                    <BookOpen className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-800 dark:text-white">Mata Pelajaran &amp; Target KKM</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Kelola daftar mapel &amp; KKM di menu Input Nilai</p>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-indigo-600 group-hover:translate-x-0.5 transition-all" />
              </Link>
            </div>
          </div>

          {/* Danger Zone */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl shadow-sm border border-red-100 dark:border-red-950/60 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-32 h-32 bg-red-50 dark:bg-red-950/30 rounded-bl-full -z-0 opacity-50" />
            <h3 className="text-lg font-bold text-red-600 mb-4 flex items-center space-x-2 relative z-10">
              <AlertTriangle className="w-5 h-5" />
              <span>Danger Zone</span>
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-4 relative z-10">
              Menghapus seluruh data siswa (dan nilainya) pada <strong>{assignedClass}</strong>.
              Tindakan ini tidak dapat dibatalkan!
            </p>
            <button
              onClick={() => setIsResetModalOpen(true)}
              className="w-full flex items-center justify-center space-x-2 bg-red-100 hover:bg-red-200 text-red-700 px-4 py-3 rounded-xl transition-colors font-medium text-sm relative z-10 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Reset Data {assignedClass}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Custom Reset Modal */}
      {isResetModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-md w-full p-6 shadow-xl relative overflow-hidden animate-in fade-in zoom-in duration-200 border border-slate-200 dark:border-slate-800">
            <div className="absolute top-0 right-0 w-32 h-32 bg-red-50 dark:bg-red-950/30 rounded-bl-full -z-0 opacity-50" />
            <div className="relative z-10">
              <div className="w-12 h-12 bg-red-100 text-red-600 rounded-2xl flex items-center justify-center mb-5">
                <AlertTriangle className="w-6 h-6" />
              </div>

              <h2 className="text-xl font-bold text-slate-800 dark:text-white mb-2">Apakah Anda Yakin?</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 mb-6 leading-relaxed">
                Tindakan ini akan <strong>MENGHAPUS SELURUH DATA KELAS</strong> (Siswa, Nilai, Absensi, RPP) pada {assignedClass} secara permanen.
                <br /><br />
                Ketik <strong>RESET-{assignedClass}</strong> untuk mengonfirmasi.
              </p>

              <input
                type="text"
                placeholder={`RESET-${assignedClass}`}
                value={resetConfirmationText}
                onChange={(e) => setResetConfirmationText(e.target.value.toUpperCase())}
                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-red-500 focus:border-red-500 transition-all outline-none mb-6 font-medium text-slate-800 dark:text-white text-center uppercase"
              />

              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setIsResetModalOpen(false);
                    setResetConfirmationText('');
                  }}
                  className="flex-1 py-3 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 rounded-xl font-medium text-sm transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  onClick={executeDangerReset}
                  disabled={resetConfirmationText !== `RESET-${assignedClass}`.toUpperCase() || resetting}
                  className="flex-1 py-3 px-4 bg-red-600 hover:bg-red-700 text-white rounded-xl font-medium text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2 cursor-pointer"
                >
                  {resetting ? (
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  )}
                  <span>{resetting ? 'Menghapus...' : 'Lanjut Hapus'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-6 right-6 z-50 animate-in fade-in slide-in-from-bottom-5 duration-300">
          <div className={`flex items-center space-x-3 px-5 py-3.5 rounded-2xl shadow-xl text-white ${toast.type === 'success' ? 'bg-emerald-600' : 'bg-red-600'}`}>
            {toast.type === 'success' ? <CheckCircle className="w-5 h-5 shrink-0" /> : <AlertTriangle className="w-5 h-5 shrink-0" />}
            <span className="text-sm font-medium">{toast.message}</span>
          </div>
        </div>
      )}
    </div>
  );
}
