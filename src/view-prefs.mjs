/**
 * V-I2 / V-I3: small view preferences kept on this computer (no location data): per phone, whether the map
 * shows the whole trace or only the last position ("live" view), and the distance under which parking flags
 * are grouped into one. Pure: the storage (localStorage) is handled by the caller, this only parses and updates.
 */

export const VIEW_TRACE = 'trace';
export const VIEW_LIVE = 'live';
export const DEFAULT_PARKING_MERGE_M = 30;
export const PARKING_MERGE_MIN_M = 0, PARKING_MERGE_MAX_M = 1000;

/** Parses the stored JSON text; anything unusable gives the defaults. */
export function parsePrefs(text) {
  let o = null;
  try { o = JSON.parse(text || 'null'); } catch (e) { o = null; }
  const modes = {};
  if (o && o.modes && typeof o.modes === 'object') {
    for (const [dir, m] of Object.entries(o.modes)) if (m === VIEW_LIVE || m === VIEW_TRACE) modes[dir] = m;
  }
  return { modes, parkingMergeM: clampMerge(o && o.parkingMergeM) };
}

/** A distance in metres within 0..1000; anything else (text, NaN, negative) gives the default of 30 m. 0 = never group. */
export function clampMerge(x) {
  const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
  if (!Number.isFinite(n) || n < PARKING_MERGE_MIN_M) return DEFAULT_PARKING_MERGE_M;
  return Math.min(PARKING_MERGE_MAX_M, Math.round(n));
}

/** The view of a phone: 'trace' unless it was set to 'live'. */
export const modeOf = (prefs, dir) => (prefs && prefs.modes && prefs.modes[dir] === VIEW_LIVE ? VIEW_LIVE : VIEW_TRACE);

/** New prefs with the view of `dir` set (the default 'trace' is not stored, so the file stays small). */
export function withMode(prefs, dir, mode) {
  const modes = { ...(prefs && prefs.modes) };
  if (mode === VIEW_LIVE) modes[dir] = VIEW_LIVE; else delete modes[dir];
  return { ...prefs, modes };
}

export const withParkingMerge = (prefs, m) => ({ ...prefs, parkingMergeM: clampMerge(m) });
