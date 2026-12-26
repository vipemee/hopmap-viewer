/**
 * V-U3: "Find a moment" in the trace panel (pure: no DOM, no Leaflet). A port of the phone's MomentFinder (hopmap
 * android/.../trace/MomentFinder.kt) and of the lines it prints (strings.xml find_moment_*, same wording, same rules):
 *  - binary search on the time-sorted points, no scan;
 *  - a point at exactly the requested time wins, with equal times the LAST one (the one drawn on top);
 *  - otherwise the closer neighbour wins, on equal distance the EARLIER one;
 *  - the moment is "in a gap" when the two neighbours are farther apart than the stay minimum (STAY_MIN_MS) or when the later
 *    one carries a flagged gap (properties.gap_reason): then BOTH neighbours are shown and the text says nothing was recorded
 *    in between;
 *  - a still period answers the moment: a point kept with its first time and a later `replaced_timestamp` stands for the whole
 *    span, so a moment inside it is not a gap ("The phone stayed here from .. to .., so nothing is missing").
 * Times are epoch milliseconds. The zone is the one of the browser (the viewer shows local times everywhere); every function
 * that needs the zone takes `offsetAt(ms)` (offset in minutes east of UTC at that instant) so that the tests can use any zone.
 */
import { t as tx } from './i18n/index.mjs';
import { activityOf } from './phases.mjs';

/** The phone's default "stay minimum" (setting trace_stay_min_ms, 10 min); used only by the moment finder, a port of the phone. */
export const STAY_MIN_MS = 10 * 60 * 1000;

/**
 * times: sorted epoch ms of the DISPLAYED points (equal times allowed). Returns null for an empty array, else
 * { index, before, after, offsetMs, exact, inGap, inStay }: index = the closest point, before / after = the neighbours around the
 * moment (null at the ends), offsetMs = closest time minus requested time (negative: the point is before what was asked).
 * flaggedGapBefore(i): the point i carries a flagged gap before it. stayUntil(i): end of the still period the point stands for.
 */
export function findMoment(times, requested, gapMs = STAY_MIN_MS, flaggedGapBefore = () => false, stayUntil = (i) => times[i]) {
  const n = times.length;
  if (n === 0) return null;
  let lo = 0, hi = n; // first index whose time is >= requested
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (times[mid] < requested) lo = mid + 1; else hi = mid; }
  const ge = lo;
  if (ge < n && times[ge] === requested) {
    let last = ge;
    while (last + 1 < n && times[last + 1] === requested) last++;
    return { index: last, before: ge > 0 ? ge - 1 : null, after: last + 1 < n ? last + 1 : null, offsetMs: 0, exact: true, inGap: false, inStay: false };
  }
  const before = ge > 0 ? ge - 1 : null;
  const after = ge < n ? ge : null;
  if (before === null) return { index: after, before: null, after, offsetMs: times[after] - requested, exact: false, inGap: false, inStay: false };
  if (after === null) return { index: before, before, after: null, offsetMs: times[before] - requested, exact: false, inGap: false, inStay: false };
  // The earlier point stands for a still period that covers the moment: that point is the answer, nothing is missing.
  if (stayUntil(before) >= requested) return { index: before, before, after, offsetMs: times[before] - requested, exact: false, inGap: false, inStay: true };
  const dB = requested - times[before], dA = times[after] - requested;
  const closest = dB <= dA ? before : after; // equal distance: the earlier one
  const inGap = times[after] - times[before] > gapMs || !!flaggedGapBefore(after);
  return { index: closest, before, after, offsetMs: times[closest] - requested, exact: false, inGap, inStay: false };
}

/* ---------- the points ---------- */

/**
 * The searchable points of a displayed trace. `pts` are the viewer's points ({ t, f, num }), already sorted by time; a point
 * with no readable time is skipped (an event, not a position). Returns parallel arrays plus the index of each point in `pts`.
 */
export function momentIndex(pts) {
  const out = { src: [], times: [], until: [], nums: [], activity: [], gapReason: [] };
  (pts || []).forEach((p, i) => {
    if (!p || !Number.isFinite(p.t) || p.t <= 0) return;
    const props = (p.f && p.f.properties) || {};
    const r = props.replaced_timestamp;
    const ru = typeof r === 'number' ? r : Date.parse(r || '');
    out.src.push(i);
    out.times.push(p.t);
    out.until.push(Number.isFinite(ru) ? Math.max(p.t, ru) : p.t);
    out.nums.push(p.num);
    out.activity.push(activityOf(p) || '');   // PHASES v1: the phone's label, never the raw movement word
    out.gapReason.push(typeof props.gap_reason === 'string' ? props.gap_reason : '');
  });
  return out;
}

/** Runs the search on an index from momentIndex. */
export function findInIndex(idx, requested, gapMs = STAY_MIN_MS) {
  return findMoment(idx.times, requested, gapMs, (i) => idx.gapReason[i] !== '', (i) => idx.until[i]);
}

/* ---------- zone, DST, the datetime-local value ---------- */

const two = (n) => String(n).padStart(2, '0');

/** Offset of the browser's zone in minutes east of UTC at an instant. */
export const localOffsetAt = (ms) => -new Date(ms).getTimezoneOffset();

/** "2026-12-07T10:04" (the value of a datetime-local control) for an instant, in the zone. */
export function toInputValue(ms, offsetAt = localOffsetAt) {
  const d = new Date(ms + offsetAt(ms) * 60000);
  return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + 'T' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes());
}

const INPUT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * The instant of the wall-clock text of a datetime-local control; null when the text is not a date and time. Daylight saving:
 * a time that does not exist (spring forward) moves ahead by the gap, a time that exists twice (fall back) is the FIRST one
 * (the same rule as the phone).
 */
export function fromInputValue(text, offsetAt = localOffsetAt) {
  const m = INPUT_RE.exec(String(text || ''));
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0)];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  if (new Date(wall).getUTCMonth() !== mo - 1) return null; // 31 February
  const before = offsetAt(wall - 86400000), after = offsetAt(wall + 86400000);
  const cands = [...new Set([before, after])].map((off) => wall - off * 60000).filter((ms) => offsetAt(ms) === (wall - ms) / 60000).sort((a, b) => a - b);
  if (cands.length) return cands[0]; // two candidates (fall back): the first
  return wall - before * 60000;      // not a real time (spring forward): moved ahead by the gap
}

/**
 * What the control allows: the first and last instants of the displayed period (a still period reaches to its replaced time).
 * minValue / maxValue are the control's min and max. The control gives whole minutes, so the minute that holds the first point
 * (seconds included) counts as inside.
 */
export function momentBounds(firstMs, lastMs, offsetAt = localOffsetAt) {
  const firstMin = Math.floor(firstMs / 60000) * 60000;
  return {
    firstMs, lastMs,
    minValue: toInputValue(firstMin, offsetAt),
    maxValue: toInputValue(lastMs, offsetAt),
    containsMinute: (ms) => ms >= firstMin && ms <= lastMs,
    firstDate: toInputValue(firstMs, offsetAt).slice(0, 10),
    lastDate: toInputValue(lastMs, offsetAt).slice(0, 10),
    /** "HH:mm": the earliest time proposed on a date (the first point on the first day, else midnight). */
    earliest: (date) => (date === toInputValue(firstMs, offsetAt).slice(0, 10) ? toInputValue(firstMs, offsetAt).slice(11) : '00:00'),
    latest: (date) => (date === toInputValue(lastMs, offsetAt).slice(0, 10) ? toInputValue(lastMs, offsetAt).slice(11) : '23:59'),
  };
}

/* ---------- wording (the phone's strings.xml find_moment_*, same text) ---------- */

/** The phone's DayText.duration: "under 1 min", "12 min", "2 h", "2 h 5". */
export function momentDuration(seconds) {
  const s = Math.floor(seconds);
  if (s < 60) return tx('under_1_min');
  const min = Math.floor(s / 60);
  if (min < 60) return min + ' min';
  const h = Math.floor(min / 60), r = min % 60;
  return r === 0 ? h + ' h' : h + ' h ' + r;
}

const REASONS = ['process_restarted', 'alarm_late', 'service_overdue', 'timer_late', 'location_off', 'permission_missing', 'recording_off', 'no_fix', 'no_gps_fix', 'unknown'];
/** The phone's words for a gap_reason code (an unknown code reads as "reason unknown"). */
export function gapReasonWords(code) {
  return tx('trace_gap_reason_' + (REASONS.includes(code) ? code : 'unknown'));
}

const ACTIVITY = { walk: 'find_moment_act_walk', run: 'find_moment_act_run', bike: 'find_moment_act_bike', vehicle: 'find_moment_act_vehicle', rest: 'find_moment_act_rest', parking: 'find_moment_act_parking' };

/**
 * The refusal text when the typed moment is outside the displayed period; empty when it is inside. On a day that has points the
 * phone says "On that day pick between 08:12 and 17:40"; on any other day the whole period is given.
 */
export function outsideText(requestedMs, bounds, offsetAt = localOffsetAt) {
  if (bounds.containsMinute(requestedMs)) return '';
  const date = toInputValue(requestedMs, offsetAt).slice(0, 10);
  if (date >= bounds.firstDate && date <= bounds.lastDate) return tx('find_moment_outside', { from: bounds.earliest(date), to: bounds.latest(date) });
  return tx('find_moment_outside_period', { from: bounds.minValue.replace('T', ' '), to: bounds.maxValue.replace('T', ' ') });
}

/**
 * The lines to show for a result r of findInIndex (same lines, same order as the phone):
 * exact / "N before" / "N after" (not inside a still period), the activity if known, the still-period line, the gap lines with
 * the reason the phone gave, "No point was recorded on that day". Also `other`: the neighbour on the other side of a gap
 * (index into the index arrays) for the caller to mark on the map.
 */
export function momentLines(r, idx, requestedMs, offsetAt = localOffsetAt) {
  const clock = (ms) => toInputValue(ms, offsetAt).slice(11);
  const dayOf = (ms) => toInputValue(ms, offsetAt).slice(0, 10);
  const date = dayOf(requestedMs);
  const lines = [];
  if (!r.inStay) {
    if (r.exact) lines.push(tx('find_moment_exact'));
    else if (r.offsetMs < 0) lines.push(tx('find_moment_before', { time: momentDuration(-r.offsetMs / 1000) }));
    else lines.push(tx('find_moment_after', { time: momentDuration(r.offsetMs / 1000) }));
  }
  const act = ACTIVITY[idx.activity[r.index]];
  if (act) lines.push(tx('find_moment_activity', { activity: tx(act) }));
  if (r.inStay) lines.push(tx('find_moment_still', { from: clock(idx.times[r.index]), to: clock(idx.until[r.index]) }));
  let other = null;
  if (r.inGap && r.before !== null && r.after !== null) {
    lines.push(tx('find_moment_gap', { from: clock(idx.times[r.before]), n1: idx.nums[r.before], to: clock(idx.times[r.after]), n2: idx.nums[r.after] }));
    const code = idx.gapReason[r.after];
    if (code && REASONS.includes(code)) lines.push(tx('trace_gap_reason', { reason: tx('trace_gap_reason_' + code) }));
    other = r.index === r.before ? r.after : r.before;
  }
  const onDay = (r.before !== null && dayOf(idx.times[r.before]) === date) || (r.after !== null && dayOf(idx.times[r.after]) === date);
  if (!onDay && !r.inStay) lines.push(tx('find_moment_no_day'));
  return { lines, other, otherText: other === null ? '' : tx('find_moment_other_side', { n: idx.nums[other], time: clock(idx.times[other]) }) };
}
