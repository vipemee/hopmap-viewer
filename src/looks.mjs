/** How a phone looks on the map: its animal, its colours (src/style-assign.mjs decides who gets which), the colours of the activities. */
import { dirOf } from './store-loader.mjs';
import { resolveStyles, wishOf, joinedOf } from './style-assign.mjs';
import { t } from './i18n/index.mjs';
import { colorOf } from './activity-style.mjs';
import { app } from './state.mjs';
import { drawTraceSets } from './trace-view.mjs';
import { redrawOverlays, renderDeviceList } from './phones-ui.mjs';
import { appMode } from './views.mjs';

/* ---------- hop design: lily pads, dashed arcs, frog marker (hopmap/HOPMAP-ICON-CONCEPT.html) ---------- */

/* One look per phone: a different animal silhouette AND colour, so two phones are told apart even
 * without relying on colour (colour-blind users, small markers). Assigned by the phone's rank in the
 * sorted list of paired folders (stable while the set of paired phones does not change). */
export const DEVICE_STYLES = [
  { kind: 'frog',     name: t('animal_frog'),      fill: '#3cb371', stroke: '#1d6b42', arc: '#2e8b57', pad: '#5fae7a' },
  { kind: 'toad',     name: t('animal_toad'),      fill: '#d99a2b', stroke: '#8a5a07', arc: '#b9770e', pad: '#e3b95f' },
  { kind: 'tadpole',  name: t('animal_tadpole'),   fill: '#4a90c2', stroke: '#1f5f8b', arc: '#2b6a96', pad: '#82b6da' },
  { kind: 'treefrog', name: t('animal_treefrog'), fill: '#b565d9', stroke: '#6d2f8c', arc: '#8e44ad', pad: '#cb96e2' },
  // V-U2: the phone's eight looks (hopmap docs/STATUS-REPORT.md section 10): the same silhouettes again, each in another colour
  { kind: 'frog',     name: t('animal_frog_red'), fill: '#e06c5a', stroke: '#9a3426', arc: '#c4533f', pad: '#eba194' },
  { kind: 'toad',     name: t('animal_toad_teal'), fill: '#2fb5a5', stroke: '#16786d', arc: '#1f9486', pad: '#7fd3c8' },
  { kind: 'tadpole',  name: t('animal_tadpole_pink'), fill: '#e07aa8', stroke: '#9c3d6c', arc: '#c45a8b', pad: '#eda9c8' },
  { kind: 'treefrog', name: t('animal_treefrog_slate'), fill: '#7b8fa3', stroke: '#3f5266', arc: '#5d7288', pad: '#a9b8c6' },
];
export const REPLAY_STYLE = { kind: 'frog', fill: '#f2b705', stroke: '#a87b00' };

/**
 * A phone keeps its animal for good: the index is stored with its pairing (keychain) when it is paired.
 * V-U2: when the phone's position carries `hopmap_style` (and `hopmap_joined`), the clash rule of the contract decides (src/style-assign.mjs);
 * without these properties the stored animal stays. The viewer sends nothing.
 */
const payloadLook = new Map();   // dir -> { wish, joined } read from the latest position that carries them
export function deviceStyle(dir) {
  const entries = app.pairings.map((x) => {
    const d = dirOf(x.sealedPath), p = payloadLook.get(d);
    return { key: d, wish: p ? p.wish : null, joined: p ? p.joined : null, stored: Number.isInteger(x.style) ? x.style : undefined };
  });
  const idx = resolveStyles(entries, DEVICE_STYLES.length).get(dir);
  return DEVICE_STYLES[idx === undefined ? 0 : idx];
}

/** Reads `hopmap_style` / `hopmap_joined` from the newest position that has them; true when what the viewer knows changed. */
export function notePayloadLook(dir, features) {
  let best = null, bestTs = -Infinity;
  for (const f of features || []) {
    const pr = f && f.properties;
    if (!pr || (wishOf(pr) === null && joinedOf(pr) === null)) continue;
    const ts = Date.parse(pr.timestamp);
    const k = Number.isFinite(ts) ? ts : 0;
    if (k >= bestTs) { best = pr; bestTs = k; }
  }
  const next = best ? { wish: wishOf(best), joined: joinedOf(best) } : null;
  const prev = payloadLook.get(dir) || null;
  if ((prev && prev.wish) === (next && next.wish) && (prev && prev.joined) === (next && next.joined)) return false;
  if (next) payloadLook.set(dir, next); else payloadLook.delete(dir);
  return true;
}
export function redrawLooks() {
  redrawOverlays();
  renderDeviceList();
  // another phone's payload may change the look of the selected one (a clash): draw it again
  if (appMode === 'murena' && app.activeStore && app.sealedSets && app.mainDrawnStyle && deviceStyle(app.activeStore) !== app.mainDrawnStyle) drawTraceSets(app.sealedSets);
}

/** Gives every pairing without an animal the first free one (older saved pairings get theirs here). */
export function assignStyles(list) {
  const used = new Set(list.filter((x) => Number.isInteger(x.style)).map((x) => x.style % DEVICE_STYLES.length));
  for (const x of list) {
    if (Number.isInteger(x.style)) continue;
    let i = 0;
    while (used.has(i) && used.size < DEVICE_STYLES.length) i++;
    x.style = i % DEVICE_STYLES.length;
    used.add(x.style);
  }
}

/** Inner SVG of one animal, drawn in a -18 -14 36 32 box. */
function frogShapes(kind, f, st) {
  const eye = (x, y, r, pr) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff"/><circle cx="${x}" cy="${y}" r="${pr}" fill="#111"/>`;
  if (kind === 'toad') {
    return `<ellipse cx="0" cy="5" rx="16" ry="9" fill="${f}" stroke="${st}" stroke-width="2"/>
      <circle cx="-9" cy="-2" r="4.5" fill="${f}" stroke="${st}" stroke-width="2"/><circle cx="9" cy="-2" r="4.5" fill="${f}" stroke="${st}" stroke-width="2"/>
      ${eye(-9, -3, 2, 1)}${eye(9, -3, 2, 1)}
      <circle cx="-5" cy="6" r="1.8" fill="${st}" opacity=".55"/><circle cx="4" cy="8" r="1.8" fill="${st}" opacity=".55"/><circle cx="-11" cy="9" r="1.5" fill="${st}" opacity=".55"/><circle cx="10" cy="5" r="1.5" fill="${st}" opacity=".55"/>`;
  }
  if (kind === 'tadpole') {
    return `<path d="M2 4 Q6 -3 9 4 T 15 4" fill="none" stroke="${st}" stroke-width="4.5" stroke-linecap="round"/>
      <path d="M2 4 Q6 -3 9 4 T 15 4" fill="none" stroke="${f}" stroke-width="2" stroke-linecap="round"/>
      <circle cx="-6" cy="3" r="10" fill="${f}" stroke="${st}" stroke-width="2"/>
      ${eye(-10, -1, 2.8, 1.2)}${eye(-2, -1, 2.8, 1.2)}`;
  }
  if (kind === 'treefrog') {
    return `<ellipse cx="0" cy="5" rx="11" ry="8" fill="${f}" stroke="${st}" stroke-width="2"/>
      <circle cx="-6" cy="-5" r="6" fill="${f}" stroke="${st}" stroke-width="2"/><circle cx="6" cy="-5" r="6" fill="${f}" stroke="${st}" stroke-width="2"/>
      ${eye(-6, -5, 3.2, 1.7)}${eye(6, -5, 3.2, 1.7)}
      <circle cx="-13" cy="12" r="2.6" fill="#fff" fill-opacity=".85" stroke="${st}" stroke-width="1.4"/><circle cx="13" cy="12" r="2.6" fill="#fff" fill-opacity=".85" stroke="${st}" stroke-width="1.4"/>
      <circle cx="-7" cy="14.5" r="2.2" fill="#fff" fill-opacity=".85" stroke="${st}" stroke-width="1.4"/><circle cx="7" cy="14.5" r="2.2" fill="#fff" fill-opacity=".85" stroke="${st}" stroke-width="1.4"/>`;
  }
  return `<ellipse cx="0" cy="4" rx="14" ry="9" fill="${f}" stroke="${st}" stroke-width="2"/>
    <circle cx="-7" cy="-6" r="5" fill="${f}" stroke="${st}" stroke-width="2"/><circle cx="7" cy="-6" r="5" fill="${f}" stroke="${st}" stroke-width="2"/>
    ${eye(-7, -7, 2, 1)}${eye(7, -7, 2, 1)}`;
}

/** Inline SVG of a device's animal (sidebar list, map marker). */
export function frogSvg(style, w = 36, h = 32) {
  return `<svg width="${w}" height="${h}" viewBox="-18 -14 36 32" aria-hidden="true">${frogShapes(style.kind, style.fill, style.stroke)}</svg>`;
}

/** The map marker (Leaflet divIcon) for one device style. */
export function frogIcon(style = DEVICE_STYLES[0]) {
  return L.divIcon({ className: 'frog-icon', html: frogSvg(style), iconSize: [36, 32], iconAnchor: [18, 24], popupAnchor: [0, -22] });
}

export function setFrogHop(marker, on) {
  const el = marker && marker.getElement && marker.getElement();
  if (el) el.classList.toggle('hop', !!on);
}

/** Arc colours when "Colour hops by activity" is on: one per activity word of the phone (PHASES v1). `unknown` and a point without a
 *  label keep the neutral arc colour. walk, run, bike and vehicle use the shared activity palette (activity-style.mjs). */
export const ACTIVITY_COLORS = {
  walk: colorOf('walk'), run: colorOf('run'), bike: colorOf('bike'), vehicle: colorOf('vehicle'),
  rest: '#7a8794', parking: '#6a4c93',
};
