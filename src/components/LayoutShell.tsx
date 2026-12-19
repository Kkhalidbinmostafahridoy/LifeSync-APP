import React, { useState } from 'react';
import {
  AlarmClock,
  BarChart3,
  Bell,
  CalendarDays,
  CalendarRange,
  CheckSquare,
  Clock,
  FileSpreadsheet,
  LayoutDashboard,
  ListTodo,
  Menu,
  Moon,
  Palmtree,
  Settings,
  Sun,
  UserCheck,
  Volume2,
  X,
  Mail,
  LogIn,
  LogOut,
  Server,
  UserCircle2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useLifeSync } from '../context/LifeSyncContext.tsx';
import type { ModuleId } from '../types/lifesync.ts';
import { formatDhakaClock, formatIsoToDhaka12h } from '../utils/dhakaTime.ts';
import { AuthModal } from './AuthModal.tsx';
import { OfflineIndicator } from './OfflineIndicator.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface NavGroup {
  label: string;
  items: Array<{ id: ModuleId; label: string; Icon: React.ComponentType<{ className?: string }> }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
      { id: 'attendance', label: 'Attendance', Icon: UserCheck },
      { id: 'shifts', label: 'Shifts', Icon: Clock },
      { id: 'calendar', label: 'Attendance Calendar', Icon: CalendarDays },
    ],
  },
  {
    label: 'Personal Life OS',
    items: [
      { id: 'planner', label: 'Daily Planner', Icon: CalendarRange },
      { id: 'time', label: 'Time & Categories', Icon: ListTodo },
      { id: 'tasks', label: 'Task Management', Icon: CheckSquare },
      { id: 'alarms', label: 'Alarms & Guardian', Icon: AlarmClock },
      { id: 'holidays', label: 'Holidays & Weekends', Icon: Palmtree },
    ],
  },
  {
    label: 'Insights & System',
    items: [
      { id: 'analytics', label: 'Productivity Analytics', Icon: BarChart3 },
      { id: 'reports', label: 'Monthly Report', Icon: FileSpreadsheet },
      { id: 'notifications', label: 'Notifications & Queue', Icon: Mail },
      { id: 'settings', label: 'Settings & Backup', Icon: Settings },
    ],
  },
];

const MODULE_TITLES: Record<ModuleId, string> = {
  dashboard: 'Dashboard',
  attendance: 'Attendance Management',
  shifts: 'Shift Management',
  calendar: 'Attendance Calendar',
  time: 'Personal Time Management',
  planner: 'Shift-Based Daily Planner',
  alarms: 'Smart Alarm & Notification Center',
  tasks: 'Task Management',
  holidays: 'Holiday & Weekend Management',
  analytics: 'Productivity Analytics',
  reports: 'Monthly Attendance Report',
  notifications: 'Notification Center & Offline Queue',
  settings: 'Settings & Backup',
};

export const LayoutShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    store,
    activeModule,
    setActiveModule,
    now,
    toggleTheme,
    error,
    clearError,
    needsServerConfig,
    serverNoticeDismissed,
    dismissServerNotice,
    retryConnection,
    activeRingingAlarm,
    dismissRingingAlarm,
    snoozeRingingAlarm,
    updateStore,
  } = useLifeSync();
  const { user, openAuthModal, signOut, serverUrl, saveServerUrl } = useAuth();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifDrawerOpen, setNotifDrawerOpen] = useState(false);
  const [inlineServerDraft, setInlineServerDraft] = useState(serverUrl);
  const [inlineServerErr, setInlineServerErr] = useState<string | null>(null);
  const [connectingServer, setConnectingServer] = useState(false);

  React.useEffect(() => {
    setInlineServerDraft(serverUrl);
  }, [serverUrl]);

  const handleInlineConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setInlineServerErr(null);
    setConnectingServer(true);
    try {
      const saved = saveServerUrl(inlineServerDraft);
      if (!saved.ok) {
        setInlineServerErr(saved.error || 'Enter a valid https:// server URL.');
        return;
      }
      const res = await retryConnection();
      if (!res.ok) {
        setInlineServerErr(res.error || 'Could not reach a live LifeSync server at that URL.');
      }
    } finally {
      setConnectingServer(false);
    }
  };

  const unreadCount = store.notifications.filter((n) => !n.read && !n.dismissed).length;
  const isDark = store.settings.theme === 'dark';

  const markAllRead = () => {
    updateStore((prev) => ({
      ...prev,
      notifications: prev.notifications.map((n) => ({ ...n, read: true })),
    }));
  };

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setActiveModule('dashboard')}
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            LifeSync
          </button>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono whitespace-nowrap">
            UTC+6
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <p className="px-3 mb-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                {group.label}
              </p>
              <div className="space-y-0.5">
                {group.items.map(({ id, label, Icon }) => {
                  const active = activeModule === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveModule(id)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-2.5">
          {user ? (
            <div className="space-y-2">
              <div className="min-w-0">
                <p className="font-medium text-slate-800 dark:text-slate-200 truncate">{user.name}</p>
                <p className="text-[11px] truncate">{user.email}</p>
              </div>
              <button
                type="button"
                onClick={() => void signOut()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 font-medium"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => openAuthModal('signin')}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In / Sign Up</span>
            </button>
          )}
          <p className="truncate">Asia/Dhaka · Local Persistent</p>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col z-10">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="text-lg font-bold text-slate-900 dark:text-white">LifeSync</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
              {NAV_GROUPS.map((group) => (
                <div key={group.label}>
                  <p className="px-3 mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                    {group.label}
                  </p>
                  <div className="space-y-0.5">
                    {group.items.map(({ id, label, Icon }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setActiveModule(id);
                          setMobileMenuOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium whitespace-nowrap ${
                          activeModule === id
                            ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </nav>
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              {user ? (
                <>
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">{user.name}</p>
                    <p className="text-[11px] text-slate-500 truncate">{user.email}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      void signOut();
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 font-semibold"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out / Logout</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    openAuthModal('signin');
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 text-white font-semibold"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign In / Create Account</span>
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="h-16 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 dark:text-slate-500 hidden sm:inline">LifeSync</span>
              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">/</span>
              <h1 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {MODULE_TITLES[activeModule]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <div className="hidden md:flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 font-mono tabular-nums">
              <span>{formatDhakaClock(now)}</span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-500 dark:text-slate-400">Dhaka</span>
            </div>

            <PWAInstallButton />

            {user ? (
              <div className="flex items-center gap-1.5">
                <div
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs font-medium text-emerald-800 dark:text-emerald-200 whitespace-nowrap"
                  title={`Signed in as ${user.email}`}
                >
                  <UserCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="max-w-[110px] truncate">{user.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-900 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 whitespace-nowrap"
                  title="Sign out"
                  aria-label="Sign out"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Logout</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openAuthModal('signin')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setNotifDrawerOpen((v) => !v)}
              className="relative p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-semibold flex items-center justify-center tabular-nums">
                  {unreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              aria-label="Toggle Light/Dark theme"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </header>

        {/* Actionable Server URL Setup Card when running without a live API server */}
        {needsServerConfig && !serverNoticeDismissed && (
          <div className="mx-4 sm:mx-6 mt-4 p-4 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/80 space-y-3 text-xs text-amber-900 dark:text-amber-100">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Server className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <div className="space-y-0.5 min-w-0">
                  <p className="font-semibold text-sm">Running in On-Device Mode</p>
                  <p className="text-amber-800 dark:text-amber-200/90 leading-relaxed">
                    No live LifeSync server responded here. Your changes save safely on this phone. Enter your live HTTPS server URL below to sync and use accounts.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={dismissServerNotice}
                className="px-2 py-1 text-xs font-medium rounded hover:bg-amber-100 dark:hover:bg-amber-900/60 shrink-0"
              >
                Dismiss
              </button>
            </div>
            <form onSubmit={(e) => void handleInlineConnect(e)} className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                inputMode="url"
                value={inlineServerDraft}
                onChange={(e) => setInlineServerDraft(e.target.value)}
                placeholder="https://your-lifesync-server.com"
                className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-mono"
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="submit"
                  disabled={connectingServer || !inlineServerDraft.trim()}
                  className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-semibold whitespace-nowrap"
                >
                  {connectingServer ? 'Connecting...' : 'Save & Connect'}
                </button>
                <button
                  type="button"
                  onClick={() => openAuthModal('signin')}
                  className="px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/50 font-medium whitespace-nowrap"
                >
                  Account
                </button>
              </div>
            </form>
            {inlineServerErr && (
              <p className="text-[11px] font-medium text-rose-700 dark:text-rose-300">{inlineServerErr}</p>
            )}
          </div>
        )}

        {/* Global Error Banner */}
        {error && (
          <div className="mx-4 sm:mx-6 mt-4 p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 flex items-center justify-between gap-3 text-sm text-rose-800 dark:text-rose-200">
            <span>{error}</span>
            <button
              type="button"
              onClick={clearError}
              className="px-2 py-1 text-xs font-medium rounded hover:bg-rose-100 dark:hover:bg-rose-900"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Active Ringing Alarm Modal */}
        {activeRingingAlarm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4">
            <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl p-6 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
                  <Volume2 className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
                    Active Alarm · {activeRingingAlarm.time} Asia/Dhaka
                  </p>
                  <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                    {activeRingingAlarm.title}
                  </h3>
                </div>
              </div>
              {activeRingingAlarm.notes && (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  {activeRingingAlarm.notes}
                </p>
              )}
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => snoozeRingingAlarm(10)}
                  className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Snooze 10m
                </button>
                <button
                  type="button"
                  onClick={dismissRingingAlarm}
                  className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Notification Drawer */}
        {notifDrawerOpen && (
          <div className="fixed inset-0 z-40 flex justify-end">
            <div
              className="fixed inset-0 bg-slate-950/30"
              onClick={() => setNotifDrawerOpen(false)}
            />
            <div className="relative w-96 max-w-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 h-full flex flex-col z-10 shadow-xl">
              <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <h3 className="font-semibold text-slate-900 dark:text-white">Notification Center</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {unreadCount} unread alerts
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={markAllRead}
                    className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Mark all read
                  </button>
                  <button
                    type="button"
                    onClick={() => setNotifDrawerOpen(false)}
                    className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {store.notifications.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400 text-center py-8">
                    No notifications recorded yet.
                  </p>
                ) : (
                  store.notifications.slice(0, 30).map((n) => (
                    <div
                      key={n.id}
                      className={`p-3 rounded-lg border text-sm ${
                        n.read
                          ? 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 opacity-80'
                          : 'bg-blue-50/50 dark:bg-blue-950/20 border-blue-200 dark:border-blue-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>{n.source}</span>
                        <span className="tabular-nums">{formatIsoToDhaka12h(n.createdAtIso)}</span>
                      </div>
                      <p className="font-medium text-slate-900 dark:text-slate-100 mt-1">
                        {n.title}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                        {n.message}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* Viewport Body */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1360px] w-full mx-auto">{children}</main>
      </div>
      <AuthModal />
      <OfflineIndicator />
    </div>
  );
};
