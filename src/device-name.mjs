/**
 * V-I1: the name of a phone, never its folder id when a name is known.
 * Pure helpers. Sources, best first: the sealed envelope (`env.device`: manufacturer + model, the
 * documented contract), then the status file (`status.device`, same shape, or a plain `status.deviceName`;
 * optional, assumed names), then the name remembered from an earlier session (the viewer keeps a
 * folder-id -> name map: a phone model is not location data). The id is the last resort.
 */

const text = (x) => (typeof x === 'string' ? x.trim() : '');

/** "Manufacturer Model" from a device block ({manufacturer, model}); '' when it has neither. */
export function modelName(device) {
  if (!device || typeof device !== 'object') return '';
  const man = text(device.manufacturer), mod = text(device.model);
  // do not repeat the maker when the model already starts with it ("Fairphone Fairphone 4")
  return (man && mod && mod.toLowerCase().startsWith(man.toLowerCase()) ? mod : [man, mod].filter(Boolean).join(' ')).trim();
}

/** The best known name from the sources an opened phone offers, '' when there is none. */
export function nameFrom({ env, status } = {}) {
  return modelName(env && env.device) || modelName(status && status.device) || text(status && status.deviceName) || '';
}

/** Folder id of a phone folder path ("HopMap/solo/<id>" -> "<id>"). */
export const idOf = (dir) => String(dir || '').split('/').filter(Boolean).pop() || String(dir || '');

/** What to display for the folder `dir`: name from the sources, else the remembered name, else the id. */
export function displayName(dir, sources, remembered) {
  return nameFrom(sources) || text(remembered && remembered[dir]) || idOf(dir);
}

/** Returns the remembered map updated with the name of `dir` (same object when nothing changed). */
export function remember(remembered, dir, sources) {
  const n = nameFrom(sources);
  if (!n || (remembered && remembered[dir] === n)) return remembered || {};
  return { ...(remembered || {}), [dir]: n };
}
