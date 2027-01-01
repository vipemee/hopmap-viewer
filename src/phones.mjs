/**
 * V-I5: which phones the viewer lists and which ones count as "paired". Pure, no DOM.
 *
 * Two sources are never to be confused:
 *  - the server: the phone folders found by the last successful scan (what exists now);
 *  - the keychain: the saved pairings (what this desktop remembers).
 * A phone entry is built from the FOLDERS. A saved pairing whose folder is not on the server is "gone" (shown once, with
 * a Forget button; never forgotten silently on a scan alone). "Paired" means: a saved pairing AND a viewer copy listed in
 * the folder AND a copy that its key has not been seen failing to open.
 */

import { t } from './i18n/index.mjs';

export const STATE = {
  PAIRED: 'paired',             // pairing + copy listed + key opens it (or not tried yet)
  NOT_PAIRED: 'not_paired',     // a folder, no saved pairing
  COPY_MISSING: 'copy_missing', // a saved pairing, the folder is there, but it holds no viewer copy
  KEY_STALE: 'key_stale',       // a saved pairing, a copy, but the key no longer opens it
  GONE: 'gone',                 // a saved pairing, the folder is not on the server any more
};

/**
 * @param {object} o
 * @param {{dir:string, hasCopy:boolean}[]} o.folders  phone folders of the last successful scan
 * @param {string[]} o.pairingDirs                     folders of the saved pairings
 * @param {Object<string,string>} [o.copyState]        dir -> 'ok' | 'bad' (the key opened / failed to open the copy)
 * @param {boolean} [o.scanOk]                         the scan succeeded (false: offline, nothing can be called "gone")
 * @param {string[]} [o.minimumDirs]                   phones that send no viewer copy (V-M1): a missing one is normal
 * @returns {{dir:string, state:string, pairing:boolean, copyListed:boolean|null, copyReadable:boolean|null, paired:boolean}[]}
 *   folders first (in the order given), then the gone pairings
 */
export function classifyPhones({ folders = [], pairingDirs = [], copyState = {}, scanOk = true, minimumDirs = [] } = {}) {
  const pairs = new Set(pairingDirs);
  const seen = new Set();
  const out = [];
  for (const f of folders) {
    if (!f || seen.has(f.dir)) continue;
    seen.add(f.dir);
    const pairing = pairs.has(f.dir);
    const cs = copyState[f.dir];
    const copyReadable = f.hasCopy ? (cs === 'ok' ? true : cs === 'bad' ? false : null) : false;
    let state = STATE.NOT_PAIRED;
    if (pairing) state = !f.hasCopy ? (minimumDirs.includes(f.dir) ? STATE.PAIRED : STATE.COPY_MISSING) : cs === 'bad' ? STATE.KEY_STALE : STATE.PAIRED;
    out.push({ dir: f.dir, state, pairing, copyListed: !!f.hasCopy, copyReadable, paired: state === STATE.PAIRED });
  }
  for (const d of pairingDirs) {
    if (seen.has(d)) continue;
    seen.add(d);
    // offline or never scanned: we do not know, so the pairing is not called gone (it keeps its old behaviour)
    out.push({ dir: d, state: scanOk ? STATE.GONE : STATE.PAIRED, pairing: true, copyListed: scanOk ? false : null, copyReadable: null, paired: !scanOk });
  }
  return out;
}

/** Short folder id for display: the first 8 characters of the last path element. */
export function shortId(dir) {
  const id = String(dir || '').split('/').filter(Boolean).pop() || '';
  return id.slice(0, 8);
}

/** One plain line per phone for the Advanced > Phones diagnostic (the owner can paste it instead of a screenshot). */
export function diagnosticLine(entry, nameSource) {
  const yn = (v) => t(v === true ? 'diag_yes' : v === false ? 'diag_no' : 'diag_unknown');
  return t('diag_line', { id: shortId(entry.dir), state: entry.state, pairing: yn(entry.pairing), listed: yn(entry.copyListed), readable: yn(entry.copyReadable), source: nameSource || 'none' });
}
