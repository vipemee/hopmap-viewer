// CR-X3: seal version 2 and the refusal of older copies (docs/SEAL-V2.md).
import assert from 'assert';
import { openSeal, unsealKeystore } from '../src/decrypt.js';
import { createSealReader, isOlderCopy, cleanSeen, stampOf } from '../src/seal-memory.mjs';
import { checkUnpairMarker, UNPAIR_KIND } from '../src/unpair.mjs';
import { syncMonthReads } from '../src/days.mjs';
import { buildRequest } from '../src/watch-request.mjs';
import { t } from '../src/i18n/index.mjs';
import { sealV1, sealV2 } from './fixtures-seal.mjs';

const P = '4OHi4-Tl5ufo6err7O3u7_Dx8vP09fb3-Pn6-_z9_v8';
const DEV = '00112233445566778899aabbccddeeff';
const BASE = 'keystore.sealed.viewer', DAYS = 'days/2026-12.sealed';
const salt = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'), iv = Buffer.from('a0a1a2a3a4a5a6a7a8a9aaab', 'hex');

/* ---- the vectors of section 5: exact bytes ---- */
const VECTORS = [
  { name: BASE, gen: 1798700000000n, text: '{"v":2,"kind":"hopmap-trace","filtered":[]}',
    key: '16fb3e159493fcb72a9aed5e6e2f86a5230b945872c335396525363ec83c3c11',
    file: '464e444d4b455932000001a2cadfe300000102030405060708090a0b0c0d0e0fa0a1a2a3a4a5a6a7a8a9aaabef36cb54ae12fa2f1d3313f35ecf3662234ef2d9a912165fd5f25530972f4f6305c40ab2ed7fc488b15381efbcd3a8ef80f449f532c4ba6f4f5d4d' },
  { name: DAYS, gen: 1798700000001n, text: '{"v":1}',
    key: 'fd2f3bfbcf956c9a4c629c05d65595e3d15299618124ff2249f29c85698aa321',
    file: '464e444d4b455932000001a2cadfe301000102030405060708090a0b0c0d0e0fa0a1a2a3a4a5a6a7a8a9aaab225804619af8f55fe4f9554692e7c8abc0e938556b8a6a' },
];
for (const v of VECTORS) {
  const own = sealV2(v.text, { passphrase: P, deviceId: DEV, name: v.name, gen: v.gen, salt, iv });
  assert.strictEqual(own.key.toString('hex'), v.key);
  assert.strictEqual(own.file.toString('hex'), v.file);
  const file = Buffer.from(v.file, 'hex');
  assert.deepStrictEqual(await openSeal(file, P, { name: v.name, deviceId: DEV }), { env: JSON.parse(v.text), version: 2, gen: v.gen });
  // a view inside a larger buffer: the offsets are those of the view
  const shifted = new Uint8Array(file.length + 5); shifted.set(file, 5);
  assert.strictEqual((await openSeal(shifted.subarray(5), P, { name: v.name, deviceId: DEV })).gen, v.gen);
}
console.log('vectors of the contract, both ways: OK');

/* ---- what must not open ---- */
{
  const file = Buffer.from(VECTORS[0].file, 'hex');
  const where = { name: BASE, deviceId: DEV };
  const refuses = (bytes, pass, w, what) => assert.rejects(openSeal(bytes, pass, w), (e) => e.message === t('err_other_pairing') && !isOlderCopy(e), what);
  await refuses(file, P, { name: DAYS, deviceId: DEV }, 'another name');
  await refuses(file, P, { name: BASE, deviceId: DEV.replace('0', '1') }, 'another device');
  await refuses(file, P, undefined, 'no name');
  await refuses(file, P.replace('4', '5'), where, 'another passphrase');
  for (const at of [15, 16, 32, 44, file.length - 1]) { // generation, salt, iv, text, tag
    const bad = Buffer.from(file); bad[at] ^= 1;
    await refuses(bad, P, where, 'byte ' + at);
  }
  await assert.rejects(openSeal(file.subarray(0, 59), P, where), { name: 'TruncatedSealError' });
  await assert.rejects(openSeal(Buffer.concat([Buffer.from('FNDMKEY3'), file.subarray(8)]), P, where), { message: t('err_seal_format') });
  assert.deepStrictEqual(await unsealKeystore(file, P, where), JSON.parse(VECTORS[0].text));
}
console.log('another name, device or passphrase, a changed byte, a short file, an unknown version: refused: OK');

/* ---- the memory of the generations ---- */
const DIR = 'HopMap/solo/' + DEV;
let clock = 0;
const node = (name, mtime = ++clock) => ({ type: 'file', name: name.split('/').pop(), path: DIR + '/' + name, mtime: 'm' + mtime, size: 100 });
const v2 = (name, gen, obj = { gen }) => sealV2(JSON.stringify(obj), { passphrase: P, deviceId: DEV, name, gen }).file;
const v1 = (obj = { v1: true }) => sealV1(JSON.stringify(obj), P);
const newPairing = () => ({ passphrase: P, sealedPath: DIR + '/' + BASE });
let saves = 0;
const reader = createSealReader({ onChange: () => { saves++; } });
const read = (pr, name, bytes, file = node(name)) => reader.open(bytes, pr, file);
const older = (pr, name, bytes, file) => assert.rejects(read(pr, name, bytes, file), isOlderCopy);

{
  const pr = newPairing();
  assert.deepStrictEqual(await read(pr, BASE, v2(BASE, 100)), { gen: 100 });
  assert.deepStrictEqual(pr.seen, { [BASE]: '100' });
  await older(pr, BASE, v2(BASE, 99));
  assert.deepStrictEqual(await read(pr, BASE, v2(BASE, 100)), { gen: 100 }, 'equal: the same file');
  assert.strictEqual(saves, 1, 'nothing to save after a refusal or the same file');
  await read(pr, BASE, v2(BASE, 101));
  assert.strictEqual(pr.seen[BASE], '101');

  // version 1 after version 2: refused for that name only; another name in version 1 still opens (mixed period)
  await older(pr, BASE, v1());
  assert.deepStrictEqual(await read(pr, DAYS, v1({ month: '2026-12' })), { month: '2026-12' });
  assert.ok(!(DAYS in pr.seen), 'version 1 has no generation to remember');
  await read(pr, DAYS, v2(DAYS, 5));
  assert.strictEqual(pr.seen[DAYS], '5', 'each name has its own memory');
  await older(pr, DAYS, v1());

  // version 1 sealed for another pairing (the phone was paired with another desktop): not called an older copy
  await assert.rejects(read(pr, BASE, sealV1('{}', 'another')), (e) => !isOlderCopy(e) && e.message === t('err_other_pairing'));

  // a file that does not open leaves nothing in the memory, whatever generation it claims
  const forged = v2(BASE, 200); forged[8] = 0xff;
  await assert.rejects(read(pr, BASE, forged), (e) => !isOlderCopy(e));
  await assert.rejects(read(pr, BASE, v2(DAYS, 300)), (e) => !isOlderCopy(e), 'a file served under another name');
  assert.strictEqual(pr.seen[BASE], '101');
  await assert.rejects(reader.open(v2(BASE, 300), pr, { path: 'HopMap/solo/other/' + BASE }));

  // generations are compared as 64-bit numbers, not as text or doubles
  await read(pr, BASE, v2(BASE, 2n ** 63n + 1n, {}));
  await older(pr, BASE, v2(BASE, 2n ** 63n, {}));
}
console.log('older refused, equal accepted, version 1 after version 2 refused for that name only, nothing kept from a bad file: OK');

{
  // Restart: the memory comes back with the pairing, as the app writes and reads it.
  const pr = newPairing();
  await read(pr, BASE, v2(BASE, 50));
  const saved = JSON.parse(JSON.stringify({ v: 3, pairings: [pr] })).pairings[0];
  const after = { passphrase: saved.passphrase, sealedPath: saved.sealedPath, seen: cleanSeen(saved.seen) };
  await assert.rejects(createSealReader().open(v2(BASE, 49), after, node(BASE)), isOlderCopy);
  await assert.rejects(createSealReader().open(v1(), after, node(BASE)), isOlderCopy);
  // Forgotten and paired again: a new pairing has no memory, version 1 is read again.
  assert.deepStrictEqual(await read(newPairing(), BASE, v1()), { v1: true });
  assert.strictEqual(cleanSeen(undefined), undefined);
  assert.strictEqual(cleanSeen([1]), undefined);
  assert.deepStrictEqual(cleanSeen({ a: '12', b: 12, c: '-1', d: 'x' }), { a: '12' });
  assert.strictEqual(JSON.stringify({ seen: cleanSeen({}) }), '{}', 'no memory: the saved pairing is as before');
}
console.log('the memory survives a restart and goes with the pairing: OK');

{
  // Several opens at the same time: whichever ends last, the highest generation stays.
  const pr = newPairing();
  const r = await Promise.allSettled([7, 9, 8, 9, 3].map((g) => read(pr, BASE, v2(BASE, g))));
  assert.strictEqual(pr.seen[BASE], '9');
  assert.strictEqual(r[1].status, 'fulfilled');
  assert.ok(r.every((x) => x.status === 'fulfilled' || isOlderCopy(x.reason)));

  // Deltas: one name each; those of other bases leave the memory with the new base.
  const d = (id, seq) => `viewer-delta/${id}-00000${seq}.sealed`;
  await read(pr, d(11, 0), v2(d(11, 0), 20)); await read(pr, d(11, 1), v2(d(11, 1), 21)); await read(pr, d(22, 0), v2(d(22, 0), 23));
  await older(pr, d(11, 1), v2(d(11, 1), 20));
  await read(pr, BASE, v2(BASE, 22, { baseId: '22' }));
  assert.deepStrictEqual(Object.keys(pr.seen).sort(), [BASE, d(22, 0)].sort());
}
console.log('opens at the same time, deltas of other bases: OK');

{
  // The message: only while the refused file is the one listed.
  const pr = newPairing();
  await read(pr, DAYS, v2(DAYS, 10));
  const bad = node(DAYS);
  const tree = (f) => ({ type: 'dir', path: DIR, children: [{ type: 'dir', path: DIR + '/days', children: [f] }] });
  assert.strictEqual(reader.olderNote(pr, tree(bad)), '');
  await older(pr, DAYS, v2(DAYS, 9), bad);
  assert.strictEqual(reader.olderNote(pr, tree(bad)), ' ' + t('older_copy'));
  assert.strictEqual(reader.olderNote(newPairing(), tree(bad)), '', 'not for another pairing');
  assert.strictEqual(reader.olderNote(pr, tree(node(DAYS))), '', 'the file changed');
  await read(pr, DAYS, v2(DAYS, 11), bad); // a good file with the very same date and size
  assert.strictEqual(reader.olderNote(pr, tree(bad)), '');
  assert.notStrictEqual(stampOf(bad), stampOf({ ...bad, size: 1 }));
}
console.log('message for a refused file, gone with the next good one: OK');

{
  // Unpair marker: version 2 is read, a refused one never forgets the phone and is looked at again.
  const M = 'viewer-unpaired.sealed', pr = newPairing();
  const verdict = (bytes) => checkUnpairMarker({ fetchBytes: async () => bytes, open: (b) => read(pr, M, b) });
  const mark = { v: 1, kind: UNPAIR_KIND };
  assert.strictEqual(await verdict(v2(M, 5, { v: 1, kind: 'other' })), 'leftover');
  assert.strictEqual(await verdict(v2(M, 4, mark)), 'retry', 'older: refused');
  assert.strictEqual(await verdict(v1(mark)), 'retry', 'version 1 after version 2: refused');
  assert.strictEqual(await verdict(v2(BASE, 9, mark)), 'leftover', 'a file of another name');
  assert.strictEqual(await verdict(v2(M, 6, mark)), 'unpaired');
}
console.log('unpair marker: never a forget from a refused one: OK');

{
  // Months: a refused copy leaves the last good one, also after a phone switch (reads cleared), and is not cached as bad.
  const pr = newPairing(), cache = {}, reads = new Map();
  let bytes = v2(DAYS, 10, { seq: 1 }), file = node(DAYS);
  const sync = () => syncMonthReads({ files: [file], reads, cache, passphrase: P, load: () => read(pr, DAYS, bytes, file), isFinal: (e) => !isOlderCopy(e) });
  await sync();
  bytes = v2(DAYS, 9, { seq: 0 }); file = node(DAYS);
  await sync();
  assert.deepStrictEqual(reads.get(file.path), { seq: 1 });
  reads.clear();
  await sync();
  assert.deepStrictEqual(reads.get(file.path), { seq: 1 });
  bytes = v2(DAYS, 11, { seq: 2 }); // same date and size
  await sync();
  assert.deepStrictEqual(reads.get(file.path), { seq: 2 });
}
console.log('day summaries: last good month kept, next good one opened: OK');

assert.strictEqual(buildRequest(1000, 0).seal, 2, 'watch.req tells the phone that version 2 is read');
console.log('seal version 2 tests OK');
