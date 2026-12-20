// Unpair and "Delete all my trace" (hopmap docs/UPLOAD-LAYOUT.md section 5.1, owner decision 3A; viewer CR-X1,
// CR-XA CR-X2, and CR-B4 for the caches). The marker is sealed with the real seal (FNDMKEY1) to check the
// whole path: a marker opens only with the P it was sealed for.
import assert from 'assert';
import { webcrypto } from 'crypto';
import { unsealKeystore, traceSets } from '../src/decrypt.js';
import { parseDeltaName, deltaFilesFor } from '../src/trace-merge.mjs';
import {
  UNPAIR_MARKER, UNPAIR_KIND, isUnpairMarker, checkUnpairMarker, keysUnder, dropDeviceCaches, staleDeltaKeys,
} from '../src/unpair.mjs';

assert.strictEqual(UNPAIR_MARKER, 'viewer-unpaired.sealed');
assert.strictEqual(UNPAIR_KIND, 'hopmap-viewer-unpaired');

// ---- the seal, mirrored from the documented format (the phone's SealedKey)
const subtle = webcrypto.subtle;
async function seal(obj, passphrase) {
  const enc = new TextEncoder();
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const km = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  const magic = enc.encode('FNDMKEY1');
  const out = new Uint8Array(36 + ct.length); // magic 8 | salt 16 | iv 12 | AES-GCM ct+tag (src/decrypt.js)
  out.set(magic, 0); out.set(salt, 8); out.set(iv, 24); out.set(ct, 36);
  return out;
}

// isUnpairMarker: kind decides; v 1 or later; unknown fields ignored.
assert.ok(isUnpairMarker({ v: 1, kind: UNPAIR_KIND, unpairedAt: '2026-12-18T10:00:00Z', pad: 'xxxx' }));
assert.ok(isUnpairMarker({ v: 2, kind: UNPAIR_KIND }));
for (const bad of [null, 'x', {}, { v: 1 }, { v: 1, kind: 'hopmap-trace', filtered: [] }, { v: 0, kind: UNPAIR_KIND }, { v: '1', kind: UNPAIR_KIND }]) {
  assert.ok(!isUnpairMarker(bad), 'not a marker: ' + JSON.stringify(bad));
}
console.log('isUnpairMarker: OK');

// checkUnpairMarker with the real seal.
const P = 'current-pairing-passphrase', OLD = 'earlier-pairing-passphrase';
const marker = await seal({ v: 1, kind: UNPAIR_KIND, unpairedAt: '2026-12-18T10:00:00Z' }, P);
const open = (pass) => (bytes) => unsealKeystore(bytes, pass);
const bytesOf = (b) => async () => b;
// Rule 1: opens with the stored P and says so -> unpaired.
assert.strictEqual(await checkUnpairMarker({ fetchBytes: bytesOf(marker), open: open(P) }), 'unpaired');
// Rule 2: a marker of an earlier pairing (sealed with another P) is a leftover: no forget, no error.
assert.strictEqual(await checkUnpairMarker({ fetchBytes: bytesOf(await seal({ v: 1, kind: UNPAIR_KIND }, OLD)), open: open(P) }), 'leftover');
// Opens, but it is not a marker (another kind): leftover.
assert.strictEqual(await checkUnpairMarker({ fetchBytes: bytesOf(await seal({ v: 2, kind: 'hopmap-trace', filtered: [] }, P)), open: open(P) }), 'leftover');
// Garbage or a truncated file: leftover (re-checked when its mtime changes).
assert.strictEqual(await checkUnpairMarker({ fetchBytes: bytesOf(marker.slice(0, 20)), open: open(P) }), 'leftover');
// Rule 5: network error, 5xx, 404 (deleted meanwhile by a new pairing): retry later, never forget.
for (const msg of ['HopMap/solo/d/viewer-unpaired.sealed → HTTP 502', 'HTTP 404', 'Failed to fetch', 'HTTP request timed out after 60 s (network)']) {
  assert.strictEqual(await checkUnpairMarker({ fetchBytes: async () => { throw new Error(msg); }, open: open(P) }), 'retry', msg);
}
// The unseal is not even tried when the download fails.
let opened = false;
await checkUnpairMarker({ fetchBytes: async () => { throw new Error('HTTP 500'); }, open: async () => { opened = true; return {}; } });
assert.strictEqual(opened, false);
console.log('checkUnpairMarker: rule 1 (opens with P), rule 2 (leftover of an earlier pairing), rule 5 (network: retry): OK');

// Rule 4: "Delete all my trace" writes an EMPTY base: a normal base, an empty trace, the pairing stays.
const emptyBase = { v: 2, kind: 'hopmap-trace', exportedAt: '2026-12-18T10:00:00Z', baseId: '1766052000000', filtered: [] };
const opensEmpty = await unsealKeystore(await seal(emptyBase, P), P);
const sets = traceSets(opensEmpty);
assert.strictEqual(sets.filtered.length, 0, 'the empty base shows an empty trace');
assert.ok(!isUnpairMarker(opensEmpty), 'an empty base is never read as an unpair');
console.log('empty base (delete-all, still paired): an empty trace, not an unpair: OK');

// Rule 4 / section 5: cached deltas of another base are dropped when a new base is read; a base without baseId drops all.
const D = 'HopMap/solo/dev1';
const deltaCache = {
  [D + '/viewer-delta/100-000000.sealed']: { features: [1] },
  [D + '/viewer-delta/100-000001.sealed']: { features: [2] },
  [D + '/viewer-delta/200-000000.sealed']: { features: [3] },
  [D + '/viewer-delta/junk.sealed']: { bad: true },
  ['HopMap/solo/dev2/viewer-delta/100-000000.sealed']: { features: [4] },
};
assert.deepStrictEqual(staleDeltaKeys(deltaCache, D, '200', parseDeltaName).sort(),
  [D + '/viewer-delta/100-000000.sealed', D + '/viewer-delta/100-000001.sealed', D + '/viewer-delta/junk.sealed']);
assert.deepStrictEqual(staleDeltaKeys(deltaCache, D, 1766052000000, parseDeltaName).length, 4, 'a new base id: every delta of the device goes');
assert.deepStrictEqual(staleDeltaKeys(deltaCache, D, undefined, parseDeltaName).length, 4, 'a base without baseId: every delta goes');
assert.ok(!staleDeltaKeys(deltaCache, D, '200', parseDeltaName).some((k) => k.includes('dev2')), 'other phones untouched');
// The delta files listed for an empty base with a new id: none of the old ones.
const storeNode = { type: 'dir', children: [{ type: 'dir', name: 'viewer-delta', children: [{ type: 'file', name: '100-000000.sealed', path: D + '/viewer-delta/100-000000.sealed' }] }] };
assert.deepStrictEqual(deltaFilesFor(storeNode, emptyBase.baseId), []);
console.log('stale deltas of another base dropped (empty base included): OK');

// Rule 1 / CR-B4: forgetting a phone drops every cache of that folder (objects and Maps), and only of that folder.
const sealedCache = { [D + '/keystore.sealed.viewer']: {}, ['HopMap/solo/dev10/keystore.sealed.viewer']: {} };
const daysCache = { [D + '/days/2026-12.sealed']: {} };
const statusCache = new Map([[D, {}], ['HopMap/solo/dev2', {}]]);
const markerCache = { [D + '/' + UNPAIR_MARKER]: {} };
assert.deepStrictEqual(keysUnder(statusCache, D), [D]);
dropDeviceCaches(D, sealedCache, deltaCache, daysCache, statusCache, markerCache);
assert.deepStrictEqual(Object.keys(sealedCache), ['HopMap/solo/dev10/keystore.sealed.viewer'], 'dev10 is not under dev1');
assert.deepStrictEqual(Object.keys(deltaCache), ['HopMap/solo/dev2/viewer-delta/100-000000.sealed']);
assert.deepStrictEqual(Object.keys(daysCache), []);
assert.deepStrictEqual([...statusCache.keys()], ['HopMap/solo/dev2']);
assert.deepStrictEqual(Object.keys(markerCache), []);
console.log('forget: every cache of the phone dropped (base, all deltas, days, status, marker), others kept: OK');
console.log('unpair tests OK');
