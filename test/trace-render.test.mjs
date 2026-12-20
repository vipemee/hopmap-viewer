// CR-B12: a long hop whose two ends are outside the view is still drawn when it crosses the view.
import assert from 'assert';
import { visibleParts, activitiesOf, addHopTrace } from '../src/trace-render.mjs';
import { resolveLabels } from '../src/phases.mjs';
import { feat, base, oldBase } from './fixtures-phases.mjs';

// View: lat 0..1, lon 0..1. Points on a line of latitude 0.5.
const view = { s: 0, n: 1, w: 0, e: 1 };
const inView = (p) => p.lat >= view.s && p.lat <= view.n && p.lon >= view.w && p.lon <= view.e;
const segInView = (a, b) => !(Math.max(a.lat, b.lat) < view.s || Math.min(a.lat, b.lat) > view.n ||
  Math.max(a.lon, b.lon) < view.w || Math.min(a.lon, b.lon) > view.e);
const P = (lon, lat = 0.5) => ({ lon, lat });

{
  // A train: one point far west, the next far east; the screen is in between.
  const run = [P(-10), P(-9), P(9), P(10)];
  const { parts, vis } = visibleParts(run, inView, segInView);
  assert.deepStrictEqual(vis, [false, false, false, false]);
  assert.deepStrictEqual(parts, [[run[1], run[2]]], 'the crossing hop is drawn (it used to vanish)');
  console.log('long hop crossing the view with both ends outside: drawn: OK');
}
{
  // Ends inside: as before, the point and its neighbours are kept.
  const run = [P(-5), P(0.5), P(5), P(6), P(7)];
  const { parts } = visibleParts(run, inView, segInView);
  assert.deepStrictEqual(parts, [[run[0], run[1], run[2]]]);
  console.log('segments touching the view kept, the rest left out: OK');
}
{
  // Nothing near the view: nothing drawn; two separate crossings give two parts.
  assert.deepStrictEqual(visibleParts([P(5), P(6)], inView, segInView).parts, []);
  const run = [P(-3), P(3), P(4), P(5), P(-3, 0.2), P(4, 0.2)];
  const { parts } = visibleParts(run, inView, segInView);
  assert.deepStrictEqual(parts, [[run[0], run[1]], [run[3], run[4], run[5]]]);
  console.log('several crossings: separate parts: OK');
}
// V-C4: hop colours follow the phone's activity label; nothing is carried over or derived from movement
{
  const mk = (fs_, env) => resolveLabels(fs_, { labelled: !!env.phases_version, refineVersion: 1 }).map((f) => ({ f, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], t: Date.parse(f.properties.timestamp), num: 1 }));
  const labelled = mk([feat(0, { activity: 'walk', phase_id: 1 }), feat(30), feat(60, { activity: 'vehicle', phase_id: 2 }), feat(90, { activity: 'unknown', phase_id: 0 }), feat(120, { activity: 'ghost', phase_id: 0 })], base([]));
  assert.deepStrictEqual(activitiesOf(labelled), ['walk', 'walk', 'vehicle', 'unknown', 'unknown']);
  const oldPts = mk([feat(0, {}, { movement: 'vehicle' }), feat(30, {}, { movement: 'walking' })], oldBase([]));
  assert.deepStrictEqual(activitiesOf(oldPts), ['', ''], 'an old trace has no activity: movement is not used');
  // draw with a recording Leaflet stand-in: the colour of each polyline is the colour of its activity
  const lines = [];
  const chain = new Proxy(function () {}, { get: (_, k) => (k === 'addTo' ? () => chain : () => chain), apply: () => chain });
  const L = { layerGroup: () => chain, polyline: (ll, o) => { lines.push(o.color); return chain; }, circleMarker: () => chain };
  const style = { stroke: '#000', pad: '#111', arc: '#222' };
  const colors = { walk: '#w', vehicle: '#v' };
  const run = (pts, byActivity) => { lines.length = 0; addHopTrace(L, null, chain, pts, { style, byActivity, activityColors: colors, label: () => '' }); return [...lines]; };
  const painted = run(labelled, true);
  assert.ok(painted.includes('#w') && painted.includes('#v'), 'walk and vehicle hops are coloured');
  assert.ok(painted.includes('#222'), 'unknown hops keep the neutral colour');
  assert.ok(run(oldPts, true).every((c) => c === '#222'), 'old trace: no activity colour even with the toggle on');
  assert.ok(run(labelled, false).every((c) => c === '#222'), 'toggle off: neutral');
  console.log('activity colours: OK');
}
console.log('trace-render test OK');
