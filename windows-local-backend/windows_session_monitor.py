"""Windows Workstation Lock/Unlock & Startup Session Monitor for LifeSync.

Sends a lightweight HTTP event to FastAPI (/api/system/pc-event) whenever
Windows boots/logs in, locks, or unlocks so Attendance Guardian can check
whether today's Check-In or Check-Out is still pending.

CRITICAL: This script ONLY triggers reminder checks. It NEVER creates or
modifies attendance check-in/check-out timestamps automatically.
"""

import os
import platform
import time
import urllib.request
import json

API_URL = os.getenv("LIFESYNC_FASTAPI_URL", "http://127.0.0.1:8000")


def post_pc_event(event_type: str, details: str) -> None:
    payload = json.dumps({"eventType": event_type, "details": details}).encode("utf-8")
    req = urllib.request.Request(
        f"{API_URL}/api/system/pc-event",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            print(f"[LifeSync Monitor] {event_type} -> HTTP {resp.status}")
    except Exception as exc:
        print(f"[LifeSync Monitor] Failed to notify backend ({event_type}): {exc}")


def run_windows_session_listener() -> None:
    post_pc_event("startup", "Windows user session monitor started")

    if platform.system() != "Windows":
        print("Non-Windows OS detected. Startup check sent; exiting Win32 WTS listener.")
        return

    import ctypes
    from ctypes import wintypes

    WTS_CURRENT_SERVER_HANDLE = 0
    NOTIFY_FOR_THIS_SESSION = 0
    WM_WTSSESSION_CHANGE = 0x02B1
    WTS_SESSION_LOCK = 0x7
    WTS_SESSION_UNLOCK = 0x8

    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    wtsapi32 = ctypes.windll.wtsapi32

    WNDPROCTYPE = ctypes.WINFUNCTYPE(
        ctypes.c_long, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
    )

    def wnd_proc(hwnd, msg, wparam, lparam):
        if msg == WM_WTSSESSION_CHANGE:
            if wparam == WTS_SESSION_UNLOCK:
                post_pc_event("unlock", "Windows workstation unlocked")
            elif wparam == WTS_SESSION_LOCK:
                post_pc_event("lock", "Windows workstation locked")
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    class WNDCLASS(ctypes.Structure):
        _fields_ = [
            ("style", wintypes.UINT),
            ("lpfnWndProc", WNDPROCTYPE),
            ("cbClsExtra", ctypes.c_int),
            ("cbWndExtra", ctypes.c_int),
            ("hInstance", wintypes.HINSTANCE),
            ("hIcon", wintypes.HICON),
            ("hCursor", wintypes.HANDLE),
            ("hbrBackground", wintypes.HBRUSH),
            ("lpszMenuName", wintypes.LPCWSTR),
            ("lpszClassName", wintypes.LPCWSTR),
        ]

    hinst = kernel32.GetModuleHandleW(None)
    cls_name = "LifeSyncSessionMonitorWindow"
    wc = WNDCLASS()
    wc.lpfnWndProc = WNDPROCTYPE(wnd_proc)
    wc.hInstance = hinst
    wc.lpszClassName = cls_name

    user32.RegisterClassW(ctypes.byref(wc))
    hwnd = user32.CreateWindowExW(0, cls_name, cls_name, 0, 0, 0, 0, 0, 0, 0, hinst, 0)
    wtsapi32.WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION)

    msg = wintypes.MSG()
    while user32.GetMessageW(ctypes.byref(msg), 0, 0, 0) > 0:
        user32.TranslateMessage(ctypes.byref(msg))
        user32.DispatchMessageW(ctypes.byref(msg))
        time.sleep(0.01)


if __name__ == "__main__":
    run_windows_session_listener()
