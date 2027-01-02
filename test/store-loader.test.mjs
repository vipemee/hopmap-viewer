// CR-I3: what the viewer reads of the phones' files, what it keeps and what it reads again (src/store-loader.mjs),
// against a listing and files in memory. The files are sealed as the phone does (version 2, and 1 where it matters).
import assert from 'node:assert';
import test from 'node:test';
import { makeApiFetch } from '../src/api-fetch.mjs';
import { createSealReader } from '../src/seal-memory.mjs';
import { createStoreLoader, readListing, findNode, findFile, dirOf } from '../src/store-loader.mjs';
import { sealV1, sealV2 } from './fixtures-seal.mjs';

const DIR = 'HopMap/solo/00112233445566778899aabbccddeeff';
const BASE = 'keystore.sealed.viewer';
const point = (i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [10 + i / 1000, 10] }, properties: { timestamp: new Date(Date.UTC(2026, 11, 7, 10, i)).toISOString() } });
const base = (n, baseId = 100) => ({ v: 2, kind: 'hopmap-trace', baseId, exportedAt: '2026-12-07T11:00:00Z', filtered: Array.from({ length: n }, (_, i) => point(i)) });
const delta = (seq, i, baseId = 100) => ({ v: 1, kind: 'hopmap-trace-delta', baseId, seq, exportedAt: '2026-12-07T12:00:00Z', filtered: [point(i)] });
const month = (seq, ...dates) => ({ v: 1, kind: 'hopmap-days', month: '2026-12', seq, days: dates.map((date) => ({ v: 1, date, rev: 1 })) });

/** A phone folder on a server; `asked` = the files downloaded, `fail` = path -> what the server answers instead. */
function world(dir = DIR) {
  const files = new Map(), asked = [], fail = new Map();
  let gen = 1000, clock = 0;
  const w = {
    asked, fail, files,
    pairing: { passphrase: 'P'.repeat(43), sealedPath: dir + '/' + BASE },
    put(name, content, { passphrase = w.pairing.passphrase, v1 = false, at = ++gen, folder = dir } = {}) {
      const text = JSON.stringify(content), deviceId = folder.split('/').pop();
      const bytes = v1 ? sealV1(text, passphrase) : sealV2(text, { passphrase, deviceId, name, gen: at }).file;
      files.set(folder + '/' + name, { bytes, mtime: `date ${++clock}` });
    },
    putBytes(name, bytes) { files.set(dir + '/' + name, { bytes, mtime: `date ${++clock}` }); },
    /** The listing of a phone folder, as the server gives it. */
    node(folder = dir) {
      const root = { name: folder.split('/').pop(), path: folder, type: 'dir', children: [] };
      for (const [path, f] of [...files].sort()) {
        if (!path.startsWith(folder + '/')) continue;
        const parts = path.slice(folder.length + 1).split('/');
        let at = root;
        for (const part of parts.slice(0, -1)) {
          let next = at.children.find((c) => c.name === part);
          if (!next) at.children.push(next = { name: part, path: at.path + '/' + part, type: 'dir', children: [] });
          at = next;
        }
        at.children.push({ name: parts.at(-1), path, type: 'file', mtime: f.mtime, size: f.bytes.length });
      }
      return root;
    },
    open(onProgress) { const n = w.node(); return w.loader.openSealed(findFile(n, BASE), w.pairing, n, onProgress); },
    took() { return asked.splice(0).map((p) => p.slice(p.indexOf('/', 12) + 1)).sort(); },
  };
  const apiFetch = makeApiFetch({
    token: 'x',
    fetchImpl: async (url) => {
      const path = new URL(url, 'http://127.0.0.1').searchParams.get('path');
      asked.push(path);
      const how = fail.get(path);
      if (how === 'offline') throw new TypeError('fetch failed');
      if (how) return new Response(how.body ?? '', { status: how.status });
      const f = files.get(path);
      return f ? new Response(f.bytes) : new Response('', { status: 404 });
    },
  });
  w.apiFetch = apiFetch;
  w.loader = createStoreLoader({ apiFetch, reader: createSealReader() });
  return w;
}
const days = () => ({ reads: new Map(), noFiles: true, map: new Map(), parking: null });

test('a sealed copy is downloaded once, and again when it changed', async () => {
  const w = world();
  w.put(BASE, base(3));
  const [a, b] = await Promise.all([w.open(), w.open()]);
  assert.deepEqual([a.sets.filtered.length, b.sets.filtered.length], [3, 3]);
  assert.deepEqual(w.took(), [BASE], 'two callers at the same time share the download');
  assert.equal((await w.open()).sets, b.sets, 'nothing new: the same object, so nothing is drawn again');
  assert.deepEqual(w.took(), []);
  w.put(BASE, base(4));
  assert.equal((await w.open()).sets.filtered.length, 4);
});

test('no network: an error, tried again at the next refresh', async () => {
  const w = world();
  w.put(BASE, base(3));
  for (const how of ['offline', { status: 502 }]) {
    w.fail.set(DIR + '/' + BASE, how);
    await assert.rejects(w.open(), { name: 'NetworkError' });
  }
  w.fail.clear();
  assert.equal((await w.open()).sets.filtered.length, 3);
});

test('a copy that does not open: said each time, downloaded once until it changes', async () => {
  const w = world();
  w.put(BASE, base(3), { passphrase: 'another key' });
  await assert.rejects(w.open());
  assert.deepEqual(w.took(), [BASE]);
  await assert.rejects(w.open());
  assert.deepEqual(w.took(), []);
  w.put(BASE, base(2));
  assert.equal((await w.open()).sets.filtered.length, 2);
});

test('an older copy: the last good one stays, nothing of the older one is kept', async () => {
  const w = world();
  w.put(BASE, base(3), { at: 50 });
  const good = await w.open();
  w.put(BASE, base(9), { at: 40 });
  assert.equal((await w.open()).sets, good.sets);
  w.put(BASE, base(9), { v1: true });
  assert.equal((await w.open()).sets, good.sets, 'version 1 after version 2');
  w.took();
  await w.open();
  assert.deepEqual(w.took(), [BASE], 'looked at again each time');
  w.put(BASE, base(5), { at: 51 });
  assert.equal((await w.open()).sets.filtered.length, 5);

  // A damaged file in between does not lose the good one either.
  w.putBytes(BASE, Buffer.from('nothing sealed'));
  await assert.rejects(w.open());
  w.put(BASE, base(9), { at: 45 });
  assert.equal((await w.open()).sets.filtered.length, 5);
  assert.equal(w.pairing.seen[BASE], '51');
});

test('an older copy without a good one before (after a restart): an error', async () => {
  const w = world();
  w.pairing.seen = { [BASE]: '60' };
  w.put(BASE, base(3), { at: 50 });
  await assert.rejects(w.open(), { name: 'OlderCopyError' });
});

test('deltas: only the new ones are read, those of another base never', async () => {
  const w = world();
  const progress = [];
  w.put(BASE, base(3));
  w.put('viewer-delta/100-1.sealed', delta(1, 3));
  w.put('viewer-delta/99-7.sealed', delta(7, 8, 99));
  const first = await w.open();
  assert.equal(first.sets.filtered.length, 4);
  assert.deepEqual(w.took(), [BASE, 'viewer-delta/100-1.sealed']);
  w.put('viewer-delta/100-2.sealed', delta(2, 4));
  w.put('viewer-delta/100-3.sealed', delta(3, 5));
  const second = await w.open((done, total) => progress.push([done, total]));
  assert.equal(second.sets.filtered.length, 6);
  assert.deepEqual(w.took(), ['viewer-delta/100-2.sealed', 'viewer-delta/100-3.sealed']);
  assert.deepEqual(progress, [[0, 2]]);
  assert.equal((await w.open()).sets, second.sets);
});

test('a delta that cannot be read: the rest is shown, and it is tried again', async () => {
  const w = world();
  w.put(BASE, base(3));
  w.put('viewer-delta/100-1.sealed', delta(1, 3));
  w.put('viewer-delta/100-2.sealed', delta(2, 4));
  w.fail.set(DIR + '/viewer-delta/100-1.sealed', 'offline');
  const some = await w.open();
  assert.equal(some.sets.filtered.length, 4);
  assert.equal((await w.open()).sets, some.sets, 'still missing: nothing new to draw');
  w.fail.clear();
  assert.equal((await w.open()).sets.filtered.length, 5);
});

test('a new base: its own deltas only', async () => {
  const w = world();
  w.put(BASE, base(3));
  w.put('viewer-delta/100-1.sealed', delta(1, 3));
  await w.open();
  w.put(BASE, base(0, 200)); // "Delete all my trace"
  assert.equal((await w.open()).sets.filtered.length, 0);
  w.put('viewer-delta/200-1.sealed', delta(1, 6, 200));
  assert.equal((await w.open()).sets.filtered.length, 1);
});

test('days and parking: kept over a switch to another phone and back (CR-B1)', async () => {
  const w = world(), other = 'HopMap/solo/ffeeddccbbaa99887766554433221100';
  w.put('days/2026-12.sealed', month(1, '2026-12-06', '2026-12-07'));
  w.put('parking.sealed', { v: 1, kind: 'hopmap-parking', at: 1, lat: 10, lon: 10 });
  const state = days(), seen = [];
  await w.loader.readDays(state, w.node(), w.pairing, (done, total) => seen.push([done, total]));
  assert.deepEqual([[...state.map.keys()].sort(), state.noFiles, state.parking.lat, seen], [['2026-12-06', '2026-12-07'], false, 10, [[1, 1]]]);
  w.took();
  const there = days();
  await w.loader.readDays(there, w.node(other), { passphrase: 'Q'.repeat(43), sealedPath: other + '/' + BASE });
  assert.deepEqual([there.map.size, there.noFiles, there.parking], [0, true, null]);
  const back = days();
  await w.loader.readDays(back, w.node(), w.pairing);
  assert.deepEqual([back.map.size, back.parking.lat], [2, 10]);
  assert.deepEqual(w.took(), [], 'without a download');
});

test('days and parking: what a refresh changes', async () => {
  const w = world(), state = days();
  const read = () => w.loader.readDays(state, w.node(), w.pairing);
  const parking = (lat, o) => w.put('parking.sealed', { v: 1, kind: 'hopmap-parking', at: 1, lat, lon: 10 }, o);
  parking(10, { at: 100 });
  w.put('days/2026-12.sealed', month(1, '2026-12-06'), { at: 100 });
  await read();
  parking(11, { at: 90 });
  w.put('days/2026-12.sealed', month(1), { at: 90 });
  await read();
  assert.deepEqual([state.parking.lat, state.map.size], [10, 1], 'older copies: the last good content');
  parking(12, { at: 110 });
  w.fail.set(DIR + '/parking.sealed', 'offline');
  await read();
  assert.equal(state.parking.lat, 10, 'no network: as it was');
  w.fail.clear();
  await read();
  assert.equal(state.parking.lat, 12);
  w.files.clear();
  await read();
  assert.deepEqual([state.parking, state.map.size, state.noFiles], [null, 0, true], 'taken back by the phone');
});

test('unpair marker: decided once, except when it could not be read', async () => {
  const w = world(), NAME = 'viewer-unpaired.sealed';
  const verdict = () => w.loader.readMarker(findFile(w.node(), NAME), w.pairing);
  w.put(NAME, { v: 1, kind: 'hopmap-viewer-unpaired' }, { passphrase: 'an earlier key' });
  assert.equal(await verdict(), 'leftover');
  w.took();
  assert.equal(await verdict(), 'leftover');
  assert.deepEqual(w.took(), []);
  w.put(NAME, { v: 1, kind: 'hopmap-viewer-unpaired' });
  w.fail.set(DIR + '/' + NAME, 'offline');
  assert.equal(await verdict(), 'retry');
  w.fail.clear();
  assert.equal(await verdict(), 'unpaired');
  w.pairing.seen[NAME] = '999999';
  w.put(NAME, { v: 1, kind: 'hopmap-viewer-unpaired' });
  assert.equal(await verdict(), 'retry', 'an older one forgets nothing');
});

test('forget: a phone, its trace, or all of them', async () => {
  const w = world();
  w.put(BASE, base(3));
  w.put('viewer-delta/100-1.sealed', delta(1, 3));
  w.put('days/2026-12.sealed', month(1, '2026-12-06'));
  const readAll = async () => { await w.open(); await w.loader.readDays(days(), w.node(), w.pairing); return w.took(); };
  const trace = [BASE, 'viewer-delta/100-1.sealed'], everything = ['days/2026-12.sealed', ...trace];
  assert.deepEqual(await readAll(), everything);
  assert.deepEqual(await readAll(), []);
  w.loader.forget('HopMap/solo/another');
  assert.deepEqual(await readAll(), []);
  w.loader.forgetTrace(DIR);
  assert.deepEqual(await readAll(), trace);
  w.loader.forget(DIR);
  assert.deepEqual(await readAll(), everything);
  w.loader.forgetAll();
  assert.deepEqual(await readAll(), everything);
});

test('the listing: no folder yet is an empty one; a damaged answer is an error with its code', async () => {
  const answer = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  const tree = { name: 'HopMap', path: 'HopMap', type: 'dir', children: [{ name: 'solo', path: 'HopMap/solo', type: 'dir', children: [] }] };
  assert.deepEqual((await readListing(answer(200, { root: 'HopMap', tree }), 'HopMap')).tree, tree);
  assert.deepEqual((await readListing(answer(404, {}), 'HopMap')).tree.children, []);
  await assert.rejects(readListing(answer(502, { error: 'cut', code: 'badAnswer' }), 'HopMap'), { code: 'badAnswer', message: 'cut' });
  await assert.rejects(readListing(answer(500, '<html>'), 'HopMap'), { message: 'HTTP 500' });
  assert.equal(findNode(tree, 'HopMap/solo').name, 'solo');
  assert.equal(findNode(tree, 'HopMap/other'), null);
  assert.equal(dirOf('a/b/c'), 'a/b');
});

/* ---------- VG2: group.sealed (hopmap docs/VIEWER-GROUP.md) ---------- */
const GROUP = 'group.sealed';
const group = (...names) => ({ v: 1, kind: 'hopmap-group', exportedAt: 1, group: { key: '5f0c2a9b7d3e4168' }, members: names.map((name, i) => ({ key: '000000000000000' + i, name, t: 1, lat: 10, lon: 10 })) });
const readGroup = async (w) => { const r = await w.loader.readGroup(w.node(), w.pairing); return r && { names: r.group && r.group.members.map((m) => m.name), note: r.note }; };

test('group: downloaded once per version, gone when the phone removes it', async () => {
  const w = world();
  assert.equal(await readGroup(w), null);
  w.put('days/' + GROUP, group('Elsewhere'));
  assert.equal(await readGroup(w), null, 'only in the folder of the phone itself');
  w.put(GROUP, group('Sam', 'Lou'));
  assert.deepEqual(await readGroup(w), { names: ['Sam', 'Lou'], note: '' });
  await readGroup(w);
  assert.deepEqual(w.took(), [GROUP]);
  w.put(GROUP, group('Sam'));
  assert.deepEqual(await readGroup(w), { names: ['Sam'], note: '' }, 'a member who left');
  w.files.delete(DIR + '/' + GROUP);
  assert.equal(await readGroup(w), null);
  assert.equal(await w.loader.readGroup(null, w.pairing), null, 'no folder');
});

test('group: version 1, an older copy, a broken file: the last good content stays, with a note', async () => {
  const w = world();
  w.put(GROUP, group('Forged'), { v1: true });
  assert.deepEqual(await readGroup(w), { names: null, note: 'older' }, 'version 1 is refused from the first file on');
  w.put(GROUP, group('Sam'), { at: 5000 });
  assert.deepEqual(await readGroup(w), { names: ['Sam'], note: '' });
  assert.equal(w.pairing.seen[GROUP], '5000');
  w.put(GROUP, group('Past'), { at: 4999 });
  assert.deepEqual(await readGroup(w), { names: ['Sam'], note: 'older' });
  assert.deepEqual(await readGroup(w), { names: ['Sam'], note: 'older' }, 'and again at the next refresh');
  w.put(GROUP, group('Forged'), { v1: true });
  assert.deepEqual(await readGroup(w), { names: ['Sam'], note: 'older' });
  w.put(GROUP, group('Stranger'), { passphrase: 'another' });
  assert.deepEqual(await readGroup(w), { names: ['Sam'], note: 'unreadable' });
  w.took();
  assert.deepEqual(await readGroup(w), { names: ['Sam'], note: 'unreadable' });
  assert.deepEqual(w.took(), [], 'not tried again until it changes');
  w.put(GROUP, { ...group('Later'), v: 2 }, { at: 6000 });
  assert.deepEqual(await readGroup(w), { names: null, note: '' }, 'a later format is ignored');
  w.put(GROUP, group('Sam', 'Kim'), { at: 7000 });
  assert.deepEqual(await readGroup(w), { names: ['Sam', 'Kim'], note: '' });
});

test('group: no network keeps the last content, forgetting drops it, also while it is read', async () => {
  const w = world();
  w.put(GROUP, group('Sam'));
  w.fail.set(DIR + '/' + GROUP, 'offline');
  assert.equal(await readGroup(w), null);
  w.fail.clear();
  await readGroup(w);
  w.put(GROUP, group('Lou'));
  w.fail.set(DIR + '/' + GROUP, { status: 502 });
  assert.deepEqual(await readGroup(w), { names: ['Sam'], note: '' });
  for (const forget of [() => w.loader.forget(DIR), () => w.loader.forgetAll(), () => w.loader.forgetGroups(DIR), () => w.loader.forgetGroups()]) {
    forget();
    assert.equal(await readGroup(w), null, 'nothing left in memory');
    w.fail.clear();
    assert.deepEqual((await readGroup(w)).names, ['Lou']);
    w.put(GROUP, group('Lou'));
    const now = readGroup(w);
    forget();
    assert.equal(await now, null, 'a reading that ends after Forget brings nothing back');
    w.fail.set(DIR + '/' + GROUP, 'offline');
    assert.equal(await readGroup(w), null);
  }
});
