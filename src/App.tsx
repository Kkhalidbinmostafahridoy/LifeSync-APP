import React from 'react';
import { AuthLandingPage } from './components/AuthLandingPage.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LayoutShell } from './components/LayoutShell.tsx';
import { AlarmsModule } from './components/modules/AlarmsModule.tsx';
import { AnalyticsModule } from './components/modules/AnalyticsModule.tsx';
import { AttendanceModule } from './components/modules/AttendanceModule.tsx';
import { CalendarModule } from './components/modules/CalendarModule.tsx';
import { DashboardModule } from './components/modules/DashboardModule.tsx';
import { HolidaysModule } from './components/modules/HolidaysModule.tsx';
import { PlannerModule } from './components/modules/PlannerModule.tsx';
import { NotificationsModule } from './components/modules/NotificationsModule.tsx';
import { ReportsModule } from './components/modules/ReportsModule.tsx';
import { SettingsModule } from './components/modules/SettingsModule.tsx';
import { ShiftModule } from './components/modules/ShiftModule.tsx';
import { TimeAndTasksModule } from './components/modules/TimeAndTasksModule.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { LifeSyncProvider, useLifeSync } from './context/LifeSyncContext.tsx';

const ActiveWorkspace: React.FC = () => {
  const { activeModule, loading } = useLifeSync();

  if (loading) {
    return (
      <div className="space-y-4 py-8">
        <div className="h-8 w-56 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <div className="h-44 rounded-xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-xl bg-slate-200 dark:bg-slate-800 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  switch (activeModule) {
    case 'dashboard':
      return <DashboardModule />;
    case 'attendance':
      return <AttendanceModule />;
    case 'shifts':
      return <ShiftModule />;
    case 'calendar':
      return <CalendarModule />;
    case 'time':
      return <TimeAndTasksModule mode="time" />;
    case 'tasks':
      return <TimeAndTasksModule mode="tasks" />;
    case 'planner':
      return <PlannerModule />;
    case 'alarms':
      return <AlarmsModule />;
    case 'holidays':
      return <HolidaysModule />;
    case 'analytics':
      return <AnalyticsModule />;
    case 'reports':
      return <ReportsModule />;
    case 'notifications':
      return <NotificationsModule />;
    case 'settings':
      return <SettingsModule />;
    default:
      return <DashboardModule />;
  }
};

const AuthGate: React.FC = () => {
  const { user, authLoading } = useAuth();

  if (authLoading) {
    return (
      <div className="min-h-screen w-full bg-[#050814] text-slate-300 flex items-center justify-center">
        <div className="text-center space-y-2">
          <div className="w-8 h-8 mx-auto rounded-full border-2 border-cyan-400/30 border-t-cyan-400 animate-spin" />
          <p className="text-xs font-medium tracking-wide text-slate-400">Checking LifeSync session…</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthLandingPage />;
  }

  return (
    <LifeSyncProvider>
      <LayoutShell>
        <ActiveWorkspace />
      </LayoutShell>
    </LifeSyncProvider>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AuthGate />
      </AuthProvider>
    </ErrorBoundary>
  );
}

