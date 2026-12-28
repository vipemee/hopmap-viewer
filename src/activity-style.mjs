/**
 * V-U0: the shared activity palette (hopmap docs/DAYS.md section 12 item 33; source of truth on the phone:
 * days/ActivityStyle.kt). Six families on the Okabe-Ito colour-blind-safe palette, hues adjusted in lightness so that every
 * colour has at least 3:1 contrast against the backgrounds of its theme and the six stay apart under protanopia,
 * deuteranopia and tritanopia (test/activity-style.test.mjs checks this against the viewer's own backgrounds).
 *
 * Rules (same as the phone): the slot is FIXED (a legend or a calendar cell lists the families in slot order, so an
 * activity can be read by position and not only by colour); the text label always stays next to a colour; a mode this table
 * does not know is `other`, never invented.
 *
 * `light` is for the light pages of the viewer (Days, Stats, the calendar), `dark` for dark surfaces (the dark sidebar
 * today, a dark mode later). Pure module: no DOM except applyPalette().
 */

import { t } from './i18n/index.mjs';

export const FAMILIES = [
  { slot: 0, id: 'walk',   base: '#009E73', light: '#008662', dark: '#08A177' },
  { slot: 1, id: 'run',    base: '#D55E00', light: '#833A00', dark: '#DD7C2F' },
  { slot: 2, id: 'bike',   base: '#0072B2', light: '#004C76', dark: '#7FB8D8' },
  { slot: 3, id: 'car',    base: '#E69F00', light: '#A97500', dark: '#ECB73F' },
  { slot: 4, id: 'public', base: '#CC79A7', light: '#915677', dark: '#CF80AB' },
  { slot: 5, id: 'other',  base: null,      light: '#4E4E4E', dark: '#BFBFBF' },
];
/* The title is read when shown: it follows the language. */
for (const f of FAMILIES) Object.defineProperty(f, 'title', { enumerable: true, get: () => t('family_' + f.id) });

/** The eight activities of the picker, in the phone's order (DAYS.md item 33). */
export const PICKER_MODES = ['walk', 'run', 'bike', 'vehicle', 'train', 'bus', 'tram', 'other'];

/**
 * V-FB6: the old words `car` and `other_vehicle`, still in days stored or uploaded before, are read as `vehicle`
 * everywhere (hopmap docs/DAYS.md section 2). Any other value is returned as it is.
 */
export const canonicalMode = (mode) => (mode === 'car' || mode === 'other_vehicle' ? 'vehicle' : mode);

const FAMILY_OF = {
  walk: 'walk', run: 'run', bike: 'bike',
  vehicle: 'car', // the family keeps its id (CSS --act-car); its title is "Vehicle"
  train: 'public', bus: 'public', tram: 'public',
  other: 'other', unknown: 'other',
};

const BY_ID = new Map(FAMILIES.map((f) => [f.id, f]));
const OTHER = BY_ID.get('other');

/** Family of an activity word (an effective mode); null, an unknown or a non-string word is `other`. */
export function familyOf(word) {
  const mode = canonicalMode(word);
  const id = typeof mode === 'string' && Object.prototype.hasOwnProperty.call(FAMILY_OF, mode) ? FAMILY_OF[mode] : 'other';
  return BY_ID.get(id) || OTHER;
}

export const familyById = (id) => BY_ID.get(id) || OTHER;
export const slotOf = (mode) => familyOf(mode).slot;

/** Hex colour of a family for a theme ('light' or 'dark'). */
export const colorOfFamily = (family, theme = 'light') => (theme === 'dark' ? family.dark : family.light);
export const colorOf = (mode, theme = 'light') => colorOfFamily(familyOf(mode), theme);

/** CSS custom properties of a theme: --act-walk ... --act-other. */
export function cssVars(theme = 'light') {
  return Object.fromEntries(FAMILIES.map((f) => ['--act-' + f.id, colorOfFamily(f, theme)]));
}

/** Puts the palette on a DOM element (default: the whole page); CSS uses var(--act-walk) etc. */
export function applyPalette(el, theme = 'light') {
  const root = el || (typeof document !== 'undefined' ? document.documentElement : null);
  if (!root) return;
  for (const [k, v] of Object.entries(cssVars(theme))) root.style.setProperty(k, v);
}
