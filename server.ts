import 'dotenv/config';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { RelationalStore } from './src/db/sqliteStore.ts';
import { getPostgresConfigStatus } from './src/db/postgresClient.ts';
import { checkPostgresHealth } from './src/db/postgresRepository.ts';
import {
  calculateAttendanceMetrics,
  isDateHolidayOrWeekend,
  resolveShiftForDate,
} from './src/services/attendanceEngine.ts';
import {
  applyVersionedSchedulePlan,
  checkShiftActivationImpact,
  generateShiftBasedDailyPlan,
  MIN_PROTECTED_SLEEP_MINUTES,
  resolveDayPlanForContext,
  smartRescheduleIncompleteTasks,
} from './src/services/plannerEngine.ts';
import {
  evaluateAutonomousRoutineState,
  runAutonomousRoutineSync,
} from './src/services/autonomousRoutineEngine.ts';
import {
  queueOrSendNotification,
  processOfflineNotificationQueue,
} from './src/services/notificationEngine.ts';
import {
  evaluateShiftAndTimeManagement,
  findOverlappingShiftWindow,
} from './src/services/shiftScheduler.ts';
import {
  computeRemainingTempDays,
  evaluateMonthlyAssignmentWindow,
  findOverlappingTemporaryChange,
  resolveEffectiveShift,
} from './src/services/shiftGovernance.ts';
import {
  generateReportPair,
  getReportsDir,
  refreshCoreReports,
  REPORT_TYPES,
  type ReportType,
} from './src/services/serverReportService.ts';
import { createBaseStore, createDefaultRoutineTemplates, createDemoSeededStore } from './src/services/seedData.ts';
import type {
  AttendanceCorrection,
  AttendanceRecord,
  BreakRecord,
  CommuteRecord,
  LifeSyncStore,
  PcSystemEvent,
  RoutineException,
  ShiftRoutineTemplate,
} from './src/types/lifesync.ts';
import {
  addDaysToDateStr,
  formatIsoToDhaka12h,
  getDhakaDateStr,
  minutesBetweenIso,
} from './src/utils/dhakaTime.ts';

const PORT = 3000;
const FASTAPI_UPSTREAM = process.env.LIFESYNC_FASTAPI_URL || ''; // e.g. http://127.0.0.1:8000 on Windows PostgreSQL mode

const relationalStore = new RelationalStore();

function getGovernanceCtx(employeeId = 'emp_primary') {
  return {
    employeeId,
    monthlyAssignments: relationalStore.listMonthlyShiftAssignments(employeeId),
    temporaryChanges: relationalStore.listTemporaryShiftChanges(employeeId),
  };
}

function getSafeActor(req: express.Request, fallback = 'Admin'): string {
  const extracted = extractSessionToken(req);
  if (extracted) {
    const user = relationalStore.getSessionUser(hashSessionToken(extracted.token), new Date().toISOString());
    if (user?.name) return user.name;
  }
  const raw = typeof req.body?.actor === 'string' ? req.body.actor.trim() : '';
  if (raw && raw.length <= 80) return raw;
  return fallback;
}

class DailyGovernanceWorker {
  private timer: NodeJS.Timeout | null = null;
  private lastBackupDate: string | null = null;
  private lastReportDate: string | null = null;

  start() {
    if (this.timer) return;
    // Run shortly after startup, then every 30 minutes to handle day rollovers
    setTimeout(() => this.tick('startup_auto'), 4000);
    this.timer = setInterval(() => this.tick('scheduled_daily'), 30 * 60 * 1000);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  tick(trigger: string) {
    try {
      const todayKey = getDhakaDateStr();
      if (this.lastBackupDate !== todayKey) {
        const backup = relationalStore.createSafeSqliteBackup('daily_auto');
        this.lastBackupDate = todayKey;
        console.log(`[DailyBackup] Verified daily SQLite backup: ${backup.fileName} (${backup.sizeBytes} bytes)`);
      }
      if (this.lastReportDate !== todayKey) {
        const existing = relationalStore.listGeneratedReports(20);
        const hasTodayDaily = existing.some((r) => r.reportType === 'daily' && r.periodKey === todayKey);
        const monthKey = todayKey.slice(0, 7);
        const hasThisMonth = existing.some((r) => r.reportType === 'monthly' && r.periodKey === monthKey);
        const toGen: ReportType[] = [];
        if (!hasTodayDaily) toGen.push('daily');
        if (!hasThisMonth) toGen.push('monthly');
        if (toGen.length > 0) {
          refreshCoreReports(relationalStore, trigger, toGen);
        }
        this.lastReportDate = todayKey;
      }
    } catch (err) {
      console.error('[DailyGovernanceWorker] Error:', err instanceof Error ? err.message : err);
    }
  }
}

const dailyGovernanceWorker = new DailyGovernanceWorker();

function appendLog(
  store: LifeSyncStore,
  action: string,
  module: string,
  details: string,
  entityId?: string,
) {
  store.activityLogs.unshift({
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestampIso: new Date().toISOString(),
    action,
    module,
    details,
    entityId,
  });
  if (store.activityLogs.length > 300) {
    store.activityLogs = store.activityLogs.slice(0, 300);
  }
}

class NotificationDeliveryWorker {
  private timer: NodeJS.Timeout | null = null;
  private intervalMs: number = 20000; // 20-second delivery heartbeat
  private isProcessing: boolean = false;
  private tickCount: number = 0;
  private lastTickIso: string | null = null;
  private lastProcessedCount: number = 0;
  private lastFailedCount: number = 0;

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    console.log('[NotificationWorker] APScheduler delivery worker running (Asia/Dhaka, 20s interval)');
    setTimeout(() => this.tick(), 2500);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus() {
    const store = relationalStore.readStore();
    const queue = store.notificationQueue || [];
    const pendingCount = queue.filter((q) => q.status === 'pending' || q.status === 'queued_offline').length;
    const failedCount = queue.filter((q) => q.status === 'failed').length;
    const deliveredCount = (store.notificationEventLogs || []).filter((l) => l.overallStatus === 'delivered').length;

    return {
      active: this.timer !== null,
      type: 'APScheduler & Background Delivery Worker (Asia/Dhaka)',
      intervalSeconds: this.intervalMs / 1000,
      tickCount: this.tickCount,
      lastTickIso: this.lastTickIso,
      isProcessing: this.isProcessing,
      lastProcessedCount: this.lastProcessedCount,
      lastFailedCount: this.lastFailedCount,
      queueSummary: {
        totalInQueue: queue.length,
        pending: pendingCount,
        failed: failedCount,
        deliveredLogs: deliveredCount,
      },
    };
  }

  async tick(): Promise<{ processedCount: number; failedCount: number }> {
    if (this.isProcessing) return { processedCount: 0, failedCount: 0 };
    this.isProcessing = true;
    this.tickCount++;
    this.lastTickIso = new Date().toISOString();

    try {
      const store = relationalStore.readStore();
      const hasActionable = (store.notificationQueue || []).some(
        (item) => item.status === 'pending' || item.status === 'queued_offline' || (item.status === 'failed' && item.retryCount < item.maxRetries)
      );

      if (hasActionable) {
        const reconciliation = await processOfflineNotificationQueue({ store });
        this.lastProcessedCount = reconciliation.processedCount;
        this.lastFailedCount = reconciliation.failedCount;
        if (reconciliation.processedCount > 0 || reconciliation.failedCount > 0) {
          relationalStore.writeStore(reconciliation.store);
          appendLog(
            reconciliation.store,
            'WORKER_QUEUE_DELIVERY',
            'notifications',
            `Background worker tick #${this.tickCount}: processed ${reconciliation.processedCount}, failed ${reconciliation.failedCount}`
          );
        }
        return { processedCount: reconciliation.processedCount, failedCount: reconciliation.failedCount };
      }
      return { processedCount: 0, failedCount: 0 };
    } catch (err) {
      console.error('[NotificationWorker] Error in tick:', err);
      return { processedCount: 0, failedCount: 0 };
    } finally {
      this.isProcessing = false;
    }
  }
}

const notificationWorker = new NotificationDeliveryWorker();

const BCRYPT_ROUNDS = 12;
const SESSION_COOKIE_NAME = 'lifesync_session';

async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (storedHash.startsWith('$2')) {
    return bcrypt.compare(password, storedHash);
  }
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function validatePasswordStrength(password: string): string | null {
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must be 128 characters or fewer.';
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include at least one letter and one number.';
  }
  return null;
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function parseSessionCookie(req: express.Request): string | null {
  const rawCookie = req.headers.cookie;
  if (!rawCookie || typeof rawCookie !== 'string') return null;
  const parts = rawCookie.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key !== SESSION_COOKIE_NAME) continue;
    const val = part.slice(eqIdx + 1).trim();
    if (!val) return null;
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  }
  return null;
}

function extractSessionToken(req: express.Request): { token: string; source: 'bearer' | 'cookie' } | null {
  const bearer = extractBearerToken(req);
  if (bearer) return { token: bearer, source: 'bearer' };
  const cookieToken = parseSessionCookie(req);
  if (cookieToken) return { token: cookieToken, source: 'cookie' };
  return null;
}

function isHttpsRequest(req: express.Request): boolean {
  if (req.secure) return true;
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const first = forwardedProto.split(',')[0].trim().toLowerCase();
    if (first === 'https') return true;
  }
  return false;
}

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const encoded = encodeURIComponent(token);
  const attrs = isHttpsRequest(req)
    ? `Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`
    : `Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax`;
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=${encoded}; ${attrs}`);
}

function clearSessionCookie(req: express.Request, res: express.Response): void {
  const attrs = isHttpsRequest(req)
    ? 'Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned'
    : 'Path=/; Max-Age=0; HttpOnly; SameSite=Lax';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; ${attrs}`);
}

function isAllowedOrigin(origin: string, req: express.Request): boolean {
  try {
    if (origin === 'capacitor://localhost' || origin === 'ionic://localhost') {
      return true;
    }
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim();
    const requestHost = forwardedHost || req.headers.host || '';
    if (requestHost && parsed.host.toLowerCase() === requestHost.toLowerCase()) {
      return true;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
    const appUrl = process.env.APP_URL;
    if (appUrl && new URL(appUrl).origin === parsed.origin) return true;
    return false;
  } catch {
    return false;
  }
}

function isSafeCookieMutationRequest(req: express.Request): boolean {
  if (req.headers['x-requested-with']) return true;
  const origin = req.headers.origin;
  if (typeof origin === 'string' && isAllowedOrigin(origin, req)) return true;
  const referer = req.headers.referer;
  if (typeof referer === 'string') {
    try {
      const refOrigin = new URL(referer).origin;
      if (isAllowedOrigin(refOrigin, req)) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

async function startServer() {
  notificationWorker.start();
  dailyGovernanceWorker.start();
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '8mb' }));

  // Origin-checked CORS for same-origin, hosted preview, and local Wi-Fi phone access (never wildcard *)
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Optional Windows Production Proxy: if LIFESYNC_FASTAPI_URL is set, forward /api/* directly to FastAPI+PostgreSQL
  if (FASTAPI_UPSTREAM) {
    app.use('/api', async (req, res, next) => {
      if (req.url.startsWith('/auth/')) {
        next();
        return;
      }
      try {
        const target = `${FASTAPI_UPSTREAM}/api${req.url}`;
        const upstreamRes = await fetch(target, {
          method: req.method,
          headers: { 'Content-Type': 'application/json' },
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body),
        });
        const text = await upstreamRes.text();
        res.status(upstreamRes.status).type('application/json').send(text);
      } catch (err) {
        console.warn('FastAPI upstream unavailable, falling back to local SQLite:', err);
        next();
      }
    });
  }

  // Account Auth Endpoints (Sign Up / Sign In / Session Verification / Sign Out)
  app.post('/api/auth/signup', async (req, res) => {
    try {
      const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!rawName || rawName.length < 2) {
        res.status(400).json({ error: 'Please enter your full name (at least 2 characters).' });
        return;
      }
      if (!rawEmail || !isValidEmail(rawEmail)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      const passwordError = validatePasswordStrength(rawPassword);
      if (passwordError) {
        res.status(400).json({ error: passwordError });
        return;
      }

      const existing = relationalStore.findUserByEmail(rawEmail);
      if (existing) {
        res.status(409).json({ error: 'An account with this email is already registered. Please sign in.' });
        return;
      }

      const nowMs = Date.now();
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();
      const userId = `usr_${crypto.randomUUID()}`;
      const passwordHash = await hashPassword(rawPassword);
      const status = 'active';

      try {
        relationalStore.createUser({
          id: userId,
          name: rawName,
          email: rawEmail,
          passwordHash,
          createdAt,
          status,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('UNIQUE') || msg.includes('constraint')) {
          res.status(409).json({ error: 'An account with this email is already registered. Please sign in.' });
          return;
        }
        throw err;
      }

      const token = crypto.randomBytes(32).toString('hex');
      relationalStore.createSession({
        tokenHash: hashSessionToken(token),
        userId,
        createdAt,
        expiresAt,
      });

      setSessionCookie(req, res, token);
      res.status(201).json({
        token,
        expiresAt,
        user: {
          id: userId,
          name: rawName,
          email: rawEmail,
          createdAt,
          status,
        },
      });
    } catch (err) {
      console.error('Signup error:', err);
      res.status(500).json({ error: 'Could not create account. Please try again.' });
    }
  });

  app.post('/api/auth/signin', async (req, res) => {
    try {
      const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!rawEmail || !isValidEmail(rawEmail) || !rawPassword) {
        res.status(400).json({ error: 'Please enter a valid email address and password.' });
        return;
      }

      const user = relationalStore.findUserByEmail(rawEmail);
      if (!user || !(await verifyPassword(rawPassword, user.password_hash))) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      if (user.status !== 'active') {
        res.status(403).json({ error: 'This account is inactive. Please contact an administrator.' });
        return;
      }

      const nowMs = Date.now();
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();
      const token = crypto.randomBytes(32).toString('hex');

      relationalStore.createSession({
        tokenHash: hashSessionToken(token),
        userId: user.id,
        createdAt,
        expiresAt,
      });

      setSessionCookie(req, res, token);
      res.json({
        token,
        expiresAt,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          createdAt: user.created_at,
          status: user.status,
        },
      });
    } catch (err) {
      console.error('Signin error:', err);
      res.status(500).json({ error: 'Could not sign in. Please try again.' });
    }
  });

  app.get('/api/auth/me', (req, res) => {
    const extracted = extractSessionToken(req);
    if (!extracted) {
      res.status(401).json({ error: 'Not signed in.' });
      return;
    }
    const user = relationalStore.getSessionUser(hashSessionToken(extracted.token), new Date().toISOString());
    if (!user) {
      clearSessionCookie(req, res);
      res.status(401).json({ error: 'Session expired. Please sign in again.' });
      return;
    }
    res.json({ user });
  });

  app.post('/api/auth/signout', (req, res) => {
    const extracted = extractSessionToken(req);
    if (extracted) {
      relationalStore.deleteSession(hashSessionToken(extracted.token));
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/health', (_req, res) => {
    const pgStatus = getPostgresConfigStatus();
    res.json({
      status: 'ok',
      engine: FASTAPI_UPSTREAM ? 'fastapi-proxy' : 'relational-sqlite-acid',
      postgresConfigured: pgStatus.configured,
      postgresDatabase: pgStatus.database,
      timezone: 'Asia/Dhaka',
      authEnabled: true,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/postgres/status', async (_req, res) => {
    const config = getPostgresConfigStatus();
    if (!config.configured) {
      res.status(503).json({
        connected: false,
        configured: false,
        database: config.database,
        message:
          'PostgreSQL environment variables (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD) are not set on this server.',
      });
      return;
    }
    const health = await checkPostgresHealth();
    res.status(health.connected ? 200 : 503).json({
      configured: true,
      ...health,
    });
  });

  // Protect all private LifeSync APIs (Dashboard, Employee data, Attendance, Shifts, Reports, Backups, Notifications)
  app.use('/api', (req, res, next) => {
    const extracted = extractSessionToken(req);
    if (!extracted) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    if (
      extracted.source === 'cookie' &&
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      !isSafeCookieMutationRequest(req)
    ) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    const sessionUser = relationalStore.getSessionUser(
      hashSessionToken(extracted.token),
      new Date().toISOString(),
    );
    if (!sessionUser) {
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }
    (req as express.Request & { authUser?: typeof sessionUser }).authUser = sessionUser;
    next();
  });

  app.get('/api/store', (_req, res) => {
    const store = relationalStore.readStore();
    res.json(store);
  });

  // Live server-authoritative Shift Detection, Check-In Gate & Automatic Time Management status
  app.get('/api/shift-status', (_req, res) => {
    const store = relationalStore.readStore();
    const state = evaluateShiftAndTimeManagement(store, new Date(), undefined, getGovernanceCtx());
    const activeTm = relationalStore.getActiveTimeManagementSession();
    res.json({
      ...state,
      timezone: 'Asia/Dhaka',
      timeManagementSession: activeTm,
    });
  });

  // Automatic Time Management session history
  app.get('/api/time-management', (req, res) => {
    const limit = Number(req.query.limit) || 30;
    const store = relationalStore.readStore();
    const state = evaluateShiftAndTimeManagement(store, new Date(), undefined, getGovernanceCtx());
    const active = relationalStore.getActiveTimeManagementSession();
    const history = relationalStore.listTimeManagementSessions(limit);
    res.json({
      isActive: state.timeManagement.isActive,
      mode: state.timeManagement.mode,
      label: state.timeManagement.label,
      isOnDuty: state.isOnDuty,
      activeSession: active,
      history,
    });
  });

  // Aggregated Daily / Weekly / Monthly Attendance Reports (Asia/Dhaka)
  app.get('/api/reports/attendance', (req, res) => {
    const periodRaw = String(req.query.period ?? 'monthly').toLowerCase();
    const period = periodRaw === 'daily' || periodRaw === 'weekly' ? periodRaw : 'monthly';
    const refDate =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : getDhakaDateStr();

    const store = relationalStore.readStore();
    let startDate = refDate;
    let endDate = refDate;
    if (period === 'weekly') {
      startDate = addDaysToDateStr(refDate, -6);
    } else if (period === 'monthly') {
      startDate = `${refDate.slice(0, 7)}-01`;
      const [y, m] = refDate.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      endDate = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    }

    const filtered = store.attendanceRecords
      .filter((r) => r.date >= startDate && r.date <= endDate)
      .sort((a, b) => b.date.localeCompare(a.date));

    const summary = {
      period,
      startDate,
      endDate,
      timezone: 'Asia/Dhaka',
      totalRecords: filtered.length,
      daysPresent: filtered.filter((r) => r.status === 'present' || r.status === 'late').length,
      lateDays: filtered.filter((r) => r.lateMinutes > 0 || r.status === 'late').length,
      earlyDepartureDays: filtered.filter((r) => r.earlyDepartureMinutes > 0).length,
      absentDays: filtered.filter((r) => r.status === 'absent').length,
      leaveDays: filtered.filter((r) => r.status === 'leave').length,
      totalLateMinutes: filtered.reduce((s, r) => s + (r.lateMinutes || 0), 0),
      totalEarlyDepartureMinutes: filtered.reduce((s, r) => s + (r.earlyDepartureMinutes || 0), 0),
      totalBreakMinutes: filtered.reduce((s, r) => s + (r.breakMinutes || 0), 0),
      totalWorkingMinutes: filtered.reduce((s, r) => s + (r.netWorkingMinutes || 0), 0),
      totalOvertimeMinutes: filtered.reduce((s, r) => s + (r.overtimeMinutes || 0), 0),
      totalDeficitMinutes: filtered.reduce((s, r) => s + (r.deficitMinutes || 0), 0),
    };

    res.json({ summary, records: filtered });
  });

  // Transactional Check-In (server-side shift-start gate + duplicate lock + pause Time Management)
  app.post('/api/attendance/checkin', (req, res) => {
    const store = relationalStore.readStore();
    const now = new Date();
    const nowIso = now.toISOString();
    const requestedShiftId = typeof req.body?.shiftId === 'string' ? req.body.shiftId : undefined;
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 500) : '';

    // 1. Block duplicate open check-in across ALL dates (including overnight shift from yesterday)
    const openRecord = store.attendanceRecords.find((r) => r.checkInIso && !r.checkOutIso);
    if (openRecord) {
      res.status(409).json({
        error: `Duplicate check-in blocked: Already checked in since ${formatIsoToDhaka12h(openRecord.checkInIso)} (${openRecord.date}). Please check out first.`,
      });
      return;
    }

    // 2. Authoritative server-side shift detection & start-time gate (Temporary -> Monthly -> Legacy)
    const govCtx = getGovernanceCtx();
    const shiftState = evaluateShiftAndTimeManagement(store, now, requestedShiftId, govCtx);
    const dateStr =
      typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
        ? req.body.date
        : shiftState.currentShiftDate;

    const existing = store.attendanceRecords.find((r) => r.date === dateStr);
    if (existing && existing.checkInIso) {
      res.status(409).json({
        error: `Duplicate check-in blocked: Already checked in on ${dateStr}. Use Manual Correction if an adjustment is needed.`,
      });
      return;
    }

    // Strictly block check-in before assigned shift start time (Rule 1 & Rule 9)
    if (!shiftState.canCheckIn) {
      const statusCode = shiftState.shiftStatus === 'before_shift' ? 403 : 400;
      res.status(statusCode).json({
        error:
          shiftState.checkInDisabledReason ||
          'Check-in is not allowed outside the active assigned shift window.',
        shiftStatus: shiftState.shiftStatus,
        scheduledStartIso: shiftState.scheduledStartIso,
        secondsUntilShiftStart: shiftState.secondsUntilShiftStart,
      });
      return;
    }

    const { isSpecialWorkDay, specialWorkDay } = isDateHolidayOrWeekend(
      dateStr,
      store.holidays,
      store.weekendSettings,
      store.leaveRecords,
      store.specialWorkDays,
    );

    const shift = requestedShiftId
      ? store.shifts.find((s) => s.id === requestedShiftId) ?? shiftState.currentShift
      : specialWorkDay
        ? store.shifts.find((s) => s.id === specialWorkDay.shiftId) ?? shiftState.currentShift
        : shiftState.currentShift;

    const existingAssign = store.shiftAssignments.find((a) => a.date === dateStr);
    if (existingAssign) {
      if (existingAssign.shiftId !== shift.id) {
        existingAssign.changedFromShiftId = existingAssign.shiftId;
        existingAssign.changeReason = 'Updated at check-in';
      }
      existingAssign.shiftId = shift.id;
      existingAssign.effectiveDate = dateStr;
      existingAssign.updatedAt = nowIso;
    } else {
      store.shiftAssignments.push({
        id: `sa_${dateStr}`,
        date: dateStr,
        shiftId: shift.id,
        effectiveDate: dateStr,
        updatedAt: nowIso,
      });
    }

    const dayBreaks = store.breakRecords.filter((b) => b.date === dateStr);
    const metrics = calculateAttendanceMetrics({
      date: dateStr,
      shift,
      checkInIso: nowIso,
      checkOutIso: null,
      breakRecords: dayBreaks,
      overtimePolicy: store.settings.overtimePolicy,
      isSpecialWorkDay,
      nowIso,
    });

    const record: AttendanceRecord = existing
      ? {
          ...existing,
          shiftId: shift.id,
          checkInIso: nowIso,
          ...metrics,
          notes: notes || existing.notes,
          updatedAt: nowIso,
        }
      : {
          id: `att_${dateStr}_${Date.now()}`,
          date: dateStr,
          shiftId: shift.id,
          checkInIso: nowIso,
          checkOutIso: null,
          ...metrics,
          hasCorrections: false,
          dailyConfirmed: false,
          notes,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

    if (!existing) {
      store.attendanceRecords.push(record);
    } else {
      const idx = store.attendanceRecords.findIndex((r) => r.id === existing.id);
      store.attendanceRecords[idx] = record;
    }

    // Rule 4: Automatically stop any running personal Focus/Time Management sessions on Check-In!
    let stoppedFocusCount = 0;
    for (const fs of store.focusSessions) {
      if (fs.status === 'running') {
        fs.status = 'completed';
        fs.endedAtIso = nowIso;
        fs.durationMinutes = Math.max(1, minutesBetweenIso(fs.startedAtIso, nowIso));
        stoppedFocusCount++;
      }
    }

    // Pause active time_management_sessions row in SQLite
    const pausedTm = relationalStore.pauseActiveTimeManagement(
      nowIso,
      `Paused automatically on ${shift.name} check-in at ${formatIsoToDhaka12h(nowIso)} Asia/Dhaka`,
    );

    appendLog(
      store,
      'CHECK_IN',
      'attendance',
      `Checked in for ${shift.name} on ${dateStr}${metrics.lateMinutes > 0 ? ` (${metrics.lateMinutes}m late)` : ' (On time)'}. Time Management paused automatically${stoppedFocusCount > 0 ? ` (${stoppedFocusCount} active focus session stopped)` : ''}.`,
      record.id,
    );

    relationalStore.writeStore(store);
    refreshCoreReports(relationalStore, 'auto_checkin', ['daily', 'monthly']);
    const updatedStore = relationalStore.readStore();
    const updatedShiftState = evaluateShiftAndTimeManagement(updatedStore, now, undefined, govCtx);
    res.json({
      record,
      shiftState: updatedShiftState,
      timeManagement: pausedTm,
      store: updatedStore,
    });
  });

  // Transactional Check-Out + Commute Start + Immediate Time Management Reactivation
  app.post('/api/attendance/checkout', (req, res) => {
    const store = relationalStore.readStore();
    const now = new Date();
    const nowIso = now.toISOString();
    const dateStr =
      typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
        ? req.body.date
        : getDhakaDateStr(now);
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 500) : '';

    let record = store.attendanceRecords.find(
      (r) => r.date === dateStr && r.checkInIso && !r.checkOutIso,
    );
    if (!record) {
      record = store.attendanceRecords.find((r) => r.checkInIso && !r.checkOutIso);
    }

    if (!record || !record.checkInIso) {
      res.status(400).json({
        error:
          'No active check-in found to check out from. Submit a manual correction if you forgot to check in.',
      });
      return;
    }

    if (record.checkOutIso) {
      res.status(409).json({
        error: 'Already checked out for this record. Use Manual Correction to adjust timestamps.',
      });
      return;
    }

    for (const brk of store.breakRecords) {
      if (brk.attendanceId === record.id && !brk.endIso) {
        brk.endIso = nowIso;
        brk.durationMinutes = minutesBetweenIso(brk.startIso, nowIso);
      }
    }

    const { isSpecialWorkDay } = isDateHolidayOrWeekend(
      record.date,
      store.holidays,
      store.weekendSettings,
      store.leaveRecords,
      store.specialWorkDays,
    );

    const shift = store.shifts.find((s) => s.id === record!.shiftId) ?? store.shifts[0];
    const dayBreaks = store.breakRecords.filter((b) => b.attendanceId === record!.id);

    const metrics = calculateAttendanceMetrics({
      date: record.date,
      shift,
      checkInIso: record.checkInIso,
      checkOutIso: nowIso,
      breakRecords: dayBreaks,
      overtimePolicy: store.settings.overtimePolicy,
      isSpecialWorkDay,
      nowIso,
    });

    const updated: AttendanceRecord = {
      ...record,
      ...metrics,
      checkOutIso: nowIso,
      notes: notes ? `${record.notes ? record.notes + ' | ' : ''}${notes}` : record.notes,
      updatedAt: nowIso,
    };

    const idx = store.attendanceRecords.findIndex((r) => r.id === record!.id);
    store.attendanceRecords[idx] = updated;

    const commuteMins = store.settings.commuteMinutes || 60;
    const estArrivalIso = new Date(now.getTime() + commuteMins * 60000).toISOString();
    for (const c of store.commuteRecords) {
      if (c.status === 'active') c.status = 'cancelled';
    }
    const commute: CommuteRecord = {
      id: `com_${Date.now()}`,
      date: record.date,
      attendanceId: updated.id,
      departureIso: nowIso,
      durationMinutes: commuteMins,
      estimatedArrivalIso: estArrivalIso,
      actualArrivalIso: null,
      status: 'active',
    };
    store.commuteRecords.unshift(commute);

    // Compute next shift immediately so Time Management links to it (Rule 5 & Rule 6)
    const govCtx = getGovernanceCtx();
    const postState = evaluateShiftAndTimeManagement(store, now, undefined, govCtx);
    const nextShiftName = postState.nextShiftWindow?.shift.name ?? null;
    const nextShiftStartIso = postState.nextShiftWindow?.scheduledStartIso ?? null;

    const reactivatedTm = relationalStore.startTimeManagementSession({
      id: `tm_${Date.now()}`,
      mode: 'post_shift',
      attendanceId: updated.id,
      nextShiftName,
      nextShiftStartIso,
      startedAt: nowIso,
      triggerReason: 'auto_checkout_reactivation',
      notes: nextShiftName && nextShiftStartIso
        ? `Tracking personal time until ${nextShiftName} (${formatIsoToDhaka12h(nextShiftStartIso)} Asia/Dhaka)`
        : 'Tracking personal time after check-out',
    });

    appendLog(
      store,
      'CHECK_OUT',
      'attendance',
      `Checked out on ${record.date}. Net: ${metrics.netWorkingMinutes}m, OT: ${metrics.overtimeMinutes}m, Early: ${metrics.earlyDepartureMinutes}m. Time Management reactivated immediately${nextShiftName ? ` until ${nextShiftName}` : ''}.`,
      updated.id,
    );

    relationalStore.writeStore(store);
    refreshCoreReports(relationalStore, 'auto_checkout', ['daily', 'monthly']);
    const updatedStore = relationalStore.readStore();
    res.json({
      record: updated,
      commute,
      shiftState: evaluateShiftAndTimeManagement(updatedStore, now, undefined, govCtx),
      timeManagement: reactivatedTm,
      store: updatedStore,
    });
  });

  // Confirm Daily Attendance Summary
  app.post('/api/attendance/confirm', (req, res) => {
    const store = relationalStore.readStore();
    const dateStr = typeof req.body?.date === 'string' ? req.body.date : getDhakaDateStr();
    const rec = store.attendanceRecords.find((r) => r.date === dateStr);
    if (!rec) {
      res.status(404).json({ error: `No attendance record found for ${dateStr}` });
      return;
    }
    rec.dailyConfirmed = true;
    rec.updatedAt = new Date().toISOString();
    appendLog(store, 'DAILY_CONFIRMED', 'attendance', `Confirmed daily attendance summary for ${dateStr}`, rec.id);
    relationalStore.writeStore(store);
    res.json({ record: rec, store: relationalStore.readStore() });
  });

  // Multiple Breaks: Start & End
  app.post('/api/attendance/break/start', (req, res) => {
    const store = relationalStore.readStore();
    const nowIso = new Date().toISOString();
    const active = store.attendanceRecords.find((r) => r.checkInIso && !r.checkOutIso);
    if (!active) {
      res.status(400).json({ error: 'Check in first before starting a break.' });
      return;
    }
    const openBreak = store.breakRecords.find((b) => b.attendanceId === active.id && !b.endIso);
    if (openBreak) {
      res.status(409).json({ error: 'A break is already in progress.' });
      return;
    }
    const brk: BreakRecord = {
      id: `brk_${Date.now()}`,
      attendanceId: active.id,
      date: active.date,
      startIso: nowIso,
      endIso: null,
      durationMinutes: 0,
      label: typeof req.body?.label === 'string' && req.body.label ? req.body.label : 'Office Break',
    };
    store.breakRecords.push(brk);
    appendLog(store, 'BREAK_START', 'attendance', `Started break (${brk.label})`, brk.id);
    relationalStore.writeStore(store);
    res.json({ brk, store: relationalStore.readStore() });
  });

  app.post('/api/attendance/break/end', (_req, res) => {
    const store = relationalStore.readStore();
    const nowIso = new Date().toISOString();
    const openBreak = store.breakRecords.find((b) => !b.endIso);
    if (!openBreak) {
      res.status(400).json({ error: 'No active break found.' });
      return;
    }
    openBreak.endIso = nowIso;
    openBreak.durationMinutes = Math.max(1, minutesBetweenIso(openBreak.startIso, nowIso));

    const recIdx = store.attendanceRecords.findIndex((r) => r.id === openBreak.attendanceId);
    if (recIdx >= 0) {
      const rec = store.attendanceRecords[recIdx];
      const allBreaks = store.breakRecords.filter((b) => b.attendanceId === rec.id);
      rec.breakMinutes = allBreaks.reduce((s, b) => s + b.durationMinutes, 0);
      rec.updatedAt = nowIso;
    }

    appendLog(store, 'BREAK_END', 'attendance', `Ended break (${openBreak.durationMinutes}m)`, openBreak.id);
    relationalStore.writeStore(store);
    res.json({ brk: openBreak, store: relationalStore.readStore() });
  });

  // Documented Manual Attendance Correction (with Approval Status & Audit Trail)
  app.post('/api/attendance/correct', (req, res) => {
    const store = relationalStore.readStore();
    const nowIso = new Date().toISOString();
    const {
      date,
      shiftId,
      checkInIso,
      checkOutIso,
      breakMinutes,
      status,
      reason,
      notes,
      approvalStatus,
    } = req.body as {
      date: string;
      shiftId?: string;
      checkInIso?: string | null;
      checkOutIso?: string | null;
      breakMinutes?: number | null;
      status?: AttendanceRecord['status'];
      reason: string;
      notes?: string;
      approvalStatus?: AttendanceCorrection['approvalStatus'];
    };

    if (!date || !reason || reason.trim().length < 3) {
      res.status(400).json({
        error: 'Date and a detailed reason (min 3 characters) are mandatory for audit compliance.',
      });
      return;
    }

    const existing = store.attendanceRecords.find((r) => r.date === date);
    const resolvedShift =
      (shiftId ? store.shifts.find((s) => s.id === shiftId) : undefined) ??
      (existing ? store.shifts.find((s) => s.id === existing.shiftId) : undefined) ??
      resolveShiftForDate(date, store.shifts, store.shiftAssignments, store.settings.defaultShiftId);

    const corrections: AttendanceCorrection[] = [];
    const effApproval: AttendanceCorrection['approvalStatus'] = approvalStatus ?? 'approved';

    const recordDiff = (
      attId: string,
      field: AttendanceCorrection['field'],
      orig: string,
      next: string,
    ) => {
      if (orig !== next) {
        corrections.push({
          id: `cor_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          attendanceId: attId,
          date,
          field,
          originalValue: orig,
          correctedValue: next,
          reason: reason.trim(),
          approvalStatus: effApproval,
          reviewedAt: effApproval === 'pending' ? null : nowIso,
          correctedAt: nowIso,
        });
      }
    };

    const attId = existing?.id ?? `att_${date}_${Date.now()}`;
    const finalCheckIn = checkInIso !== undefined ? checkInIso : existing?.checkInIso ?? null;
    const finalCheckOut = checkOutIso !== undefined ? checkOutIso : existing?.checkOutIso ?? null;

    if (existing) {
      if (checkInIso !== undefined) {
        recordDiff(attId, 'checkInIso', existing.checkInIso ?? 'NONE', finalCheckIn ?? 'NONE');
      }
      if (checkOutIso !== undefined) {
        recordDiff(attId, 'checkOutIso', existing.checkOutIso ?? 'NONE', finalCheckOut ?? 'NONE');
      }
      if (shiftId && shiftId !== existing.shiftId) {
        recordDiff(attId, 'shiftId', existing.shiftId, shiftId);
      }
      if (status && status !== existing.status) {
        recordDiff(attId, 'status', existing.status, status);
      }
      if (typeof breakMinutes === 'number' && breakMinutes !== existing.breakMinutes) {
        recordDiff(attId, 'breakMinutes', String(existing.breakMinutes), String(breakMinutes));
      }
    } else {
      recordDiff(attId, 'status', 'NONE', status ?? (finalCheckIn ? 'present' : 'absent'));
      if (finalCheckIn) recordDiff(attId, 'checkInIso', 'NONE', finalCheckIn);
      if (finalCheckOut) recordDiff(attId, 'checkOutIso', 'NONE', finalCheckOut);
    }

    // Only apply to live record metrics if approved (pending waits for explicit self-approval)
    if (effApproval === 'approved') {
      const dayBreaks = store.breakRecords.filter((b) => b.attendanceId === attId);
      const metrics = calculateAttendanceMetrics({
        date,
        shift: resolvedShift,
        checkInIso: finalCheckIn,
        checkOutIso: finalCheckOut,
        breakRecords: dayBreaks,
        overrideBreakMinutes: typeof breakMinutes === 'number' ? breakMinutes : null,
        explicitStatus:
          status === 'leave' || status === 'holiday' || status === 'weekend' || status === 'absent'
            ? status
            : undefined,
        overtimePolicy: store.settings.overtimePolicy,
      });

      const updated: AttendanceRecord = {
        id: attId,
        date,
        shiftId: resolvedShift.id,
        checkInIso: finalCheckIn,
        checkOutIso: finalCheckOut,
        ...metrics,
        hasCorrections: true,
        dailyConfirmed: true,
        notes: notes !== undefined ? notes : existing?.notes ?? '',
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };

      if (existing) {
        const idx = store.attendanceRecords.findIndex((r) => r.id === existing.id);
        store.attendanceRecords[idx] = updated;
      } else {
        store.attendanceRecords.push(updated);
      }
    } else if (!existing) {
      // Ensure parent attendance record exists for FK integrity when correction is pending
      const placeholderMetrics = calculateAttendanceMetrics({
        date,
        shift: resolvedShift,
        checkInIso: null,
        checkOutIso: null,
        breakRecords: [],
      });
      store.attendanceRecords.push({
        id: attId,
        date,
        shiftId: resolvedShift.id,
        checkInIso: null,
        checkOutIso: null,
        ...placeholderMetrics,
        hasCorrections: false,
        dailyConfirmed: false,
        notes: notes ?? '',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    store.attendanceCorrections.unshift(...corrections);
    appendLog(
      store,
      'MANUAL_CORRECTION',
      'attendance',
      `Logged ${effApproval} correction for ${date} (${corrections.length} change(s)): ${reason.trim()}`,
      attId,
    );

    relationalStore.writeStore(store);
    res.json({ corrections, store: relationalStore.readStore() });
  });

  // Update Correction Approval Status (pending -> approved/rejected)
  app.post('/api/attendance/correction-review', (req, res) => {
    const store = relationalStore.readStore();
    const { correctionId, decision } = req.body as {
      correctionId: string;
      decision: 'approved' | 'rejected';
    };
    const corr = store.attendanceCorrections.find((c) => c.id === correctionId);
    if (!corr) {
      res.status(404).json({ error: 'Correction entry not found.' });
      return;
    }
    corr.approvalStatus = decision;
    corr.reviewedAt = new Date().toISOString();

    if (decision === 'approved') {
      const rec = store.attendanceRecords.find((r) => r.id === corr.attendanceId);
      if (rec) {
        if (corr.field === 'checkInIso') rec.checkInIso = corr.correctedValue === 'NONE' ? null : corr.correctedValue;
        if (corr.field === 'checkOutIso') rec.checkOutIso = corr.correctedValue === 'NONE' ? null : corr.correctedValue;
        if (corr.field === 'shiftId') rec.shiftId = corr.correctedValue;
        const shift = store.shifts.find((s) => s.id === rec.shiftId) ?? store.shifts[0];
        const dayBreaks = store.breakRecords.filter((b) => b.attendanceId === rec.id);
        const metrics = calculateAttendanceMetrics({
          date: rec.date,
          shift,
          checkInIso: rec.checkInIso,
          checkOutIso: rec.checkOutIso,
          breakRecords: dayBreaks,
          overrideBreakMinutes: corr.field === 'breakMinutes' ? Number(corr.correctedValue) : null,
          explicitStatus:
            corr.field === 'status' &&
            ['leave', 'holiday', 'weekend', 'absent'].includes(corr.correctedValue)
              ? (corr.correctedValue as AttendanceRecord['status'])
              : undefined,
          overtimePolicy: store.settings.overtimePolicy,
        });
        Object.assign(rec, metrics, { hasCorrections: true, updatedAt: new Date().toISOString() });
      }
    }

    appendLog(store, 'CORRECTION_REVIEWED', 'attendance', `${decision.toUpperCase()} correction ${corr.field} for ${corr.date}`);
    relationalStore.writeStore(store);
    res.json({ store: relationalStore.readStore() });
  });

  // PC Startup / Lock / Unlock Event Hook (Triggers reminder only — NEVER creates attendance!)
  app.post('/api/system/pc-event', (req, res) => {
    const store = relationalStore.readStore();
    const nowIso = new Date().toISOString();
    const today = getDhakaDateStr();
    const eventType = (req.body?.eventType as PcSystemEvent['eventType']) ?? 'startup';

    const { isHoliday, isWeekend, isLeave } = isDateHolidayOrWeekend(
      today,
      store.holidays,
      store.weekendSettings,
      store.leaveRecords,
      store.specialWorkDays,
    );
    const todayRec = store.attendanceRecords.find((r) => r.date === today);
    let reminderTriggered = false;

    if (!isHoliday && !isWeekend && !isLeave && (!todayRec || !todayRec.checkInIso) && (eventType === 'startup' || eventType === 'unlock')) {
      reminderTriggered = true;
      store.notifications.unshift({
        id: `notif_pc_${Date.now()}`,
        type: 'missing_attendance',
        title: `PC ${eventType === 'startup' ? 'Startup' : 'Unlock'} Guardian Check`,
        message: 'You have not checked in for today yet. PC activity never creates automatic attendance—please click CHECK IN if you are at work.',
        severity: 'warning',
        createdAtIso: nowIso,
        read: false,
        dismissed: false,
        source: 'PC Session Monitor',
      });
    }

    let workingStore = store;
    if (eventType === 'startup' || eventType === 'unlock' || eventType === 'app_resume') {
      const autoRes = runAutonomousRoutineSync(workingStore, new Date(), {
        triggerReason: `pc_${eventType}_recovery`,
      });
      if (autoRes.synced) {
        workingStore = autoRes.store;
      }
    }

    workingStore.pcEvents.unshift({
      id: `pc_${Date.now()}`,
      eventType,
      timestampIso: nowIso,
      reminderTriggered,
      details: typeof req.body?.details === 'string' ? req.body.details : `PC ${eventType} event recorded`,
    });

    relationalStore.writeStore(workingStore, false);
    res.json({ reminderTriggered, store: relationalStore.readStore() });
  });

  // Home Arrival Trigger
  app.post('/api/commute/im-home', (req, res) => {
    const store = relationalStore.readStore();
    const nowIso = new Date().toISOString();
    const commuteId = typeof req.body?.commuteId === 'string' ? req.body.commuteId : undefined;
    const commute = commuteId
      ? store.commuteRecords.find((c) => c.id === commuteId)
      : store.commuteRecords.find((c) => c.status === 'active');

    if (commute) {
      commute.status = 'arrived';
      commute.actualArrivalIso = nowIso;
    }

    const today = getDhakaDateStr();
    const nextBlock = store.dailySchedules.find(
      (b) =>
        b.date === today &&
        !b.isCompleted &&
        (b.blockType === 'meal' || b.blockType === 'focus' || b.blockType === 'personal'),
    );

    store.notifications.unshift({
      id: `notif_home_${Date.now()}`,
      type: 'commute',
      title: 'Welcome Home! Personal Schedule Activated',
      message: nextBlock
        ? `Next scheduled block: "${nextBlock.title}" (${nextBlock.startTime} – ${nextBlock.endTime}).`
        : 'Your evening personal schedule is now active.',
      severity: 'success',
      createdAtIso: nowIso,
      read: false,
      dismissed: false,
      source: 'Home Arrival Trigger',
    });

    appendLog(
      store,
      'HOME_ARRIVAL',
      'planner',
      `Triggered "I'm Home" and activated personal schedule.${nextBlock ? ` Next: ${nextBlock.title}` : ''}`,
    );

    relationalStore.writeStore(store);
    res.json({ commute, nextBlock, store: relationalStore.readStore() });
  });

  // Sync Store (Relational Transaction)
  app.put('/api/store/sync', (req, res) => {
    const incoming = req.body as Partial<LifeSyncStore>;
    const current = relationalStore.readStore();
    const merged: LifeSyncStore = {
      ...current,
      ...incoming,
      attendanceRecords: incoming.attendanceRecords ?? current.attendanceRecords,
      attendanceCorrections: incoming.attendanceCorrections ?? current.attendanceCorrections,
      shiftRoutineTemplates: incoming.shiftRoutineTemplates ?? current.shiftRoutineTemplates,
      reschedulingHistory: incoming.reschedulingHistory ?? current.reschedulingHistory,
      scheduleVersions: incoming.scheduleVersions ?? current.scheduleVersions,
      notificationPreferences: incoming.notificationPreferences ?? current.notificationPreferences,
      notificationQueue: incoming.notificationQueue ?? current.notificationQueue,
      settings: incoming.settings ?? current.settings,
      lastUpdatedIso: new Date().toISOString(),
      lastHeartbeatIso: new Date().toISOString(),
    };
    relationalStore.writeStore(merged);
    res.json(relationalStore.readStore());
  });

  app.post('/api/store', (req, res) => {
    const incoming = req.body as Partial<LifeSyncStore>;
    const current = relationalStore.readStore();
    const merged: LifeSyncStore = {
      ...current,
      ...incoming,
      notificationPreferences: incoming.notificationPreferences ?? current.notificationPreferences,
      notificationQueue: incoming.notificationQueue ?? current.notificationQueue,
      settings: incoming.settings ?? current.settings,
      lastUpdatedIso: new Date().toISOString(),
      lastHeartbeatIso: new Date().toISOString(),
    };
    relationalStore.writeStore(merged);
    res.json(relationalStore.readStore());
  });

  app.put('/api/store', (req, res) => {
    const incoming = req.body as Partial<LifeSyncStore>;
    const current = relationalStore.readStore();
    const merged: LifeSyncStore = {
      ...current,
      ...incoming,
      notificationPreferences: incoming.notificationPreferences ?? current.notificationPreferences,
      notificationQueue: incoming.notificationQueue ?? current.notificationQueue,
      settings: incoming.settings ?? current.settings,
      lastUpdatedIso: new Date().toISOString(),
      lastHeartbeatIso: new Date().toISOString(),
    };
    relationalStore.writeStore(merged);
    res.json(relationalStore.readStore());
  });

  // --- Dynamic Shift-Based Routine & Smart Rescheduling Endpoints ---
  app.get('/api/routines/templates', (_req, res) => {
    const store = relationalStore.readStore();
    res.json({ templates: store.shiftRoutineTemplates });
  });

  app.put('/api/routines/templates/:id', (req, res) => {
    const store = relationalStore.readStore();
    const tplId = req.params.id;
    const incoming = req.body as Partial<ShiftRoutineTemplate> & { regenerateToday?: boolean };
    const idx = store.shiftRoutineTemplates.findIndex((t) => t.id === tplId);
    if (idx < 0) {
      res.status(404).json({ error: `Routine template "${tplId}" not found.` });
      return;
    }

    const existing = store.shiftRoutineTemplates[idx];
    const minSleep = Math.max(
      MIN_PROTECTED_SLEEP_MINUTES,
      Number(incoming.minSleepMinutes ?? existing.minSleepMinutes) || MIN_PROTECTED_SLEEP_MINUTES,
    );
    const preferredSleep = Math.max(
      minSleep,
      Number(incoming.preferredSleepMinutes ?? existing.preferredSleepMinutes) || minSleep,
    );

    const updatedTemplate: ShiftRoutineTemplate = {
      ...existing,
      name: incoming.name?.trim() || existing.name,
      description: incoming.description ?? existing.description,
      commuteToOfficeMinutes: Math.max(
        0,
        Math.min(240, Number(incoming.commuteToOfficeMinutes ?? existing.commuteToOfficeMinutes)),
      ),
      commuteHomeMinutes: Math.max(
        0,
        Math.min(240, Number(incoming.commuteHomeMinutes ?? existing.commuteHomeMinutes)),
      ),
      minSleepMinutes: minSleep,
      preferredSleepMinutes: preferredSleep,
      postNightRecoveryMinutes: Math.max(
        0,
        Math.min(180, Number(incoming.postNightRecoveryMinutes ?? existing.postNightRecoveryMinutes)),
      ),
      isActive: incoming.isActive ?? existing.isActive,
      activities: Array.isArray(incoming.activities)
        ? incoming.activities.map((a, i) => ({
            ...a,
            templateId: tplId,
            durationMinutes: Math.max(5, Number(a.durationMinutes) || 15),
            priority: Math.max(1, Math.min(4, Number(a.priority) || 2)),
            sortOrder: Number(a.sortOrder ?? i + 1),
          }))
        : existing.activities,
      updatedAt: new Date().toISOString(),
    };

    store.shiftRoutineTemplates[idx] = updatedTemplate;

    if (incoming.regenerateToday) {
      const today = getDhakaDateStr();
      const plan = resolveDayPlanForContext({
        date: today,
        shifts: store.shifts,
        shiftAssignments: store.shiftAssignments,
        templates: store.shiftRoutineTemplates,
        holidays: store.holidays,
        weekendSettings: store.weekendSettings,
        leaveRecords: store.leaveRecords,
        specialWorkDays: store.specialWorkDays,
        settings: store.settings,
        categories: store.taskCategories,
        tasks: store.tasks,
        exceptions: store.routineExceptions,
        existingSchedules: store.dailySchedules,
        preserveCompleted: true,
      });
      const versioned = applyVersionedSchedulePlan({
        dailySchedules: store.dailySchedules,
        scheduleVersions: store.scheduleVersions ?? [],
        date: today,
        plan,
        shift: plan.activeShift,
        triggerReason: `template_update:${updatedTemplate.shiftCode}`,
      });
      store.dailySchedules = versioned.dailySchedules;
      store.scheduleVersions = versioned.scheduleVersions;
    }

    appendLog(
      store,
      'ROUTINE_TEMPLATE_UPDATED',
      'planner',
      `Updated ${updatedTemplate.name} (commute ${updatedTemplate.commuteToOfficeMinutes}m/${updatedTemplate.commuteHomeMinutes}m, min sleep ${updatedTemplate.minSleepMinutes}m)`,
      tplId,
    );

    relationalStore.writeStore(store);
    res.json({ template: updatedTemplate, store: relationalStore.readStore() });
  });

  app.post('/api/routines/templates/reset', (_req, res) => {
    const store = relationalStore.readStore();
    store.shiftRoutineTemplates = createDefaultRoutineTemplates();
    appendLog(store, 'ROUTINE_TEMPLATES_RESET', 'planner', 'Reset Morning, Evening, and Night routine templates to defaults.');
    relationalStore.writeStore(store);
    res.json({ templates: store.shiftRoutineTemplates, store: relationalStore.readStore() });
  });

  app.post('/api/routines/generate', (req, res) => {
    const store = relationalStore.readStore();
    const dateStr = typeof req.body?.date === 'string' ? req.body.date : getDhakaDateStr();
    const preserveCompleted = req.body?.preserveCompleted !== false;
    const forceShiftId = typeof req.body?.forceShiftId === 'string' ? req.body.forceShiftId : undefined;

    let plan: ReturnType<typeof resolveDayPlanForContext>;
    if (forceShiftId) {
      const prevDate = addDaysToDateStr(dateStr, -1);
      const prevMeta = isDateHolidayOrWeekend(
        prevDate,
        store.holidays,
        store.weekendSettings,
        store.leaveRecords,
        store.specialWorkDays,
      );
      const prevShift =
        prevMeta.isSpecialWorkDay && prevMeta.specialWorkDay
          ? store.shifts.find((s) => s.id === prevMeta.specialWorkDay!.shiftId) ?? null
          : prevMeta.isHoliday || prevMeta.isWeekend || prevMeta.isLeave
            ? null
            : resolveShiftForDate(prevDate, store.shifts, store.shiftAssignments, store.settings.defaultShiftId);

      const forcedShift =
        forceShiftId === 'HOLIDAY'
          ? null
          : store.shifts.find((s) => s.id === forceShiftId) ?? null;

      plan = {
        ...generateShiftBasedDailyPlan({
          date: dateStr,
          shift: forcedShift,
          previousDayShift: prevShift,
          templates: store.shiftRoutineTemplates,
          isHolidayOrWeekend: forcedShift === null,
          settings: store.settings,
          categories: store.taskCategories,
          existingTasks: store.tasks,
          exceptions: store.routineExceptions,
          existingDayBlocks: store.dailySchedules.filter((b) => b.date === dateStr),
          preserveCompleted,
        }),
        activeShift: forcedShift,
        isOffDay: forcedShift === null,
      };
    } else {
      plan = resolveDayPlanForContext({
        date: dateStr,
        shifts: store.shifts,
        shiftAssignments: store.shiftAssignments,
        templates: store.shiftRoutineTemplates,
        holidays: store.holidays,
        weekendSettings: store.weekendSettings,
        leaveRecords: store.leaveRecords,
        specialWorkDays: store.specialWorkDays,
        settings: store.settings,
        categories: store.taskCategories,
        tasks: store.tasks,
        exceptions: store.routineExceptions,
        existingSchedules: store.dailySchedules,
        preserveCompleted,
      });
    }

    const versioned = applyVersionedSchedulePlan({
      dailySchedules: store.dailySchedules,
      scheduleVersions: store.scheduleVersions ?? [],
      date: dateStr,
      plan,
      shift: plan.activeShift,
      triggerReason: forceShiftId ? `manual_generate:${forceShiftId}` : 'manual_generate',
    });
    store.dailySchedules = versioned.dailySchedules;
    store.scheduleVersions = versioned.scheduleVersions;
    plan.blocks = versioned.versionedBlocks;

    appendLog(
      store,
      'ROUTINE_GENERATED',
      'planner',
      `Generated v${versioned.versionNumber} (${plan.blocks.length} blocks) for ${dateStr} (${plan.activeShift?.name ?? 'Off Day'}, sleep ${plan.sleepMinutes}m)`,
    );

    relationalStore.writeStore(store);
    res.json({ plan, versionNumber: versioned.versionNumber, store: relationalStore.readStore() });
  });

  app.post('/api/routines/reschedule', (req, res) => {
    const store = relationalStore.readStore();
    const dateStr = typeof req.body?.date === 'string' ? req.body.date : getDhakaDateStr();
    const exceptionType = req.body?.exceptionType as RoutineException['exceptionType'] | undefined;
    const extraMinutes = Math.max(0, Math.min(480, Number(req.body?.extraMinutes ?? 0) || 0));
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';
    const shouldRescheduleTasks = req.body?.smartRescheduleTasks !== false;
    const nowIso = new Date().toISOString();

    if (exceptionType) {
      const exc: RoutineException = {
        id: `exc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        date: dateStr,
        exceptionType,
        extraMinutes: exceptionType === 'illness' ? 0 : extraMinutes,
        notes: notes || exceptionType.replace('_', ' '),
        appliedAtIso: nowIso,
      };
      store.routineExceptions.unshift(exc);
    }

    const plan = resolveDayPlanForContext({
      date: dateStr,
      shifts: store.shifts,
      shiftAssignments: store.shiftAssignments,
      templates: store.shiftRoutineTemplates,
      holidays: store.holidays,
      weekendSettings: store.weekendSettings,
      leaveRecords: store.leaveRecords,
      specialWorkDays: store.specialWorkDays,
      settings: store.settings,
      categories: store.taskCategories,
      tasks: store.tasks,
      exceptions: store.routineExceptions,
      existingSchedules: store.dailySchedules,
      preserveCompleted: true,
    });

    const versioned = applyVersionedSchedulePlan({
      dailySchedules: store.dailySchedules,
      scheduleVersions: store.scheduleVersions ?? [],
      date: dateStr,
      plan,
      shift: plan.activeShift,
      triggerReason: exceptionType ? `exception:${exceptionType}` : 'smart_reschedule',
    });
    store.dailySchedules = versioned.dailySchedules;
    store.scheduleVersions = versioned.scheduleVersions;
    plan.blocks = versioned.versionedBlocks;

    let rescheduleResult = null;
    if (shouldRescheduleTasks) {
      rescheduleResult = smartRescheduleIncompleteTasks({
        tasks: store.tasks,
        fromDate: dateStr,
        schedules: store.dailySchedules,
        shifts: store.shifts,
        shiftAssignments: store.shiftAssignments,
        templates: store.shiftRoutineTemplates,
        holidays: store.holidays,
        weekendSettings: store.weekendSettings,
        leaveRecords: store.leaveRecords,
        specialWorkDays: store.specialWorkDays,
        settings: store.settings,
        categories: store.taskCategories,
        exceptions: store.routineExceptions,
        triggerType: exceptionType ?? 'manual_reschedule',
      });

      store.tasks = rescheduleResult.updatedTasks;
      store.reschedulingHistory.unshift(rescheduleResult.historyEntry);
      if (store.reschedulingHistory.length > 100) {
        store.reschedulingHistory = store.reschedulingHistory.slice(0, 100);
      }

      if (rescheduleResult.movedCount > 0 || rescheduleResult.overflowTasks.length > 0) {
        store.notifications.unshift({
          id: `notif_rs_${Date.now()}`,
          type: 'system',
          title: 'Smart Schedule Rebalanced',
          message: rescheduleResult.summary,
          severity: rescheduleResult.overflowTasks.length > 0 ? 'warning' : 'info',
          createdAtIso: nowIso,
          read: false,
          dismissed: false,
          source: 'Intelligent Routine Engine',
        });
      }
    }

    appendLog(
      store,
      'SMART_RESCHEDULE',
      'planner',
      `${exceptionType ? `${exceptionType} (+${extraMinutes}m) -> ` : ''}${rescheduleResult?.summary ?? `Rebalanced ${dateStr} (sleep ${plan.sleepMinutes}m)`}`,
    );

    relationalStore.writeStore(store);
    res.json({ plan, rescheduleResult, store: relationalStore.readStore() });
  });

  app.post('/api/shifts/activate', (req, res) => {
    const store = relationalStore.readStore();
    const today = getDhakaDateStr();
    const startDate = typeof req.body?.startDate === 'string' ? req.body.startDate : today;
    const endDate = typeof req.body?.endDate === 'string' ? req.body.endDate : startDate;
    const shiftId = typeof req.body?.shiftId === 'string' ? req.body.shiftId : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : 'Shift routine activation';
    const confirmReplaceActive = req.body?.confirmReplaceActive as boolean | undefined;

    const targetShift = store.shifts.find((s) => s.id === shiftId);
    if (!targetShift) {
      res.status(404).json({ error: `Shift "${shiftId}" not found.` });
      return;
    }

    const dates: string[] = [];
    let cursor = startDate;
    for (let i = 0; i < 62; i++) {
      dates.push(cursor);
      if (cursor >= endDate) break;
      cursor = addDaysToDateStr(cursor, 1);
    }

    const datesSet = new Set(dates);
    const otherAssignments = store.shiftAssignments.filter((a) => !datesSet.has(a.date));
    for (const d of dates) {
      const overlap = findOverlappingShiftWindow(
        d,
        targetShift,
        store.shifts,
        otherAssignments,
        store.settings.defaultShiftId,
      );
      if (overlap) {
        res.status(409).json({
          error: `Shift overlap blocked: ${targetShift.name} on ${d} overlaps with ${overlap.conflictShiftName} on ${overlap.conflictDate}.`,
        });
        return;
      }
    }

    const includesToday = dates.includes(today);
    const impact = includesToday
      ? checkShiftActivationImpact({
          date: today,
          existingSchedules: store.dailySchedules,
          existingTasks: store.tasks,
        })
      : {
          hasExistingSchedule: false,
          existingBlockCount: 0,
          completedBlockCount: 0,
          completedTaskCount: 0,
          requiresConfirmation: false,
          reason: 'Effective date does not modify today.',
        };

    if (includesToday && impact.requiresConfirmation && confirmReplaceActive === undefined) {
      res.json({
        requiresConfirmation: true,
        impact,
        targetShift,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const assignMap = new Map(store.shiftAssignments.map((a) => [a.date, a]));
    for (const d of dates) {
      const old = assignMap.get(d);
      assignMap.set(d, {
        id: `sa_${d}`,
        date: d,
        shiftId: targetShift.id,
        effectiveDate: startDate,
        changedFromShiftId: old && old.shiftId !== targetShift.id ? old.shiftId : old?.changedFromShiftId,
        changeReason: reason,
        updatedAt: nowIso,
      });
    }
    store.shiftAssignments = Array.from(assignMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    let plan = null;
    if (includesToday && confirmReplaceActive !== false) {
      plan = resolveDayPlanForContext({
        date: today,
        shifts: store.shifts,
        shiftAssignments: store.shiftAssignments,
        templates: store.shiftRoutineTemplates,
        holidays: store.holidays,
        weekendSettings: store.weekendSettings,
        leaveRecords: store.leaveRecords,
        specialWorkDays: store.specialWorkDays,
        settings: store.settings,
        categories: store.taskCategories,
        tasks: store.tasks,
        exceptions: store.routineExceptions,
        existingSchedules: store.dailySchedules,
        preserveCompleted: true,
      });

      const versioned = applyVersionedSchedulePlan({
        dailySchedules: store.dailySchedules,
        scheduleVersions: store.scheduleVersions ?? [],
        date: today,
        plan,
        shift: plan.activeShift,
        triggerReason: `shift_change:${targetShift.code}`,
      });
      store.dailySchedules = versioned.dailySchedules;
      store.scheduleVersions = versioned.scheduleVersions;
      plan.blocks = versioned.versionedBlocks;

      store.reschedulingHistory.unshift({
        id: `rs_shift_${Date.now()}`,
        date: today,
        triggerType: 'shift_change',
        shiftId: targetShift.id,
        summary: `Activated ${targetShift.name} routine (v${versioned.versionNumber} on ${today}); preserved ${impact.completedBlockCount} completed block(s) & ${impact.completedTaskCount} completed task(s).`,
        movedTasks: [],
        overflowTasks: plan.unscheduledOverflowTasks,
        sleepMinutesAfter: plan.sleepMinutes,
        createdAtIso: nowIso,
      });
    }

    appendLog(
      store,
      'SHIFT_ACTIVATED',
      'shifts',
      `Assigned ${targetShift.name} for ${startDate}${endDate !== startDate ? ` to ${endDate}` : ''} (${reason})`,
      targetShift.id,
    );

    relationalStore.writeStore(store);
    res.json({
      requiresConfirmation: false,
      impact,
      plan,
      store: relationalStore.readStore(),
    });
  });

  // Autonomous Daily Routine Engine Endpoints
  app.get('/api/autonomous/evaluate', (_req, res) => {
    const store = relationalStore.readStore();
    const evaluation = evaluateAutonomousRoutineState(store, new Date());
    res.json({ evaluation });
  });

  app.post('/api/autonomous/sync', (req, res) => {
    const store = relationalStore.readStore();
    const forceIfConfirmed = Boolean(req.body?.forceIfConfirmed);
    const triggerReason =
      typeof req.body?.triggerReason === 'string' ? req.body.triggerReason : 'autonomous_sync';

    const result = runAutonomousRoutineSync(store, new Date(), {
      forceIfConfirmed,
      triggerReason,
    });

    if (result.synced) {
      appendLog(
        result.store,
        'AUTONOMOUS_ROUTINE_SYNC',
        'planner',
        `Autonomous engine created v${result.versionNumber} for ${result.evaluation.date} (${result.evaluation.shiftDetection.shift?.name ?? 'Off Day'}).`,
      );
      relationalStore.writeStore(result.store, false);
    }

    res.json({
      synced: result.synced,
      versionNumber: result.versionNumber,
      evaluation: result.evaluation,
      store: result.synced ? relationalStore.readStore() : store,
    });
  });

  // Notification Engine Endpoints (Diagnostics, Accurate Live Dispatch, Worker Tick, Reconciliation)
  app.get('/api/notifications/diagnostics', (_req, res) => {
    const store = relationalStore.readStore();
    const prefs = store.notificationPreferences;

    const smtpUser = prefs.smtpConfig?.user || process.env.SMTP_USER || '';
    const smtpPass = prefs.smtpConfig?.pass || process.env.SMTP_PASS || '';
    const smtpHost = prefs.smtpConfig?.host || process.env.SMTP_HOST || 'smtp.gmail.com';
    const smtpPort = prefs.smtpConfig?.port || Number(process.env.SMTP_PORT || 587);

    const waToken = prefs.whatsappConfig?.token || process.env.WHATSAPP_TOKEN || '';
    const waPhoneId = prefs.whatsappConfig?.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID || '';

    res.json({
      emailSmtp: {
        configured: Boolean(smtpUser && smtpPass),
        host: smtpHost,
        port: smtpPort,
        senderUser: smtpUser
          ? (smtpUser.length > 5 ? `${smtpUser.slice(0, 3)}***@${smtpUser.split('@')[1] || ''}` : '***')
          : '(not configured)',
        hasAppPassword: Boolean(smtpPass),
        recipient: prefs.emailAddress,
        channelEnabled: prefs.channelsEnabled.email,
      },
      whatsappApi: {
        configured: Boolean(waToken && waPhoneId),
        phoneNumberId: waPhoneId
          ? (waPhoneId.length > 4 ? `${waPhoneId.slice(0, 4)}***` : '***')
          : '(not configured)',
        hasToken: Boolean(waToken),
        recipientNumber: prefs.whatsappNumber,
        channelEnabled: prefs.channelsEnabled.whatsapp,
      },
      backgroundWorker: notificationWorker.getStatus(),
      queueSummary: {
        total: store.notificationQueue.length,
        pending: store.notificationQueue.filter((q) => q.status === 'pending' || q.status === 'queued_offline').length,
        failed: store.notificationQueue.filter((q) => q.status === 'failed').length,
        delivered: (store.notificationEventLogs || []).filter((l) => l.overallStatus === 'delivered').length,
      },
      simulationMode: Boolean(prefs.simulationMode),
      recentLogs: (store.notificationEventLogs || []).slice(0, 15),
    });
  });

  app.post('/api/notifications/test', async (req, res) => {
    const store = relationalStore.readStore();
    const channel = typeof req.body?.channel === 'string' ? req.body.channel : 'both';
    const channelsToTest: ('email' | 'whatsapp' | 'windows_toast')[] =
      channel === 'both' ? ['email', 'whatsapp'] : [channel as any];
    const results = [];
    let currentStore = store;

    let allDelivered = true;
    const channelStatuses: Record<string, {
      channel: string;
      status: string;
      expectedStatus: string;
      recipient: string;
      providerResponse: string | null;
      error: string | null;
    }> = {};

    for (const ch of channelsToTest) {
      const isOnline = true;
      const recipient = ch === 'email'
        ? currentStore.notificationPreferences.emailAddress
        : (ch === 'whatsapp' ? currentStore.notificationPreferences.whatsappNumber : 'Windows Desktop Notification Center');

      const dispatch = await queueOrSendNotification({
        store: currentStore,
        category: 'attendance_checkin',
        title: `Test Notification (${ch.toUpperCase()})`,
        message: `LifeSync live delivery test dispatched via ${ch} to ${recipient} (Asia/Dhaka).`,
        priority: 'high',
        isOnline,
        targetChannelsOverride: [ch],
      });

      currentStore = dispatch.store;
      const delivery = dispatch.result.deliveries.find((d) => d.channel === ch);
      const isDelivered = delivery?.status === 'delivered';
      if (!isDelivered) {
        allDelivered = false;
      }

      channelStatuses[ch] = {
        channel: ch,
        status: delivery?.status || 'failed',
        expectedStatus: 'delivered',
        recipient,
        providerResponse: delivery?.providerResponse || null,
        error: delivery?.error || (isDelivered ? null : 'Provider transmission failed'),
      };

      appendLog(
        dispatch.store,
        'NOTIFICATION_TEST_DISPATCH',
        'notifications',
        `Live test dispatch via ${ch}: ${delivery?.status || 'failed'} (Error: ${delivery?.error || 'None'})`,
      );

      results.push({ channel: ch, result: dispatch.result });
    }

    relationalStore.writeStore(currentStore);

    let summaryMessage = '';
    if (channel === 'both') {
      const e = channelStatuses['email'];
      const w = channelStatuses['whatsapp'];
      if (e?.status === 'delivered' && w?.status === 'delivered') {
        summaryMessage = `Both Email (${e.recipient}) and WhatsApp (${w.recipient}) delivered successfully!`;
      } else if (e?.status === 'delivered' && w?.status !== 'delivered') {
        summaryMessage = `Email Sent (${e.recipient}), WhatsApp Failed: ${w?.error || 'Provider rejected'}`;
      } else if (e?.status !== 'delivered' && w?.status === 'delivered') {
        summaryMessage = `WhatsApp Sent (${w.recipient}), Email Failed: ${e?.error || 'Provider rejected'}`;
      } else {
        summaryMessage = `Both Failed: Email (${e?.error || 'unconfigured'}), WhatsApp (${w?.error || 'unconfigured'})`;
      }
    } else {
      const s = channelStatuses[channel];
      summaryMessage = s?.status === 'delivered'
        ? `${channel.toUpperCase()} delivered successfully to ${s.recipient}.`
        : `${channel.toUpperCase()} Failed: ${s?.error || 'Delivery failed'}`;
    }

    res.json({
      success: allDelivered,
      overallStatus: allDelivered
        ? 'delivered'
        : (channel === 'both' && (channelStatuses['email']?.status === 'delivered' || channelStatuses['whatsapp']?.status === 'delivered') ? 'partial_failed' : 'failed'),
      message: summaryMessage,
      channelStatuses,
      results,
      store: relationalStore.readStore(),
    });
  });

  app.post('/api/notifications/retry', async (req, res) => {
    const store = relationalStore.readStore();
    const queueItemId = typeof req.body?.queueItemId === 'string' ? req.body.queueItemId : '';
    if (queueItemId) {
      const item = store.notificationQueue.find((q) => q.id === queueItemId);
      if (!item) {
        res.status(404).json({ error: 'Offline queue item not found.' });
        return;
      }
    }

    const reconciliation = await processOfflineNotificationQueue({
      store,
    });

    appendLog(
      reconciliation.store,
      'NOTIFICATION_QUEUE_RETRY',
      'notifications',
      `Manual retry queue triggered. Processed: ${reconciliation.processedCount}, Failed: ${reconciliation.failedCount}`,
    );

    relationalStore.writeStore(reconciliation.store);
    res.json({
      success: true,
      processedCount: reconciliation.processedCount,
      failedCount: reconciliation.failedCount,
      store: relationalStore.readStore(),
    });
  });

  app.post('/api/notifications/worker/tick', async (_req, res) => {
    const result = await notificationWorker.tick();
    res.json({
      success: true,
      result,
      workerStatus: notificationWorker.getStatus(),
      store: relationalStore.readStore(),
    });
  });

  // --- Shift Governance: Monthly Assignments (1st-5th Lock), Temporary Shift Changes & Audit Trail ---
  app.get('/api/shift-governance/overview', (req, res) => {
    const store = relationalStore.readStore();
    const now = new Date();
    const todayStr = getDhakaDateStr(now);
    const monthKey = todayStr.slice(0, 7);
    const employeeId =
      typeof req.query.employeeId === 'string' && req.query.employeeId.trim()
        ? req.query.employeeId.trim()
        : 'emp_primary';

    const departments = relationalStore.listDepartments();
    const employees = relationalStore.listEmployees();
    const monthlyAssignments = relationalStore.listMonthlyShiftAssignments();
    const temporaryChanges = relationalStore.listTemporaryShiftChanges();
    const auditLogs = relationalStore.listShiftAuditLogs(60);
    const currentMonthWindow = evaluateMonthlyAssignmentWindow(monthKey, now);

    const govCtx = {
      employeeId,
      monthlyAssignments: monthlyAssignments.filter((m) => m.employeeId === employeeId),
      temporaryChanges: temporaryChanges.filter((t) => t.employeeId === employeeId),
    };

    const todayEffective = resolveEffectiveShift({
      dateStr: todayStr,
      employeeId,
      shifts: store.shifts,
      monthlyAssignments: govCtx.monthlyAssignments,
      temporaryChanges: govCtx.temporaryChanges,
      dailyAssignments: store.shiftAssignments,
      defaultShiftId: store.settings.defaultShiftId,
    });

    const liveState = evaluateShiftAndTimeManagement(store, now, undefined, govCtx);
    const activeTemp = todayEffective.activeTempChange
      ? {
          ...todayEffective.activeTempChange,
          remainingDays: computeRemainingTempDays(todayEffective.activeTempChange, todayStr),
        }
      : null;

    // Daily & monthly worked minutes summary
    const todayRecord = store.attendanceRecords.find((r) => r.date === todayStr) ?? null;
    const monthRecords = store.attendanceRecords.filter((r) => r.date.startsWith(monthKey));
    const dailyWorkingMinutes = todayRecord?.netWorkingMinutes ?? 0;
    const monthlyWorkingMinutes = monthRecords.reduce((s, r) => s + (r.netWorkingMinutes || 0), 0);

    const reports = relationalStore.listGeneratedReports(40);
    const latestPdf = reports.find((r) => r.format === 'pdf') ?? null;
    const latestExcel = reports.find((r) => r.format === 'xlsx') ?? null;
    const sqliteBackups = relationalStore.listSqliteBackups();

    res.json({
      timezone: 'Asia/Dhaka',
      todayStr,
      monthKey,
      employeeId,
      departments,
      employees,
      monthlyAssignments,
      temporaryChanges: temporaryChanges.map((t) => ({
        ...t,
        remainingDays: computeRemainingTempDays(t, todayStr),
      })),
      auditLogs,
      currentMonthWindow,
      todayEffective: {
        ...todayEffective,
        activeTempChange: activeTemp,
      },
      shiftLifecycle: {
        shiftStatus: liveState.shiftStatus,
        shiftStatusLabel: liveState.shiftStatusLabel,
        nextShiftWindow: liveState.nextShiftWindow,
        countdownToNextFormatted: liveState.countdownToNextFormatted,
      },
      attendanceSummary: {
        todayStatus: todayRecord?.status ?? 'not_checked_in',
        isOnDuty: liveState.isOnDuty,
        dailyWorkingMinutes,
        monthlyWorkingMinutes,
        monthlyRecordsCount: monthRecords.length,
      },
      latestReports: {
        pdf: latestPdf,
        xlsx: latestExcel,
        totalStored: reports.length,
      },
      backups: sqliteBackups.slice(0, 15),
    });
  });

  app.get('/api/shift-governance/effective', (req, res) => {
    const store = relationalStore.readStore();
    const dateStr =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : getDhakaDateStr();
    const employeeId =
      typeof req.query.employeeId === 'string' && req.query.employeeId.trim()
        ? req.query.employeeId.trim()
        : 'emp_primary';
    const govCtx = getGovernanceCtx(employeeId);
    const resolution = resolveEffectiveShift({
      dateStr,
      employeeId,
      shifts: store.shifts,
      monthlyAssignments: govCtx.monthlyAssignments,
      temporaryChanges: govCtx.temporaryChanges,
      dailyAssignments: store.shiftAssignments,
      defaultShiftId: store.settings.defaultShiftId,
    });
    res.json({ resolution });
  });

  app.post('/api/shift-governance/monthly', (req, res) => {
    const store = relationalStore.readStore();
    const now = new Date();
    const nowIso = now.toISOString();
    const employeeId = typeof req.body?.employeeId === 'string' && req.body.employeeId.trim()
      ? req.body.employeeId.trim()
      : 'emp_primary';
    const monthKey = typeof req.body?.monthKey === 'string' ? req.body.monthKey.trim() : '';
    const shiftId = typeof req.body?.shiftId === 'string' ? req.body.shiftId.trim() : '';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 400) : '';
    const actor = getSafeActor(req, 'Admin');

    if (!/^\d{4}-\d{2}$/.test(monthKey)) {
      res.status(400).json({ error: 'Valid monthKey (YYYY-MM) is required.' });
      return;
    }
    const employee = relationalStore.listEmployees().find((e) => e.id === employeeId);
    if (!employee) {
      res.status(404).json({ error: `Employee "${employeeId}" not found.` });
      return;
    }
    const shift = store.shifts.find((s) => s.id === shiftId);
    if (!shift) {
      res.status(404).json({ error: `Shift "${shiftId}" not found.` });
      return;
    }

    // Strict 1st–5th day rule enforcement (Asia/Dhaka)
    const windowCheck = evaluateMonthlyAssignmentWindow(monthKey, now);
    if (!windowCheck.isOpen) {
      relationalStore.appendShiftAuditLog({
        id: `saud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        changeType: 'MONTHLY_LOCKED_BLOCKED',
        employeeId,
        monthKey,
        startDate: null,
        endDate: null,
        originalShiftId: null,
        newShiftId: shiftId,
        actor,
        reason: windowCheck.reason,
        createdAt: nowIso,
      });
      res.status(403).json({
        error: windowCheck.reason,
        window: windowCheck,
      });
      return;
    }

    const result = relationalStore.upsertMonthlyShiftAssignment({
      id: `msa_${employeeId}_${monthKey}`,
      employeeId,
      monthKey,
      shiftId,
      actor,
      notes,
      nowIso,
    });

    relationalStore.appendShiftAuditLog({
      id: `saud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      changeType: result.isUpdate ? 'MONTHLY_UPDATED' : 'MONTHLY_ASSIGNED',
      employeeId,
      monthKey,
      startDate: null,
      endDate: null,
      originalShiftId: result.previousShiftId,
      newShiftId: shiftId,
      actor,
      reason: notes || `Monthly shift ${result.isUpdate ? 'updated' : 'assigned'} during 1st–5th window`,
      createdAt: nowIso,
    });

    appendLog(
      store,
      result.isUpdate ? 'MONTHLY_SHIFT_UPDATED' : 'MONTHLY_SHIFT_ASSIGNED',
      'shifts',
      `${actor} ${result.isUpdate ? 'updated' : 'assigned'} ${employee.fullName}'s regular shift for ${monthKey} to ${shift.name}.`,
      result.record.id,
    );
    relationalStore.writeStore(store, false);
    refreshCoreReports(relationalStore, 'auto_monthly_shift', ['monthly']);

    res.status(result.isUpdate ? 200 : 201).json({
      assignment: result.record,
      isUpdate: result.isUpdate,
      window: windowCheck,
    });
  });

  app.post('/api/shift-governance/temporary', (req, res) => {
    const store = relationalStore.readStore();
    const now = new Date();
    const nowIso = now.toISOString();
    const employeeId = typeof req.body?.employeeId === 'string' && req.body.employeeId.trim()
      ? req.body.employeeId.trim()
      : 'emp_primary';
    const temporaryShiftId =
      typeof req.body?.temporaryShiftId === 'string' ? req.body.temporaryShiftId.trim() : '';
    const startDate = typeof req.body?.startDate === 'string' ? req.body.startDate.trim() : '';
    const endDate = typeof req.body?.endDate === 'string' ? req.body.endDate.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : '';
    const approvedBy =
      typeof req.body?.approvedBy === 'string' && req.body.approvedBy.trim()
        ? req.body.approvedBy.trim().slice(0, 80)
        : getSafeActor(req, 'Admin');

    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      res.status(400).json({ error: 'Valid startDate and endDate (YYYY-MM-DD) are required.' });
      return;
    }
    if (endDate < startDate) {
      res.status(400).json({ error: 'End date cannot be earlier than start date.' });
      return;
    }
    if (reason.length < 3) {
      res.status(400).json({ error: 'Please provide a reason (at least 3 characters).' });
      return;
    }

    const employee = relationalStore.listEmployees().find((e) => e.id === employeeId);
    if (!employee) {
      res.status(404).json({ error: `Employee "${employeeId}" not found.` });
      return;
    }
    const tempShift = store.shifts.find((s) => s.id === temporaryShiftId);
    if (!tempShift) {
      res.status(404).json({ error: `Shift "${temporaryShiftId}" not found.` });
      return;
    }

    // Block overlapping active temporary shift assignments
    const existingChanges = relationalStore.listTemporaryShiftChanges(employeeId);
    const overlap = findOverlappingTemporaryChange({
      employeeId,
      startDate,
      endDate,
      existingChanges,
    });
    if (overlap) {
      res.status(409).json({
        error: `Overlaps existing active temporary shift (${overlap.startDate} to ${overlap.endDate}). Cancel it first or choose non-overlapping dates.`,
        conflict: overlap,
      });
      return;
    }

    // Resolve original regular shift WITHOUT modifying monthly_shift_assignments
    const monthlyAssignments = relationalStore.listMonthlyShiftAssignments(employeeId);
    const baseResolved = resolveEffectiveShift({
      dateStr: startDate,
      employeeId,
      shifts: store.shifts,
      monthlyAssignments,
      temporaryChanges: [],
      dailyAssignments: store.shiftAssignments,
      defaultShiftId: store.settings.defaultShiftId,
    });
    const originalShiftId = baseResolved.regularMonthlyShift?.id ?? baseResolved.effectiveShift.id;

    const record = relationalStore.createTemporaryShiftChange({
      id: `tsc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      employeeId,
      originalShiftId,
      temporaryShiftId,
      startDate,
      endDate,
      reason,
      approvedBy,
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    relationalStore.appendShiftAuditLog({
      id: `saud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      changeType: 'TEMP_CREATED',
      employeeId,
      monthKey: startDate.slice(0, 7),
      startDate,
      endDate,
      originalShiftId,
      newShiftId: temporaryShiftId,
      actor: approvedBy,
      reason,
      createdAt: nowIso,
    });

    appendLog(
      store,
      'TEMP_SHIFT_CREATED',
      'shifts',
      `${approvedBy} assigned temporary ${tempShift.name} to ${employee.fullName} from ${startDate} to ${endDate}. Original shift preserved (${reason}).`,
      record.id,
    );
    relationalStore.writeStore(store, false);
    refreshCoreReports(relationalStore, 'auto_temp_shift', ['temporary_shifts', 'monthly']);

    res.status(201).json({
      temporaryChange: {
        ...record,
        remainingDays: computeRemainingTempDays(record, getDhakaDateStr(now)),
      },
    });
  });

  app.post('/api/shift-governance/temporary/:id/cancel', (req, res) => {
    const store = relationalStore.readStore();
    const id = req.params.id;
    const nowIso = new Date().toISOString();
    const actor = getSafeActor(req, 'Admin');
    const cancelled = relationalStore.cancelTemporaryShiftChange(id, nowIso);
    if (!cancelled) {
      res.status(404).json({ error: 'Temporary shift change not found.' });
      return;
    }

    relationalStore.appendShiftAuditLog({
      id: `saud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      changeType: 'TEMP_CANCELLED',
      employeeId: cancelled.employeeId,
      monthKey: cancelled.startDate.slice(0, 7),
      startDate: cancelled.startDate,
      endDate: cancelled.endDate,
      originalShiftId: cancelled.temporaryShiftId,
      newShiftId: cancelled.originalShiftId,
      actor,
      reason:
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 300)
          : 'Temporary shift cancelled — regular monthly shift restored automatically',
      createdAt: nowIso,
    });

    appendLog(
      store,
      'TEMP_SHIFT_CANCELLED',
      'shifts',
      `${actor} cancelled temporary shift (${cancelled.startDate}–${cancelled.endDate}). Regular monthly shift restored.`,
      cancelled.id,
    );
    relationalStore.writeStore(store, false);
    refreshCoreReports(relationalStore, 'auto_temp_cancel', ['temporary_shifts', 'monthly']);

    res.json({ cancelled });
  });

  // --- Automatic PDF & Excel Report Hub ---
  app.get('/api/reports/generated', (req, res) => {
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 60));
    const reports = relationalStore.listGeneratedReports(limit);
    const latestByType: Record<string, { pdf: unknown | null; xlsx: unknown | null }> = {};
    for (const type of REPORT_TYPES) {
      latestByType[type] = {
        pdf: reports.find((r) => r.reportType === type && r.format === 'pdf') ?? null,
        xlsx: reports.find((r) => r.reportType === type && r.format === 'xlsx') ?? null,
      };
    }
    res.json({
      reportTypes: REPORT_TYPES,
      latestByType,
      reports,
    });
  });

  app.post('/api/reports/generate', (req, res) => {
    const reportTypeRaw = typeof req.body?.reportType === 'string' ? req.body.reportType.trim() : '';
    const periodKey = typeof req.body?.periodKey === 'string' ? req.body.periodKey.trim() : undefined;
    const actor = getSafeActor(req, 'Manual');

    if (reportTypeRaw === 'all') {
      const created = [];
      for (const t of REPORT_TYPES) {
        const pair = generateReportPair({
          reportType: t,
          periodKey,
          generatedBy: actor,
          relationalStore,
        });
        created.push(...pair);
      }
      res.status(201).json({ created });
      return;
    }

    if (!REPORT_TYPES.includes(reportTypeRaw as ReportType)) {
      res.status(400).json({
        error: `Invalid reportType. Allowed: ${REPORT_TYPES.join(', ')} or "all".`,
      });
      return;
    }

    const created = generateReportPair({
      reportType: reportTypeRaw as ReportType,
      periodKey,
      generatedBy: actor,
      relationalStore,
    });
    res.status(201).json({ created });
  });

  app.get('/api/reports/download/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'Report ID is required.' });
      return;
    }
    const rec = relationalStore.getGeneratedReportById(id);
    if (!rec) {
      res.status(404).json({ error: 'Generated report not found.' });
      return;
    }
    const reportsDir = path.resolve(getReportsDir());
    const resolvedPath = path.resolve(rec.filePath);
    if (!resolvedPath.startsWith(reportsDir + path.sep)) {
      res.status(403).json({ error: 'Access denied to file path.' });
      return;
    }
    if (!fs.existsSync(resolvedPath)) {
      res.status(404).json({ error: 'Report file is no longer present on disk. Please regenerate it.' });
      return;
    }
    const contentType =
      rec.format === 'pdf'
        ? 'application/pdf'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    res.setHeader('Content-Type', contentType);
    res.download(resolvedPath, path.basename(rec.fileName));
  });

  // Safe SQLite VACUUM INTO Backups
  app.get('/api/backups/sqlite', (_req, res) => {
    res.json({ backups: relationalStore.listSqliteBackups() });
  });

  app.post('/api/backups/sqlite/create', (req, res) => {
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 32)
        : 'manual';
    const backup = relationalStore.createSafeSqliteBackup(reason);
    const store = relationalStore.readStore();
    appendLog(store, 'SQLITE_BACKUP_CREATED', 'backup', `Created safe SQLite backup ${backup.fileName} (${backup.sizeBytes} bytes)`);
    relationalStore.writeStore(store, false);
    res.status(201).json({ backup, backups: relationalStore.listSqliteBackups() });
  });

  // Backups (Legacy JSON snapshots)
  app.get('/api/backups', (_req, res) => {
    const files = fs
      .readdirSync(relationalStore.backupDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse()
      .map((name) => {
        const stat = fs.statSync(path.join(relationalStore.backupDir, name));
        return { name, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
      });
    res.json({ backups: files });
  });

  app.post('/api/backups/create', (_req, res) => {
    const store = relationalStore.readStore();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `lifesync_manual_${stamp}.json`;
    fs.writeFileSync(path.join(relationalStore.backupDir, name), JSON.stringify(store, null, 2), 'utf-8');
    appendLog(store, 'BACKUP_CREATED', 'backup', `Created manual snapshot ${name}`);
    relationalStore.writeStore(store, false);
    res.json({ name, store: relationalStore.readStore() });
  });

  app.post('/api/backups/restore', (req, res) => {
    const { backupName, snapshot } = req.body as { backupName?: string; snapshot?: LifeSyncStore };
    let restored: LifeSyncStore | null = null;

    if (snapshot && snapshot.shifts && snapshot.settings) {
      restored = snapshot;
    } else if (backupName) {
      const safeName = path.basename(backupName);
      const target = path.join(relationalStore.backupDir, safeName);
      if (fs.existsSync(target)) {
        restored = JSON.parse(fs.readFileSync(target, 'utf-8')) as LifeSyncStore;
      }
    }

    if (!restored) {
      res.status(400).json({ error: 'Invalid backup file or snapshot.' });
      return;
    }

    appendLog(
      restored,
      'BACKUP_RESTORED',
      'backup',
      `Restored relational database from ${backupName || 'uploaded JSON file'}`,
    );
    relationalStore.writeStore(restored, false);
    res.json(relationalStore.readStore());
  });

  app.post('/api/demo/load', (_req, res) => {
    const demo = createDemoSeededStore();
    relationalStore.writeStore(demo, false);
    res.json(relationalStore.readStore());
  });

  app.post('/api/demo/clear', (_req, res) => {
    const current = relationalStore.readStore();
    const base = createBaseStore();
    base.settings.theme = current.settings.theme;
    base.settings.userName = current.settings.userName;
    base.settings.finePolicy = current.settings.finePolicy;
    base.settings.overtimePolicy = current.settings.overtimePolicy;
    base.settings.hasSampleData = false;
    appendLog(
      base,
      'DEMO_DATA_CLEARED',
      'settings',
      'Cleared demonstration sample data while keeping shift & category templates.',
    );
    relationalStore.writeStore(base, false);
    res.json(relationalStore.readStore());
  });

  // Always return clean JSON for unknown /api/* routes and unexpected server errors
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api')) {
      console.error('API error:', err);
      const message = err instanceof Error ? err.message : 'Internal server error';
      res.status(500).json({ error: message });
      return;
    }
    next(err);
  });

  if (process.env.NODE_ENV !== 'production') {
    const enableHmr = process.env.ENABLE_HMR === 'true';
    if (!enableHmr) {
      process.env.DISABLE_HMR = 'true';
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
    decline() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return pathname + "?" + queryToInject + (search ? "&" + search.slice(1) : "") + (hash || "");
}
export class ErrorOverlay {}
`);
      });
    }
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: enableHmr,
        ws: enableHmr ? undefined : false,
        watch: enableHmr ? {} : null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LifeSync server running on http://0.0.0.0:${PORT} (SQLite ACID relational store)`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start LifeSync server:', err);
  process.exit(1);
});
