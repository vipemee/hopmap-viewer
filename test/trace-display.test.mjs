import assert from 'assert';
import {
  sortByTime, numberPoints, findGaps, splitAtGaps, pointClass, drawnPoints, currentPosition,
  simplifyIndices, fmtDuration, distM, gapLabel, gapMovement, pointRow, pointSourceText,
} from '../src/trace-display.mjs';

// Synthetic points only (no real data). 0.001 deg of latitude is about 111 m.
const T0 = Date.parse('2026-01-01T08:00:00Z');
const P = (min, lat, lon, props = {}) => ({ lat, lon, t: T0 + min * 60000, f: { properties: { accuracy_m: 8, provider: 'gps', ...props } } });

// V-F2: ordering is by time, stable for equal times; numbering is 1-based
{
  const a = P(5, 1, 1), b = P(1, 1, 1), c = P(5, 2, 2), d = P(3, 1, 1);
  const s = sortByTime([a, b, c, d]);
  assert.deepStrictEqual(s, [b, d, a, c]);
  numberPoints(s);
  assert.deepStrictEqual(s.map((p) => p.num), [1, 2, 3, 4]);
  // a drawing filter or a date range never renumbers
  const sub = s.filter((p) => p !== d);
  assert.deepStrictEqual(sub.map((p) => p.num), [1, 3, 4]);
  // out-of-order input (zigzag) becomes monotonic in time
  const zig = [P(0, 0, 0), P(2, 0, 0.001), P(1, 0, 0.0005), P(3, 0, 0.0015)];
  const sz = sortByTime(zig);
  for (let i = 1; i < sz.length; i++) assert.ok(sz[i].t >= sz[i - 1].t);
}

// V-C7 (PHASES.md section 2): the only drawing rule for a hole is the phone's flag gap_reason on a point; nothing is measured
{
  // 13 km in 20 min with no flag: no gap (the viewer does not look at time, distance or speed)
  const train = [P(0, 48.0, 2.0), P(1, 48.0, 2.001), P(21, 48.1, 2.2), P(22, 48.1, 2.201)];
  assert.strictEqual(findGaps(train).length, 0);
  // the same trace with the phone's flag on the point after the hole
  const flagged = [P(0, 48.0, 2.0), P(1, 48.0, 2.001), P(21, 48.1, 2.2, { gap_reason: 'location_off' }), P(22, 48.1, 2.201)];
  const g = findGaps(flagged);
  assert.strictEqual(g.length, 1);
  assert.strictEqual(g[0].i, 2);
  assert.strictEqual(g[0].code, 'location_off');
  assert.strictEqual(g[0].dtMs, 20 * 60000);
  assert.deepStrictEqual(splitAtGaps(flagged, g).map((r) => r.length), [2, 2]);
  // a jump of 5 km in 30 s (167 m/s) with no flag is not a gap either: no speed rule
  assert.strictEqual(findGaps([P(0, 1, 1), { ...P(0, 1.045, 1), t: T0 + 30000 }]).length, 0);
  // an empty flag, a non-string flag and an event-like point are not flags; the first point never has a gap before it
  for (const v of ['', null, 5, true]) assert.strictEqual(findGaps([P(0, 1, 1), P(30, 1, 1, { gap_reason: v })]).length, 0);
  assert.strictEqual(findGaps([P(0, 1, 1, { gap_reason: 'recording_off' })]).length, 0);
  assert.strictEqual(findGaps([]).length, 0);
  assert.strictEqual(splitAtGaps([], []).length, 0);
  assert.strictEqual(fmtDuration(20 * 60000), '20 min');
  assert.strictEqual(fmtDuration(80 * 60000), '1 h 20 min');
  assert.strictEqual(fmtDuration(45000), '45 s');
}

// V-F3: classes, hidden by default, current position
{
  const gps = P(0, 1, 1), net = P(1, 1, 1, { provider: 'network', accuracy_m: 50 }), fus = P(2, 1, 1, { provider: 'fused' });
  const coarse = P(3, 1, 1, { accuracy_m: 500 }), old = P(4, 1, 1, { provider: undefined, accuracy_m: undefined });
  assert.deepStrictEqual(pointClass(gps), { coarse: false, nonGps: false });
  assert.strictEqual(pointClass(net).nonGps, true);
  assert.strictEqual(pointClass(fus).nonGps, true);
  assert.strictEqual(pointClass(coarse).coarse, true);
  assert.deepStrictEqual(pointClass(old), { coarse: false, nonGps: false }); // old data without provider
  const all = [gps, net, fus, coarse, old];
  assert.deepStrictEqual(drawnPoints(all, false), [gps, old]);
  assert.strictEqual(drawnPoints(all, true).length, 5);
  // F8-4: a newer, worse fix never becomes the current position
  const cur = currentPosition([gps, net, coarse], false);
  assert.strictEqual(cur.point, gps);
  assert.strictEqual(cur.newerIgnored, coarse);
  // coarse is never current even when non-GPS are shown; a non-GPS good one is, when shown
  assert.strictEqual(currentPosition([gps, net, coarse], true).point, net);
  assert.strictEqual(currentPosition([gps, net], false).point, gps);
  // nothing qualifies: fall back to the last point rather than nothing
  assert.strictEqual(currentPosition([coarse], false).point, coarse);
  assert.strictEqual(currentPosition([], false).point, null);
  // the last point is fine: nothing ignored
  assert.strictEqual(currentPosition([net, gps], false).newerIgnored, null);
}

// V-F4: simplification keeps endpoints and shape
{
  // straight line of 1000 points: only the endpoints remain
  const line = Array.from({ length: 1000 }, (_, i) => ({ lat: 48 + i * 1e-5, lon: 2 }));
  assert.deepStrictEqual(simplifyIndices(line, 10), [0, 999]);
  // an L shape: the corner is kept, and every dropped point is within the tolerance of the result
  const L = [];
  for (let i = 0; i <= 200; i++) L.push({ lat: 48 + i * 1e-4, lon: 2 + (i % 2) * 2e-6 }); // north, tiny noise
  for (let i = 1; i <= 200; i++) L.push({ lat: 48.02, lon: 2 + i * 1e-4 });               // then east
  const k = simplifyIndices(L, 10);
  assert.strictEqual(k[0], 0);
  assert.strictEqual(k[k.length - 1], L.length - 1);
  assert.ok(k.includes(200), 'corner kept');
  assert.ok(k.length < 10, 'strongly reduced: ' + k.length);
  // max deviation of the dropped points from the simplified polyline <= tolerance (plus projection slack)
  const kept = k.map((i) => L[i]);
  for (let i = 0; i < L.length; i++) {
    let best = Infinity;
    for (let j = 1; j < kept.length; j++) {
      const a = kept[j - 1], b = kept[j];
      for (let s = 0; s <= 4000; s++) { const q = { lat: a.lat + (b.lat - a.lat) * s / 4000, lon: a.lon + (b.lon - a.lon) * s / 4000 }; best = Math.min(best, distM(L[i], q)); }
    }
    assert.ok(best < 10 + 3, `point ${i} deviates ${best.toFixed(1)} m`);
  }
  // a detour bigger than the tolerance is kept; the same detour is dropped with a larger tolerance
  const D = [{ lat: 48, lon: 2 }, { lat: 48.0005, lon: 2.0005 }, { lat: 48.001, lon: 2 }];
  assert.deepStrictEqual(simplifyIndices(D, 10), [0, 1, 2]);
  assert.deepStrictEqual(simplifyIndices(D, 100), [0, 2]);
  // degenerate input
  assert.deepStrictEqual(simplifyIndices([], 10), []);
  assert.deepStrictEqual(simplifyIndices([{ lat: 1, lon: 1 }], 10), [0]);
  assert.deepStrictEqual(simplifyIndices([{ lat: 1, lon: 1 }, { lat: 1, lon: 1 }, { lat: 1, lon: 1 }], 10), [0, 2]);
}

// gap label: the phone's words only (movement hint, reason); no distance, no average speed
{
  const a = P(0, 48.0, 2.0); a.num = 811;
  const b = P(13, 48.1, 2.0, { gap_reason: 'location_off', gap_movement: 'vehicle' }); b.num = 812;
  const g = findGaps([a, b])[0];
  const why = (c) => (c === 'location_off' ? 'location was switched off' : 'reason unknown');
  assert.strictEqual(gapLabel(g, a, b, why), 'No data for 13 min, vehicle (location was switched off) between #811 and #812');
  assert.strictEqual(gapLabel(g, a, b), 'No data for 13 min, vehicle between #811 and #812');
  assert.ok(!/km|speed/.test(gapLabel(g, a, b, why)));
  // an unknown or malformed movement word is never echoed
  for (const v of [undefined, '', 'rocket<b>', 5, null]) {
    const c = P(13, 48.0, 2.1, { gap_reason: 'no_fix', ...(v === undefined ? {} : { gap_movement: v }) }); c.num = 3;
    const t = gapLabel(findGaps([P(0, 48.0, 2.0), c])[0], { num: 2 }, c, why);
    assert.strictEqual(t, 'No data for 13 min (reason unknown) between #2 and #3', t);
  }
  assert.strictEqual(gapMovement(P(1, 1, 1, { gap_movement: 'Walking' })), 'walking');
}

// V-I5 (EX1 row, PS1 src): the row stored by the phone is the shown number; old data unchanged; src in words
{
  const a = P(1, 1, 1), b = P(2, 1, 1), c = P(3, 1, 1);
  assert.deepStrictEqual(numberPoints([a, b, c]).map((p) => p.num), [1, 2, 3]);                    // no row: rank by time, as before
  const r1 = P(1, 1, 1, { row: 1796 }), r2 = P(2, 1, 1, { row: 1797 }), r3 = P(3, 1, 1);          // mixed: a point without row keeps its rank
  assert.deepStrictEqual(numberPoints([r1, r2, r3]).map((p) => p.num), [1796, 1797, 3]);
  for (const bad of [0, -4, 2.5, '12', null, NaN]) assert.strictEqual(pointRow(P(1, 1, 1, { row: bad })), null);
  assert.strictEqual(pointRow(null), null); assert.strictEqual(pointRow(P(1, 1, 1, { row: 7 })), 7);
  // the order of the list is not changed by a row number
  const s = [P(1, 1, 1, { row: 9 }), P(2, 1, 1, { row: 3 })]; numberPoints(s); assert.deepStrictEqual(s.map((p) => p.num), [9, 3]);
  assert.strictEqual(pointSourceText(P(1, 1, 1, { src: 'own_fresh' })), 'own fresh fix');
  assert.strictEqual(pointSourceText(P(1, 1, 1, { src: 'own_continuous' })), 'own continuous GNSS fix');
  assert.strictEqual(pointSourceText(P(1, 1, 1, { src: 'borrowed' })), 'borrowed from another app');
  assert.strictEqual(pointSourceText(P(1, 1, 1, { src: 'future_kind' })), 'future_kind');          // a newer phone's value is shown as it is
  for (const none of [P(1, 1, 1), P(1, 1, 1, { src: '' }), P(1, 1, 1, { src: 5 }), null, {}]) assert.strictEqual(pointSourceText(none), '');
  assert.strictEqual(pointSourceText(P(1, 1, 1, { src: 'constructor' })), 'constructor');          // no prototype lookups
}

console.log('trace-display test OK');
