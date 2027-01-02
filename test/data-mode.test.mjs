// V-M1: the data mode "minimum" of status.sealed (last position and status only).
import assert from 'assert';
import { isMinimum, NO_BASE, shownFix, isOldTrace, minimumLine, oldTraceNote, overlaySets } from '../src/data-mode.mjs';
import { classifyPhones, STATE } from '../src/phones.mjs';
import { t, setLocale } from '../src/i18n/index.mjs';

const T = 1798700000000;
const fix = { t: T, lat: 48.85, lon: 2.35, accM: 8 };
const min = (extra) => ({ v: 1, kind: 'status', seq: 1, at: T, dataMode: 'minimum', ...extra });
const setsTo = (ms) => ({ filtered: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [2, 48] }, properties: { timestamp: new Date(ms).toISOString() } }], raw: [], noRaw: true });
const fmt = (ms) => 'T' + (ms - T);

for (const s of [null, undefined, {}, { dataMode: 'full' }, { dataMode: 'later' }, { dataMode: 1 }]) assert.strictEqual(isMinimum(s), false);
assert.strictEqual(isMinimum(min()), true);

// The position of the status: always in "minimum", only for a watch answer in "full".
assert.deepStrictEqual(shownFix(min({ fix })), fix);
assert.strictEqual(shownFix({ fix }), null);
assert.deepStrictEqual(shownFix({ fix, watch: { state: 'active' } }), fix);
assert.strictEqual(shownFix(min({ fix: { ...fix, lat: 91 } })), null);
assert.strictEqual(shownFix(min()), null);
console.log('mode and position of the status: OK');

// A trace older than the last position is old; one that ends with it is not; unknown = old.
assert.strictEqual(isOldTrace(min({ fix }), T - 1), true);
assert.strictEqual(isOldTrace(min({ fix }), T), false);
assert.strictEqual(isOldTrace(min({ lastFixAt: T }), T - 1), true);
assert.strictEqual(isOldTrace(min({ lastFixAt: T }), T), false);
assert.strictEqual(isOldTrace(min(), T), true);
assert.strictEqual(isOldTrace(min({ fix }), 0), false, 'no trace');
assert.strictEqual(isOldTrace({ fix, lastFixAt: T }, T - 1), false, 'full: as before');

const line = t('data_mode_minimum');
assert.strictEqual(line, 'This phone shares only its last position.');
assert.strictEqual(minimumLine(min({ fix }), NO_BASE.sets, fmt), line + ' Position of T0.');
assert.strictEqual(minimumLine(min(), NO_BASE.sets, fmt), line + ' No position received yet.');
assert.strictEqual(minimumLine(min({ fix }), setsTo(T), fmt), line);
assert.strictEqual(minimumLine(min({ fix }), NO_BASE.sets, fmt, true), 'This phone shares only its last position and those of its group. Position of T0.');
assert.strictEqual(minimumLine(min({ fix }), setsTo(T - 5000), fmt), line + ' Position of T0. ' + t('data_mode_old_trace', { at: 'T-5000' }));
assert.strictEqual(oldTraceNote('x').notCurrent, true);
setLocale('fr');
assert.strictEqual(t('data_mode_minimum'), 'Ce téléphone ne partage que sa dernière position.');
setLocale('en');
console.log('plain line, old trace dated: OK');

// The other phones on the map.
const old = setsTo(T - 5000), now = setsTo(T);
assert.strictEqual(overlaySets({ fix }, old), old, 'full: the trace');
assert.strictEqual(overlaySets(min({ fix }), now), now, 'the trace ends with the last position');
assert.strictEqual(overlaySets(min(), old), null, 'an old trace is not drawn as the present position');
assert.strictEqual(overlaySets(min(), NO_BASE.sets), null);
const one = overlaySets(min({ fix }), old);
assert.deepStrictEqual(one.filtered[0].geometry.coordinates, [2.35, 48.85]);
assert.deepStrictEqual(one.filtered[0].properties, { timestamp: new Date(T).toISOString(), accuracy_m: 8 });
assert.strictEqual(overlaySets(min({ fix }), old, one), one, 'the same position is not drawn again');
assert.notStrictEqual(overlaySets(min({ fix: { ...fix, t: T + 1 } }), old, one), one);
console.log('other phones: last position only: OK');

// Without a viewer copy the phone stays paired, but only when it says so.
const state = (o) => classifyPhones({ folders: [{ dir: 'a', hasCopy: false }], pairingDirs: ['a'], ...o })[0].state;
assert.strictEqual(state({ minimumDirs: ['a'] }), STATE.PAIRED);
assert.strictEqual(state({ minimumDirs: ['b'] }), STATE.COPY_MISSING);
assert.strictEqual(classifyPhones({ folders: [{ dir: 'a', hasCopy: false }], minimumDirs: ['a'] })[0].state, STATE.NOT_PAIRED);
console.log('no viewer copy, still paired: OK');
