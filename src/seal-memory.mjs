/**
 * Seal version 2, reader side (docs/SEAL-V2.md section 3): an older copy of a file is refused.
 *
 * For each pairing and file name the viewer remembers the highest generation of a file that OPENED. The memory is the
 * `seen` field of the pairing itself ({ name: generation as decimal text }), so it is saved, and forgotten, with the
 * passphrase: there is no other place to clean. No DOM, no network.
 */
import { openSeal } from './decrypt.js';
import { parseDeltaName, DELTA_DIR } from './trace-merge.mjs';
import { GROUP_FILE } from './group.mjs';
import { t } from './i18n/index.mjs';

const BASE_NAME = 'keystore.sealed.viewer';
/** Never written in version 1 (hopmap docs/VIEWER-GROUP.md): such a file has neither its name nor its generation, so it is refused. */
const V2_ONLY = new Set([GROUP_FILE]);

/** The file opens with the key of this pairing, but it is older than one already opened (or version 1 after version 2). */
export class OlderCopyError extends Error {
  constructor() { super(t('older_copy')); this.name = 'OlderCopyError'; }
}
export const isOlderCopy = (e) => !!e && e.name === 'OlderCopyError';

const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
/** Version of a listed file, as far as the listing tells. */
export const stampOf = (file) => file.mtime + '|' + (file.size ?? '');

/** The memory read back from the store: only well-formed entries; undefined when there is none. */
export function cleanSeen(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return undefined;
  const ok = Object.entries(x).filter(([, g]) => typeof g === 'string' && /^\d{1,20}$/.test(g));
  return ok.length ? Object.fromEntries(ok) : undefined;
}

/** Checks an opened file against the memory of its pairing and records it. Synchronous: two opens cannot interleave
 *  here. Throws OlderCopyError; returns true when the memory changed. */
export function admit(pairing, name, { version, gen, env }) {
  const known = pairing.seen && Object.hasOwn(pairing.seen, name) ? BigInt(pairing.seen[name]) : null;
  if (version < 2) {
    if (known !== null || V2_ONLY.has(name)) throw new OlderCopyError();
    return false;
  }
  if (known !== null && gen < known) throw new OlderCopyError();
  let changed = known === null || gen > known;
  const seen = { ...pairing.seen, [name]: String(gen) };
  if (name === BASE_NAME) {
    // The deltas of other bases are never read again (this base cannot go back): their names need no memory.
    for (const k of Object.keys(seen)) {
      if (!k.startsWith(DELTA_DIR + '/')) continue;
      const id = parseDeltaName(k.slice(DELTA_DIR.length + 1));
      if (!id || env.baseId == null || id.baseId !== String(env.baseId)) { delete seen[k]; changed = true; }
    }
  }
  if (changed) pairing.seen = seen;
  return changed;
}

/**
 * Opens the sealed files of a phone folder, with the memory above.
 * A pairing is { passphrase, sealedPath, seen? }; a file is a node of the listing { path, mtime, size }.
 * onChange(pairing): the memory of this pairing changed, save it.
 */
export function createSealReader({ onChange = () => {} } = {}) {
  const refused = new Map(); // path -> { stamp, pairing } of the older copies now on the server
  return {
    async open(bytes, pairing, file) {
      const dir = dirOf(pairing.sealedPath);
      if (!file.path.startsWith(dir + '/')) throw new Error('file of another folder');
      const name = file.path.slice(dir.length + 1);
      const opened = await openSeal(bytes, pairing.passphrase, { name, deviceId: dir.slice(dir.lastIndexOf('/') + 1) });
      try {
        if (admit(pairing, name, opened)) onChange(pairing);
      } catch (e) {
        if (name !== GROUP_FILE) refused.set(file.path, { stamp: stampOf(file), pairing }); // the Group section says it itself
        throw e;
      }
      refused.delete(file.path);
      return opened.env;
    },
    /** ' ' + the message when a file now listed in this folder was refused as older, else ''. */
    olderNote(pairing, node) {
      const hit = (n) => {
        const r = refused.get(n.path);
        return (!!r && r.pairing === pairing && r.stamp === stampOf(n)) || (n.children || []).some(hit);
      };
      return node && hit(node) ? ' ' + t('older_copy') : '';
    },
  };
}
