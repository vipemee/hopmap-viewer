// CR-B12: a long hop whose two ends are outside the view is still drawn when it crosses the view.
import assert from 'assert';
import { visibleParts } from '../src/trace-render.mjs';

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
console.log('trace-render test OK');
