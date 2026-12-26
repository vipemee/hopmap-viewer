/**
 * PHASES v1 reader (hopmap docs/PHASES.md): the phone writes activities and phases, the viewer ONLY reads them.
 * Nothing here measures, infers or guesses: no speed, no distance, no thresholds, no neighbour inheritance
 * across files. Pure functions, no DOM.
 *
 *  - resolveLabels: carry-forward of the label group inside ONE file (section 1.1), run before any merge
 *  - activityOf / hasLabels: lookup of the resolved label of a point
 *  - phaseRuns: the maximal runs of equal non-zero phase_id (section 3.1, day summaries off)
 *  - phaseRecords: the phone's phase records of the day files (section 3, day summaries on), by phase_id
 *  - fileInfo: the file-level keys (section 4); an envelope without phases_version is OLD (section 7)
 */

import { t } from './i18n/index.mjs';
import en from './i18n/en.mjs';

export const PHASES_VERSION = 1;
export const ACTIVITIES = ['walk', 'run', 'bike', 'vehicle', 'rest', 'parking', 'unknown'];
export const NO_PHASES_NOTE = en.phases_none_note; // the English text; noPhasesNote() follows the language

const LABEL_KEYS = ['activity', 'phase_id', 'activity_conf', 'refined'];

/** An unknown or missing activity word reads as 'unknown' (section 7, rule 3). */
export function normActivity(v) {
  return typeof v === 'string' && ACTIVITIES.includes(v) ? v : 'unknown';
}

/** The file-level keys of an envelope (base, delta) or a month file; labelled = phases_version >= 1. */
export function fileInfo(env) {
  const v = env && Number(env.phases_version);
  const int = (x) => (Number.isFinite(Number(x)) && x !== null && x !== '' ? Number(x) : null);
  return {
    labelled: Number.isFinite(v) && v >= 1,
    version: Number.isFinite(v) ? v : 0,
    refineVersion: int(env && env.refine_version) ?? 0,
    completeUntilTs: int(env && env.phases_complete_until_ts),
    tzOffsetMin: int(env && env.tz_offset_min),
  };
}

/* ---- label precedence between files (section 5, rule 4) ---- */
const rankOf = new WeakMap();   // resolved feature -> refine_version of its file

/** Group of a feature as written: all four keys read with their defaults. */
function groupOf(props) {
  const g = {
    activity: normActivity(props.activity),
    phase_id: Number.isInteger(props.phase_id) && props.phase_id > 0 ? props.phase_id : 0,
    refined: props.refined === true,
  };
  const c = props.activity_conf;
  if (Number.isInteger(c) && c >= 0 && c <= 100) g.activity_conf = c;
  return g;
}

function withGroup(f, g) {
  const props = { ...(f.properties || {}) };
  delete props.activity_conf;
  Object.assign(props, g);
  return { ...f, properties: props };
}

/**
 * Section 1.1 for ONE file: the features in array order. Events (no geometry) are left as they are and neither carry
 * nor break the chain. A feature with none of the four keys takes the group of the previous non-event feature of this
 * file (the first one: unknown / 0 / not refined); a feature with any of them states its whole group.
 * Returns a new list of new feature objects (the input is never changed). `info` = fileInfo(env): a file that is not
 * labelled (no phases_version) is returned untouched, so nothing in it can read as a label (old files, section 7).
 */
export function resolveLabels(features, info) {
  if (!Array.isArray(features)) return features;
  if (!info || !info.labelled) return features;
  let cur = groupOf({});
  return features.map((f) => {
    if (!f || typeof f !== 'object' || f.geometry == null) return f;
    const props = f.properties || {};
    if (LABEL_KEYS.some((k) => Object.prototype.hasOwnProperty.call(props, k))) cur = groupOf(props);
    const out = withGroup(f, cur);
    rankOf.set(out, info.refineVersion || 0);
    return out;
  });
}

/**
 * Section 5, rule 4: the same timestamp in two files: the label group comes from the file with the higher
 * refine_version, then (same version) from the later file; every other property stays with the first copy.
 * Returns the kept copy `a` or a copy of it with the group of `b`. Only resolved (labelled) copies take part.
 */
export function pickLabels(a, b) {
  const ra = rankOf.get(a), rb = rankOf.get(b);
  if (rb === undefined) return a;
  if (ra !== undefined && rb < ra) return a;
  const pb = b.properties || {};
  const g = groupOf(pb);
  const pa = a.properties || {};
  const same = LABEL_KEYS.every((k) => (k === 'activity_conf' ? pa[k] === g[k] : pa[k] === g[k]));
  if (same && ra !== undefined) return a;
  const out = withGroup(a, g);
  rankOf.set(out, rb);
  return out;
}

/* ---- reading the resolved label ---- */

function propsOf(p) { return (p && p.f && p.f.properties) || (p && p.properties) || {}; }

/** True when the point carries a resolved label (it came from a file with phases_version >= 1). */
export function isLabelled(p) { return typeof propsOf(p).activity === 'string'; }

/** True when at least one point is labelled: the trace has phases from the app. */
export function hasLabels(points) {
  for (const p of points || []) if (isLabelled(p)) return true;
  return false;
}

/** The phone's activity word for a point, 'unknown' when the label is missing; null when the point has no label at all (old data). */
export function activityOf(p) {
  const a = propsOf(p).activity;
  return typeof a === 'string' ? normActivity(a) : null;
}

/** V-C5: the one line to show next to a trace that has points but no labels from the phone (an older recording); '' otherwise. */
export function noPhasesNote(points) {
  return points && points.length && !hasLabels(points) ? t('phases_none_note') : '';
}

/** phase_id of a point (0 = no phase). */
export function phaseIdOf(p) {
  const id = propsOf(p).phase_id;
  return Number.isInteger(id) && id > 0 ? id : 0;
}

/**
 * Section 3.1: the phases the viewer may list when day summaries are off: maximal runs of consecutive points with the
 * same non-zero phase_id (`pts` sorted by time, event features not among them). What the points say, nothing more:
 * activity (+ conf, refined), first and last time, count. No distance, speed or moving time.
 */
export function phaseRuns(pts) {
  const runs = [];
  let cur = null;
  for (const p of pts || []) {
    const id = phaseIdOf(p);
    if (!id) { cur = null; continue; }
    if (cur && cur.phase_id === id) { cur.points.push(p); cur.t1 = p.t; continue; }
    const props = propsOf(p);
    cur = {
      phase_id: id,
      activity: normActivity(props.activity),
      activity_conf: Number.isInteger(props.activity_conf) ? props.activity_conf : null,
      refined: props.refined === true,
      t0: p.t, t1: p.t, points: [p],
    };
    runs.push(cur);
  }
  return runs.map((r) => ({ ...r, count: r.points.length }));
}

/** Words of mode_user that map onto an activity (section 6): car, train, bus, tram, other_vehicle: vehicle; other: unknown. */
export function activityFromUserWord(w) {
  if (typeof w !== 'string') return null;
  if (ACTIVITIES.includes(w)) return w;
  if (['car', 'train', 'bus', 'tram', 'other_vehicle'].includes(w)) return 'vehicle';
  if (w === 'other') return 'unknown';
  return null;
}

/** The activity a viewer shows for a phase record: user_activity if present, else activity (section 3). */
export function recordActivity(rec) {
  if (!rec) return 'unknown';
  const u = typeof rec.user_activity === 'string' ? normActivity(rec.user_activity) : null;
  return u || normActivity(rec.activity);
}

/** Phase records of the merged day summaries (Map date -> day): Map phase_id -> record. Day summaries off: empty map. */
export function phaseRecords(daysMap) {
  const out = new Map();
  if (!daysMap) return out;
  for (const day of daysMap.values()) {
    for (const r of (day && day.phases) || []) {
      if (r && Number.isInteger(r.phase_id) && r.phase_id > 0) out.set(r.phase_id, r);
    }
  }
  return out;
}

/** The record that covers a run when the ids differ (the phone's day view merged two trips: the record carries the merged trip's
 *  start, the points carry the ids of the parts): the record with the longest time overlap, else null. Never throws on bad records. */
function recordByOverlap(records, t0, t1) {
  let best = null, bestMs = 0;
  for (const r of records.values()) {
    if (!r || typeof r !== 'object') continue;
    const a = Number(r.start_ts), b = Number(r.end_ts);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const ms = Math.min(b, t1) - Math.max(a, t0);
    if (ms > bestMs || (ms === 0 && !best && a <= t0 && t1 <= b)) { best = r; bestMs = ms; }
  }
  return best;
}

/**
 * The cards of the Phases view: one per run of the points. The phone's record is matched by phase_id first, then by time overlap
 * (a merged trip); its numbers (distance_m, moving_ms, point_count, parking_ref) are added, `wholeTrip` says they belong to the
 * merged trip and not to this part. The point count is the number of points shown (the phone writes no point_count yet).
 * `records` = phaseRecords(...) or an empty map.
 */
export function phaseCards(pts, records) {
  return phaseRuns(pts).map((r) => {
    let rec = (records && records.get(r.phase_id)) || null, whole = false;
    if (rec && typeof rec !== 'object') rec = null;
    if (!rec && records && records.size) { rec = recordByOverlap(records, r.t0, r.t1); whole = !!rec; }
    const num = (v) => (Number.isFinite(v) ? v : null);
    return {
      phase_id: r.phase_id, activity: rec && !whole ? recordActivity(rec) : (rec && typeof rec.user_activity === 'string' ? recordActivity(rec) : r.activity),
      activity_conf: r.activity_conf, refined: r.refined,
      t0: r.t0, t1: r.t1, count: r.count, points: r.points,
      distance_m: rec ? num(rec.distance_m) : null,
      moving_ms: rec ? num(rec.moving_ms) : null,
      parking_ref: rec && typeof rec.parking_ref === 'string' ? rec.parking_ref : null,
      user: !!(rec && typeof rec.user_activity === 'string'),
      wholeTrip: whole,
    };
  });
}
