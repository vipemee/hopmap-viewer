/**
 * V-D1, V-D3, V-D4, V-D6: pure helpers for the day summaries and the parking record
 * (hopmap docs/DAYS.md v1, sections 2 to 6, 9 and 12). No DOM, no network, no crypto: the caller
 * downloads and unseals (same seal as the viewer-delta files, src/decrypt.js), these decide what to
 * read, merge and say. Wording is a PROPOSAL (owner decision pending); the texts are in src/i18n/.
 *
 * Rules kept here on purpose:
 *  - the viewer NEVER derives stays or trips and NEVER recomputes a guess: it reads mode_guess and mode_user;
 *  - a reader ignores a file or a day with v above 1, unknown fields, unknown kinds, unknown modes ("Other");
 *  - no maximum speed anywhere: typical = median, fast = p95, slow = p5, from merged 1 km/h histograms;
 *  - "at least" next to every total of a day (or period) that has a gap; never "0 steps".
 */
import { distM } from './trace-display.mjs';
import { t as tx, num as fmtNum, int as fmtThousands } from './i18n/index.mjs';
import { familyOf, FAMILIES, canonicalMode } from './activity-style.mjs';

export const DAYS_DIR = 'days';
export const DAYS_KIND = 'hopmap-days';
export const PARKING_FILE = 'parking.sealed';
export const PARKING_KINDS = ['parking', 'hopmap-parking'];
/** The one plain line shown on the Days and Stats screens when the phone sends no day summaries (V-D6). */
export const noDaysLine = () => tx('days_none');
export const HIST_TOP_BIN = 150;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const two = (n) => String(n).padStart(2, '0');
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/* ---------- files ---------- */

/** "2026-12.sealed" -> "2026-12", any other name -> null (ignored). */
export function parseMonthName(name) {
  const m = /^(\d{4}-(?:0[1-9]|1[0-2]))\.sealed$/.exec(String(name || ''));
  return m ? m[1] : null;
}

/** The month files (tree nodes of the days/ folder of a store), oldest month first. */
export function dayFilesFor(storeNode) {
  if (!storeNode) return [];
  const dir = (storeNode.children || []).find((c) => c.type === 'dir' && c.name === DAYS_DIR);
  if (!dir) return [];
  return (dir.children || [])
    .filter((c) => c.type === 'file')
    .map((c) => ({ node: c, month: parseMonthName(c.name) }))
    .filter((x) => x.month)
    .sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))
    .map((x) => x.node);
}

/** The parking.sealed tree node of a store, or null. */
export function parkingFileFor(storeNode) {
  if (!storeNode) return null;
  return (storeNode.children || []).find((c) => c.type === 'file' && c.name === PARKING_FILE) || null;
}

/* ---------- envelopes ---------- */

/** A decrypted month envelope is usable? Returns { month, seq, days } or null (unknown kind, v above 1, malformed). */
export function readMonth(env) {
  if (!env || typeof env !== 'object' || env.kind !== DAYS_KIND) return null;
  if (env.v !== 1) return null;
  if (!Array.isArray(env.days)) return null;
  return { month: typeof env.month === 'string' ? env.month : '', seq: isNum(env.seq) ? env.seq : 0, days: env.days };
}

/** Of two reads of the same month file keep the one with the highest seq (an older replay is ignored). */
export function keepNewer(prev, next) {
  if (!prev) return next;
  if (!next) return prev;
  return next.seq >= prev.seq ? next : prev;
}

/**
 * Brings the month reads of one phone up to date (CR-B1). `reads` (path -> read) is what the Days and Stats
 * views use; `cache` (path -> { mtime, passphrase, read }) survives a switch to another phone. A month file still
 * in the cache with the same mtime and passphrase is NOT downloaded again, but its read is put back into `reads`
 * (it was cleared when the phone changed). Purged months leave both. `load(file)` downloads + unseals + reads one
 * month (resolves to a read or null); when it throws, `isFinal(error)` says whether to remember the failure
 * (format error) or retry at the next refresh (network). `onLoad` is called before each download (progress).
 */
export async function syncMonthReads({ files, reads, cache, passphrase, load, isFinal = () => true, onLoad = () => {} }) {
  const live = new Set(files.map((f) => f.path));
  for (const k of [...reads.keys()]) if (!live.has(k)) { reads.delete(k); delete cache[k]; } // a purged month
  for (const f of files) {
    const c = cache[f.path];
    if (c && c.mtime === f.mtime && c.passphrase === passphrase) {
      if (c.read) reads.set(f.path, keepNewer(reads.get(f.path), c.read)); else reads.delete(f.path);
      continue;
    }
    onLoad(f);
    try {
      const read = await load(f);
      cache[f.path] = { mtime: f.mtime, passphrase, read };
      if (read) reads.set(f.path, keepNewer(reads.get(f.path), read)); else reads.delete(f.path);
    } catch (e) {
      if (isFinal(e)) { cache[f.path] = { mtime: f.mtime, passphrase, read: null }; reads.delete(f.path); }
      // not read, or refused as an older copy: the last good content of this month stays, also after a phone switch
      else if (c && c.read && c.passphrase === passphrase) reads.set(f.path, keepNewer(reads.get(f.path), c.read));
    }
  }
}

/** A day summary is usable: v is 1 and the date reads "YYYY-MM-DD". Empty phone-only days are never shown. */
export function validDay(d) {
  return !!d && typeof d === 'object' && d.v === 1 && typeof d.date === 'string' && DAY_RE.test(d.date) && d.empty !== true;
}

/** All usable days of the month reads, by date; the same date twice keeps the highest rev (then the latest builtAt). */
export function mergeDays(months) {
  const out = new Map();
  for (const m of months || []) {
    if (!m) continue;
    for (const d of m.days || []) {
      if (!validDay(d)) continue;
      const prev = out.get(d.date);
      const better = !prev || (d.rev || 0) > (prev.rev || 0) || ((d.rev || 0) === (prev.rev || 0) && (d.builtAt || 0) >= (prev.builtAt || 0));
      if (better) out.set(d.date, d);
    }
  }
  return out;
}

/* ---------- dates and times (the phone's own zone, from the day's tz_offset_min) ---------- */

export function tzOf(day) { return day && isNum(day.tz_offset_min) ? day.tz_offset_min : 0; }

/** "08:42" in the zone of the phone. */
export function clockTz(ms, offMin) {
  if (!isNum(ms)) return '';
  const d = new Date(ms + (offMin || 0) * 60000);
  return two(d.getUTCHours()) + ':' + two(d.getUTCMinutes());
}

/** "2026-12-11" in the zone. */
export function dateTz(ms, offMin) {
  const d = new Date(ms + (offMin || 0) * 60000);
  return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate());
}

const dayNum = (date) => { const m = DAY_RE.exec(date); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN; };
export const daysBetween = (a, b) => dayNum(b) - dayNum(a);

/** Epoch ms of the local midnight of `date` in the zone. */
export function dayStartMs(date, offMin) { return dayNum(date) * 86400000 - (offMin || 0) * 60000; }

/** Start and end (ms) of a day to show on the map: its local midnight to the next one (23 or 25 h days are fine: the next day has its own offset). */
export function dayRange(day, nextOffMin) {
  const s = dayStartMs(day.date, tzOf(day));
  const nextDate = new Date(dayNum(day.date) * 86400000 + 86400000).toISOString().slice(0, 10);
  return { from: s, to: dayStartMs(nextDate, isNum(nextOffMin) ? nextOffMin : tzOf(day)) - 1 };
}


/** "Today", "Yesterday", "Mon 9 Dec". today = "YYYY-MM-DD" in the phone's zone (see todayIn). */
export function dayName(date, today) {
  const diff = today ? daysBetween(date, today) : NaN;
  if (diff === 0) return tx('days_today');
  if (diff === 1) return tx('days_yesterday');
  const m = DAY_RE.exec(date);
  if (!m) return date;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return `${tx('date_wd_' + d.getUTCDay())} ${+m[3]} ${tx('date_mo_' + (+m[2] - 1))}`;
}

/** The date "now" in the zone of the phone (the zone of its latest day summary). */
export function todayIn(nowMs, offMin) { return dateTz(nowMs, offMin); }

/* ---------- wording ---------- */

export function fmtDist(m) {
  if (!isNum(m) || m < 0) return '';
  if (m < 1000) return Math.round(m) + ' m';
  return fmtNum(m / 1000 >= 100 ? Math.round(m / 1000) : Math.round(m / 100) / 10) + ' km';
}

/** "40 min", "2 h 10 min", "45 s". */
export function fmtSecs(s) {
  if (!isNum(s) || s < 0) return '';
  if (s < 90) return Math.round(s) + ' s';
  const m = Math.round(s / 60);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** 8412 -> "8,412", or "8 412" in French (the separator follows the language, not the machine). */
export const fmtInt = fmtThousands;

const MODE_KEYS = ['walk', 'run', 'bike', 'vehicle', 'train', 'bus', 'tram', 'other'];
/** Known mode word (old `car` / `other_vehicle` = `vehicle`); any other string (including "unknown") is "Other", never an error. */
export function modeKey(word) { const m = canonicalMode(word); return typeof m === 'string' && MODE_KEYS.includes(m) ? m : 'other'; }
export function modeLabel(m) { return tx('mode_' + modeKey(m)); }

/** Effective mode of a trip: mode_user when set, else mode_guess (DAYS.md section 2). The stored words are not rewritten. */
export function effectiveMode(trip) {
  return canonicalMode(trip && typeof trip.mode_user === 'string' && trip.mode_user ? trip.mode_user : (trip && trip.mode_guess));
}
/**
 * DAYS.md section 12 item 32: the phone may show several recorded trips as ONE (same activity, no stay between them).
 * `parts` is the number of recorded trips behind a trip, above 1 only. The viewer displays the trip it receives and never merges
 * or splits; this only reads the hint. Anything that is not a whole number above 1 (absent, 1, text, a fraction) is ignored.
 */
export function partsOf(trip) {
  const p = trip && trip.parts;
  return typeof p === 'number' && Number.isInteger(p) && p > 1 && p < 1000 ? p : 1;
}

export const isGuessed = (trip) => !(trip && typeof trip.mode_user === 'string' && trip.mode_user);
/** "Vehicle?" while only guessed, "Vehicle" once the owner chose it. */
export function tripTitle(trip) { return modeLabel(effectiveMode(trip)) + (isGuessed(trip) ? tx('days_guess_mark') : ''); }

const GAP_REASONS = ['location_off', 'permission_missing', 'recording_off', 'process_restarted', 'alarm_late', 'service_overdue', 'timer_late', 'no_fix', 'no_gps_fix', 'unknown'];
/** Plain words for a gap reason code; an unknown code reads as "reason unknown". */
export function gapReasonText(code) {
  return tx('gap_reason_' + (typeof code === 'string' && GAP_REASONS.includes(code) ? code : 'unknown'));
}

/* ---------- Days list (V-D1) ---------- */

/** A trip that holds only a gap (DAYS.md 12.1): never drawn, never a trip, never counted. */
export function isGapOnly(trip) {
  return !!trip && !(trip.moving_s > 0) && !(trip.distance_m > 0) && Array.isArray(trip.gaps) && trip.gaps.length >= 1;
}

const realTrips = (day) => (Array.isArray(day.trips) ? day.trips : []).filter((t) => t && isNum(t.start) && isNum(t.end) && !isGapOnly(t));

/** A day without any trip: one stay all day reads "Place 1, all day" (DAYS.md 12.25); otherwise "No trip". "at least" kept for gap days. */
function stillDayText(day, atLeast) {
  const stays = (Array.isArray(day.stays) ? day.stays : []).filter((x) => x && isNum(x.start) && isNum(x.end));
  if (stays.length === 1 && !atLeast) {
    const x = stays[0];
    if (x.cont === true || x.end - x.start >= 20 * 3600000) return tx('days_place_all_day', { place: isNum(x.place) ? tx('days_place', { n: x.place }) : tx('days_place_unnamed') });
  }
  return tx(atLeast ? 'days_at_least_no_trip' : 'days_no_trip');
}

/**
 * What a day was spent on, per activity FAMILY (V-U0 palette), in the fixed slot order: [{ id, title, slot, s, m, trips }].
 * Read from the day's byMode as received (a merged trip counts once, DAYS.md item 32); a summary without byMode falls back on
 * its trips as received. Families with no time and no distance are left out. Never invented: an empty list is an empty day.
 */
export function dayActivities(day) {
  const acc = new Map();
  const add = (mode, sec, m, trips) => {
    const f = familyOf(mode);
    const cur = acc.get(f.id) || { id: f.id, title: f.title, slot: f.slot, s: 0, m: 0, trips: 0 };
    cur.s += sec; cur.m += m; cur.trips += trips;
    acc.set(f.id, cur);
  };
  const bm = day && day.byMode && typeof day.byMode === 'object' ? Object.entries(day.byMode) : [];
  if (bm.length) {
    for (const [mode, v] of bm) if (v && typeof v === 'object') add(mode, isNum(v.s) ? v.s : 0, isNum(v.m) ? v.m : 0, isNum(v.trips) ? v.trips : 0);
  } else {
    for (const trip of realTrips(day || {})) {
      add(effectiveMode(trip), isNum(trip.moving_s) && trip.moving_s > 0 ? trip.moving_s : (trip.end - trip.start) / 1000, isNum(trip.distance_m) ? trip.distance_m : 0, 1);
    }
  }
  return FAMILIES.map((f) => acc.get(f.id)).filter((x) => x && (x.s > 0 || x.m > 0));
}

/**
 * Rows of the Days list, newest first: { date, name, text, atLeast, steps, day }.
 * text = "at least 4.1 km - 40 min in transit - 1,904 steps" (steps only when the phone has a total above 0).
 */
export function dayRows(daysMap, today) {
  const rows = [];
  for (const [date, day] of daysMap) {
    const t = day.totals || {};
    const atLeast = day.atLeast === true;
    const steps = isNum(day.steps) && day.steps > 0 ? day.steps : null;
    const dist = isNum(t.distance_m) ? t.distance_m : 0, moving = isNum(t.moving_s) ? t.moving_s : 0;
    const parts = [];
    if (dist > 0 || moving > 0) parts.push((atLeast ? tx('days_at_least_sp') : '') + tx('days_in_transit', { dist: fmtDist(dist), time: fmtSecs(moving) }));
    else parts.push(stillDayText(day, atLeast));
    if (steps != null) parts.push(tx('days_steps', { n: fmtInt(steps) }));
    rows.push({ date, name: dayName(date, today), text: parts.join(' - '), atLeast, steps, day });
  }
  rows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return rows;
}

/**
 * Rows of the day timeline in time order: stay ("Place 1"), trip (activity, duration, distance).
 * A silent period (a gap inside a stay or a trip, a gap-only trip) is NOT drawn (owner decision V-OD, 2026-12-13): the
 * data keeps its gap flags, the reason is told in the trace view, in find a moment and in the status sentence;
 * a trip with a gap is partial ("at least"). Each row: { kind, start, end, label, detail, when, key, ... }.
 */
export function dayTimeline(day) {
  const off = tzOf(day);
  const rows = [];
  const span = (a, b) => clockTz(a, off) + ' - ' + clockTz(b, off);
  for (const s of Array.isArray(day.stays) ? day.stays : []) {
    if (!s || !isNum(s.start) || !isNum(s.end)) continue;
    const label = isNum(s.place) ? tx('days_place', { n: s.place }) : tx('days_place_unnamed');
    rows.push({ kind: 'stay', start: s.start, end: s.end, key: 'stay:' + s.start, label, when: span(s.start, s.end), text: `${label}  ${span(s.start, s.end)}` });
  }
  for (const t of Array.isArray(day.trips) ? day.trips : []) {
    if (!t || !isNum(t.start) || !isNum(t.end)) continue;
    if (isGapOnly(t)) continue;   // a silence, not a trip: nothing drawn
    const partial = Array.isArray(t.gaps) && t.gaps.length > 0;
    const title = tripTitle(t);
    const nums = (partial ? tx('days_at_least_sp') : '') + fmtSecs(isNum(t.moving_s) && t.moving_s > 0 ? t.moving_s : (t.end - t.start) / 1000) + ' - ' + fmtDist(isNum(t.distance_m) ? t.distance_m : 0);
    rows.push({ kind: 'trip', start: t.start, end: t.end, key: 'trip:' + t.start, label: title, when: span(t.start, t.end), detail: nums, partial, trip: t, text: `${title}  ${nums}` });
  }
  rows.sort((a, b) => a.start - b.start);
  return rows;
}

/** Trip card lines (V-D1): title, numbers, speeds on a second level, who chose the activity. Never confidence, never a maximum. */
export function tripCard(trip, tzMin) {
  const partial = Array.isArray(trip.gaps) && trip.gaps.length > 0;
  const lines = [];
  const bits = [(partial ? tx('days_at_least_sp') : '') + fmtDist(trip.distance_m || 0), fmtSecs(trip.moving_s > 0 ? trip.moving_s : (trip.end - trip.start) / 1000)];
  if (isNum(trip.mean_kmh) && trip.mean_kmh > 0) bits.push(tx('days_avg', { v: Math.round(trip.mean_kmh) }));
  lines.push(bits.join(' - '));
  const sp = [];
  if (isNum(trip.p50_kmh)) sp.push(tx('stats_typical', { v: Math.round(trip.p50_kmh) }));
  if (isNum(trip.p95_kmh)) sp.push(tx('stats_fast', { v: Math.round(trip.p95_kmh) }));
  if (isNum(trip.p5_kmh)) sp.push(tx('stats_slow', { v: Math.round(trip.p5_kmh) }));
  const user = typeof trip.mode_user === 'string' && trip.mode_user ? trip.mode_user : null;
  return {
    title: `${tripTitle(trip)} ${clockTz(trip.start, tzMin)} - ${clockTz(trip.end, tzMin)}`,
    numbers: lines[0],
    speeds: sp.join(' - '),
    steps: isNum(trip.steps) && trip.steps > 0 ? tx('days_steps', { n: fmtInt(trip.steps) }) : '',
    origin: user
      ? tx('days_origin_chosen', { chosen: modeLabel(user), guess: modeLabel(trip.mode_guess) })
      : tx('days_origin_guessed', { guess: modeLabel(trip.mode_guess) }),
    partial,
    merged: partsOf(trip) > 1 ? tx('days_merged', { n: partsOf(trip) }) : '',
  };
}

/* ---------- histograms and Stats (V-D4, DAYS.md 6) ---------- */

/** Adds the seconds of several sparse histograms [[bin, seconds]] bin by bin; bins above 150 count in 150. Returns a sorted sparse list. */
export function mergeHists(lists) {
  const acc = new Map();
  for (const h of lists || []) {
    if (!Array.isArray(h)) continue;
    for (const e of h) {
      if (!Array.isArray(e) || !isNum(e[0]) || !isNum(e[1]) || e[1] <= 0) continue;
      const bin = Math.min(HIST_TOP_BIN, Math.max(0, Math.floor(e[0])));
      acc.set(bin, (acc.get(bin) || 0) + e[1]);
    }
  }
  return [...acc.entries()].sort((a, b) => a[0] - b[0]);
}

/** Percentile p (0..1) of a sparse histogram, in km/h, exactly the walk of DAYS.md 6.1; null for an empty histogram. */
export function percentile(hist, p) {
  const h = mergeHists([hist]);
  let w = 0;
  for (const e of h) w += e[1];
  if (!(w > 0)) return null;
  const target = p * w;
  let cum = 0;
  for (const [bin, s] of h) {
    if (cum + s >= target) return bin + (s > 0 ? (target - cum) / s : 0);
    cum += s;
  }
  return h[h.length - 1][0] + 1;
}

export const PERIODS = { week: 7, month: 30, all: Infinity };

/**
 * Statistics of a period from the day summaries. today = "YYYY-MM-DD" (phone zone). Week = the last 7 days, month =
 * the last 30, all = every day present; each is cut to the days since the first summary and labelled with that real
 * number ("Last 12 days", "Today"). Returns null when there is no day in the period.
 * { label, days, atLeast, gapDays, guessed, rows: [{ key, label, s, m, trips, meanKmh, typical, fast, slow, share }],
 *   steps: { mean, best, days } | null }
 */
export function statsFor(daysMap, period, today) {
  const length = PERIODS[period] ?? Infinity;
  const all = [...daysMap.values()].filter((d) => !today || daysBetween(d.date, today) >= 0).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!all.length) return null;
  const inPeriod = all.filter((d) => !today || daysBetween(d.date, today) < length);
  if (!inPeriod.length) return null;
  const first = all[0].date;
  const ref = today || all[all.length - 1].date;
  const real = daysBetween(first, ref) + 1;
  const n = Math.max(1, Math.min(length, real));
  const label = n === 1 ? tx('days_today') : tx('stats_last_days', { n });

  const byKey = new Map();
  let gapDays = 0, guessed = 0;
  const stepDays = [];
  for (const d of inPeriod) {
    if (d.atLeast === true) gapDays++;
    if (isNum(d.steps) && d.steps > 0) stepDays.push(d.steps);
    for (const t of realTrips(d)) if (isGuessed(t)) guessed++;
    for (const [mode, v] of Object.entries(d.byMode && typeof d.byMode === 'object' ? d.byMode : {})) {
      if (!v || typeof v !== 'object') continue;
      const key = modeKey(mode);
      const cur = byKey.get(key) || { key, label: modeLabel(key), s: 0, m: 0, trips: 0, hists: [] };
      cur.s += isNum(v.s) ? v.s : 0;
      cur.m += isNum(v.m) ? v.m : 0;
      cur.trips += isNum(v.trips) ? v.trips : 0;
      cur.hists.push(v.hist);
      byKey.set(key, cur);
    }
  }
  const rows = [...byKey.values()].filter((r) => r.s > 0 || r.m > 0 || r.trips > 0).map((r) => {
    const hist = mergeHists(r.hists);
    return {
      key: r.key, label: r.label, s: r.s, m: r.m, trips: r.trips,
      meanKmh: r.s > 0 ? (r.m / r.s) * 3.6 : null,
      typical: percentile(hist, 0.5), fast: percentile(hist, 0.95), slow: percentile(hist, 0.05),
    };
  }).sort((a, b) => b.s - a.s);
  const totalS = rows.reduce((x, r) => x + r.s, 0);
  rows.forEach((r) => { r.share = totalS > 0 ? r.s / totalS : 0; });
  const steps = stepDays.length
    ? { mean: stepDays.reduce((x, y) => x + y, 0) / stepDays.length, best: Math.max(...stepDays), days: stepDays.length }
    : null;
  return { label, days: inPeriod.length, atLeast: gapDays > 0, gapDays, guessed, rows, steps };
}

/** The small notes under the period line (only what applies). */
export function statsNote(st) {
  const out = [];
  if (st.gapDays > 0) out.push(tx(st.gapDays === 1 ? 'stats_note_gap_one' : 'stats_note_gap_many', { n: st.gapDays }));
  if (st.guessed > 0) out.push(tx(st.guessed === 1 ? 'stats_note_guess_one' : 'stats_note_guess_many', { n: st.guessed }));
  return out.join(' ');
}

/** "4 h 10 min - 18 km" with "at least" in front when the period has a gap day. */
export function statsRowText(r, atLeast) {
  return (atLeast ? tx('days_at_least_sp') : '') + fmtSecs(r.s) + ' - ' + fmtDist(r.m);
}

/** Second level of a Stats row: counts and whole km/h; never a maximum. */
export function statsDetail(r) {
  const out = [tx('stats_trips', { n: fmtInt(r.trips) })];
  if (r.meanKmh != null) out.push(tx('stats_mean', { v: Math.round(r.meanKmh) }));
  const sp = [];
  if (r.typical != null) sp.push(tx('stats_typical', { v: Math.round(r.typical) }));
  if (r.fast != null) sp.push(tx('stats_fast', { v: Math.round(r.fast) }));
  if (r.slow != null) sp.push(tx('stats_slow', { v: Math.round(r.slow) }));
  return out.join(' - ') + (sp.length ? '\n' + sp.join(' - ') : '');
}

/** "Steps: mean 7,800 a day - best 14,200", or '' when no day has steps. */
export function stepsText(steps) {
  return steps ? tx('stats_steps', { mean: fmtInt(steps.mean), best: fmtInt(steps.best) }) : '';
}

/* ---------- parking (V-D3, DAYS.md 5 and 9.3) ---------- */

/** The decrypted parking envelope: the record of section 5. Returns { at, lat, lon, accM, manual } or null (unknown kind, v above 1, bad position). */
export function readParking(env) {
  if (!env || typeof env !== 'object' || !PARKING_KINDS.includes(env.kind) || env.v !== 1) return null;
  if (!isNum(env.at) || !isNum(env.lat) || !isNum(env.lon)) return null;
  if (Math.abs(env.lat) > 90 || Math.abs(env.lon) > 180) return null;
  return { at: env.at, lat: env.lat, lon: env.lon, accM: isNum(env.accM) ? env.accM : 0, manual: env.manual === true };
}

/** Distance in metres from the parking to the phone position (null when no position). */
export function parkingDistanceM(parking, pos) {
  if (!parking || !pos || !isNum(pos.lat) || !isNum(pos.lon)) return null;
  return distM({ lat: parking.lat, lon: parking.lon }, { lat: pos.lat, lon: pos.lon });
}

/** Popup: "Parked at 08:42 - 350 m from the phone position" (without the distance when the position is unknown). clock = (ms) => "HH:MM". */
export function parkingPopup(parking, pos, clock) {
  const d = parkingDistanceM(parking, pos);
  return d == null ? tx('parking_popup_nodist', { at: clock(parking.at) }) : tx('parking_popup', { at: clock(parking.at), dist: fmtDist(d) });
}
