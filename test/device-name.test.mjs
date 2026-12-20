// V-I1: a phone is shown by its name, never by its folder id when a name is known. Synthetic data only.
import assert from 'assert';
import { modelName, nameFrom, displayName, remember, idOf, fallbackLabel, isUnnamed, setCustomName } from '../src/device-name.mjs';

const DIR = 'HopMap/solo/abcd1234-synthetic';
assert.strictEqual(idOf(DIR), 'abcd1234-synthetic');
assert.strictEqual(modelName({ manufacturer: 'Fairphone', model: 'FP4' }), 'Fairphone FP4');
assert.strictEqual(modelName({ manufacturer: 'Google', model: 'Google Pixel 7' }), 'Google Pixel 7');   // maker not repeated
assert.strictEqual(modelName({ model: 'Pixel 7' }), 'Pixel 7');
assert.strictEqual(modelName(null), ''); assert.strictEqual(modelName({}), ''); assert.strictEqual(modelName({ model: 42 }), '');

// sources, best first: envelope, status block, status name; none -> ''
assert.strictEqual(nameFrom({ env: { device: { manufacturer: 'A', model: 'B' } }, status: { deviceName: 'X' } }), 'X'); // DN3: the newest deviceName wins over the older device block
assert.strictEqual(nameFrom({ env: { exportedAt: 'x' }, status: { device: { model: 'S' } } }), 'S');
assert.strictEqual(nameFrom({ status: { deviceName: ' Mine ' } }), 'Mine');
assert.strictEqual(nameFrom({}), ''); assert.strictEqual(nameFrom(), '');

// display: the remembered name is used while nothing is opened; the id only as the last resort
assert.strictEqual(displayName(DIR, { env: { device: { model: 'M1' } } }, { [DIR]: 'Old' }), 'M1');
assert.strictEqual(displayName(DIR, {}, { [DIR]: 'Old' }), 'Old');
// no name known anywhere: a short readable label, never the folder path or the whole id
assert.strictEqual(displayName(DIR, {}, {}), 'Phone (id abcd)');
assert.strictEqual(displayName(DIR, { env: {} }), 'Phone (id abcd)');
assert.strictEqual(fallbackLabel('HopMap/solo/9f3a-xyz'), 'Phone (id 9f3a)');
assert.strictEqual(fallbackLabel(''), 'Phone'); assert.strictEqual(fallbackLabel(undefined), 'Phone');
assert.strictEqual(isUnnamed(DIR, {}, {}), true);
assert.strictEqual(isUnnamed(DIR, {}, { [DIR]: 'Old' }), false);
assert.strictEqual(isUnnamed(DIR, { env: { device: { model: 'M' } } }), false);
assert.strictEqual(isUnnamed(DIR, {}, {}, { [DIR]: 'Mine' }), false);

// the owner's own name wins over everything and is kept per folder
assert.strictEqual(displayName(DIR, { env: { device: { model: 'M1' } } }, { [DIR]: 'Old' }, { [DIR]: 'Anna phone' }), 'Anna phone');
assert.strictEqual(displayName(DIR, {}, {}, { 'HopMap/solo/other': 'Other' }), 'Phone (id abcd)');
assert.strictEqual(displayName(DIR, {}, {}, { [DIR]: '   ' }), 'Phone (id abcd)');
const c1 = setCustomName({}, DIR, '  Anna   phone ');
assert.deepStrictEqual(c1, { [DIR]: 'Anna phone' });
assert.deepStrictEqual(setCustomName(c1, DIR, ''), {});                 // empty = back to the automatic name
assert.deepStrictEqual(setCustomName(c1, DIR, '   '), {});
assert.strictEqual(setCustomName({}, DIR, 'x'.repeat(200))[DIR].length, 60);
assert.deepStrictEqual(c1, { [DIR]: 'Anna phone' });                    // the input map is not modified
assert.deepStrictEqual(setCustomName(undefined, DIR, 'A'), { [DIR]: 'A' });

// remember: new name stored, same name returns the same object, nothing known keeps the map
const m0 = {};
const m1 = remember(m0, DIR, { env: { device: { model: 'M1' } } });
assert.deepStrictEqual(m1, { [DIR]: 'M1' }); assert.notStrictEqual(m1, m0);
assert.strictEqual(remember(m1, DIR, { env: { device: { model: 'M1' } } }), m1);
assert.strictEqual(remember(m1, DIR, {}), m1);
assert.deepStrictEqual(remember(undefined, DIR, {}), {});
// DN3: deviceName from the newest file read: status, else the newest delta (seq), else the base; old phones keep working
{
  const env = { deviceName: 'Base Name' };
  const deltas = [{ seq: 1, exportedAt: '2026-12-20T10:00:00Z', deviceName: 'Delta One' }, { seq: 3, exportedAt: '2026-12-20T12:00:00Z', deviceName: 'Delta Three' }, { seq: 2, exportedAt: '2026-12-20T11:00:00Z' }];
  assert.strictEqual(nameFrom({ env, deltas, status: { deviceName: 'Status Name' } }), 'Status Name');
  assert.strictEqual(nameFrom({ env, deltas }), 'Delta Three');
  assert.strictEqual(nameFrom({ env, deltas: [{ seq: 2 }, { seq: 5, deviceName: '  ' }] }), 'Base Name');
  assert.strictEqual(nameFrom({ env }), 'Base Name');
  assert.strictEqual(nameFrom({ env: {}, deltas: [{ exportedAt: '2026-12-20T10:00:00Z', deviceName: 'A' }, { exportedAt: '2026-12-20T11:00:00Z', deviceName: 'B' }] }), 'B'); // no seq: by time
  assert.strictEqual(nameFrom({ env: { device: { manufacturer: 'Old', model: 'Phone' } } }), 'Old Phone');                 // older phone
  assert.strictEqual(nameFrom({ env: {}, deltas: [], status: {} }), ''); assert.strictEqual(nameFrom({ deltas: 'x' }), '');
  assert.strictEqual(displayName(DIR, { env, deltas }, {}, { [DIR]: 'Mine' }), 'Mine');                                     // the owner's own name still wins
  assert.strictEqual(displayName(DIR, { env: { exportedAt: 'x' } }, {}, {}), 'Phone (id abcd)');                            // absent everywhere
}
console.log('device-name test OK');
