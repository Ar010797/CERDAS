import React from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Archive,
  Award,
  BookOpen,
  CalendarCheck,
  FileText,
  HeartHandshake,
  LayoutDashboard,
  MessageSquareText,
  Palette,
  PenTool,
  Printer,
} from 'lucide-react';
import type { RaporSemester } from '../../lib/raporTypes';

export type RaporNavKey =
  | 'dashboard'
  | 'data'
  | 'nilai'
  | 'kehadiran'
  | 'akhlak'
  | 'catatan'
  | 'kenaikan'
  | 'cetak'
  | 'arsip'
  | 'desain'
  | 'tanda-tangan';

interface RaporTabsNavProps {
  basePath: string;
  active: RaporNavKey;
  semester?: RaporSemester;
}

const WORKFLOW_TABS: Array<{
  key: RaporNavKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'data', label: 'Data Rapor', icon: FileText },
  { key: 'nilai', label: 'Nilai Otomatis', icon: BookOpen },
  { key: 'kehadiran', label: 'Kehadiran', icon: CalendarCheck },
  { key: 'akhlak', label: 'Akhlak', icon: HeartHandshake },
  { key: 'catatan', label: 'Catatan', icon: MessageSquareText },
  { key: 'kenaikan', label: 'Kenaikan', icon: Award },
  { key: 'cetak', label: 'Pratinjau & Cetak', icon: Printer },
  { key: 'arsip', label: 'Arsip Rapor', icon: Archive },
];

const SETTINGS_TABS: Array<{
  key: RaporNavKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { key: 'desain', label: 'Desain & Kop', icon: Palette },
  { key: 'tanda-tangan', label: 'Tanda Tangan', icon: PenTool },
];

export default function RaporTabsNav({ basePath, active, semester }: RaporTabsNavProps) {
  const navigate = useNavigate();

  return (
    <div className="no-print overflow-x-auto pb-1 -mx-1 px-1">
      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl min-w-max">
        {WORKFLOW_TABS.map((tab) => {
          const isActive = active === tab.key;
          const disabledSem1 = tab.key === 'kenaikan' && semester === '1';
          const Icon = tab.icon;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => navigate(`${basePath}/${tab.key}`)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                isActive
                  ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 font-semibold shadow-2xs'
                  : disabledSem1
                    ? 'text-slate-400 dark:text-slate-600 hover:text-slate-500'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}

        <span className="h-4 w-px bg-slate-300 dark:bg-slate-700 mx-1" aria-hidden="true" />

        {SETTINGS_TABS.map((tab) => {
          const isActive = active === tab.key;
          const Icon = tab.icon;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => navigate(`${basePath}/${tab.key}`)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                isActive
                  ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 font-semibold shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
