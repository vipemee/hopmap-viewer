// V-U2 tests: the look of each phone (hopmap docs/STATUS-REPORT.md section 10). Synthetic data only.
// Run with Electron's node: ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe test/style-assign.test.mjs
import assert from 'assert';
import { STYLE_COUNT, wishOf, joinedOf, resolveStyles } from '../src/style-assign.mjs';

const E = (key, wish = null, joined = null, stored) => ({ key, wish, joined, stored });
const obj = (m) => Object.fromEntries(m);

assert.strictEqual(STYLE_COUNT, 8);

// ---- reading the properties: anything but an integer 0..7 is no wish
assert.strictEqual(wishOf({ hopmap_style: 0 }), 0);
assert.strictEqual(wishOf({ hopmap_style: 7 }), 7);
for (const bad of [8, -1, 2.5, '3', null, undefined, NaN, Infinity, true, [], {}, 1e9]) assert.strictEqual(wishOf({ hopmap_style: bad }), null, String(bad));
assert.strictEqual(wishOf({}), null); assert.strictEqual(wishOf(null), null); assert.strictEqual(wishOf(undefined), null); assert.strictEqual(wishOf('x'), null);
assert.strictEqual(joinedOf({ hopmap_joined: 1797000000000 }), 1797000000000);
for (const bad of [0, -5, '1797', null, NaN, Infinity, undefined]) assert.strictEqual(joinedOf({ hopmap_joined: bad }), null, String(bad));
assert.strictEqual(joinedOf(null), null);

// ---- no wishes at all (old phones): everybody keeps the stored style, nothing changes
assert.deepStrictEqual(obj(resolveStyles([E('a', null, null, 0), E('b', null, null, 1), E('c', null, null, 2)])), { a: 0, b: 1, c: 2 });
// no stored style either: first free, in key order
assert.deepStrictEqual(obj(resolveStyles([E('b'), E('a')])), { a: 0, b: 1 });
assert.deepStrictEqual(obj(resolveStyles([])), {});

// ---- a wish is granted when free, and wins over the stored style of the same phone
assert.deepStrictEqual(obj(resolveStyles([E('a', 5, 100, 0), E('b', 3, 200, 1)])), { a: 5, b: 3 });
assert.strictEqual(resolveStyles([E('a', 6, 1, 0)]).get('a'), 6);

// ---- clash: the one who joined first keeps it, the loser is drawn with its stored style when free, else the first free one
{
  const r = resolveStyles([E('late', 2, 500, 0), E('early', 2, 100, 1)]);
  assert.strictEqual(r.get('early'), 2);
  assert.strictEqual(r.get('late'), 0, 'the loser keeps its stored style when it is free');
  const r2 = resolveStyles([E('late', 2, 500, 2), E('early', 2, 100, 1), E('third', 0, 50, 3)]);
  assert.deepStrictEqual(obj(r2), { third: 0, early: 2, late: 1 }, 'the loser stored style is taken: the first free one');
  assert.strictEqual(resolveStyles([E('late', 2, 500), E('early', 2, 100)]).get('late'), 0, 'no stored style: first free');
  assert.strictEqual(resolveStyles([E('w0', 0, 1), E('w1', 1, 2), E('early', 2, 3), E('late', 2, 4)]).get('late'), 3, 'drawn with the FIRST free style (0, 1, 2 are taken)');
}
// the result does not depend on the input order
{
  const a = [E('x', 4, 10), E('y', 4, 20), E('z', 4, 30)];
  const r1 = resolveStyles(a), r2 = resolveStyles([...a].reverse());
  assert.deepStrictEqual(obj(r1), obj(r2));
  assert.strictEqual(r1.get('x'), 4);
  assert.deepStrictEqual([r1.get('y'), r1.get('z')], [0, 1]);
}
// absent joined counts as last; ties by key
assert.strictEqual(resolveStyles([E('a', 3, null), E('z', 3, 999)]).get('z'), 3);
assert.strictEqual(resolveStyles([E('a', 3, null), E('z', 3, 999)]).get('a'), 0);
assert.strictEqual(resolveStyles([E('b', 3, 100), E('a', 3, 100)]).get('a'), 3, 'tie: smaller key first');
assert.strictEqual(resolveStyles([E('a', 3, null), E('b', 3, null)]).get('a'), 3, 'both absent: by key');

// ---- wishes come first: a phone without a wish loses its stored style to a wisher
{
  const r = resolveStyles([E('old', null, 1, 4), E('new', 4, 900, 1)]);
  assert.strictEqual(r.get('new'), 4);
  assert.strictEqual(r.get('old'), 0);
}

// ---- out-of-range or junk values behave as no wish (through wishOf): the stored assignment stays
{
  const props = (s, j) => ({ hopmap_style: s, hopmap_joined: j });
  const entries = [['a', props(9, 5), 2], ['b', props(-3, 6), 1], ['c', props('x', 7), 0]].map(([k, p, st]) => E(k, wishOf(p), joinedOf(p), st));
  assert.deepStrictEqual(obj(resolveStyles(entries)), { a: 2, b: 1, c: 0 });
}

// ---- all eight used: a style is reused, never an error, never out of range
{
  const many = Array.from({ length: 10 }, (_, i) => E('p' + String(i).padStart(2, '0'), null, i + 1));
  const r = resolveStyles(many);
  assert.strictEqual(r.size, 10);
  for (const v of r.values()) assert.ok(Number.isInteger(v) && v >= 0 && v < 8);
  assert.strictEqual(new Set([...r.values()]).size, 8, 'the eight looks are all used');
  const same = resolveStyles(Array.from({ length: 9 }, (_, i) => E('q' + i, 6, 10 + i)));
  assert.strictEqual(same.get('q0'), 6);
  assert.strictEqual(new Set([...same.values()]).size, 8);
}
// stored values out of range are ignored
assert.strictEqual(resolveStyles([E('a', null, 1, 99)]).get('a'), 0);
assert.strictEqual(resolveStyles([E('a', null, 1, -1)]).get('a'), 0);

console.log('style-assign test OK');
