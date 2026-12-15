// V-I3: parking flags of the trace view, grouping under a distance. Synthetic data only (positions near 0.5, 0.5).
import assert from 'assert';
import { parkingFlags, groupFlags, groupPopupText, SAME_PARKING_MS } from '../src/parking-flags.mjs';
import { distM } from '../src/trace-display.mjs';
import en from '../src/i18n/en.mjs';

const M = 60000, H = 60 * M;
const T0 = Date.UTC(2026, 11, 10, 8, 0);
const deg = (m) => m / 111195;                       // metres to degrees of latitude
const trace = [];                                    // one point a minute for 3 days
for (let i = 0; i < 3 * 24 * 60; i += 1) trace.push({ t: T0 + i * M, lat: 0.5 + deg(i % 7), lon: 0.5 });
const day = (startMs) => ({ date: 'x', parking: { start: startMs, tripStart: startMs - H } });

assert.ok(en.parking_group_popup && en.parking_merge_label);

// ---- flags: the exact record plus the day entries placed on the trace
const rec = { at: T0 + 30 * H, lat: 0.9, lon: 0.9, manual: false };
let f = parkingFlags({ record: rec, days: [day(T0 + 2 * H), day(T0 + 30 * H + 5 * M), day(T0 + 26 * H)], pts: trace });
assert.strictEqual(f.length, 3);                                  // the entry 5 min from the record is the same parking
assert.deepStrictEqual(f.map((x) => x.exact), [false, false, true]);
assert.ok(f[2].lat === 0.9 && f[0].at < f[1].at && f[1].at < f[2].at);
assert.ok(Math.abs(f[0].lat - 0.5) < 0.001 && f[0].lon === 0.5);
// a day entry far from any trace point (no data) is dropped, a duplicate time counts once
f = parkingFlags({ record: null, days: [day(T0 + 400 * H), day(T0 + 2 * H), day(T0 + 2 * H)], pts: trace });
assert.strictEqual(f.length, 1);
// no pts, no days, bad input: nothing, no crash
assert.deepStrictEqual(parkingFlags({}), []);
assert.deepStrictEqual(parkingFlags({ record: { at: 'x' }, days: [{}, null, { parking: {} }], pts: [] }), []);
assert.strictEqual(parkingFlags({ record: rec, days: [], pts: [] }).length, 1);
assert.ok(SAME_PARKING_MS >= 30 * M);

// ---- grouping: closer than the threshold = one flag listing the times
const at = (h, mDist = 0) => ({ at: T0 + h * H, lat: 0.2 + deg(mDist), lon: 0.2, exact: false, manual: false });
let g = groupFlags([at(1, 0), at(5, 20), at(9, 29), at(13, 500)], 30);
assert.strictEqual(g.length, 2); assert.strictEqual(g[0].items.length, 3); assert.strictEqual(g[1].items.length, 1);
assert.deepStrictEqual(g[0].items.map((i) => i.at), [T0 + H, T0 + 5 * H, T0 + 9 * H]);   // sorted by time
g = groupFlags([at(1, 0), at(5, 31)], 30); assert.strictEqual(g.length, 2);                // just over 30 m: apart
g = groupFlags([at(1, 0), at(5, 31)], 50); assert.strictEqual(g.length, 1);                // threshold is a setting
g = groupFlags([at(1, 0), at(5, 0)], 0); assert.strictEqual(g.length, 2);                  // 0 = never group
assert.deepStrictEqual(groupFlags([], 30), []); assert.deepStrictEqual(groupFlags(undefined, 30), []);
// input order does not matter; the group sits on the exact flag when it has one, else on the mean
const ex = { at: T0 + 3 * H, lat: 0.2 + deg(10), lon: 0.2, exact: true, manual: false };
g = groupFlags([at(5, 20), ex, at(1, 0)], 30);
assert.strictEqual(g.length, 1); assert.strictEqual(g[0].lat, ex.lat); assert.strictEqual(g[0].items.length, 3);
g = groupFlags([at(1, 0), at(5, 20)], 30);
assert.ok(distM(g[0], { lat: 0.2 + deg(10), lon: 0.2 }) < 1);

// ---- popup text
const clock = (ms) => new Date(ms).toISOString().slice(11, 16);
assert.strictEqual(groupPopupText({ items: [at(1)] }, clock), 'Parked at 09:00');
assert.strictEqual(groupPopupText({ items: [at(1), at(5), at(9)] }, clock), 'Parked here 3 times: 09:00, 13:00, 17:00');
console.log('parking-flags test OK');
