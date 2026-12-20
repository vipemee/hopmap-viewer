// V-I1: a phone is shown by its name, never by its folder id when a name is known. Synthetic data only.
import assert from 'assert';
import { modelName, nameFrom, displayName, remember, idOf } from '../src/device-name.mjs';

const DIR = 'HopMap/solo/abcd1234-synthetic';
assert.strictEqual(idOf(DIR), 'abcd1234-synthetic');
assert.strictEqual(modelName({ manufacturer: 'Fairphone', model: 'FP4' }), 'Fairphone FP4');
assert.strictEqual(modelName({ manufacturer: 'Google', model: 'Google Pixel 7' }), 'Google Pixel 7');   // maker not repeated
assert.strictEqual(modelName({ model: 'Pixel 7' }), 'Pixel 7');
assert.strictEqual(modelName(null), ''); assert.strictEqual(modelName({}), ''); assert.strictEqual(modelName({ model: 42 }), '');

// sources, best first: envelope, status block, status name; none -> ''
assert.strictEqual(nameFrom({ env: { device: { manufacturer: 'A', model: 'B' } }, status: { deviceName: 'X' } }), 'A B');
assert.strictEqual(nameFrom({ env: { exportedAt: 'x' }, status: { device: { model: 'S' } } }), 'S');
assert.strictEqual(nameFrom({ status: { deviceName: ' Mine ' } }), 'Mine');
assert.strictEqual(nameFrom({}), ''); assert.strictEqual(nameFrom(), '');

// display: the remembered name is used while nothing is opened; the id only as the last resort
assert.strictEqual(displayName(DIR, { env: { device: { model: 'M1' } } }, { [DIR]: 'Old' }), 'M1');
assert.strictEqual(displayName(DIR, {}, { [DIR]: 'Old' }), 'Old');
assert.strictEqual(displayName(DIR, {}, {}), 'abcd1234-synthetic');
assert.strictEqual(displayName(DIR, { env: {} }), 'abcd1234-synthetic');

// remember: new name stored, same name returns the same object, nothing known keeps the map
const m0 = {};
const m1 = remember(m0, DIR, { env: { device: { model: 'M1' } } });
assert.deepStrictEqual(m1, { [DIR]: 'M1' }); assert.notStrictEqual(m1, m0);
assert.strictEqual(remember(m1, DIR, { env: { device: { model: 'M1' } } }), m1);
assert.strictEqual(remember(m1, DIR, {}), m1);
assert.deepStrictEqual(remember(undefined, DIR, {}), {});
console.log('device-name test OK');
