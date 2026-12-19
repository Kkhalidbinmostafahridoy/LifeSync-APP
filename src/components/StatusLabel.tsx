import React from 'react';
import {
  AlertTriangle,
  CalendarOff,
  CheckCircle2,
  Clock,
  Coffee,
  FileWarning,
  Palmtree,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { AttendanceStatus } from '../types/lifesync.ts';

interface StatusLabelProps {
  status: AttendanceStatus | 'overtime';
  compact?: boolean;
}

const CONFIG: Record<
  AttendanceStatus | 'overtime',
  { label: string; colorClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  present: {
    label: 'Present',
    colorClass: 'text-emerald-700 dark:text-emerald-400',
    Icon: CheckCircle2,
  },
  late: {
    label: 'Late',
    colorClass: 'text-amber-700 dark:text-amber-400',
    Icon: Clock,
  },
  absent: {
    label: 'Absent',
    colorClass: 'text-rose-700 dark:text-rose-400',
    Icon: XCircle,
  },
  missing_checkin: {
    label: 'Missing Check-In',
    colorClass: 'text-orange-700 dark:text-orange-400',
    Icon: AlertTriangle,
  },
  missing_checkout: {
    label: 'Missing Check-Out',
    colorClass: 'text-orange-700 dark:text-orange-400',
    Icon: FileWarning,
  },
  holiday: {
    label: 'Holiday',
    colorClass: 'text-sky-700 dark:text-sky-400',
    Icon: Palmtree,
  },
  weekend: {
    label: 'Weekend',
    colorClass: 'text-slate-600 dark:text-slate-400',
    Icon: Coffee,
  },
  leave: {
    label: 'Leave',
    colorClass: 'text-violet-700 dark:text-violet-400',
    Icon: CalendarOff,
  },
  overtime: {
    label: 'Overtime',
    colorClass: 'text-indigo-700 dark:text-indigo-400',
    Icon: Sparkles,
  },
};

export const StatusLabel: React.FC<StatusLabelProps> = ({ status, compact = false }) => {
  const cfg = CONFIG[status] ?? CONFIG.present;
  const { Icon } = cfg;
  return (
    <span className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap ${compact ? 'text-xs' : 'text-sm'} ${cfg.colorClass}`}>
      <Icon className={compact ? 'w-3.5 h-3.5 shrink-0' : 'w-4 h-4 shrink-0'} />
      <span>{cfg.label}</span>
    </span>
  );
};
