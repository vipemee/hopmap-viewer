/**
 * V-M1: the data mode of a phone, from the optional field `dataMode` of status.sealed ("minimum" | "full"; absent or
 * unknown = full). In "minimum" the phone sends its last position and its status only: a missing or old base, missing
 * deltas, day summaries or parking are then normal, neither an error nor stale. A trace left on the server from before may
 * be shown, dated, never as the current position. Pure: no DOM, no network.
 */
import { saneFix, watchFix } from './watch-request.mjs';
import { latestFeatureTime } from './trace-merge.mjs';
import { t } from './i18n/index.mjs';

export const isMinimum = (status) => !!status && status.dataMode === 'minimum';

/** What stands for the opened base of a phone that has none: an empty trace. */
export const NO_BASE = { env: {}, sets: { filtered: [], raw: [], noRaw: true }, deltas: [] };

/** The position of the status to draw: in "minimum" always, otherwise only the one of a watch answer. */
export const shownFix = (status) => (isMinimum(status) ? saneFix(status) : watchFix(status));

/** In "minimum": is this trace (time of its last point) older than the last position, or can that not be told? */
export function isOldTrace(status, lastPointMs) {
  if (!isMinimum(status) || !(lastPointMs > 0)) return false;
  const fix = saneFix(status);
  const last = Math.max(fix ? fix.t : 0, Number.isFinite(status.lastFixAt) ? status.lastFixAt : 0);
  return !(last > 0 && lastPointMs >= last);
}

/** What a phone in "minimum" shares; it may send the last positions of its group too (group.mjs). */
export const minimumText = (withGroup) => t(withGroup ? 'data_mode_minimum_group' : 'data_mode_minimum');

/** The status line of a phone in "minimum". `fmt` writes a time. */
export function minimumLine(status, sets, fmt, withGroup = false) {
  const last = latestFeatureTime(sets.filtered);
  const parts = [minimumText(withGroup)];
  const fix = saneFix(status);
  if (fix && fix.t > last) parts.push(t('data_mode_position', { at: fmt(fix.t) }));
  if (isOldTrace(status, last)) parts.push(t('data_mode_old_trace', { at: fmt(last) }));
  if (!fix && !(last > 0)) parts.push(t('data_mode_no_position'));
  return parts.join(' ');
}

/** What the marker of an old trace says (same shape as evaluateStatus of status-report.mjs). */
export const oldTraceNote = (at) => ({ key: 'data_mode_old_trace', params: { at }, tone: 'info', kind: 'old_trace', notCurrent: true, badge: false });

/**
 * The trace of a phone that is not the selected one. In "minimum": its last position as a trace of one point, or its own
 * trace while that one is the last position; null = nothing to draw. `prev` = what is drawn now, kept when it is the same.
 */
export function overlaySets(status, sets, prev) {
  if (!isMinimum(status)) return sets;
  const last = latestFeatureTime(sets.filtered);
  const fix = saneFix(status);
  if (!fix || fix.t <= last) return last > 0 && !isOldTrace(status, last) ? sets : null;
  if (prev && prev.fixAt === fix.t) return prev;
  const point = { type: 'Feature', geometry: { type: 'Point', coordinates: [fix.lon, fix.lat] }, properties: { timestamp: new Date(fix.t).toISOString(), ...(fix.accM !== null && { accuracy_m: fix.accM }) } };
  return { filtered: [point], raw: [], noRaw: true, fixAt: fix.t };
}
