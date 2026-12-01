import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** plural(1, 'line') → '1 line', plural(2, 'line') → '2 lines'. */
export function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export function fmtDateTime(iso: string | null | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-PH', { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** An ISO timestamp as 'just now', '5 min ago', '3 hours ago', 'yesterday' or '4 days ago'; older ones as a date. */
export function timeAgo(iso: string, now = Date.now()) {
  const mins = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${plural(hours, 'hour')} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return fmtDateTime(iso);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** 'YYYY-MM-DD' → 'Oct 05, 2026' without timezone shifts. Non-ISO input (e.g. an unresolved
 * import row's raw cell value) is shown as-is instead of producing "undefined undefined, …". */
export function fmtDate(iso: string | null | undefined) {
  if (!iso) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return iso;
  const [, y, m, d] = match;
  return `${MONTHS[Number.parseInt(m!, 10) - 1]} ${d}, ${y}`;
}

/** 'YYYY-MM' → 'October 2026' (or just 'October'). */
export function monthLabel(ym: string, withYear = true) {
  const [y, m] = ym.split('-');
  const name = MONTHS_LONG[Number.parseInt(m!, 10) - 1];
  return withYear ? `${name} ${y}` : name!;
}

/** The last `count` months as 'YYYY-MM', newest first, ending with the month of `fromIso`. */
export function recentMonths(count = 12, fromIso = todayIso()) {
  let y = Number.parseInt(fromIso.slice(0, 4), 10);
  let m = Number.parseInt(fromIso.slice(5, 7), 10);
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
