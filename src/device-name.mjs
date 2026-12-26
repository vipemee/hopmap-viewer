/**
 * V-I1: the name of a phone, never its folder id when a name is known.
 * Pure helpers. Sources, best first: the sealed envelope (`env.device`: manufacturer + model, the
 * documented contract), then the status file (`status.device`, same shape, or a plain `status.deviceName`;
 * optional, assumed names), then the name remembered from an earlier session (the viewer keeps a
 * folder-id -> name map: a phone model is not location data). The id is the last resort.
 */

import { t as tx } from './i18n/index.mjs';

const text = (x) => (typeof x === 'string' ? x.trim() : '');

/** "Manufacturer Model" from a device block ({manufacturer, model}); '' when it has neither. */
export function modelName(device) {
  if (!device || typeof device !== 'object') return '';
  const man = text(device.manufacturer), mod = text(device.model);
  // do not repeat the maker when the model already starts with it ("Fairphone Fairphone 4")
  return (man && mod && mod.toLowerCase().startsWith(man.toLowerCase()) ? mod : [man, mod].filter(Boolean).join(' ')).trim();
}

/**
 * The best known name from the sources an opened phone offers, '' when there is none.
 * Contract (hopmap UPLOAD-LAYOUT 5 / STATUS-REPORT 2, DN3): the optional string `deviceName` (at most 40 characters,
 * absent when empty) is in the base envelope, in every delta and in status.sealed; it is taken from the NEWEST file
 * read: the status (already the highest seq), else the newest delta (by seq, else exportedAt), else the base.
 * Older phones have none of it: the older `device {manufacturer, model}` blocks, then nothing.
 */
export function nameFrom({ env, status, deltas } = {}) {
  return text(status && status.deviceName) || newestDeltaName(deltas) || text(env && env.deviceName)
    || modelName(env && env.device) || modelName(status && status.device) || '';
}

function newestDeltaName(deltas) {
  if (!Array.isArray(deltas)) return '';
  const key = (d) => (Number.isFinite(d && d.seq) ? d.seq : -1);
  const at = (d) => { const t = Date.parse(d && d.exportedAt); return Number.isFinite(t) ? t : 0; };
  const sorted = deltas.filter((d) => d && text(d.deviceName)).sort((a, b) => key(b) - key(a) || at(b) - at(a));
  return sorted.length ? text(sorted[0].deviceName) : '';
}

/** Folder id of a phone folder path ("HopMap/solo/<id>" -> "<id>"). */
export const idOf = (dir) => String(dir || '').split('/').filter(Boolean).pop() || String(dir || '');

/** Last resort, readable: "Phone (id ab12)" (the first 4 characters of the folder id), never the whole folder path. */
export function fallbackLabel(dir) {
  const id = idOf(dir).replace(/[^A-Za-z0-9]/g, '');
  return id ? tx('phone_fallback', { id: id.slice(0, 4) }) : tx('phone_fallback_plain');
}

/**
 * What to display for the folder `dir`: the name the owner gave in the viewer (`custom`, stored locally per
 * folder), else the name from the sources, else the remembered name, else a short readable label.
 */
export function displayName(dir, sources, remembered, custom) {
  return text(custom && custom[dir]) || nameFrom(sources) || text(remembered && remembered[dir]) || fallbackLabel(dir);
}

/** Where the shown name comes from, for the Advanced > Phones diagnostic. */
export function nameSource(dir, sources, remembered, custom) {
  if (text(custom && custom[dir])) return tx('namesrc_owner');
  if (nameFrom(sources)) return tx('namesrc_phone');
  if (text(remembered && remembered[dir])) return tx('namesrc_remembered');
  return tx('namesrc_none');
}

/** True when no real name is known for `dir` (the label is the fallback). */
export function isUnnamed(dir, sources, remembered, custom) {
  return !(text(custom && custom[dir]) || nameFrom(sources) || text(remembered && remembered[dir]));
}

/** The owner's name for `dir`: returns the updated map (an empty name removes it = back to the automatic name). */
export function setCustomName(custom, dir, name) {
  const n = text(name).replace(/\s+/g, ' ').slice(0, 60);
  const next = { ...(custom || {}) };
  if (n) next[dir] = n; else delete next[dir];
  return next;
}

/** Returns the remembered map updated with the name of `dir` (same object when nothing changed). */
export function remember(remembered, dir, sources) {
  const n = nameFrom(sources);
  if (!n || (remembered && remembered[dir] === n)) return remembered || {};
  return { ...(remembered || {}), [dir]: n };
}
