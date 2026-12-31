/**
 * Unpair and "Delete all my trace" (hopmap docs/UPLOAD-LAYOUT.md section 5.1, owner decision 3A,
 * viewer CR-X1 and CR-XA CR-X2). Pure helpers: no DOM, no network, no crypto.
 *
 *  - The phone unpairs this desktop by writing `viewer-unpaired.sealed` in its device folder, sealed with
 *    the passphrase P being forgotten, content { v: 1, kind: "hopmap-viewer-unpaired", unpairedAt }.
 *    Only the holder of P can write a marker that opens with P: the server cannot forge an unpair, and a
 *    marker left from an earlier pairing never opens with a new P (every pairing makes a new random P).
 *  - "Delete all my trace" keeps the pairing and writes an EMPTY base (filtered: []): a normal base.
 *  - A missing base (404) is NOT an unpair any more (it was, before 3A): phones up to 0.1.0-beta36 unpair
 *    without a marker, so for them the user forgets the phone by hand ("Forget this phone").
 * Forgetting a phone's key is destructive, so it never happens on a network error, a 5xx, a listing
 * failure, a marker that does not open with P, or a base that fails to decrypt.
 */

import { isOlderCopy } from './seal-memory.mjs';

export const UNPAIR_MARKER = 'viewer-unpaired.sealed';
export const UNPAIR_KIND = 'hopmap-viewer-unpaired';

/** A decrypted marker envelope says "unpaired"? (kind must match; v 1 or later; unknown fields ignored.) */
export function isUnpairMarker(env) {
  if (!env || typeof env !== 'object' || env.kind !== UNPAIR_KIND) return false;
  return env.v === undefined || (Number.isInteger(env.v) && env.v >= 1);
}

/**
 * Reads one listed marker.
 * @param {object} o
 * @param {() => Promise<Uint8Array>} o.fetchBytes downloads the marker (rejects on any HTTP or network error)
 * @param {(bytes: Uint8Array) => Promise<object>} o.open unseals it with the stored P (rejects when it does not open)
 * @returns {Promise<'unpaired'|'leftover'|'retry'>} 'unpaired': opens with P and says so (rule 1);
 *   'leftover': does not open with P, or another kind (rule 2: ignore, no error); 'retry': could not be read
 *   (network, 5xx, gone meanwhile) or refused as an older copy: decide at the next refresh (rule 5).
 */
export async function checkUnpairMarker({ fetchBytes, open }) {
  let bytes;
  try { bytes = await fetchBytes(); } catch (e) { return 'retry'; }
  let env;
  try { env = await open(bytes); } catch (e) { return isOlderCopy(e) ? 'retry' : 'leftover'; }
  return isUnpairMarker(env) ? 'unpaired' : 'leftover';
}

/** The keys of a path-keyed cache (object or Map) that belong to a device folder. */
export function keysUnder(cache, dir) {
  const keys = cache instanceof Map ? [...cache.keys()] : Object.keys(cache);
  const prefix = dir + '/';
  return keys.filter((k) => k === dir || k.startsWith(prefix));
}

/** Deletes every entry of these path-keyed caches (objects or Maps) under a device folder (rule 1: forget). */
export function dropDeviceCaches(dir, ...caches) {
  for (const c of caches) {
    for (const k of keysUnder(c, dir)) { if (c instanceof Map) c.delete(k); else delete c[k]; }
  }
}

/**
 * Rule 4 (and section 5): the delta cache entries of a device whose baseId differs from the base just read.
 * `parseName` is trace-merge's parseDeltaName. A base without baseId drops every cached delta of the device.
 */
export function staleDeltaKeys(cache, dir, baseId, parseName) {
  const prefix = dir + '/viewer-delta/';
  return Object.keys(cache).filter((k) => {
    if (!k.startsWith(prefix)) return false;
    const id = parseName(k.slice(prefix.length));
    return !id || baseId == null || id.baseId !== String(baseId);
  });
}
