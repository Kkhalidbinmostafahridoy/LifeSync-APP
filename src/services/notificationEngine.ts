import type {
  NotificationChannelType,
  NotificationDeliveryStatus,
  NotificationEventCategory,
  NotificationEventLog,
  NotificationPreferences,
  NotificationQueueItem,
} from '../types/notifications.ts';
import type { LifeSyncStore } from '../types/lifesync.ts';
import nodemailer from 'nodemailer';

export interface NotificationDispatchResult {
  eventId: string;
  category: NotificationEventCategory;
  title: string;
  message: string;
  priority: 'low' | 'normal' | 'high' | 'critical';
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

/**
 ============================================================================
 REAL SMTP & META WHATSAPP CLOUD API NOTIFICATION ENGINE
 ============================================================================
*/

export async function sendRealEmail(
  to: string,
  subject: string,
  text: string,
  html?: string,
  customConfig?: NotificationPreferences['smtpConfig'],
  allowSimulation: boolean = false
): Promise<{ success: boolean; error?: string; providerResponse?: string; simulated?: boolean }> {
  const host = customConfig?.host || process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = customConfig?.port || Number(process.env.SMTP_PORT || 587);
  const user = customConfig?.user || process.env.SMTP_USER;
  const pass = customConfig?.pass || process.env.SMTP_PASS;
  const from = customConfig?.from || process.env.SMTP_FROM || user || 'lifesync@notification.app';
  const secure = customConfig?.secure ?? (port === 465);

  if (!user || !pass) {
    if (allowSimulation) {
      return {
        success: true,
        simulated: true,
        providerResponse: `[Sandbox] Simulated SMTP 250 OK: Relayed test message to <${to}> via ${host}:${port}`,
      };
    }
    return {
      success: false,
      error: 'SMTP credentials missing: SMTP Username and App Password not configured in Settings or environment variables.',
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      tls: {
        rejectUnauthorized: false,
      },
    });

    const info = await transporter.sendMail({
      from,
      to,
      subject,
      text,
      html: html || `<div style="font-family:sans-serif;padding:16px;"><h2>${subject}</h2><p>${text.replace(/\n/g, '<br/>')}</p><hr/><p style="color:#666;font-size:12px;">LifeSync Autonomous Routine Engine (Asia/Dhaka)</p></div>`,
    });

    return {
      success: true,
      providerResponse: `SMTP 250 OK: Accepted by ${host} (ID: ${info.messageId})`,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Unknown SMTP transmission error',
    };
  }
}

export async function sendRealWhatsApp(
  to: string,
  messageText: string,
  customConfig?: NotificationPreferences['whatsappConfig'],
  allowSimulation: boolean = false
): Promise<{ success: boolean; error?: string; providerResponse?: string; simulated?: boolean }> {
  const token = customConfig?.token || process.env.WHATSAPP_TOKEN;
  const phoneId = customConfig?.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!token || !phoneId) {
    if (allowSimulation) {
      return {
        success: true,
        simulated: true,
        providerResponse: `[Sandbox] Simulated Meta WhatsApp Cloud API 200 OK: Relayed test message to ${to}`,
      };
    }
    return {
      success: false,
      error: 'Meta WhatsApp Cloud API credentials missing: Access Token and Phone Number ID not configured in Settings or environment variables.',
    };
  }

  try {
    const cleanNumber = to.replace(/[^0-9]/g, '');
    const url = `https://graph.facebook.com/v17.0/${phoneId}/messages`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: cleanNumber,
        type: 'text',
        text: { body: messageText },
      }),
    });

    const data = await res.json() as any;
    if (!res.ok) {
      const errMsg = data?.error?.message || `WhatsApp Cloud API error HTTP ${res.status}`;
      return {
        success: false,
        error: errMsg,
      };
    }

    const wamid = data?.messages?.[0]?.id || 'WAMID_SUCCESS';
    return {
      success: true,
      providerResponse: `Meta WhatsApp Cloud API 200 OK (WAMID: ${wamid})`,
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Unknown WhatsApp API network error',
    };
  }
}

export async function queueOrSendNotification(params: {
  store: LifeSyncStore;
  category: NotificationEventCategory;
  title: string;
  message: string;
  htmlContent?: string;
  priority?: 'low' | 'normal' | 'high' | 'critical';
  isOnline: boolean;
  targetChannelsOverride?: NotificationChannelType[];
}): Promise<{ store: LifeSyncStore; result: NotificationDispatchResult }> {
  const { store, category, title, message, htmlContent, targetChannelsOverride } = params;
  const prefs = store.notificationPreferences;
  const eventPref = prefs.eventPreferences[category] ?? {
    enabled: true,
    channels: ['windows_toast', 'email', 'whatsapp'],
    priority: 'normal',
  };

  const priority = params.priority ?? eventPref.priority;
  const eventId = `ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();

  const deliveries: NotificationDispatchResult['deliveries'] = [];
  const channelsAttempted: NotificationChannelType[] = [];

  if (!eventPref.enabled && !targetChannelsOverride) {
    return {
      store,
      result: {
        eventId,
        category,
        title,
        message,
        priority,
        channelsAttempted: [],
        overallStatus: 'sent',
        deliveries: [],
      },
    };
  }

  // Determine target channels
  let targetChannels: NotificationChannelType[];
  if (targetChannelsOverride && targetChannelsOverride.length > 0) {
    targetChannels = targetChannelsOverride;
  } else {
    targetChannels = eventPref.channels.filter((ch) => {
      if (ch === 'windows_toast') return prefs.channelsEnabled.windowsToast;
      if (ch === 'email') return prefs.channelsEnabled.email && prefs.emailAddress;
      if (ch === 'whatsapp') return prefs.channelsEnabled.whatsapp && prefs.whatsappNumber;
      return false;
    });
  }

  let successCount = 0;
  let failCount = 0;

  for (const ch of targetChannels) {
    channelsAttempted.push(ch);

    if (ch === 'windows_toast') {
      successCount++;
      deliveries.push({
        channel: 'windows_toast',
        status: 'delivered',
        error: null,
        providerResponse: 'Local Desktop Notification Dispatched',
        timestampIso: nowIso,
      });
    } else if (ch === 'email') {
      if (params.isOnline) {
        const smtpResult = await sendRealEmail(
          prefs.emailAddress,
          title,
          message,
          htmlContent,
          prefs.smtpConfig,
          Boolean(prefs.simulationMode)
        );
        if (smtpResult.success) {
          successCount++;
          deliveries.push({
            channel: 'email',
            status: 'delivered',
            error: null,
            providerResponse: smtpResult.providerResponse || 'SMTP Delivered',
            timestampIso: nowIso,
          });
        } else {
          failCount++;
          const queueItem: NotificationQueueItem = {
            id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            eventId,
            channel: 'email',
            recipient: prefs.emailAddress,
            title,
            message,
            htmlContent,
            status: 'failed',
            priority,
            retryCount: 1,
            maxRetries: prefs.maxRetryLimit || 5,
            lastError: smtpResult.error,
            providerResponse: null,
            createdAtIso: nowIso,
            scheduledForIso: nowIso,
          };
          store.notificationQueue.push(queueItem);
          deliveries.push({
            channel: 'email',
            status: 'failed',
            error: smtpResult.error,
            providerResponse: null,
            timestampIso: nowIso,
          });
        }
      } else {
        failCount++;
        const queueItem: NotificationQueueItem = {
          id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          eventId,
          channel: 'email',
          recipient: prefs.emailAddress,
          title,
          message,
          htmlContent,
          status: 'queued_offline',
          priority,
          retryCount: 0,
          maxRetries: prefs.maxRetryLimit || 5,
          lastError: 'Device offline — queued for SMTP sync',
          providerResponse: null,
          createdAtIso: nowIso,
          scheduledForIso: nowIso,
        };
        store.notificationQueue.push(queueItem);
        deliveries.push({
          channel: 'email',
          status: 'queued_offline',
          error: queueItem.lastError,
          providerResponse: null,
          timestampIso: nowIso,
        });
      }
    } else if (ch === 'whatsapp') {
      if (params.isOnline) {
        const waResult = await sendRealWhatsApp(
          prefs.whatsappNumber,
          `*${title}*\n\n${message}`,
          prefs.whatsappConfig,
          Boolean(prefs.simulationMode)
        );
        if (waResult.success) {
          successCount++;
          deliveries.push({
            channel: 'whatsapp',
            status: 'delivered',
            error: null,
            providerResponse: waResult.providerResponse || 'WhatsApp Delivered',
            timestampIso: nowIso,
          });
        } else {
          failCount++;
          const queueItem: NotificationQueueItem = {
            id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            eventId,
            channel: 'whatsapp',
            recipient: prefs.whatsappNumber,
            title,
            message,
            status: 'failed',
            priority,
            retryCount: 1,
            maxRetries: prefs.maxRetryLimit || 5,
            lastError: waResult.error,
            providerResponse: null,
            createdAtIso: nowIso,
            scheduledForIso: nowIso,
          };
          store.notificationQueue.push(queueItem);
          deliveries.push({
            channel: 'whatsapp',
            status: 'failed',
            error: waResult.error,
            providerResponse: null,
            timestampIso: nowIso,
          });
        }
      } else {
        failCount++;
        const queueItem: NotificationQueueItem = {
          id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          eventId,
          channel: 'whatsapp',
          recipient: prefs.whatsappNumber,
          title,
          message,
          status: 'queued_offline',
          priority,
          retryCount: 0,
          maxRetries: prefs.maxRetryLimit || 5,
          lastError: 'Device offline — queued for WhatsApp Cloud API sync',
          providerResponse: null,
          createdAtIso: nowIso,
          scheduledForIso: nowIso,
        };
        store.notificationQueue.push(queueItem);
        deliveries.push({
          channel: 'whatsapp',
          status: 'queued_offline',
          error: queueItem.lastError,
          providerResponse: null,
          timestampIso: nowIso,
        });
      }
    }
  }

  let overallStatus: NotificationDeliveryStatus = 'sent';
  if (channelsAttempted.length === 0) {
    overallStatus = 'sent';
  } else if (failCount === 0 && successCount > 0) {
    overallStatus = 'delivered';
  } else if (successCount === 0 && failCount > 0) {
    overallStatus = 'failed';
  } else if (successCount > 0 && failCount > 0) {
    overallStatus = 'partial_failed';
  }

  const logEntry: NotificationEventLog = {
    id: `log_${eventId}`,
    eventId,
    category,
    title,
    message,
    priority,
    timestampIso: nowIso,
    channelsAttempted,
    overallStatus,
    deliveries,
  };

  store.notificationEventLogs.unshift(logEntry);
  if (store.notificationEventLogs.length > 200) {
    store.notificationEventLogs = store.notificationEventLogs.slice(0, 200);
  }

  return {
    store,
    result: {
      eventId,
      category,
      title,
      message,
      priority,
      channelsAttempted,
      overallStatus,
      deliveries,
    },
  };
}

export async function processOfflineNotificationQueue(params: {
  store: LifeSyncStore;
}): Promise<{ store: LifeSyncStore; processedCount: number; failedCount: number }> {
  const { store } = params;
  const prefs = store.notificationPreferences;
  let processedCount = 0;
  let failedCount = 0;

  const remainingQueue: NotificationQueueItem[] = [];

  for (const item of store.notificationQueue) {
    if (item.status === 'delivered' || item.status === 'sent') {
      continue;
    }

    let success = false;
    let errStr: string | undefined;
    let providerResp: string | undefined;

    if (item.channel === 'email') {
      const res = await sendRealEmail(
        item.recipient,
        item.title,
        item.message,
        item.htmlContent,
        prefs.smtpConfig,
        Boolean(prefs.simulationMode)
      );
      success = res.success;
      errStr = res.error;
      providerResp = res.providerResponse;
    } else if (item.channel === 'whatsapp') {
      const res = await sendRealWhatsApp(
        item.recipient,
        `*${item.title}*\n\n${item.message}`,
        prefs.whatsappConfig,
        Boolean(prefs.simulationMode)
      );
      success = res.success;
      errStr = res.error;
      providerResp = res.providerResponse;
    }

    if (success) {
      processedCount++;
      item.status = 'delivered';
      item.providerResponse = providerResp || 'Delivered';
      item.lastError = null;
      item.deliveredAtIso = new Date().toISOString();

      store.notificationEventLogs.forEach((log) => {
        if (log.eventId === item.eventId) {
          const d = log.deliveries.find((dl) => dl.channel === item.channel);
          if (d) {
            d.status = 'delivered';
            d.error = null;
            d.providerResponse = providerResp || 'Delivered';
          }
          if (log.deliveries.every((dl) => dl.status === 'delivered' || dl.status === 'sent')) {
            log.overallStatus = 'delivered';
          }
        }
      });
    } else {
      item.retryCount++;
      item.lastError = errStr || 'Provider transmission failed';
      if (item.retryCount >= item.maxRetries) {
        item.status = 'failed';
        failedCount++;
      } else {
        item.status = 'queued_offline';
      }
      remainingQueue.push(item);
    }
  }

  store.notificationQueue = remainingQueue;
  return { store, processedCount, failedCount };
}
