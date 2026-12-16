/**
 * V-U1: month calendar of the Days tab (pure: no DOM, no network). One dot per activity FAMILY per recorded day, the dot size
 * stepping with the time spent (four duration buckets, not a continuous area), each family in its FIXED slot of the cell, the
 * colours of the shared palette (src/activity-style.mjs). The viewer only draws what the day summaries say (src/days.mjs):
 *  - a day WITHOUT summary gets no dot and no marker: "not recorded" is never drawn as data;
 *  - a recorded day with no trip gets a faint hollow ring (the phone has data for it, it just had no trip);
 *  - days before the first summary or after today are outside the recorded period and are shown greyed.
 * Weeks start on Monday (the viewer writes "Mon 9 Dec"). Every dot has a text: the cell label and the tooltip name the
 * activity and its time, a colour is never alone.
 */
import { dayActivities, fmtSecs, dayName } from './days.mjs';
import { FAMILIES } from './activity-style.mjs';
import { t as tx } from './i18n/index.mjs';

/** Duration buckets: [upper bound in seconds (exclusive), dot diameter in px]. Time under a minute shows no dot. */
export const BUCKETS = [[15 * 60, 8], [60 * 60, 12], [3 * 3600, 16], [Infinity, 20]];
export const MIN_DOT_S = 60;

/** 0 = no dot (under a minute), else 1 to 4. */
export function bucketOf(seconds) {
  if (!(typeof seconds === 'number' && Number.isFinite(seconds)) || seconds < MIN_DOT_S) return 0;
  for (let i = 0; i < BUCKETS.length; i++) if (seconds < BUCKETS[i][0]) return i + 1;
  return BUCKETS.length;
}
export const dotSize = (bucket) => (bucket >= 1 && bucket <= BUCKETS.length ? BUCKETS[bucket - 1][1] : 0);

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;
const two = (n) => String(n).padStart(2, '0');
const ymd = (ms) => { const d = new Date(ms); return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()); };
const msOf = (date) => { const m = DATE_RE.exec(date); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN; };
export const addDays = (date, n) => ymd(msOf(date) + n * 86400000);
export const monthOfDate = (date) => date.slice(0, 7);
export function addMonths(ym, n) {
  const m = MONTH_RE.exec(ym);
  const idx = +m[1] * 12 + (+m[2] - 1) + n;
  return Math.floor(idx / 12) + '-' + two((idx % 12) + 1);
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function monthTitle(ym) { const m = MONTH_RE.exec(ym); return m ? MONTH_NAMES[+m[2] - 1] + ' ' + m[1] : ym; }
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** First and last month that can be shown: from the month of the first summary to the month of today (or of the last summary). */
export function monthRange(daysMap, today) {
  const dates = [...daysMap.keys()].filter((d) => DATE_RE.test(d)).sort();
  if (!dates.length) return null;
  const last = today && DATE_RE.test(today) && today > dates[dates.length - 1] ? today : dates[dates.length - 1];
  return { first: monthOfDate(dates[0]), last: monthOfDate(last) };
}

/** The month to open: the one of the newest summary. */
export function defaultMonth(daysMap) {
  const dates = [...daysMap.keys()].filter((d) => DATE_RE.test(d)).sort();
  return dates.length ? monthOfDate(dates[dates.length - 1]) : null;
}

/** "Walk 1 h 20 min" */
const dotText = (a) => a.title + ' ' + fmtSecs(a.s);

/**
 * One cell. state: 'recorded' (summary with at least one dot), 'empty' (summary, no trip: hollow ring), 'none' (inside the recorded
 * period but no summary: nothing drawn), 'outside' (before the first summary or after today: greyed).
 * dots: [{ id, title, slot, s, bucket, size, label }] in slot order, one per family, only families with a visible time.
 */
export function cellFor(date, inMonth, daysMap, today, bounds) {
  const day = daysMap.get(date);
  const first = bounds ? bounds.first : null;
  const last = bounds ? bounds.last : null;
  const name = dayName(date, today);
  const num = +date.slice(8, 10);
  if (day) {
    const dots = dayActivities(day)
      .map((a) => ({ id: a.id, title: a.title, slot: a.slot, s: a.s, bucket: bucketOf(a.s), size: dotSize(bucketOf(a.s)), label: dotText(a) }))
      .filter((d) => d.bucket > 0);
    const label = name + (name === tx('days_today') || name === tx('days_yesterday') ? ' (' + date + ')' : '') + ': ' + (dots.length ? dots.map((d) => d.label).join(', ') : tx('cal_no_trip'));
    return { date, num, inMonth, state: dots.length ? 'recorded' : 'empty', dots, label };
  }
  const outside = !!(first && last) && (date < first || date > last);
  return { date, num, inMonth, state: outside ? 'outside' : 'none', dots: [], label: name + ': ' + tx(outside ? 'cal_outside' : 'cal_not_recorded') };
}

/**
 * The grid of a month ("YYYY-MM"): { ym, title, weekdays, weeks: [[cell x 7]] }, Monday first, the days of the neighbouring
 * months that complete the first and last week are cells with inMonth false (they still show their dots).
 */
export function monthGrid(ym, daysMap, today) {
  if (!MONTH_RE.test(ym)) return null;
  const firstOfMonth = ym + '-01';
  const dow = (new Date(msOf(firstOfMonth)).getUTCDay() + 6) % 7; // Monday = 0
  const dim = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const dates = [...daysMap.keys()].filter((d) => DATE_RE.test(d)).sort();
  const bounds = dates.length ? { first: dates[0], last: today && today > dates[dates.length - 1] ? today : dates[dates.length - 1] } : null;
  const weeks = [];
  let d = addDays(firstOfMonth, -dow);
  const total = Math.ceil((dow + dim) / 7) * 7;
  for (let i = 0; i < total; i += 7) {
    const week = [];
    for (let k = 0; k < 7; k++) { week.push(cellFor(d, monthOfDate(d) === ym, daysMap, today, bounds)); d = addDays(d, 1); }
    weeks.push(week);
  }
  return { ym, title: monthTitle(ym), weekdays: WEEKDAYS, weeks };
}

/**
 * Keyboard: the date to focus after an arrow key. `step` is -1 / +1 (day) or -7 / +7 (week); only days with a summary can be
 * focused, so the move goes on in the same direction until one is found inside the shown grid; null = stay where you are.
 */
export function moveFocus(grid, fromDate, step) {
  const cells = grid.weeks.flat();
  const ok = new Set(cells.filter((c) => c.state === 'recorded' || c.state === 'empty').map((c) => c.date));
  const all = new Set(cells.map((c) => c.date));
  let d = addDays(fromDate, step);
  while (all.has(d)) { if (ok.has(d)) return d; d = addDays(d, step); }
  return null;
}

/** The date to focus when the grid gets the keyboard: the selected day, else the newest recorded day of the month, else null. */
export function entryFocus(grid, selected) {
  const cells = grid.weeks.flat().filter((c) => c.inMonth && (c.state === 'recorded' || c.state === 'empty'));
  if (selected && cells.some((c) => c.date === selected)) return selected;
  return cells.length ? cells[cells.length - 1].date : null;
}

/** The legend: the six families in slot order, and the four sizes with their time. */
export function legend() {
  return {
    families: FAMILIES.map((f) => ({ id: f.id, title: f.title, slot: f.slot })),
    sizes: BUCKETS.map(([, size], i) => ({ size, text: tx('cal_size_' + (i + 1)) })),
  };
}

