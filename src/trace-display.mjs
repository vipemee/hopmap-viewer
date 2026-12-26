/**
 * Pure helpers that decide WHAT the map draws from a trace (no DOM, no Leaflet): time order and
 * numbering (V-F2, V-F6), the one drawing rule for a hole (no line into a point with gap_reason, V-C7), non-GPS / coarse
 * points and the current position (V-F3, F8-4), line simplification (V-F4).
 * A point is { lat, lon, t (epoch ms, 0 when unparseable), f (GeoJSON feature), num? }.
 * Feature properties used: timestamp, accuracy_m, provider (gps|network|fused), gap_reason, gap_movement.
 * PHASES v1: nothing here decides what a stay, a gap or a movement is. The phone says it (gap_reason, phases); a hole is
 * drawn only where the phone flagged it.
 */

import { t as tx } from './i18n/index.mjs';

export const COARSE_ACCURACY_M = 100;       // accuracy above this: coarse, never a position (display filter, not an analysis)
export const SIMPLIFY_TOLERANCE_M = 10;

const R = 6371000;
const rad = Math.PI / 180;

export function distM(a, b) {
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Stable sort by time (equal times keep their input order). Unparseable times (t = 0) come first, as before. */
export function sortByTime(pts) {
  return pts.map((p, i) => [p, i]).sort((x, y) => (x[0].t - y[0].t) || (x[1] - y[1])).map((x) => x[0]);
}

/** V-I5 / EX1: the row number the phone stored in the point (`row`, a positive whole number), or null (older data). */
export function pointRow(p) {
  const r = p && p.f && p.f.properties && p.f.properties.row;
  return Number.isInteger(r) && r > 0 ? r : null;
}

/**
 * V-F6: 1-based number of each point in the time-sorted trace, same as the phone. Mutates p.num.
 * V-I5 / EX1: a point that carries its stored `row` is shown with THAT number (the one the phone and the export show);
 * the others keep their rank by time. The order of the list is never changed.
 */
export function numberPoints(sortedPts) {
  sortedPts.forEach((p, i) => { p.num = pointRow(p) ?? (i + 1); });
  return sortedPts;
}

/** V-I5 / PS1: where a point's position came from (`src`: own_fresh | own_continuous | borrowed). Words for a popup; '' when the point has none (old data). */
const SRC_KEYS = { own_fresh: 'src_own_fresh', own_continuous: 'src_own_continuous', borrowed: 'src_borrowed' };
export function pointSourceText(p) {
  const s = p && p.f && p.f.properties && p.f.properties.src;
  if (typeof s !== 'string' || !s.trim()) return '';
  return Object.hasOwn(SRC_KEYS, s) ? tx(SRC_KEYS[s]) : s.trim().slice(0, 40);   // a value of a newer phone is shown as it is
}

/** Point class: coarse = accuracy above COARSE_ACCURACY_M; nonGps = provider network or fused (absent provider = old data, treated as GPS). */
export function pointClass(p) {
  const props = (p && p.f && p.f.properties) || {};
  const acc = props.accuracy_m;
  const prov = typeof props.provider === 'string' ? props.provider.toLowerCase() : '';
  return {
    coarse: typeof acc === 'number' && acc > COARSE_ACCURACY_M,
    nonGps: prov === 'network' || prov === 'fused',
  };
}

/** True when the point is part of the default display (a GPS point with usable accuracy). */
export function isDefinitive(p) {
  const c = pointClass(p);
  return !c.coarse && !c.nonGps;
}

/** Points to draw: all of them with showAll, else only definitive ones. The numbers (p.num) are untouched. */
export function drawnPoints(pts, showAll) {
  return showAll ? pts : pts.filter(isDefinitive);
}

/**
 * The only drawing rule for a hole (PHASES.md section 2, V-C7): no line into a point that carries `gap_reason`, the phone's flag.
 * Returns [{ i, dtMs, code }] meaning "between pts[i-1] and pts[i]"; code is the phone's gap_reason word. Nothing is measured:
 * no time limit, no speed, no distance (a trace of an older phone has no flag, so it has no gap here).
 */
export function findGaps(pts) {
  const gaps = [];
  for (let i = 1; i < pts.length; i++) {
    const r = pts[i] && pts[i].f && pts[i].f.properties && pts[i].f.properties.gap_reason;
    if (typeof r === 'string' && r !== '') gaps.push({ i, dtMs: pts[i].t - pts[i - 1].t, code: r });
  }
  return gaps;
}

/** V-F10: movement the phone stored on the point after a gap (only known words are ever shown). */
export function gapMovement(b) {
  const m = b && b.f && b.f.properties && b.f.properties.gap_movement;
  const s = typeof m === 'string' ? m.toLowerCase() : '';
  return s === 'vehicle' || s === 'walking' ? s : '';
}

/**
 * Hover text of a gap g (an item of findGaps) between a = pts[g.i-1] and b = pts[g.i]: how long nothing was recorded, the phone's
 * gap_movement word and the phone's reason (`reasonText(code)` gives the words), no distance and no speed.
 * "No data for 13 min, vehicle (location was switched off) between #811 and #812".
 */
export function gapLabel(g, a, b, reasonText) {
  const mv = gapMovement(b);
  const why = reasonText ? reasonText(g.code) : '';
  const dur = g.dtMs > 0 ? tx('gap_for', { time: fmtDuration(g.dtMs) }) : '';
  return tx('gap_label', { duration: dur, movement: mv ? ', ' + tx('gap_move_' + mv) : '', why: why ? ' (' + why + ')' : '', a: a.num, b: b.num });
}

/** Splits pts into runs of consecutive points that are joined by a line (gaps are the cuts). */
export function splitAtGaps(pts, gaps) {
  const cuts = new Set(gaps.map((g) => g.i));
  const runs = [];
  let cur = [];
  pts.forEach((p, i) => {
    if (cuts.has(i) && cur.length) { runs.push(cur); cur = []; }
    cur.push(p);
  });
  if (cur.length) runs.push(cur);
  return runs;
}

/** "1 h 12 min" / "14 min" / "45 s" */
export function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 48) return r ? `${h} h ${r} min` : `${h} h`;
  return tx('dur_days', { n: Math.round(h / 24) });
}

/**
 * V-F3 / F8-4: the position to show as "current": the latest point of the display (same filter as
 * drawnPoints) with a usable accuracy. A newer but worse fix is never promoted: it is reported in
 * `newerIgnored`. When nothing qualifies, falls back to the very last point (never an empty display).
 */
export function currentPosition(sortedPts, showAll) {
  for (let i = sortedPts.length - 1; i >= 0; i--) {
    const p = sortedPts[i];
    const c = pointClass(p);
    if (c.coarse) continue;
    if (!showAll && c.nonGps) continue;
    return { point: p, index: i, newerIgnored: i < sortedPts.length - 1 ? sortedPts[sortedPts.length - 1] : null };
  }
  const last = sortedPts[sortedPts.length - 1] || null;
  return { point: last, index: sortedPts.length - 1, newerIgnored: null };
}

/**
 * V-F4: Douglas-Peucker on one run of points, tolerance in metres (local equirectangular projection).
 * Returns the sorted indices to keep; the first and last point are always kept. Iterative (no deep recursion).
 */
export function simplifyIndices(pts, tolM = SIMPLIFY_TOLERANCE_M) {
  const n = pts.length;
  if (n <= 2) return pts.map((_, i) => i);
  const lat0 = pts[0].lat;
  const kx = Math.cos(lat0 * rad) * R * rad, ky = R * rad;
  const xs = new Float64Array(n), ys = new Float64Array(n);
  for (let i = 0; i < n; i++) { xs[i] = pts[i].lon * kx; ys[i] = pts[i].lat * ky; }
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [0, n - 1];
  while (stack.length) {
    const b = stack.pop(), a = stack.pop();
    if (b <= a + 1) continue;
    const dx = xs[b] - xs[a], dy = ys[b] - ys[a];
    const len2 = dx * dx + dy * dy;
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      let d;
      if (len2 === 0) d = Math.hypot(xs[i] - xs[a], ys[i] - ys[a]);
      else {
        let t = ((xs[i] - xs[a]) * dx + (ys[i] - ys[a]) * dy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        d = Math.hypot(xs[i] - (xs[a] + t * dx), ys[i] - (ys[a] + t * dy));
      }
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tolM) { keep[idx] = 1; stack.push(a, idx, idx, b); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}
