export type NotificationChannelType = 'windows_toast' | 'email' | 'whatsapp';

export type NotificationEventCategory =
  | 'attendance_checkin'
  | 'attendance_checkout'
  | 'missing_attendance'
  | 'break_alert'
  | 'shift_lifecycle'
  | 'activity_start_end'
  | 'coding_study'
  | 'gov_prep'
  | 'health_meals'
  | 'sleep_recovery'
  | 'exceptions_overtime'
  | 'task_overdue'
  | 'daily_briefing'
  | 'weekly_review';

export type NotificationDeliveryStatus =
  | 'pending'
  | 'queued_offline'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'failed'
  | 'partial_failed';

export interface SmtpProviderConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

export interface WhatsAppProviderConfig {
  token: string;
  phoneNumberId: string;
}

export interface NotificationPreferences {
  emailAddress: string;
  whatsappNumber: string;
  channelsEnabled: {
    windowsToast: boolean;
    email: boolean;
    whatsapp: boolean;
  };
  eventPreferences: Record<NotificationEventCategory, {
    enabled: boolean;
    channels: NotificationChannelType[];
    priority: 'low' | 'normal' | 'high' | 'critical';
  }>;
  quietHoursStart: string; // HH:mm
  quietHoursEnd: string;   // HH:mm
  respectSleepProtection: boolean;
  reminderLeadMinutes: number; // e.g., 5 min before start
  periodicWorkIntervalMinutes: number; // e.g., 60 min
  maxRetryLimit: number;
  smtpConfig?: SmtpProviderConfig;
  whatsappConfig?: WhatsAppProviderConfig;
  simulationMode?: boolean;
}

export interface NotificationQueueItem {
  id: string;
  eventId: string;
  channel: NotificationChannelType;
  recipient: string;
  title: string;
  message: string;
  htmlContent?: string;
  status: NotificationDeliveryStatus;
  priority: 'low' | 'normal' | 'high' | 'critical';
  retryCount: number;
  maxRetries: number;
  lastError?: string | null;
  providerResponse?: string | null;
  createdAtIso: string;
  scheduledForIso: string;
  sentAtIso?: string | null;
  deliveredAtIso?: string | null;
}

export interface NotificationEventLog {
  id: string;
  eventId: string;
  category: NotificationEventCategory;
  title: string;
  message: string;
  priority: 'low' | 'normal' | 'high' | 'critical';
  timestampIso: string;
  channelsAttempted: NotificationChannelType[];
  overallStatus: NotificationDeliveryStatus;
  deliveries: Array<{
    channel: NotificationChannelType;
    status: NotificationDeliveryStatus;
    error?: string | null;
    providerResponse?: string | null;
    timestampIso: string;
  }>;
}

export interface NotificationDiagnosticsData {
  emailSmtp: {
    configured: boolean;
    host: string;
    port: number;
    senderUser: string;
    hasAppPassword: boolean;
    recipient: string;
    channelEnabled: boolean;
  };
  whatsappApi: {
    configured: boolean;
    phoneNumberId: string;
    hasToken: boolean;
    recipientNumber: string;
    channelEnabled: boolean;
  };
  backgroundWorker: {
    active: boolean;
    type: string;
    intervalSeconds: number;
    tickCount: number;
    lastTickIso: string | null;
    isProcessing: boolean;
    lastProcessedCount: number;
    lastFailedCount: number;
    queueSummary: {
      totalInQueue: number;
      pending: number;
      failed: number;
      deliveredLogs: number;
    };
  };
  simulationMode: boolean;
}
