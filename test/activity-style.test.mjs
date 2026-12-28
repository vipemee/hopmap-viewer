/**
 * V-U0: the shared activity palette (hopmap docs/DAYS.md section 12 item 33).
 * - the table equals the contract (same hex values as days/ActivityStyle.kt),
 * - every family has at least 3:1 contrast against the viewer's OWN backgrounds read from public/style.css, in both themes,
 * - the six families stay apart under normal vision and protanopia, deuteranopia, tritanopia (Machado 2009 simulation,
 *   CIE76 colour difference >= 10 between any two), like the phone's ActivityStyleTest.
 */
import assert from 'assert';
import fs from 'fs';
import { FAMILIES, PICKER_MODES, familyOf, colorOf, slotOf, familyById, cssVars } from '../src/activity-style.mjs';

// ---- the contract table (DAYS.md item 33)
const CONTRACT = [
  ['walk', '#008662', '#08A177'], ['run', '#833A00', '#DD7C2F'], ['bike', '#004C76', '#7FB8D8'],
  ['car', '#A97500', '#ECB73F'], ['public', '#915677', '#CF80AB'], ['other', '#4E4E4E', '#BFBFBF'],
];
assert.deepStrictEqual(FAMILIES.map((f) => [f.id, f.light, f.dark]), CONTRACT);
assert.deepStrictEqual(FAMILIES.map((f) => f.slot), [0, 1, 2, 3, 4, 5]);
assert.strictEqual(new Set(FAMILIES.map((f) => f.light)).size, 6);
assert.strictEqual(new Set(FAMILIES.map((f) => f.dark)).size, 6);

// ---- mapping of the eight activities, the old car words are vehicle, unknown is other
assert.deepStrictEqual(PICKER_MODES, ['walk', 'run', 'bike', 'vehicle', 'train', 'bus', 'tram', 'other']);
assert.deepStrictEqual(PICKER_MODES.map(slotOf), [0, 1, 2, 3, 4, 4, 4, 5]);
assert.strictEqual(colorOf('vehicle'), colorOf('car'));
assert.strictEqual(colorOf('vehicle'), colorOf('other_vehicle'));       // V-FB6: moved from the grey family to the orange one
assert.strictEqual(colorOf('other_vehicle', 'dark'), '#ECB73F');
assert.strictEqual(colorOf('train', 'dark'), colorOf('tram', 'dark'));
for (const bad of ['unknown', 'hoverboard', '', null, undefined, 42, {}, '__proto__', 'constructor', 'toString']) {
  assert.strictEqual(familyOf(bad).id, 'other', 'unknown mode is other: ' + String(bad));
}
assert.strictEqual(familyById('nope').id, 'other');
assert.deepStrictEqual(Object.keys(cssVars('light')), ['--act-walk', '--act-run', '--act-bike', '--act-car', '--act-public', '--act-other']);
assert.strictEqual(cssVars('dark')['--act-bike'], '#7FB8D8');

// ---- maths (same as the phone test)
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linear = (h) => hex(h).map(lin);
const luminance = (h) => { const [r, g, b] = linear(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const IDENTITY = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
// Machado, Oliveira and Fernandes 2009, severity 1.0, applied in linear RGB.
const PROTAN = [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]];
const DEUTAN = [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]];
const TRITAN = [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]];

const simulate = (h, m) => { const l = linear(h); return m.map((row) => Math.min(1, Math.max(0, row[0] * l[0] + row[1] * l[1] + row[2] * l[2]))); };
function lab(rgb) {
  const x = 0.4124 * rgb[0] + 0.3576 * rgb[1] + 0.1805 * rgb[2];
  const y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const z = 0.0193 * rgb[0] + 0.1192 * rgb[1] + 0.9505 * rgb[2];
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x / 0.95047), fy = f(y), fz = f(z / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const deltaE = (a, b, m) => { const p = lab(simulate(a, m)), q = lab(simulate(b, m)); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };

const MIN_CONTRAST = 3.0; // WCAG level for graphical objects
const MIN_DELTA_E = 10.0; // CIE76; above 2.3 is just noticeable, 10 is clearly apart

// ---- the viewer's own backgrounds, read from public/style.css (:root custom properties)
const css = fs.readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const token = (name) => {
  const m = new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})').exec(css);
  assert.ok(m, 'custom property --' + name + ' not found in style.css');
  return m[1];
};
// Light pages (Days, Stats, the calendar and its cards, the grey track of a Stats bar) and the dark pond sidebar.
const LIGHT_BG = { page: token('bg'), card: token('surface'), card2: token('surface-2'), track: token('g-100'), pad: token('g-200') };
const DARK_BG = { sidebar: token('g-900'), sidebarInput: token('g-950'), sidebarRaised: token('g-800') };
LIGHT_BG.white = '#ffffff';

{
  let worst = Infinity;
  for (const [theme, bgs] of [['light', LIGHT_BG], ['dark', DARK_BG]]) {
    for (const f of FAMILIES) for (const [bn, bg] of Object.entries(bgs)) {
      const c = contrast(f[theme], bg);
      worst = Math.min(worst, c);
      assert.ok(c >= MIN_CONTRAST, `${f.id} ${theme} against ${bn} ${bg}: ${c.toFixed(2)}:1`);
    }
  }
  console.log(`contrast of the six families against the viewer's backgrounds (light pages, dark sidebar): worst ${worst.toFixed(2)}:1 >= 3:1`);
}

{
  const sims = { normal: IDENTITY, protanopia: PROTAN, deuteranopia: DEUTAN, tritanopia: TRITAN };
  for (const theme of ['light', 'dark']) for (const [name, m] of Object.entries(sims)) {
    let worst = Infinity, pair = '';
    for (let i = 0; i < FAMILIES.length; i++) for (let j = i + 1; j < FAMILIES.length; j++) {
      const d = deltaE(FAMILIES[i][theme], FAMILIES[j][theme], m);
      if (d < worst) { worst = d; pair = FAMILIES[i].id + '/' + FAMILIES[j].id; }
      assert.ok(d >= MIN_DELTA_E, `${FAMILIES[i].id} vs ${FAMILIES[j].id} under ${name} (${theme}): dE ${d.toFixed(1)}`);
    }
    console.log(`distinguishable under ${name} (${theme}): closest pair ${pair}, dE ${worst.toFixed(1)} >= 10`);
  }
}

// ---- the simulation itself behaves (a test that cannot fail proves nothing)
{
  for (const m of [PROTAN, DEUTAN, TRITAN]) {
    const s = simulate('#808080', m);
    assert.ok(Math.abs(s[0] - s[1]) < 0.02 && Math.abs(s[1] - s[2]) < 0.02, 'a grey stays grey');
  }
  const base = deltaE('#D55E00', '#009E73', IDENTITY);
  assert.ok(base > 40, 'vermillion and green are far apart for normal vision');
  assert.ok(deltaE('#D55E00', '#009E73', DEUTAN) < base, 'and closer for a deuteranope');
  // a palette that really is confusable must fail the same check (guards the threshold)
  assert.ok(deltaE('#FF0000', '#FF0505', IDENTITY) < MIN_DELTA_E, 'two near colours fail the distance rule');
  assert.ok(contrast('#FFFFFF', '#FDFDFD') < MIN_CONTRAST, 'two near colours fail the contrast rule');
}

console.log('activity-style.test: all OK');
