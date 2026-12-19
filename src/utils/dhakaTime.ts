// Asia/Dhaka is permanently UTC+6 (no Daylight Saving Time)
export const DHAKA_TIMEZONE = 'Asia/Dhaka';
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

export function getDhakaParts(date: Date = new Date()) {
  const shifted = new Date(date.getTime() + DHAKA_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    weekday: shifted.getUTCDay(), // 0 = Sun ... 6 = Sat
  };
}

export function getDhakaDateStr(date: Date = new Date()): string {
  const p = getDhakaParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function getDhakaTimeHHMM(date: Date = new Date()): string {
  const p = getDhakaParts(date);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function formatDhakaPartsHHMM(date: Date = new Date()): string {
  return getDhakaTimeHHMM(date);
}

export function formatDhakaClock(date: Date = new Date()): string {
  const p = getDhakaParts(date);
  const period = p.hour >= 12 ? 'PM' : 'AM';
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${String(h12).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')} ${period}`;
}

export function formatDhakaLongDate(dateStr?: string): string {
  const iso = dateStr ? `${dateStr}T12:00:00+06:00` : new Date().toISOString();
  return new Intl.DateTimeFormat('en-US', {
    timeZone: DHAKA_TIMEZONE,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(iso));
}

export function formatDhakaShortDate(dateStr: string): string {
  const iso = `${dateStr}T12:00:00+06:00`;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: DHAKA_TIMEZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(iso));
}

export function dhakaDateAndTimeToIso(dateStr: string, hhmm: string, addDays = 0): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const utcMs = Date.UTC(y, m - 1, d + addDays, hh, mm, 0, 0) - DHAKA_OFFSET_MS;
  return new Date(utcMs).toISOString();
}

export function isoToDhakaDateStr(iso: string): string {
  return getDhakaDateStr(new Date(iso));
}

export function isoToDhakaTimeHHMM(iso: string): string {
  return getDhakaTimeHHMM(new Date(iso));
}

export function formatIsoToDhaka12h(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = getDhakaParts(d);
  const period = p.hour >= 12 ? 'PM' : 'AM';
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${String(h12).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} ${period}`;
}

export function formatHHMM12h(hhmm: string): string {
  const [hh, mm] = hhmm.split(':').map(Number);
  const period = hh >= 12 ? 'PM' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${String(h12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${period}`;
}

export function minutesBetweenIso(startIso: string, endIso: string): number {
  const diffMs = new Date(endIso).getTime() - new Date(startIso).getTime();
  return Math.max(0, Math.round(diffMs / 60000));
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function minutesToHHMM(totalMinutes: number): string {
  const norm = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatDuration(minutes: number): string {
  const sign = minutes < 0 ? '-' : '';
  const abs = Math.abs(Math.round(minutes));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h === 0) return `${sign}${m}m`;
  if (m === 0) return `${sign}${h}h`;
  return `${sign}${h}h ${m}m`;
}

export function getWeekdayOfDateStr(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function getMonthDateList(year: number, month1Based: number): string[] {
  const daysInMonth = new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
  const list: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    list.push(`${year}-${String(month1Based).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return list;
}

export function getDhakaGreeting(date: Date = new Date()): string {
  const { hour } = getDhakaParts(date);
  if (hour >= 5 && hour < 12) return 'Good Morning';
  if (hour >= 12 && hour < 17) return 'Good Afternoon';
  if (hour >= 17 && hour < 21) return 'Good Evening';
  return 'Good Night';
}
