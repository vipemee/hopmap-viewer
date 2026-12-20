// V-I5: the phone list is built from the folders on the server; a saved pairing is "paired" only with a readable copy.
import assert from 'assert';
import { classifyPhones, STATE, shortId, diagnosticLine } from '../src/phones.mjs';

const BETA = 'HopMap/solo/230aa491123e681bd4882b758bc9772b';
const DEV = 'HopMap/solo/c88ce9a9d1e895d85149c8aeb2459f67';
const DELETED1 = 'HopMap/solo/5104327018aaaaaaaaaaaaaaaaaaaaaa';
const DELETED2 = 'HopMap/solo/d3972539f48b93a511ac03af2af9bbbe';

// the owner's situation: keychain holds pairings for 4 old folders + the beta phone + (an old pairing of) the dev phone
const folders = [{ dir: BETA, hasCopy: true }, { dir: DEV, hasCopy: false }];
const pairingDirs = [DELETED1, DELETED2, BETA, DEV];
const r = classifyPhones({ folders, pairingDirs, copyState: {}, scanOk: true });
const by = Object.fromEntries(r.map((e) => [e.dir, e]));
assert.strictEqual(r.length, 4);
assert.strictEqual(by[BETA].state, STATE.PAIRED); assert.strictEqual(by[BETA].paired, true);
assert.strictEqual(by[DEV].state, STATE.COPY_MISSING); assert.strictEqual(by[DEV].paired, false);   // a pairing, but no viewer copy: not paired
assert.strictEqual(by[DELETED1].state, STATE.GONE); assert.strictEqual(by[DELETED2].state, STATE.GONE);
assert.strictEqual(by[DELETED1].paired, false);
assert.deepStrictEqual(r.map((e) => e.dir), [BETA, DEV, DELETED1, DELETED2]);                         // folders first, then the gone ones

// a folder without a viewer copy and without a pairing is simply not paired
const r2 = classifyPhones({ folders: [{ dir: DEV, hasCopy: false }], pairingDirs: [], scanOk: true });
assert.deepStrictEqual([r2[0].state, r2[0].paired, r2[0].pairing, r2[0].copyListed, r2[0].copyReadable], [STATE.NOT_PAIRED, false, false, false, false]);

// the key that no longer opens the copy: not paired; one that opened it: readable
const r3 = classifyPhones({ folders: [{ dir: BETA, hasCopy: true }], pairingDirs: [BETA], copyState: { [BETA]: 'bad' } });
assert.strictEqual(r3[0].state, STATE.KEY_STALE); assert.strictEqual(r3[0].paired, false); assert.strictEqual(r3[0].copyReadable, false);
const r4 = classifyPhones({ folders: [{ dir: BETA, hasCopy: true }], pairingDirs: [BETA], copyState: { [BETA]: 'ok' } });
assert.deepStrictEqual([r4[0].state, r4[0].copyReadable], [STATE.PAIRED, true]);
const r5 = classifyPhones({ folders: [{ dir: BETA, hasCopy: true }], pairingDirs: [BETA] });         // not tried yet: paired, readable unknown
assert.deepStrictEqual([r5[0].state, r5[0].copyReadable], [STATE.PAIRED, null]);

// offline / no scan yet: nothing is called gone (the keychain pairing keeps working as before)
const r6 = classifyPhones({ folders: [], pairingDirs: [BETA], scanOk: false });
assert.deepStrictEqual([r6[0].state, r6[0].paired], [STATE.PAIRED, true]);

// duplicates and nonsense are harmless
assert.strictEqual(classifyPhones({ folders: [{ dir: BETA, hasCopy: true }, { dir: BETA, hasCopy: true }, null], pairingDirs: [BETA, BETA] }).length, 1);
assert.deepStrictEqual(classifyPhones(), []);

// diagnostic line
assert.strictEqual(shortId(BETA), '230aa491');
assert.strictEqual(diagnosticLine(by[DEV], 'owner'), 'c88ce9a9  state=copy_missing  pairing=yes  copy listed=no  copy readable=no  name from=owner');
assert.match(diagnosticLine(by[DELETED1], undefined), /state=gone .*pairing=yes .*name from=none/);
console.log('phones test OK');
