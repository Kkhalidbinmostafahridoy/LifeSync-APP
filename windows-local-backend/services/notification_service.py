from datetime import datetime
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
import json
import os
import smtplib
from typing import Any, Optional
import httpx
import pytz

DHAKA_TZ = pytz.timezone("Asia/Dhaka")


def now_dhaka() -> datetime:
    return datetime.now(DHAKA_TZ)


def send_real_email_python(
    to: str,
    subject: str,
    body_text: str,
    smtp_config: Optional[dict[str, Any]] = None,
    allow_simulation: bool = False,
) -> dict[str, Any]:
    host = (smtp_config or {}).get("host") or os.getenv("SMTP_HOST", "smtp.gmail.com")
    port = int((smtp_config or {}).get("port") or os.getenv("SMTP_PORT", 587))
    user = (smtp_config or {}).get("user") or os.getenv("SMTP_USER")
    password = (smtp_config or {}).get("pass") or os.getenv("SMTP_PASS")
    sender = (smtp_config or {}).get("from") or os.getenv("SMTP_FROM") or user or "lifesync@notification.app"

    if not user or not password:
        if allow_simulation:
            return {
                "success": True,
                "providerResponse": f"[Sandbox] Simulated SMTP 250 OK: Relayed to {to} via {host}:{port}",
            }
        return {
            "success": False,
            "error": "SMTP credentials missing: SMTP Username and App Password not configured.",
        }

    try:
        msg = MIMEMultipart("alternative")
        msg["Subject"] = subject
        msg["From"] = sender
        msg["To"] = to
        msg.attach(MIMEText(body_text, "plain"))
        html_content = f"<div style='font-family:sans-serif;padding:16px;'><h2>{subject}</h2><p>{body_text.replace(chr(10), '<br/>')}</p><hr/><p style='color:#666;font-size:12px;'>LifeSync Autonomous Routine Engine (Asia/Dhaka)</p></div>"
        msg.attach(MIMEText(html_content, "html"))

        with smtplib.SMTP(host, port, timeout=10) as server:
            server.ehlo()
            server.starttls()
            server.ehlo()
            server.login(user, password)
            server.sendmail(sender, [to], msg.as_string())

        return {"success": True, "providerResponse": f"SMTP 250 OK: Accepted by {host}"}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


def send_real_whatsapp_python(
    to: str,
    message_text: str,
    whatsapp_config: Optional[dict[str, Any]] = None,
    allow_simulation: bool = False,
) -> dict[str, Any]:
    token = (whatsapp_config or {}).get("token") or os.getenv("WHATSAPP_TOKEN")
    phone_id = (whatsapp_config or {}).get("phoneNumberId") or os.getenv("WHATSAPP_PHONE_NUMBER_ID")

    if not token or not phone_id:
        if allow_simulation:
            return {
                "success": True,
                "providerResponse": f"[Sandbox] Simulated Meta WhatsApp Cloud API 200 OK: Relayed to {to}",
            }
        return {
            "success": False,
            "error": "Meta WhatsApp Cloud API credentials missing: Token and Phone Number ID not configured.",
        }

    try:
        clean_number = "".join(filter(str.isdigit, to))
        url = f"https://graph.facebook.com/v17.0/{phone_id}/messages"
        payload = {
            "messaging_product": "whatsapp",
            "to": clean_number,
            "type": "text",
            "text": {"body": message_text},
        }
        with httpx.Client(timeout=10) as client:
            resp = client.post(
                url,
                headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
                json=payload,
            )
            data = resp.json()
            if resp.status_code >= 400:
                err_msg = data.get("error", {}).get("message") if isinstance(data, dict) else str(data)
                return {"success": False, "error": err_msg or f"WhatsApp API HTTP {resp.status_code}"}
            wamid = data.get("messages", [{}])[0].get("id", "WAMID_SUCCESS") if isinstance(data, dict) else "OK"
            return {"success": True, "providerResponse": f"Meta WhatsApp Cloud API 200 OK (WAMID: {wamid})"}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


def queue_or_send_notification_backend(
    store: dict[str, Any],
    category: str,
    title: str,
    message: str,
    priority: str = "normal",
    is_online: bool = True,
    target_channels_override: Optional[list[str]] = None,
) -> dict[str, Any]:
    prefs = store.get("notificationPreferences", {
        "emailAddress": "khalidbenmostafahridoy@gmail.com",
        "whatsappNumber": "01756959451",
        "channelsEnabled": {"windowsToast": True, "email": True, "whatsapp": True},
        "eventPreferences": {
            category: {"enabled": True, "channels": ["windows_toast", "email"], "priority": priority}
        },
        "maxRetryLimit": 5,
        "simulationMode": False,
    })

    event_pref = prefs.get("eventPreferences", {}).get(category, {"enabled": True, "channels": ["windows_toast", "email"], "priority": priority})
    if not event_pref.get("enabled", True) and not target_channels_override:
        return {"eventId": f"ev_{int(datetime.now().timestamp()*1000)}", "overallStatus": "sent", "deliveries": []}

    now_iso = now_dhaka().isoformat()
    event_id = f"ev_be_{int(datetime.now().timestamp()*1000)}"
    deliveries = []
    channels_attempted = []
    channels_enabled = prefs.get("channelsEnabled", {"windowsToast": True, "email": True, "whatsapp": True})
    allow_simulation = bool(prefs.get("simulationMode", False))

    if target_channels_override:
        channels = target_channels_override
    else:
        channels = [
            ch for ch in event_pref.get("channels", ["windows_toast", "email"])
            if (ch == "windows_toast" and channels_enabled.get("windowsToast", True))
            or (ch == "email" and channels_enabled.get("email", True))
            or (ch == "whatsapp" and channels_enabled.get("whatsapp", True))
        ]

    success_count = 0
    fail_count = 0

    for ch in channels:
        channels_attempted.append(ch)
        if ch == "windows_toast":
            success_count += 1
            deliveries.append({"channel": "windows_toast", "status": "delivered", "error": None, "providerResponse": "Windows Toast Dispatched", "timestampIso": now_iso})
        elif ch == "email":
            email_addr = prefs.get("emailAddress", "khalidbenmostafahridoy@gmail.com")
            if is_online:
                res = send_real_email_python(
                    email_addr,
                    title,
                    message,
                    smtp_config=prefs.get("smtpConfig"),
                    allow_simulation=allow_simulation,
                )
                if res.get("success"):
                    success_count += 1
                    deliveries.append({"channel": "email", "status": "delivered", "error": None, "providerResponse": res.get("providerResponse"), "timestampIso": now_iso})
                else:
                    fail_count += 1
                    err = res.get("error", "SMTP Delivery Failed")
                    store.setdefault("notificationQueue", []).append({
                        "id": f"q_be_{int(datetime.now().timestamp()*1000)}",
                        "eventId": event_id,
                        "channel": "email",
                        "recipient": email_addr,
                        "title": title,
                        "message": message,
                        "status": "failed",
                        "priority": priority,
                        "retryCount": 1,
                        "maxRetries": prefs.get("maxRetryLimit", 5),
                        "lastError": err,
                        "createdAtIso": now_iso,
                        "scheduledForIso": now_iso,
                    })
                    deliveries.append({"channel": "email", "status": "failed", "error": err, "timestampIso": now_iso})
            else:
                fail_count += 1
                err = "Device offline — queued for SMTP sync"
                store.setdefault("notificationQueue", []).append({
                    "id": f"q_be_{int(datetime.now().timestamp()*1000)}",
                    "eventId": event_id,
                    "channel": "email",
                    "recipient": email_addr,
                    "title": title,
                    "message": message,
                    "status": "queued_offline",
                    "priority": priority,
                    "retryCount": 0,
                    "maxRetries": prefs.get("maxRetryLimit", 5),
                    "lastError": err,
                    "createdAtIso": now_iso,
                    "scheduledForIso": now_iso,
                })
                deliveries.append({"channel": "email", "status": "queued_offline", "error": err, "timestampIso": now_iso})
        elif ch == "whatsapp":
            wa_number = prefs.get("whatsappNumber", "01756959451")
            if is_online:
                res = send_real_whatsapp_python(
                    wa_number,
                    f"*{title}*\n\n{message}",
                    whatsapp_config=prefs.get("whatsappConfig"),
                    allow_simulation=allow_simulation,
                )
                if res.get("success"):
                    success_count += 1
                    deliveries.append({"channel": "whatsapp", "status": "delivered", "error": None, "providerResponse": res.get("providerResponse"), "timestampIso": now_iso})
                else:
                    fail_count += 1
                    err = res.get("error", "WhatsApp Delivery Failed")
                    store.setdefault("notificationQueue", []).append({
                        "id": f"q_be_wa_{int(datetime.now().timestamp()*1000)}",
                        "eventId": event_id,
                        "channel": "whatsapp",
                        "recipient": wa_number,
                        "title": title,
                        "message": message,
                        "status": "failed",
                        "priority": priority,
                        "retryCount": 1,
                        "maxRetries": prefs.get("maxRetryLimit", 5),
                        "lastError": err,
                        "createdAtIso": now_iso,
                        "scheduledForIso": now_iso,
                    })
                    deliveries.append({"channel": "whatsapp", "status": "failed", "error": err, "timestampIso": now_iso})
            else:
                fail_count += 1
                err = "Device offline — queued for WhatsApp sync"
                store.setdefault("notificationQueue", []).append({
                    "id": f"q_be_wa_{int(datetime.now().timestamp()*1000)}",
                    "eventId": event_id,
                    "channel": "whatsapp",
                    "recipient": wa_number,
                    "title": title,
                    "message": message,
                    "status": "queued_offline",
                    "priority": priority,
                    "retryCount": 0,
                    "maxRetries": prefs.get("maxRetryLimit", 5),
                    "lastError": err,
                    "createdAtIso": now_iso,
                    "scheduledForIso": now_iso,
                })
                deliveries.append({"channel": "whatsapp", "status": "queued_offline", "error": err, "timestampIso": now_iso})

    if not channels_attempted:
        overall_status = "sent"
    elif fail_count == 0 and success_count > 0:
        overall_status = "delivered"
    elif success_count == 0 and fail_count > 0:
        overall_status = "failed"
    else:
        overall_status = "partial_failed"

    log_entry = {
        "id": f"log_{event_id}",
        "eventId": event_id,
        "category": category,
        "title": title,
        "message": message,
        "priority": priority,
        "timestampIso": now_iso,
        "channelsAttempted": channels_attempted,
        "overallStatus": overall_status,
        "deliveries": deliveries,
    }

    store.setdefault("notificationEventLogs", []).insert(0, log_entry)
    if len(store["notificationEventLogs"]) > 200:
        store["notificationEventLogs"] = store["notificationEventLogs"][:200]

    return {"eventId": event_id, "overallStatus": overall_status, "deliveries": deliveries}


def process_offline_notification_queue_backend(store: dict[str, Any]) -> tuple[int, int]:
    prefs = store.get("notificationPreferences", {})
    allow_simulation = bool(prefs.get("simulationMode", False))
    processed = 0
    failed = 0
    remaining = []

    for item in store.get("notificationQueue", []):
        if item.get("status") in ["delivered", "sent"]:
            continue
        ch = item.get("channel")
        recip = item.get("recipient", "")
        title = item.get("title", "")
        msg = item.get("message", "")

        if ch == "email":
            res = send_real_email_python(
                recip, title, msg,
                smtp_config=prefs.get("smtpConfig"),
                allow_simulation=allow_simulation,
            )
        elif ch == "whatsapp":
            res = send_real_whatsapp_python(
                recip, f"*{title}*\n\n{msg}",
                whatsapp_config=prefs.get("whatsappConfig"),
                allow_simulation=allow_simulation,
            )
        else:
            res = {"success": True, "providerResponse": "Desktop handled"}

        if res.get("success"):
            processed += 1
            item["status"] = "delivered"
            item["providerResponse"] = res.get("providerResponse")
            item["lastError"] = None
            item["deliveredAtIso"] = now_dhaka().isoformat()
        else:
            item["retryCount"] = item.get("retryCount", 0) + 1
            item["lastError"] = res.get("error", "Provider transmission error")
            if item["retryCount"] >= item.get("maxRetries", 5):
                item["status"] = "failed"
                failed += 1
            else:
                item["status"] = "queued_offline"
            remaining.append(item)

    store["notificationQueue"] = remaining
    return processed, failed

