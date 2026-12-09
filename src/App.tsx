import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { DashboardLayout } from './components/layout/DashboardLayout';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import Login from './screens/Login';
import AdminDashboard from './screens/admin/Dashboard';
import StudentsAdmin from './screens/admin/Students';
import UsersAdmin from './screens/admin/Users';
import AcademicYearsAdmin from './screens/admin/AcademicYears';
import AnnouncementsAdmin from './screens/admin/Announcements';
import GuruDashboard from './screens/guru/Dashboard';
import GradesGuru from './screens/guru/Grades';
import AttendanceGuru from './screens/guru/Attendance';
import LessonPlansGuru from './screens/guru/LessonPlans';
import SettingsGuru from './screens/guru/Settings';
import QuestionBankGuru from './screens/guru/QuestionBank';
import FinanceGuru from './screens/guru/Finance';
import OfflineGraderGuru from './screens/guru/OfflineGrader';
import WaliMuridDashboard from './screens/walimurid/Dashboard';
import WaliMuridRaporView from './screens/walimurid/RaporView';
import RaporModule from './screens/rapor/RaporModule';
import RaporSettingsDesign from './screens/rapor/RaporSettingsDesign';
import RaporSettingsSignatures from './screens/rapor/RaporSettingsSignatures';
import SchedulesScreen from './screens/Schedules';
import AcademicCalendar from './screens/AcademicCalendar';
import AssignmentsScreen from './screens/Assignments';

const ProtectedRoute = ({ children, allowedRoles }: { children: React.ReactNode, allowedRoles: string[] }) => {
  const { userData, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-4 transition-colors">
        <div className="w-8 h-8 border-3 border-indigo-200 dark:border-indigo-900 border-t-indigo-600 dark:border-t-indigo-400 rounded-full animate-spin mb-3" />
        <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Memverifikasi akses...</span>
      </div>
    );
  }
  if (!userData) return <Navigate to="/login" replace />;
  if (userData && !allowedRoles.includes(userData.role || '')) return <Navigate to="/" replace />;
  return <>{children}</>;
};

const RootRedirect = () => {
  const { userData, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-4 transition-colors">
        <div className="w-8 h-8 border-3 border-indigo-200 dark:border-indigo-900 border-t-indigo-600 dark:border-t-indigo-400 rounded-full animate-spin mb-3" />
        <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Menghubungkan ke sistem...</span>
      </div>
    );
  }
  if (!userData) return <Navigate to="/login" replace />;
  if (userData.role === 'Admin') return <Navigate to="/admin/dashboard" replace />;
  if (userData.role === 'Guru') return <Navigate to="/guru/dashboard" replace />;
  if (userData.role === 'Wali Murid') return <Navigate to="/walimurid/dashboard" replace />;
  return <Navigate to="/login" replace />;
};

const AssignmentsRoleRedirect = () => {
  const { userData, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center p-4 transition-colors">
        <div className="w-8 h-8 border-3 border-indigo-200 dark:border-indigo-900 border-t-indigo-600 dark:border-t-indigo-400 rounded-full animate-spin mb-3" />
        <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Membuka tugas...</span>
      </div>
    );
  }
  if (!userData) return <Navigate to="/login" replace />;
  if (userData.role === 'Admin') return <Navigate to="/admin/assignments" replace />;
  if (userData.role === 'Guru') return <Navigate to="/guru/assignments" replace />;
  return <Navigate to="/walimurid/assignments" replace />;
};

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AuthProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<RootRedirect />} />
              <Route path="/login" element={<Login />} />
              
              <Route path="/admin" element={
                <ProtectedRoute allowedRoles={['Admin']}>
                  <DashboardLayout />
                </ProtectedRoute>
              }>
                <Route index element={<Navigate to="dashboard" replace />} />
                <Route path="dashboard" element={<AdminDashboard />} />
                <Route path="users" element={<UsersAdmin />} />
                <Route path="students" element={<StudentsAdmin />} />
                <Route path="attendance" element={<AttendanceGuru />} />
                <Route path="grades" element={<GradesGuru />} />
                <Route path="rapor" element={<Navigate to="dashboard" replace />} />
                <Route path="rapor/dashboard" element={<RaporModule section="dashboard" />} />
                <Route path="rapor/data" element={<RaporModule section="data" />} />
                <Route path="rapor/nilai" element={<RaporModule section="nilai" />} />
                <Route path="rapor/kehadiran" element={<RaporModule section="kehadiran" />} />
                <Route path="rapor/akhlak" element={<RaporModule section="akhlak" />} />
                <Route path="rapor/hafalan" element={<Navigate to="../rapor/akhlak" replace />} />
                <Route path="rapor/catatan" element={<RaporModule section="catatan" />} />
                <Route path="rapor/kenaikan" element={<RaporModule section="kenaikan" />} />
                <Route path="rapor/cetak" element={<RaporModule section="cetak" />} />
                <Route path="rapor/arsip" element={<RaporModule section="arsip" />} />
                <Route path="rapor/desain" element={<RaporSettingsDesign />} />
                <Route path="rapor/tanda-tangan" element={<RaporSettingsSignatures />} />
                <Route path="koreksi-foto" element={<OfflineGraderGuru />} />
                <Route path="assignments" element={<AssignmentsScreen />} />
                <Route path="schedules" element={<SchedulesScreen />} />
                <Route path="calendar" element={<AcademicCalendar />} />
                <Route path="lesson-plans" element={<LessonPlansGuru />} />
                <Route path="question-bank" element={<QuestionBankGuru />} />
                <Route path="finance" element={<FinanceGuru />} />
                <Route path="academic-years" element={<AcademicYearsAdmin />} />
                <Route path="announcements" element={<AnnouncementsAdmin />} />
              </Route>

              <Route path="/guru" element={
                <ProtectedRoute allowedRoles={['Guru']}>
                  <DashboardLayout />
                </ProtectedRoute>
              }>
                <Route index element={<Navigate to="dashboard" replace />} />
                <Route path="dashboard" element={<GuruDashboard />} />
                <Route path="students" element={<StudentsAdmin />} />
                <Route path="attendance" element={<AttendanceGuru />} />
                <Route path="grades" element={<GradesGuru />} />
                <Route path="rapor" element={<Navigate to="dashboard" replace />} />
                <Route path="rapor/dashboard" element={<RaporModule section="dashboard" />} />
                <Route path="rapor/data" element={<RaporModule section="data" />} />
                <Route path="rapor/nilai" element={<RaporModule section="nilai" />} />
                <Route path="rapor/kehadiran" element={<RaporModule section="kehadiran" />} />
                <Route path="rapor/akhlak" element={<RaporModule section="akhlak" />} />
                <Route path="rapor/hafalan" element={<Navigate to="../rapor/akhlak" replace />} />
                <Route path="rapor/catatan" element={<RaporModule section="catatan" />} />
                <Route path="rapor/kenaikan" element={<RaporModule section="kenaikan" />} />
                <Route path="rapor/cetak" element={<RaporModule section="cetak" />} />
                <Route path="rapor/arsip" element={<RaporModule section="arsip" />} />
                <Route path="rapor/desain" element={<RaporSettingsDesign />} />
                <Route path="rapor/tanda-tangan" element={<RaporSettingsSignatures />} />
                <Route path="koreksi-foto" element={<OfflineGraderGuru />} />
                <Route path="assignments" element={<AssignmentsScreen />} />
                <Route path="schedules" element={<SchedulesScreen />} />
                <Route path="calendar" element={<AcademicCalendar />} />
                <Route path="lesson-plans" element={<LessonPlansGuru />} />
                <Route path="question-bank" element={<QuestionBankGuru />} />
                <Route path="finance" element={<FinanceGuru />} />
                <Route path="announcements" element={<AnnouncementsAdmin />} />
                <Route path="settings" element={<SettingsGuru />} />
              </Route>

              <Route path="/walimurid" element={
                <ProtectedRoute allowedRoles={['Wali Murid']}>
                  <DashboardLayout />
                </ProtectedRoute>
              }>
                <Route index element={<Navigate to="dashboard" replace />} />
                <Route path="dashboard" element={<WaliMuridDashboard />} />
                <Route path="rapor" element={<WaliMuridRaporView />} />
                <Route path="assignments" element={<AssignmentsScreen />} />
                <Route path="calendar" element={<AcademicCalendar />} />
                <Route path="announcements" element={<AnnouncementsAdmin />} />
              </Route>

              {/* Direct route for notification clicks / shortcut */}
              <Route path="/assignments" element={<AssignmentsRoleRedirect />} />

              {/* Catch-all route to prevent blank page on any unknown path or 404 */}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
