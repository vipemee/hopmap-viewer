// V-I2 / V-I3 preferences: view per phone, parking grouping distance. Synthetic data only.
import assert from 'assert';
import { parsePrefs, modeOf, withMode, withParkingMerge, clampMerge, DEFAULT_PARKING_MERGE_M } from '../src/view-prefs.mjs';

const A = 'HopMap/solo/aaaa', B = 'HopMap/solo/bbbb';
for (const bad of [undefined, '', 'garbage', 'null', '[]', '{"modes":5}']) {
  const p = parsePrefs(bad); assert.deepStrictEqual(p.modes, {}); assert.strictEqual(p.parkingMergeM, DEFAULT_PARKING_MERGE_M);
}
let p = parsePrefs('');
assert.strictEqual(modeOf(p, A), 'trace');                       // default
p = withMode(p, A, 'live');
assert.strictEqual(modeOf(p, A), 'live'); assert.strictEqual(modeOf(p, B), 'trace');   // remembered per phone
p = parsePrefs(JSON.stringify(p));                                // survives a round trip through storage
assert.strictEqual(modeOf(p, A), 'live'); assert.strictEqual(modeOf(p, B), 'trace');
p = withMode(p, A, 'trace'); assert.deepStrictEqual(p.modes, {});    // the default is not stored
assert.deepStrictEqual(parsePrefs('{"modes":{"x":"weird","y":"live"}}').modes, { y: 'live' });
// parking distance
assert.strictEqual(DEFAULT_PARKING_MERGE_M, 30);
assert.strictEqual(clampMerge(50), 50); assert.strictEqual(clampMerge('45'), 45); assert.strictEqual(clampMerge(0), 0);
assert.strictEqual(clampMerge(-3), 30); assert.strictEqual(clampMerge('abc'), 30); assert.strictEqual(clampMerge(''), 30); assert.strictEqual(clampMerge(null), 30);
assert.strictEqual(clampMerge(99999), 1000); assert.strictEqual(clampMerge(12.6), 13);
assert.strictEqual(withParkingMerge(p, 80).parkingMergeM, 80);
assert.strictEqual(parsePrefs(JSON.stringify(withParkingMerge(p, 80))).parkingMergeM, 80);
console.log('view-prefs test OK');
