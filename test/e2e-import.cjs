/**
 * CR-S2: a hostile import. Every text of the files below holds markup; none of it may become an element of the page,
 * in the panels, the pages, the map tooltips and the popups.
 *
 *   npx electron test/e2e-import.cjs
 */
'use strict';

const fs = require('fs');
const { inData, js, waitFor, sleep, openApp, main, ok } = require('./e2e-app.cjs');

const X = '<i class=pwn>x</i>'; // short: some values are cut at 40 characters
const T0 = Date.UTC(2026, 11, 7, 10);
const point = (i, more = {}) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [10 + i / 1000, 10, X] },
  properties: {
    timestamp: new Date(T0 + i * 60000).toISOString(), accuracy_m: 8 + i, provider: X, src: X + i, movement: X, gap_reason: X, gap_movement: X,
    activity: i % 2 ? X : 'walk', phase_id: T0, activity_conf: X, refined: X, last_fix_ts: X, hopmap_style: X, [X]: X, nested: { [X]: X }, ...more,
  },
});
const broken = [ // left out, never drawn
  { type: 'Feature', geometry: { type: 'Point', coordinates: [X, X] }, properties: { timestamp: X } },
  { type: 'Feature', geometry: { type: 'Point', coordinates: X }, properties: X },
];
const points = [...broken, ...[0, 1, 2, 3].map((i) => point(i)), point(4, { accuracy_m: X }), point(5, { timestamp: X, replaced_timestamp: X })];
const files = {
  'trace.geojson': { type: 'FeatureCollection', features: points },
  'backup.json': {
    app: { name: 'HopMap', version: X, versionCode: X }, exportedAt: X,
    device: { manufacturer: X, model: X, android: X, sdkInt: X, totalRamMb: X, cores: X },
    settings: { retentionDays: X, intervalVehicle: X, intervalWalking: X, intervalStopped: X, recordingActive: X },
    sensors: { count: X, names: [X] }, locationProviders: [{ name: X + 'gps', enabled: true }],
    events: [{ ts: new Date(T0 + 1000).toISOString(), type: X, detail: X }, { timestamp: X, event: 'alarm_wake' + X, detail: X }],
    diagnosticLog: X, traceFiltered: points.slice(0, 5), traceRaw: [...points, point(7, { provisional: true }), point(8)],
  },
};

/** Goes through all that shows a value: each tooltip, popup, point and page. Returns the texts seen on the map. */
const look = `(async () => {
  const soon = () => new Promise((r) => setTimeout(r, 30));
  const bad = [], seen = new Set();
  const check = (where) => { if (document.querySelector('.pwn')) { bad.push(where); document.querySelectorAll('.pwn').forEach((e) => e.remove()); } };
  const tips = async (where) => {
    for (const el of [...document.querySelectorAll('#map .leaflet-interactive')]) {
      const b = el.getBoundingClientRect();
      const at = { bubbles: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2 };
      el.dispatchEvent(new MouseEvent('mouseover', at));
      document.querySelectorAll('.leaflet-tooltip').forEach((e) => seen.add(e.textContent));
      check(where + ' tooltip');
      el.dispatchEvent(new MouseEvent('mouseout', at));
      if (el.classList.contains('leaflet-marker-icon')) { el.click(); await soon(); document.querySelectorAll('.leaflet-popup-content').forEach((e) => seen.add(e.textContent)); check(where + ' popup'); }
    }
  };
  check('import');
  for (const mode of ['modeFiltered', 'modeRaw']) {
    document.getElementById(mode).click(); await soon();
    for (let n = 0; n < 12; n++) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); check(mode + ' point'); }
    await tips(mode);
    document.querySelector('.phase-mini')?.click(); await soon(); check(mode + ' phase'); await tips(mode + ' phase');
    document.getElementById('phaseResetBtn')?.click();
  }
  document.getElementById('geojsonSection').open = true; await soon(); check('GeoJSON text');
  if (!document.getElementById('geojsonRaw').textContent.includes('pwn')) bad.push('the GeoJSON text is empty');
  if (document.querySelectorAll('.gj-point.active').length !== 1) bad.push('the selected point is not marked in the GeoJSON text');
  for (const v of ['viewPhases', 'viewDays', 'viewStats', 'viewAnalysis', 'viewMap']) { document.getElementById(v).click(); await soon(); check(v); }
  document.getElementById('advCompareBtn').click(); await soon(); check('compare');
  document.getElementById('viewMap').click();
  return { bad, seen: [...seen] };
})()`;

main('hostile import', async () => {
  const paths = Object.keys(files).map(inData);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(inData(name), JSON.stringify(content));
  fs.writeFileSync(inData('import-history.json'), JSON.stringify(paths));
  await openApp();
  await js(`document.getElementById('tabImport').click()`);
  for (const p of paths) {
    await waitFor(`document.querySelectorAll('.hist-item').length === ${paths.length}`, 'the recent imports');
    await js(`document.getElementById('davStatus').textContent = ''; [...document.querySelectorAll('.hist-item')].find((b) => b.dataset.path === ${JSON.stringify(p)}).click()`);
    await waitFor(`!!document.querySelector('.frog-icon') && document.getElementById('davStatus').textContent !== ''`, 'the trace of ' + p);
    const { bad, seen } = await js(look);
    if (bad.length) throw new Error('markup of the file became part of the page: ' + [...new Set(bad)].join(', '));
    if (!seen.some((text) => text.includes('class=pwn'))) throw new Error('the tooltips were not looked at: ' + JSON.stringify(seen));
    ok(p.split(/[\\/]/).pop() + ': shown as text everywhere (' + seen.length + ' map texts looked at)');
  }

  // The display settings kept on this computer are there again after a start.
  await js(`{ const d = document.getElementById('parkMergeM'); d.value = '75'; d.onchange(); setTimeout(() => location.reload(), 50); }`);
  await sleep(500);
  await waitFor(`document.readyState === 'complete' && document.querySelectorAll('.hist-item').length && document.getElementById('parkMergeM').value === '75'`, 'the parking distance kept', 15000);
  ok('display settings kept after a start');
});
