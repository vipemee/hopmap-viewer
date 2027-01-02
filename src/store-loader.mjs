/**
 * Reads what the phones left on the server: the folder listing, then for each paired phone its sealed copy with the deltas,
 * the day summaries, the parking position, the group and the unpair marker. Everything opened is kept, so a refresh opens only what is
 * new. No DOM (test/store-loader.test.mjs).
 *
 * What a cache may hold:
 *  - a network error is never kept: the file is read again at the next refresh (CR-B6);
 *  - neither is an older copy that was refused (docs/SEAL-V2.md): the last good content stays in use;
 *  - a file that does not open is not tried again until it changes.
 * One file is downloaded and opened once, also for two callers at the same time (CR-B3).
 *
 * A pairing is { passphrase, sealedPath, seen? }; a file is a node of the listing { path, mtime, size }.
 */
import { shareInFlight } from 'pond-desktop/once';
import { traceSets } from './decrypt.js';
import { isOlderCopy } from './seal-memory.mjs';
import { fetchBytes, isNetworkError } from './api-fetch.mjs';
import { deltaFilesFor, deltaFeatures, combineSets, parseDeltaName } from './trace-merge.mjs';
import { dayFilesFor, parkingFileFor, readMonth, syncMonthReads, mergeDays, readParking } from './days.mjs';
import { readGroupFile, GROUP_FILE } from './group.mjs';
import { checkUnpairMarker, dropDeviceCaches, staleDeltaKeys } from './unpair.mjs';

export const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));

/** The node of a listing with this path, or null. */
export function findNode(node, p) {
  if (node.path === p) return node;
  for (const c of node.children || []) {
    const r = findNode(c, p);
    if (r) return r;
  }
  return null;
}

/** The first file of this name in a listing, or null. */
export function findFile(node, name) {
  if (node.type === 'file' && node.name === name) return node;
  for (const c of node.children || []) {
    const r = findFile(c, name);
    if (r) return r;
  }
  return null;
}

/** { root, tree } of the workspace folder; an empty tree when there is none yet. Throws; code 'badAnswer': damaged or cut (PD-9). */
export async function readListing(apiFetch, root) {
  const r = await apiFetch('/api/webdav/scan?path=' + encodeURIComponent(root));
  const body = await r.json().catch(() => ({}));
  if (r.status === 404) return { root, tree: { name: root, path: root, type: 'dir', children: [] } };
  if (!r.ok) throw Object.assign(new Error(body.error || 'HTTP ' + r.status), { code: body.code });
  return body;
}

/**
 * @param o.apiFetch  see api-fetch.mjs
 * @param o.reader    createSealReader of seal-memory.mjs: opens a sealed file, refuses an older copy
 */
export function createStoreLoader({ apiFetch, reader }) {
  const bases = {};    // sealed copy -> { mtime, passphrase, env, baseSets, sets, deltaSig, deltas } or { mtime, passphrase, error, good }
  const deltas = {};   // delta -> { features, exportedAt, deviceName, seq } or { bad: true, mtime }: names are immutable
  const months = {};   // day summaries of a month -> { mtime, passphrase, read } (read null: unusable, e.g. v above 1)
  const parkings = {}; // parking.sealed -> { mtime, passphrase, rec }
  const markers = {};  // viewer-unpaired.sealed -> { mtime, passphrase, verdict: 'unpaired' | 'leftover' }
  const groups = {};   // group.sealed -> { mtime, passphrase, group, note }: group = the last good content or null (see readGroup)
  const reading = {};  // group.sealed being read -> a mark of that reading, gone when the phone was forgotten meanwhile
  const all = [bases, deltas, months, parkings, markers, groups, reading];
  const opening = new Map(), openingDeltas = new Map(); // what runs now, shared by a second caller

  const openFile = async (file, pr) => reader.open(await fetchBytes(apiFetch, file.path), pr, file);
  const isFinal = (e) => !isNetworkError(e) && !isOlderCopy(e);

  /** The deltas of this base, those not read yet included (V-F8); a missing or failed one is simply tried again later. */
  async function readDeltas(files, baseId, pr, onProgress) {
    const todo = files.filter((f) => { const c = deltas[f.path]; return !c || (c.bad && c.mtime !== f.mtime); });
    for (let i = 0; i < todo.length; i += 4) {
      if (onProgress && todo.length > 1) onProgress(i, todo.length);
      await Promise.all(todo.slice(i, i + 4).map((f) => shareInFlight(openingDeltas, f.path, async () => {
        try {
          const env = await openFile(f, pr);
          const feats = deltaFeatures(env, baseId);
          deltas[f.path] = feats ? { features: feats, exportedAt: env.exportedAt, deviceName: env.deviceName, seq: env.seq } : { bad: true, mtime: f.mtime };
        } catch (e) {
          if (isFinal(e)) deltas[f.path] = { bad: true, mtime: f.mtime };
        }
      })));
    }
    return files.map((f) => deltas[f.path]).filter((d) => d && d.features);
  }

  /** Opens the sealed copy of a phone and merges its viewer-delta/ files: { env, sets, deltas }. The same `sets` object = nothing new. */
  async function openSealed(file, pr, storeNode, onProgress) {
    const { passphrase } = pr;
    let entry = bases[file.path];
    const stamp = file.mtime + '|' + (file.size ?? '');
    if (entry && entry.mtime === stamp && entry.passphrase === passphrase) {
      if (entry.error) throw entry.error;
    } else {
      try {
        const env = await shareInFlight(opening, file.path + '|' + stamp + '|' + passphrase, () => openFile(file, pr));
        entry = { mtime: stamp, passphrase, env, baseSets: traceSets(env), sets: null, deltaSig: null, deltas: [] };
        entry.sets = entry.baseSets;
        bases[file.path] = entry;
        // A new base (also the empty base of "Delete all my trace", UPLOAD-LAYOUT 5.1 rule 4): deltas of other bases go.
        for (const k of staleDeltaKeys(deltas, dirOf(file.path), env.baseId, parseDeltaName)) delete deltas[k];
      } catch (e) {
        const last = bases[file.path], good = last && last.passphrase === passphrase ? (last.error ? last.good : last) : null;
        if (isOlderCopy(e)) { if (good) return good; throw e; }
        if (isFinal(e)) bases[file.path] = { mtime: stamp, passphrase, error: e, good };
        throw e;
      }
    }
    // Deltas of this base (absent while the phone setting is off: then nothing changes).
    const baseId = entry.env.baseId;
    const files = deltaFilesFor(storeNode, baseId);
    if (files.length || entry.deltaSig) {
      const sig = files.map((f) => f.path + '|' + f.mtime).join(',');
      if (sig !== entry.deltaSig) {
        try {
          const read = await readDeltas(files, baseId, pr, onProgress);
          entry.deltaSig = files.every((f) => deltas[f.path]) ? sig : 'retry'; // one is not read yet: try again at the next refresh
          if (read.length !== entry.deltas.length || read.some((d, i) => d !== entry.deltas[i])) {
            entry.deltas = read;
            entry.sets = combineSets(entry.baseSets, read.map((d) => d.features));
          }
        } catch (e) { /* keep the base as is */ }
      }
    }
    return entry;
  }

  /** Brings { reads, noFiles, map, parking } of a phone up to date with its folder. onMonth(done, total): a month was opened. */
  async function readDays(state, storeNode, pr, onMonth = () => {}) {
    const { passphrase } = pr;
    const files = dayFilesFor(storeNode);
    let done = 0;
    // CR-B1: a cached month is put back into state.reads (cleared when the phone changed), not skipped.
    await syncMonthReads({
      files, reads: state.reads, cache: months, passphrase, isFinal,
      load: async (f) => readMonth(await openFile(f, pr)),
      onLoad: () => onMonth(++done, files.length),
    });
    state.noFiles = files.length === 0;
    state.map = mergeDays([...state.reads.values()]);
    const pf = parkingFileFor(storeNode);
    if (!pf) { state.parking = null; return; }
    const c = parkings[pf.path];
    if (c && c.mtime === pf.mtime && c.passphrase === passphrase) { state.parking = c.rec; return; }
    try {
      state.parking = readParking(await openFile(pf, pr));
      parkings[pf.path] = { mtime: pf.mtime, passphrase, rec: state.parking };
    } catch (e) {
      if (isOlderCopy(e)) state.parking = c && c.passphrase === passphrase ? c.rec : null;
      else if (isFinal(e)) { parkings[pf.path] = { mtime: pf.mtime, passphrase, rec: null }; state.parking = null; }
    }
  }

  /** Did this phone unpair the desktop? marker = its viewer-unpaired.sealed; see checkUnpairMarker of unpair.mjs. */
  async function readMarker(marker, pr) {
    const c = markers[marker.path];
    if (c && c.mtime === marker.mtime && c.passphrase === pr.passphrase) return c.verdict;
    const verdict = await checkUnpairMarker({ fetchBytes: () => fetchBytes(apiFetch, marker.path), open: (bytes) => reader.open(bytes, pr, marker) });
    if (verdict !== 'retry') markers[marker.path] = { mtime: marker.mtime, passphrase: pr.passphrase, verdict };
    return verdict;
  }

  /**
   * The group a phone sends (hopmap docs/VIEWER-GROUP.md): { group, note } or null when it sends none.
   * group: readGroupFile, null for a file that this viewer does not know. note: 'older' or 'unreadable' when the file now on
   * the server was refused or does not open: group is then the last good content, if there is one.
   */
  async function readGroup(storeNode, pr) {
    const { passphrase } = pr, path = dirOf(pr.sealedPath) + '/' + GROUP_FILE;
    const file = storeNode && (storeNode.children || []).find((c) => c.path === path && c.type === 'file');
    if (!file) { delete groups[path]; return null; }
    const last = groups[path] && groups[path].passphrase === passphrase ? groups[path] : null;
    const mtime = file.mtime + '|' + (file.size ?? '');
    if (last && last.mtime === mtime) return last;
    const mark = reading[path] = {};
    let entry, keep = true;
    try {
      entry = { mtime, passphrase, group: readGroupFile(await openFile(file, pr)), note: '' };
    } catch (e) {
      keep = isFinal(e);
      entry = isNetworkError(e) ? last : { mtime, passphrase, group: last && last.group, note: isOlderCopy(e) ? 'older' : 'unreadable' };
    }
    if (reading[path] !== mark) return null; // forgotten meanwhile: nothing comes back
    delete reading[path];
    if (keep) groups[path] = entry;
    return entry;
  }

  return {
    openSealed, readDays, readMarker, readGroup,
    /** Forgets the groups only: of this phone, or of all. */
    forgetGroups: (dir) => { for (const c of [groups, reading]) { if (dir) dropDeviceCaches(dir, c); else for (const k of Object.keys(c)) delete c[k]; } },
    /** Forgets everything opened of a phone (CR-B4). */
    forget: (dir) => dropDeviceCaches(dir, ...all),
    /** Forgets its trace only. */
    forgetTrace: (dir) => dropDeviceCaches(dir, bases, deltas),
    /** Forgets every phone. */
    forgetAll: () => { for (const c of all) for (const k of Object.keys(c)) delete c[k]; },
  };
}
