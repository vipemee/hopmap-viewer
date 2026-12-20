/**
 * V-I3: parking flags of the trace view. Pure.
 * Sources (hopmap docs/DAYS.md): the parking record (parking.sealed: exact position of the latest parking) and the
 * day summaries, whose `parking.start` gives only the TIME of a parking (no position, by design); the position of
 * such a flag is the trace point nearest in time, so it is as precise as the trace and is dropped when the trace
 * has no point near that time. Flags closer to each other than a distance (setting, 30 m by default) are grouped
 * into ONE flag whose popup lists the times.
 */
import { distM } from './trace-display.mjs';
import { t } from './i18n/index.mjs';

export const SAME_PARKING_MS = 60 * 60000;   // a day entry this close to the record is the same parking
export const MAX_TRACE_GAP_MS = 15 * 60000;  // farthest trace point (in time) accepted as the position of a day entry

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/** Index of the point of `pts` (sorted by t) nearest in time to `ms`, or -1 for an empty list. */
function nearestIdx(pts, ms) {
  let lo = 0, hi = pts.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid].t < ms) lo = mid + 1; else hi = mid; }
  if (lo > 0 && Math.abs(pts[lo - 1].t - ms) <= Math.abs(pts[lo].t - ms)) lo--;
  return lo;
}

/**
 * @param record  parking record {at, lat, lon, manual} or null
 * @param days    iterable of day summaries (their optional `parking.start`, ms)
 * @param pts     displayed trace points sorted by time: {t, lat, lon}
 * @returns [{ at, lat, lon, exact, manual }] sorted by time
 */
export function parkingFlags({ record, days, pts, maxGapMs = MAX_TRACE_GAP_MS } = {}) {
  const out = [];
  if (record && isNum(record.at) && isNum(record.lat) && isNum(record.lon)) out.push({ at: record.at, lat: record.lat, lon: record.lon, exact: true, manual: !!record.manual });
  const seen = new Set();
  for (const d of days || []) {
    const start = d && d.parking && d.parking.start;
    if (!isNum(start) || seen.has(start)) continue;
    seen.add(start);
    if (record && isNum(record.at) && Math.abs(record.at - start) <= SAME_PARKING_MS) continue;   // already drawn exactly
    const i = nearestIdx(pts || [], start);
    if (i < 0 || Math.abs(pts[i].t - start) > maxGapMs) continue;
    out.push({ at: start, lat: pts[i].lat, lon: pts[i].lon, exact: false, manual: false });
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Groups flags closer than `thresholdM` metres (to the centre of the group so far) into one. 0 = never group.
 * @returns [{ lat, lon, items }] items sorted by time; the position is the exact one when the group has any, else the mean.
 */
export function groupFlags(flags, thresholdM) {
  const groups = [];
  for (const f of [...(flags || [])].sort((a, b) => a.at - b.at)) {
    const g = thresholdM > 0 ? groups.find((x) => distM(x, f) < thresholdM) : null;
    if (g) { g.items.push(f); recentre(g); } else groups.push({ lat: f.lat, lon: f.lon, items: [f] });
  }
  return groups;
}

function recentre(g) {
  const exact = g.items.find((i) => i.exact);
  const src = exact ? [exact] : g.items;
  g.lat = src.reduce((s, i) => s + i.lat, 0) / src.length;
  g.lon = src.reduce((s, i) => s + i.lon, 0) / src.length;
}

/** Popup text of a group: a lone flag reads "Parked at HH:MM"; a group "Parked here 3 times: 08:42, 12:10, ...". clock = (ms) => text. */
export function groupPopupText(group, clock) {
  const times = group.items.map((i) => clock(i.at));
  return group.items.length === 1 ? t('parking_popup_nodist', { at: times[0] }) : t('parking_group_popup', { n: group.items.length, times: times.join(', ') });
}
