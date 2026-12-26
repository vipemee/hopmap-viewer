/**
 * V-F9: why a position is not updated (hopmap docs/STATUS-REPORT.md, SPEC v1, section 5 "Rules for the reader").
 * Pure: takes the status the phone announced (already opened and `pickStatus`-filtered by watch-request.mjs)
 * and the age of the last news, and says which sentence key (status_* in src/i18n/en.mjs) applies, with its
 * parameters, a tone for the colour, and whether the displayed position may be taken as the current one.
 *
 * Three distinct cases, never mixed up:
 *   - reported problem: the phone said so (location off, no permission, recording off, battery saver, no
 *     network, last gasp: low battery / shutdown);
 *   - overdue: the phone promised news by `nextNewsBy` and none came (the reader only knows it is silent);
 *   - announced quiet period: "Probably here, still since 02:10", inside the promise.
 * Without a status (old phone) or with a status this reader cannot use: "Last seen", never "phone dead".
 */
import { fmtClock, fmtSpan } from './clock-text.mjs';
import { t } from './i18n/index.mjs';

export const SKEW_MS = 60000;                  // tolerated difference between the phone's clock and this one
export const DEFAULT_MOVING_DECLARED_MS = 300000; // the phone's usual slot while moving (docs section 3)
export const slackFor = (declaredMs) => Math.max(120000, 0.75 * declaredMs);

/** Reason codes that are NOT problems: normal operation and the announced quiet period. */
const CALM = new Set(['none', 'still', 'night_quiet']);
const PROBLEM_KEY = {
  location_off: 'status_location_off',
  permission_missing: 'status_permission_missing',
  recording_disabled: 'status_recording_disabled',
  battery_saver: 'status_battery_saver',
  no_gps_fix: 'status_no_gps_fix',
  no_network: 'status_no_network',
  upload_failing: 'status_upload_failing',
};
/** `detail` of upload_failing (a newer phone may send other values: they get the plain sentence). */
const UPLOAD_DETAIL_KEY = { corrupt: 'status_upload_failing_corrupt', refused: 'status_upload_failing_refused' };
/** A reported problem after which the last position cannot be taken as the current one. */
const NOT_CURRENT_REASONS = new Set(['location_off', 'permission_missing', 'recording_disabled', 'last_gasp', 'upload_failing', 'no_gps_fix']);
const GASPS = new Set(['battery_low', 'shutdown', 'location_off', 'permission_revoked']);
const STATE_KEY = { still: 'status_state_still', walking: 'status_state_walking', vehicle: 'status_state_vehicle' };
/** MV4: state unknown = no usable position; any word this reader does not know is read the same way (STATUS-REPORT.md: never as movement). */
const isUnknownState = (state) => typeof state === 'string' && !Object.hasOwn(STATE_KEY, state);

/** ST1-3: the provider of the last fix (`lastFixSrc`), as the word the sentence shows; absent or unknown value = no source. */
const SOURCE_KEY = { gps: 'status_src_gps', network: 'src_network', fused: 'src_fused' };
export const sourceLabel = (src) => (typeof src === 'string' && Object.hasOwn(SOURCE_KEY, src) ? t(SOURCE_KEY[src]) : null);

const num = (x) => (Number.isFinite(x) ? x : null);

/** ST2 / V-I4: how a check source reads. A coarse check is NEVER called GPS; "none" and unknown words give no source. */
const CHECK_SRC_KEY = { gps: 'status_src_gps', coarse: 'status_src_approx' };

/**
 * V-I4: the phone's last position CHECK (STATUS-REPORT.md section 2 / 11: `lastCheckTs` epoch ms + `lastCheckSrc` gps|coarse|none;
 * the snake_case spelling is read too). Optional: an older phone has neither and gets null. { ms, src: 'gps'|'coarse'|'none'|null }.
 */
export function lastCheckOf(status) {
  if (!status) return null;
  const raw = status.lastCheckTs ?? status.last_check_ts;
  const ms = typeof raw === 'string' ? Date.parse(raw) : raw;
  if (!Number.isFinite(ms)) return null;
  const s = status.lastCheckSrc ?? status.last_check_src;
  const src = typeof s === 'string' && ['gps', 'coarse', 'none'].includes(s.toLowerCase()) ? s.toLowerCase() : null;
  return { ms, src };
}

/**
 * The bracket of the "Here, still since ..." sentence, honest about what each time is (V-I4):
 *  - phone with ST2: "last seen 09:12, last check 09:40, approximate" (last seen = last accepted fix, when known);
 *  - older phone: "status sent 09:40" (that time is when the status was written, not a check), plus the last fix source if it sent one.
 */
function detailText(status, chk, lastSeenMs, at) {
  const parts = [];
  if (chk) {
    if (num(lastSeenMs)) parts.push(t('status_detail_seen', { at: at(lastSeenMs) }));
    const key = chk.src && CHECK_SRC_KEY[chk.src];
    parts.push(t(key ? 'status_detail_check_src' : 'status_detail_check', { at: at(chk.ms), source: key ? t(key) : '' }));
  } else {
    parts.push(t('status_detail_sent', { at: at(status.at) }));
    const source = sourceLabel(status.lastFixSrc);
    if (source) parts.push(t('status_detail_fix_src', { source }));
  }
  return parts.join(', ');
}

/**
 * @param status     the picked status object, or null (old phone, none yet)
 * @param opts       { nowMs, lastNewsMs, lastSeenMs } lastSeenMs = time of the last accepted fix of the trace (optional, V-I4); lastNewsMs = when the phone last uploaded trace data (0 / NaN if unknown)
 * @returns null (nothing to say) or { key, params, tone: 'info'|'ok'|'warn'|'overdue', kind, notCurrent, badge }
 *          badge = the marker carries the small warning badge (ST1: a reported problem, or the status is late)
 */
export function evaluateStatus(status, { nowMs, lastNewsMs, lastSeenMs } = {}) {
  const news = num(lastNewsMs) || 0;
  const at = (ms) => fmtClock(ms, nowMs);

  const usable = status && status.v === 1 && num(status.at) !== null;
  if (!usable) {
    if (!news) return null;
    return { key: 'status_unknown_old_phone', params: { at: at(news) }, tone: 'info', kind: 'old_phone', notCurrent: false, badge: false };
  }

  const statusNewer = status.at >= news;
  const state = typeof status.state === 'string' ? status.state : null;

  // 1. A reported reason, announced after the last news.
  //    CR-X4: a last_gasp that never ended (phone bug CR-B4) is stale once a fix newer than the reason start
  //    exists: the phone obviously kept running, so the normal sentence follows.
  const staleGasp = status.reason === 'last_gasp' && num(status.lastFixAt) !== null
    && status.lastFixAt > (num(status.reasonSince) ?? status.at);
  if (statusNewer && !staleGasp && typeof status.reason === 'string' && !CALM.has(status.reason)) {
    const since = at(num(status.reasonSince) ?? status.at);
    if (status.reason === 'last_gasp' && GASPS.has(status.gasp)) {
      // The own paired phone's level is kept (solo viewer, owner decision 2026-12-13); group sharing is not shown by this viewer.
      const pct = status.battery ? num(status.battery.pct) : null;
      const key = status.gasp === 'battery_low' ? (pct !== null ? 'status_last_gasp_battery_low' : 'status_last_gasp_battery_low_nopct') : 'status_last_gasp_' + status.gasp;
      return { key, params: { at: at(status.at), pct: pct !== null ? Math.round(pct) : '' }, tone: 'warn', kind: 'reported', notCurrent: true, badge: true };
    }
    if (PROBLEM_KEY[status.reason]) {
      let key = PROBLEM_KEY[status.reason];
      if (status.reason === 'upload_failing' && typeof status.detail === 'string' && Object.hasOwn(UPLOAD_DETAIL_KEY, status.detail)) key = UPLOAD_DETAIL_KEY[status.detail];
      return { key, params: { since, at: at(status.at) }, tone: 'warn', kind: 'reported', notCurrent: NOT_CURRENT_REASONS.has(status.reason), badge: true };
    }
    // an unknown reason code (newer phone): fall through to what we can still say honestly
  }

  // 2. What the phone promised. A status older than the last news is stale: the phone moved on and uploaded since,
  //    so the promise restarts from that news (a still status is replaced by the usual moving slot).
  const lastNews = Math.max(news, status.at);
  let declared = num(status.declaredMs);
  let nextBy = num(status.nextNewsBy);
  if (!statusNewer) {
    if (state === 'still' || declared === null) declared = DEFAULT_MOVING_DECLARED_MS;
    nextBy = news + declared + slackFor(declared);
  } else if (nextBy === null && declared !== null) {
    nextBy = status.at + declared + slackFor(declared);
  }
  if (nextBy === null) {
    // a status without any promise says nothing about silence: the plain "last seen"
    return { key: 'status_unknown_old_phone', params: { at: at(lastNews) }, tone: 'info', kind: 'old_phone', notCurrent: false, badge: false };
  }

  if (nowMs > nextBy + SKEW_MS) {
    const every = fmtSpan(declared ?? DEFAULT_MOVING_DECLARED_MS, { approx: true });
    if (statusNewer && state === 'still') {
      // ST1-3: late = "Probably here ..." (replaces status_overdue_still), with the badge
      return { key: 'status_probably_still', params: { since: at(num(status.stillSince) ?? num(status.reasonSince) ?? status.at), at: at(lastCheckOf(status)?.ms ?? lastNews) }, tone: 'overdue', kind: 'overdue', notCurrent: true, badge: true };
    }
    const lastState = statusNewer && state !== null ? (Object.hasOwn(STATE_KEY, state) ? STATE_KEY[state] : 'status_state_unknown') : 'status_state_moving';
    return { key: 'status_overdue', params: { at: at(lastNews), every, laststate: lastState }, tone: 'overdue', kind: 'overdue', notCurrent: true, badge: true };
  }

  // 3. Announced quiet period.
  if (statusNewer && state === 'still') {
    const night = status.reason === 'night_quiet' || status.mode === 'night';
    const since = at(num(status.stillSince) ?? num(status.reasonSince) ?? status.at);
    const chk = lastCheckOf(status);
    return {
      key: night ? 'status_night_quiet' : 'status_here_still',
      params: { since, detail: detailText(status, chk, lastSeenMs, at) },
      tone: 'ok', kind: 'quiet', notCurrent: false, badge: false, check: chk,
    };
  }

  // 3b. The phone cannot tell its movement (state unknown, no reason given): never drawn as moving or still.
  if (statusNewer && isUnknownState(state)) {
    return { key: 'status_state_unknown_now', params: { at: at(status.at) }, tone: 'info', kind: 'unknown', notCurrent: true, badge: false };
  }

  // 4. Moving, inside its promise.
  return { key: 'status_moving', params: { ago: fmtSpan(nowMs - lastNews) }, tone: 'ok', kind: 'moving', notCurrent: false, badge: false };
}
