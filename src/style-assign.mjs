/**
 * V-U2: which of the eight looks (animal silhouette AND colour) each phone is drawn with.
 * Pure. Contract: hopmap docs/STATUS-REPORT.md section 10, mirror of the phone's StyleAssignment.resolve.
 *
 * A phone may announce a wish (`hopmap_style`, integer 0..7) and the moment it joined (`hopmap_joined`, epoch ms) in the properties
 * of its position. Old phones send neither: the reader then keeps its own (stored / automatic) look for them.
 * The rule is the same for every reader: order the phones by `hopmap_joined` ascending (absent = last), ties by key;
 * 1. wishes, in that order: granted when no earlier phone has the style;
 * 2. the others (no wish, or a lost clash) keep their stored style when it is still free;
 * 3. the rest take the first free style; all eight used: a style is reused.
 */

export const STYLE_COUNT = 8;

/** The wish of a position's properties, or null (absent, not an integer number, outside 0..7 = no wish). */
export function wishOf(props, count = STYLE_COUNT) {
  const v = props && typeof props === 'object' ? props.hopmap_style : undefined;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < count ? v : null;
}

/** When the phone joined (epoch ms, positive finite number), or null (absent, junk = counts as last). */
export function joinedOf(props) {
  const v = props && typeof props === 'object' ? props.hopmap_joined : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

const inRange = (x, count) => (Number.isInteger(x) && x >= 0 && x < count ? x : null);

/**
 * @param entries [{ key, wish (0..7 or null), joined (ms or null), stored (the reader's own style or undefined) }]
 * @returns Map key -> style index 0..count-1, one per entry
 */
export function resolveStyles(entries, count = STYLE_COUNT) {
  const order = [...entries].sort((a, b) => {
    const ja = a.joined ?? Infinity, jb = b.joined ?? Infinity;
    if (ja !== jb) return ja < jb ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  const result = new Map();
  const taken = new Set();
  for (const e of order) {
    const w = inRange(e.wish, count);
    if (w !== null && !taken.has(w)) { result.set(e.key, w); taken.add(w); }
  }
  for (const e of order) {
    if (result.has(e.key)) continue;
    const keep = inRange(e.stored, count);
    if (keep !== null && !taken.has(keep)) { result.set(e.key, keep); taken.add(keep); }
  }
  for (const e of order) {
    if (result.has(e.key)) continue;
    let idx = -1;
    for (let i = 0; i < count; i++) if (!taken.has(i)) { idx = i; break; }
    if (idx < 0) idx = result.size % count;
    result.set(e.key, idx);
    taken.add(idx);
  }
  return result;
}
