/**
 * U9-5 / V-U4: when may the map camera move? Pure, no DOM.
 * The trace view fits the map to the trace ONCE: when the trace opens, when the date range changes, or when the
 * user asks (fit / follow button). A refresh, a new point or any redraw never refits or recentres the map,
 * whether or not the user panned. The live view keeps its own rule: it always follows the latest position.
 */

/** reasons that move the camera: 'open' | 'range' | 'fit' | 'follow'; anything else ('refresh', 'redraw') does not. */
export function cameraAction({ live, reason }) {
  if (live) return 'follow';
  if (reason === 'follow') return 'follow';
  if (reason === 'open' || reason === 'range' || reason === 'fit') return 'fit';
  return 'none';
}

/**
 * Tracks what is on screen so a plain redraw is told apart from "a different trace was opened".
 * take(key): the reason for this draw = the explicit one asked for (request), else 'open' when `key` (mode and
 * device) differs from the last one drawn, else 'refresh'.
 */
export function createCameraState() {
  let pending = null, fittedKey = null;
  return {
    request(reason) { pending = reason; },
    reset() { pending = null; fittedKey = null; },
    take(key) {
      const reason = pending || (key !== fittedKey ? 'open' : 'refresh');
      pending = null;
      return reason;
    },
    moved(key) { fittedKey = key; },
  };
}
