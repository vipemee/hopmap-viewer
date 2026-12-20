// Fixtures built from the PHASES v1 contract (hopmap docs/PHASES.md, origin/main 6f7652f), until the phone writes real files.
// Features are GeoJSON Features with ISO `properties.timestamp` (section 0); labels are `activity`, `phase_id`, `activity_conf`, `refined`.
export const T0 = Date.parse('2026-12-20T10:00:00.000Z');
export const iso = (sec) => new Date(T0 + sec * 1000).toISOString();

/** A point feature `sec` seconds after T0 at about (lat, lon); `labels` = the label keys written on it (none: carried forward). */
export const feat = (sec, labels = {}, extra = {}) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [2 + sec * 1e-5, 48 + sec * 1e-5] },
  properties: { timestamp: iso(sec), accuracy_m: 12, ...extra, ...labels },
});

/** An event feature (no geometry): skipped by carry-forward. */
export const event = (sec, name = 'note') => ({ type: 'Feature', geometry: null, properties: { timestamp: iso(sec), event: name } });

/** The PHASES.md section 1.1 example: a walk phase (id = its first point's time), an event, then a vehicle phase. */
export const WALK_ID = T0;
export const VEHICLE_ID = T0 + 600000;
export function exampleDelta() {
  return [
    feat(0, { activity: 'walk', phase_id: WALK_ID, activity_conf: 80, refined: false }),
    feat(30),                       // carries walk / WALK_ID / 80
    event(300),                     // event: neither carries nor breaks
    feat(600, { activity: 'vehicle', phase_id: VEHICLE_ID, activity_conf: 90, refined: true }),
    feat(630),                      // carries vehicle
  ];
}

/** An envelope (base or delta) of the new generation. */
export const base = (filtered, extra = {}) => ({
  v: 2, kind: 'hopmap-trace', exportedAt: iso(900), baseId: '1797000000000', filtered,
  phases_version: 1, refine_version: 1, phases_complete_until_ts: T0 + 600000, ...extra,
});
export const delta = (filtered, extra = {}) => ({
  v: 3, kind: 'hopmap-trace-delta', exportedAt: iso(1800), baseId: '1797000000000', filtered,
  phases_version: 1, refine_version: 1, ...extra,
});
/** The same envelope as an old phone wrote it (no phases_version, no labels). */
export const oldBase = (filtered) => ({ v: 2, kind: 'hopmap-trace', exportedAt: iso(900), baseId: '1797000000000', filtered });
