/**
 * How long the page is frozen when a big trace opens (CR-I2), in the real app with a synthetic trace: about 25,000 points of a
 * fictitious commute around 10, 10. bench-trace.cjs measures the drawing of the hops alone.
 *
 *   npx electron scripts/bench-open.cjs [--days=30] [--runs=3] [--case=0|1]      (npm run build first)
 *
 * For each case, the median of the openings: `frozen` = the longest time without an answer of the page, `total` = from the click to the
 * end of the work, then what the time went to (CPU profile, functions inside others included).
 */
'use strict';

const fs = require('fs');
const { session, app } = require('electron');
const { inData, js, waitFor, openApp, main } = require('../test/e2e-app.cjs');

const days = Number(app.commandLine.getSwitchValue('days')) || 30;
const runsWanted = Number(app.commandLine.getSwitchValue('runs')) || 3;
const only = app.commandLine.getSwitchValue('case');
const LOOK_AT = ['drawTraceSets', 'toPtsLocal', 'computeRejectedCauses', 'buildRawNav', 'updateMomentControl', 'renderGeojsonBrowsable', 'renderPhases', 'phaseCards',
  'renderPhaseTimeline', 'addHopTrace', 'syncModeLayers', 'stepTo', 'fitBounds', 'bindTooltip', 'clearTrace', 'renderAnalysis', 'syncParking', '(program)', '(garbage collector)'];

function features(perturb = 0) {
  let seed = 42;
  const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const list = [];
  const HOUR = 3600000, home = [10, 10], work = [10.06, 10.09];
  const leg = (from, to, a, b, n, activity) => {
    for (let i = 0; i < n; i++) {
      const u = i / n, still = a === b ? 1e-4 : 0.001;
      list.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [a[1] + (b[1] - a[1]) * u + (r() - 0.5) * still, a[0] + (b[0] - a[0]) * u + (r() - 0.5) * still] },
        properties: { timestamp: new Date(from + (to - from) * u + perturb).toISOString(), accuracy_m: 6 + Math.round(r() * 100) / 10, provider: 'gps', src: 'gps', phases_version: 1, activity, phase_id: from, activity_conf: 90, movement: activity === 'still' ? 'stopped' : 'moving' } });
    }
  };
  for (let d = 0; d < days; d++) {
    const day = Date.UTC(2026, 0, 1) + d * 24 * HOUR;
    leg(day, day + 8 * HOUR, home, home, 120, 'still');
    leg(day + 8 * HOUR, day + 8.1 * HOUR, home, home, 60, 'walk');
    leg(day + 8.1 * HOUR, day + 8.4 * HOUR, home, work, 160, 'vehicle');
    leg(day + 8.4 * HOUR, day + 17 * HOUR, work, work, 220, 'still');
    leg(day + 17 * HOUR, day + 17.4 * HOUR, work, home, 160, 'vehicle');
    leg(day + 17.4 * HOUR, day + 24 * HOUR, home, home, 120, 'still');
  }
  return list;
}

/** Inclusive time of each function: a sample counts once for every function that is on its stack. */
function inclusive({ nodes, samples, timeDeltas }) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) for (const c of n.children || []) byId.get(c).parent = n.id;
  const stacks = new Map(), ms = {};
  const stack = (id) => {
    if (!stacks.has(id)) { const n = byId.get(id); stacks.set(id, new Set([n.callFrame.functionName, ...(n.parent ? stack(n.parent) : [])])); }
    return stacks.get(id);
  };
  samples.forEach((id, i) => { for (const f of stack(id)) ms[f] = (ms[f] || 0) + timeDeltas[i] / 1000; });
  return ms;
}

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

main('bench', async () => {
  const base = { app: { name: 'HopMap', version: '0', versionCode: 0 }, exportedAt: '2026-01-31T00:00:00Z', events: [] };
  const cases = { 'as from the phone (no raw)': { ...base, traceFiltered: features() }, 'backup with as many raw points': { ...base, traceFiltered: features(), traceRaw: features(500) } };
  const paths = Object.keys(cases).map((name, i) => { const p = inData(`case${i}.json`); fs.writeFileSync(p, JSON.stringify(cases[name])); return p; });
  fs.writeFileSync(inData('import-history.json'), JSON.stringify(paths));
  app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest((d, go) => go({ cancel: !/^(http:\/\/127\.0\.0\.1|devtools|data|blob|file)/.test(d.url) }))); // no map tiles
  const win = await openApp();
  await js(`document.getElementById('tabImport').click()`);
  await waitFor(`document.querySelectorAll('.hist-item').length === 2`, 'the files');
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('Profiler.enable');
  for (const [i, name] of Object.keys(cases).entries()) {
    if (only && only !== String(i)) continue;
    const runs = [];
    for (let k = 0; k < runsWanted; k++) {
      await dbg.sendCommand('Profiler.start');
      const r = await js(`(async () => {
        const status = document.getElementById('davStatus'); status.textContent = '';
        const t0 = performance.now(); let last = t0, frozen = 0, quiet = 0;
        [...document.querySelectorAll('.hist-item')].find((b) => b.dataset.path === ${JSON.stringify(paths[i])}).click();
        // The end: the trace is there, and the page answered at once for 300 ms.
        while (true) {
          await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; setTimeout(() => c.port2.postMessage(0), 4); });
          const now = performance.now(), gap = now - last; last = now;
          if (gap > frozen) frozen = gap;
          if (gap > 50) quiet = now;
          if (/backup|points/i.test(status.textContent) && document.querySelector('.frog-icon') && now - quiet > 300) return { frozen, total: quiet - t0, nodes: document.querySelectorAll('*').length };
          if (now - t0 > 60000) return { frozen, total: NaN, nodes: 0 };
        }
      })()`);
      const { profile } = await dbg.sendCommand('Profiler.stop');
      runs.push({ ...r, ms: inclusive(profile) });
    }
    console.log(`\n${name}: ${cases[name].traceFiltered.length} points, ${(cases[name].traceRaw || []).length} raw`);
    console.log(`  frozen ${Math.round(median(runs.map((r) => r.frozen)))} ms, total ${Math.round(median(runs.map((r) => r.total)))} ms, ${runs.at(-1).nodes} page elements`);
    for (const [f, ms] of LOOK_AT.map((f) => [f, median(runs.map((r) => r.ms[f] || 0))]).sort((a, b) => b[1] - a[1])) if (ms >= 5) console.log(`  ${String(Math.round(ms)).padStart(6)} ms  ${f}`);
    const then = await js(`(async () => {
      const painted = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
      const timed = async (f) => { const t = performance.now(); f(); await painted(); return Math.round(performance.now() - t); };
      const step = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      const out = { step: await timed(step), raw: await timed(() => document.getElementById('modeRaw').click()) };
      document.getElementById('modeFiltered').click(); await painted();
      const text = document.getElementById('geojsonSection');
      out.open = await timed(() => { text.open = true; });
      out.stepOpen = await timed(step);
      text.open = false;
      return out;
    })()`);
    console.log(`  then: one arrow key ${then.step} ms; Raw shown ${then.raw} ms; the GeoJSON text opened ${then.open} ms, one arrow key with it ${then.stepOpen} ms`);
  }
});
