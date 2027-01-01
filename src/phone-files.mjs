/** The paired phones with their keys, the last listing of the workspace, and the way to open the phones' files (src/store-loader.mjs). */
import { dirOf, createStoreLoader } from './store-loader.mjs';
import { createSealReader, cleanSeen } from './seal-memory.mjs';
import * as Pair from './pairing.mjs';
import { dropDeviceCaches } from './unpair.mjs';
import { makeSerialRunner } from 'pond-desktop/once';
import { app } from './state.mjs';
import { apiFetch } from './page.mjs';
import { statusCache } from './watch-ui.mjs';

/* The phone app writes everything under this folder of the account (HopMap/solo/<deviceId>/,
 * HopMap/pairing/). Fixed: the phone hard-codes it, so a custom root could only break pairing. */
export const DAV_ROOT = 'HopMap';
export const SEALED_NAME = Pair.VIEWER_SEALED_NAME; // keystore.sealed.viewer, sealed by the phone for this desktop
export const sealReader = createSealReader({ onChange: (pr) => { if (app.pairings.includes(pr)) savePairings(); } });
export const copyState = {};    // V-I5: phone folder -> 'ok' | 'bad' (its saved key opened / failed to open the viewer copy)
export const pairingFor = (storePath) => app.pairings.find((x) => dirOf(x.sealedPath) === storePath) || null;
/** Writes the pairings as they are now, one write at a time: a late write never brings back a forgotten phone. */
export const savePairings = makeSerialRunner(async () => {
  if (!window.electronSecret) return;
  try {
    if (app.pairings.length) await window.electronSecret.set(JSON.stringify({ v: 3, pairings: app.pairings }));
    else await window.electronSecret.clear();
  } catch (e) { /* keychain unavailable: memory only */ }
});
/** What was opened of the phones' files (src/store-loader.mjs), and the way to open more. */
export const loader = createStoreLoader({ apiFetch, reader: sealReader });
/** Drops everything read from a phone's folder: files and status. */
export function forgetFiles(dir) { loader.forget(dir); dropDeviceCaches(dir, statusCache); }

/** Saved pairings from the OS keychain: { v: 3, pairings: [{ passphrase, sealedPath }] } (or the older single { v: 2, ... }). Anything else (a v1
 *  FindMe passphrase) cannot open a HopMap trace: the user pairs again. */
export function parseSavedPairing(value) {
  const ok = (x) => x && typeof x.passphrase === 'string' && typeof x.sealedPath === 'string';
  try {
    const j = JSON.parse(value);
    if (j && j.v === 3 && Array.isArray(j.pairings)) return j.pairings.filter(ok).map((x) => ({ passphrase: x.passphrase, sealedPath: x.sealedPath, style: Number.isInteger(x.style) ? x.style : undefined, seen: cleanSeen(x.seen) }));
    if (j && j.v === 2 && ok(j)) return [{ passphrase: j.passphrase, sealedPath: j.sealedPath }]; // single-phone format
  } catch (e) { /* not JSON: v1 */ }
  return [];
}
