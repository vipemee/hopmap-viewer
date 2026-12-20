// Fixtures EXACTLY from the phone's sample (hopmap branch phases-impl, docs/PHASES.md section 12, dev15), run through the reader.
// Run: ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe test/phases-dev15.test.mjs
import assert from 'assert';
import { traceSets } from '../src/decrypt.js';
import { deltaFeatures, combineSets } from '../src/trace-merge.mjs';
import { readMonth, mergeDays, dayRows } from '../src/days.mjs';
import { activitiesOf } from '../src/trace-render.mjs';
import { fileInfo, hasLabels, phaseCards, phaseRecords, noPhasesNote } from '../src/phases.mjs';

const P = (ts, props) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [0.0, 0.0] }, properties: { timestamp: ts, ...props } });
const ID_REST = 1797760800000, ID_WALK = 1797761400000, ID_VEH = 1797762600000;

// BASE of the sample, as written
const BASE = {
  v: 2, kind: 'hopmap-trace', exportedAt: '2026-12-20T11:50:00Z', deviceName: 'Samsung SM-G973F', baseId: '1797764000000',
  phases_version: 1, refine_version: 1, phases_complete_until_ts: 1797762600000, tz_offset_min: 60,
  filtered: [
    P('2026-12-20T10:00:00.000Z', { accuracy_m: 12.0, movement: 'stopped', activity: 'rest', phase_id: ID_REST, refined: true }),
    P('2026-12-20T10:05:00.000Z', { accuracy_m: 11.0, movement: 'stopped' }),
    P('2026-12-20T10:10:00.000Z', { accuracy_m: 9.0, movement: 'walking', activity: 'walk', phase_id: ID_WALK, activity_conf: 80, refined: true }),
    { type: 'Feature', geometry: null, properties: { timestamp: '2026-12-20T10:12:00.000Z', event: 'movement_state' } },
    P('2026-12-20T10:13:00.000Z', { accuracy_m: 9.0, movement: 'walking' }),
    P('2026-12-20T10:30:00.000Z', { accuracy_m: 8.0, movement: 'vehicle', activity: 'vehicle', phase_id: ID_VEH, activity_conf: 90, refined: false }),
  ],
};
// DELTA: same envelope with v 3, kind hopmap-trace-delta, baseId, seq; its first feature states its group (the live phase goes on, same id)
const DELTA = {
  v: 3, kind: 'hopmap-trace-delta', exportedAt: '2026-12-20T12:10:00Z', baseId: '1797764000000', seq: 1,
  phases_version: 1, refine_version: 1, phases_complete_until_ts: 1797765000000, tz_offset_min: 60,
  filtered: [
    P('2026-12-20T10:40:00.000Z', { accuracy_m: 8.0, movement: 'vehicle', activity: 'vehicle', phase_id: ID_VEH, activity_conf: 90, refined: true }),
    P('2026-12-20T10:50:00.000Z', { accuracy_m: 8.0, movement: 'vehicle' }),
    P('2026-12-20T11:10:00.000Z', { accuracy_m: 8.0, movement: 'stopped', activity: 'parking', phase_id: 1797765000000, refined: false }),
  ],
};
// MONTH file: phases_version and refine_version next to month and seq; records with no point_count and no parking_ref
const rec = (id, end, extra) => ({ phase_id: id, start_ts: id, end_ts: end, activity: 'walk', activity_conf: 80, refined: true, refined_by: 'auto', distance_m: 1200, moving_ms: 1000000, ...extra });
const MONTH = {
  v: 1, kind: 'hopmap-days', month: '2026-12', seq: 3, exportedAt: '2026-12-20T12:00:00Z', phases_version: 1, refine_version: 1,
  days: [{
    v: 1, date: '2026-12-20', tz_offset_min: 60, rev: 1, builtAt: 1, final: false, atLeast: false, steps: null,
    totals: { moving_s: 0, still_s: 0, gap_s: 0, distance_m: 0 }, stays: [], trips: [], byMode: {},
    phases: [
      rec(ID_WALK, 1797761580000),
      // the day view merged two trips: the record carries the merged trip's start (the first part's id), the points the parts' ids
      rec(ID_VEH, 1797766200000, { activity: 'vehicle', activity_conf: 90, distance_m: 18400, moving_ms: 2400000, user_activity: 'bike' }),
    ],
  }],
};

// ---- the base: carry-forward per file as the sample says
const sets = traceSets(BASE);
assert.strictEqual(fileInfo(BASE).labelled, true);
assert.strictEqual(fileInfo(BASE).tzOffsetMin, 60);
assert.strictEqual(fileInfo(BASE).completeUntilTs, ID_VEH);
const g = (f) => [f.properties.activity, f.properties.phase_id, f.properties.activity_conf, f.properties.refined];
const f = sets.filtered;
assert.deepStrictEqual(g(f[0]), ['rest', ID_REST, undefined, true]);
assert.deepStrictEqual(g(f[1]), ['rest', ID_REST, undefined, true], 'point 2 carries rest');
assert.deepStrictEqual(g(f[2]), ['walk', ID_WALK, 80, true]);
assert.strictEqual(f[3].properties.activity, undefined, 'the event stays an event');
assert.deepStrictEqual(g(f[4]), ['walk', ID_WALK, 80, true], 'point 5 carries walk across the event');
assert.deepStrictEqual(g(f[5]), ['vehicle', ID_VEH, 90, false], 'the last phase is live');
assert.strictEqual(f[0].properties.movement, 'stopped', 'other properties untouched');
assert.strictEqual(Date.parse(f[0].properties.timestamp), ID_REST, 'phase_id = start epoch ms');

// ---- the delta, merged
const d = deltaFeatures(DELTA, BASE.baseId);
assert.ok(d, 'delta of this base accepted');
assert.deepStrictEqual(g(d[1]), ['vehicle', ID_VEH, 90, true]);
const merged = combineSets(sets, [d]).filtered;
const pts = merged.filter((x) => x.geometry).map((x) => ({ f: x, t: Date.parse(x.properties.timestamp), lat: 0, lon: 0 }));
assert.deepStrictEqual(activitiesOf(pts), ['rest', 'rest', 'walk', 'walk', 'vehicle', 'vehicle', 'vehicle', 'parking']);

// ---- the cards: runs by phase_id, the live phase goes on across base and delta (one run), counted from the points
const plain = phaseCards(pts, new Map());
assert.deepStrictEqual(plain.map((c) => [c.activity, c.count, c.refined]), [['rest', 2, true], ['walk', 2, true], ['vehicle', 3, false], ['parking', 1, false]]);
assert.ok(plain.every((c) => c.distance_m === null && c.moving_ms === null && c.parking_ref === null));

// ---- the month file: records by phase_id, a merged trip's record by time overlap, never a crash
const month = readMonth(MONTH);
assert.ok(month, 'month file read');
const days = mergeDays([month]);
const recs = phaseRecords(days);
assert.strictEqual(recs.size, 2);
const cards = phaseCards(pts, recs);
assert.strictEqual(cards[1].distance_m, 1200); assert.strictEqual(cards[1].moving_ms, 1000000); assert.strictEqual(cards[1].wholeTrip, false);
assert.strictEqual(cards[2].distance_m, 18400); assert.strictEqual(cards[2].activity, 'bike', 'user_activity wins');
// merged trip: the points carry the part's id (a different one), the record carries the merged trip's start
const part = pts.map((p) => (p.t >= Date.parse('2026-12-20T10:40:00.000Z') ? { ...p, f: { ...p.f, properties: { ...p.f.properties, phase_id: 1797763200000 } } } : p));
const mc = phaseCards(part, recs);
const partCard = mc.find((c) => c.phase_id === 1797763200000);
assert.ok(partCard, 'a part with another id is its own card');
assert.strictEqual(partCard.distance_m, 18400, 'matched by time overlap');
assert.strictEqual(partCard.wholeTrip, true, 'and marked as the whole merged trip');
// garbage records never crash
const junk = new Map([[1, null], [2, 'x'], [3, { phase_id: 3, start_ts: 'a', end_ts: {} }]]);
assert.doesNotThrow(() => phaseCards(pts, junk));
assert.strictEqual(phaseRecords(new Map([['d', { phases: [null, 5, { phase_id: 'x' }] }]])).size, 0);

// ---- the Days view reads the same day file without trouble
assert.doesNotThrow(() => dayRows(days, '2026-12-20'));

// ---- empty base after "Delete all my trace": no labels, zero points, still a labelled (new) file; nothing to say
const EMPTY = { v: 2, kind: 'hopmap-trace', exportedAt: '2026-12-20T13:00:00Z', baseId: '1797770000000', phases_version: 1, refine_version: 1, filtered: [] };
const es = traceSets(EMPTY);
assert.strictEqual(es.filtered.length, 0);
assert.strictEqual(hasLabels(es.filtered), false);
assert.strictEqual(noPhasesNote([]), '');
assert.deepStrictEqual(phaseCards([], recs), []);
// phases_upload_enabled off on the phone: no field, no label: the file reads as old
const OLD = { ...BASE, filtered: BASE.filtered.map((x) => ({ ...x, properties: Object.fromEntries(Object.entries(x.properties).filter(([k]) => !['activity', 'phase_id', 'activity_conf', 'refined'].includes(k))) })) };
delete OLD.phases_version; delete OLD.refine_version; delete OLD.phases_complete_until_ts; delete OLD.tz_offset_min;
assert.strictEqual(hasLabels(traceSets(OLD).filtered.map((x) => ({ f: x }))), false);
assert.strictEqual(noPhasesNote(traceSets(OLD).filtered.filter((x) => x.geometry).map((x) => ({ f: x }))), 'This trace has no phases from the app (recorded by an older version)');

console.log('phases dev15 sample test OK');
