/**
 * V-U3: find a moment: the phone's MomentFinderTest cases ported (closest point by binary search, the gap rule, ties, still period,
 * DST, bounds of the control), the lines with the phone's wording, and the empty trace. Synthetic times only.
 */
import assert from 'assert';
import {
  STAY_MIN_MS, findMoment, momentIndex, findInIndex, toInputValue, fromInputValue, momentBounds, momentDuration, outsideText, momentLines,
} from '../src/moment.mjs';

const gap = 600_000;
const t = [1_000_000, 1_060_000, 1_120_000, 1_180_000, 5_000_000, 5_060_000];
assert.strictEqual(STAY_MIN_MS, 600_000);

// ---- the search rules (MomentFinderTest)
assert.strictEqual(findMoment([], 5, gap), null, 'empty trace gives nothing');
{
  const r = findMoment(t, 1_120_000, gap);
  assert.deepStrictEqual([r.index, r.exact, r.offsetMs, r.inGap], [2, true, 0, false]);
  const d = findMoment([10, 20, 20, 20, 30], 20, 100);
  assert.deepStrictEqual([d.index, d.before, d.after], [3, 0, 4], 'equal times: the LAST one, the one drawn on top');
  const a = findMoment(t, 1_070_000, gap); assert.deepStrictEqual([a.index, a.offsetMs, a.exact], [1, -10_000, false]);
  const b = findMoment(t, 1_110_000, gap); assert.deepStrictEqual([b.index, b.offsetMs], [2, 10_000]);
  assert.strictEqual(findMoment([0, 100], 50, 1000).index, 0, 'equal distance: the earlier point');
  const f = findMoment(t, 0, gap); assert.deepStrictEqual([f.index, f.before, f.after, f.inGap], [0, null, 0, false], 'before the first point');
  const l = findMoment(t, 9_000_000, gap); assert.deepStrictEqual([l.index, l.before, l.after, l.inGap], [5, 5, null, false], 'after the last point');
  assert.strictEqual(findMoment([42], 40, gap).index, 0, 'a single point');
  assert.strictEqual(findMoment([42], 42, gap).exact, true);
}
{
  const g = findMoment(t, 3_000_000, gap);
  assert.ok(g.inGap); assert.deepStrictEqual([g.before, g.after, g.index], [3, 4, 3], 'a long silence shows both neighbours');
  assert.ok(!findMoment(t, 3_000_000, 10_000_000).inGap, 'shorter than the setting is not a gap');
  assert.ok(findMoment(t, 1_090_000, gap, (i) => i === 2).inGap, 'a flagged gap before the next point is a gap whatever its length');
  assert.ok(!findMoment(t, 1_090_000, gap, (i) => i === 3).inGap);
  const stay = (i) => (i === 3 ? 4_000_000 : t[i]);
  const s = findMoment(t, 3_000_000, gap, () => false, stay);
  assert.ok(s.inStay && !s.inGap && s.index === 3, 'a still period answers the moment');
  assert.ok(!findMoment(t, 4_500_000, gap, () => false, stay).inStay);
  // the exact time wins even inside a gap
  assert.ok(findMoment(t, 5_000_000, gap).exact);
}
{
  // 30 days of one point a minute: binary search, every answer within 30 s
  const n = 30 * 24 * 60, big = Array.from({ length: n }, (_, i) => i * 60_000);
  const t0 = performance.now();
  for (let k = 0; k < 2000; k++) { const r = findMoment(big, (k * 21_600) % (n * 60_000), gap); assert.ok(Math.abs(r.offsetMs) <= 30_000); }
  assert.ok(performance.now() - t0 < 1000, 'fast');
}
console.log('moment: search rules, ties, gap, still period, big trace: OK');

// ---- the index from the viewer's points
const P = (tms, props = {}, num) => ({ t: tms, num, f: { properties: props } });
{
  const pts = [P(0, {}, 1), P(1000, {}, 2), P(2000, { replaced_timestamp: new Date(9000).toISOString(), movement: 'stopped' }, 3), P(NaN, {}, 4), P(6000, { gap_reason: 'location_off', movement: 'walking' }, 5)];
  const idx = momentIndex(pts);
  assert.deepStrictEqual(idx.times, [1000, 2000, 6000], 'a point with no readable time (or 0) is skipped');
  assert.deepStrictEqual(idx.until, [1000, 9000, 6000]);
  assert.deepStrictEqual(idx.nums, [2, 3, 5]);
  assert.deepStrictEqual(idx.src, [1, 2, 4]);
  assert.strictEqual(findInIndex(idx, 5000, 100).inStay, true, 'the replaced time reaches 9000');
  const noStay = momentIndex([P(1000, {}, 1), P(6000, { gap_reason: 'no_fix' }, 2)]);
  assert.strictEqual(findInIndex(noStay, 3000, 10_000_000).inGap, true, 'gap_reason makes it a gap whatever the length');
}

// ---- time zone, DST, the control value (zone Europe/Paris from Intl, not from the machine)
function zoneOffset(tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  return (ms) => {
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000) / 60000);
  };
}
const PARIS = zoneOffset('Europe/Paris');
{
  assert.strictEqual(PARIS(Date.UTC(2026, 11, 10, 12)), 60); assert.strictEqual(PARIS(Date.UTC(2026, 6, 10, 12)), 120);
  const winter = Date.UTC(2026, 11, 10, 7, 15);                         // 08:15 in Paris
  assert.strictEqual(toInputValue(winter, PARIS), '2026-12-10T08:15');
  assert.strictEqual(fromInputValue('2026-12-10T08:15', PARIS), winter);
  assert.strictEqual(fromInputValue('2026-12-10T08:15:30', PARIS), winter + 30_000);
  const day = (d) => fromInputValue(d + 'T00:00', PARIS);
  assert.strictEqual(day('2027-03-29') - day('2027-03-28'), 23 * 3_600_000, 'spring forward day has 23 hours');
  assert.strictEqual(day('2026-10-26') - day('2026-10-25'), 25 * 3_600_000, 'fall back day has 25 hours');
  assert.strictEqual(fromInputValue('2027-03-28T02:30', PARIS), fromInputValue('2027-03-28T03:30', PARIS), 'a time that does not exist moves ahead by the gap');
  const twice = fromInputValue('2026-10-25T02:30', PARIS);
  assert.strictEqual(PARIS(twice), 120, 'a time that exists twice is the first one (summer time)');
  assert.strictEqual(toInputValue(twice, PARIS), '2026-10-25T02:30');
  assert.strictEqual(toInputValue(twice + 3_600_000, PARIS), '2026-10-25T02:30', 'one hour later reads the same wall time again');
  // round trip over a whole year, every 17 minutes: never off by more than the repeated hour
  let bad = 0;
  for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2027, 0, 1); ms += 17 * 60_000) {
    const back = fromInputValue(toInputValue(ms, PARIS), PARIS);
    if (back !== Math.floor(ms / 60000) * 60000 && back !== Math.floor(ms / 60000) * 60000 - 3_600_000) bad++;
  }
  assert.strictEqual(bad, 0);
  for (const junk of ['', null, undefined, 'x', '2026-12-10', '2026-13-10T10:00', '2026-02-31T10:00', '2026-12-10T25:00']) assert.strictEqual(fromInputValue(junk, PARIS), null, 'not a date and time: ' + junk);
  const UTC0 = () => 0; // the same functions work in any zone
  assert.strictEqual(toInputValue(0, UTC0), '1970-01-01T00:00');
  assert.strictEqual(toInputValue(Date.UTC(2026, 11, 7, 10, 4), () => -330), '2026-12-07T04:34');
  console.log('moment: zone, DST (23 and 25 hour days, missing and repeated hour), control values: OK');
}

// ---- bounds of the control (min and max = the displayed period)
{
  const first = Date.UTC(2026, 11, 10, 7, 15, 20), last = Date.UTC(2026, 11, 12, 16, 40);
  const b = momentBounds(first, last, PARIS);
  assert.deepStrictEqual([b.minValue, b.maxValue], ['2026-12-10T08:15', '2026-12-12T17:40']);
  assert.deepStrictEqual([b.firstDate, b.lastDate], ['2026-12-10', '2026-12-12']);
  assert.strictEqual(b.earliest('2026-12-10'), '08:15'); assert.strictEqual(b.earliest('2026-12-11'), '00:00');
  assert.strictEqual(b.latest('2026-12-12'), '17:40'); assert.strictEqual(b.latest('2026-12-11'), '23:59');
  const at = (s) => fromInputValue(s, PARIS);
  assert.ok(!b.containsMinute(at('2026-12-10T08:14')));
  assert.ok(b.containsMinute(at('2026-12-10T08:15')), 'the minute that holds the first point (seconds included) is inside');
  assert.ok(b.containsMinute(at('2026-12-12T17:40')));
  assert.ok(!b.containsMinute(at('2026-12-12T17:41')));
  assert.strictEqual(outsideText(at('2026-12-10T08:14'), b, PARIS), 'That time is outside the period shown. On that day pick between 08:15 and 23:59.');
  assert.strictEqual(outsideText(at('2026-12-12T17:41'), b, PARIS), 'That time is outside the period shown. On that day pick between 00:00 and 17:40.');
  assert.strictEqual(outsideText(at('2026-12-20T10:00'), b, PARIS), 'That time is outside the period shown. Pick a moment between 2026-12-10 08:15 and 2026-12-12 17:40.');
  assert.strictEqual(outsideText(at('2026-12-11T10:00'), b, PARIS), '');
  console.log('moment: bounds and refusal text: OK');
}

// ---- the lines, the phone's wording
{
  assert.deepStrictEqual([0, 59, 60, 119, 3599, 3600, 3660, 7200, 7500].map(momentDuration), ['under 1 min', 'under 1 min', '1 min', '1 min', '59 min', '1 h', '1 h 1', '2 h', '2 h 5']);
  const at = (s) => fromInputValue(s, PARIS);
  const pt = (s, num, props = {}) => P(at(s), props, num);
  const idx = momentIndex([
    pt('2026-12-10T08:00', 1, { movement: 'walking' }), pt('2026-12-10T08:10', 2, { movement: 'walking' }),
    pt('2026-12-10T12:00', 3, { gap_reason: 'location_off', movement: 'vehicle' }), pt('2026-12-10T12:05', 4, { movement: 'stopped' }),
    pt('2026-12-12T09:00', 5, { gap_reason: 'weird_new_code' }),
  ]);
  const find = (s) => { const q = at(s); const r = findInIndex(idx, q); return { r, out: momentLines(r, idx, q, PARIS) }; };
  let x = find('2026-12-10T08:10');
  assert.deepStrictEqual(x.out.lines, ['A point was recorded exactly then.', 'Activity then: walking']);
  x = find('2026-12-10T08:07');
  assert.deepStrictEqual(x.out.lines, ['The closest point is 3 min after what you asked.', 'Activity then: walking']);
  x = find('2026-12-10T10:00');
  assert.ok(x.r.inGap && x.r.index === 1);
  assert.deepStrictEqual(x.out.lines, [
    'The closest point is 1 h 50 before what you asked.', 'Activity then: walking',
    'Nothing was recorded between 08:10 (point 2) and 12:00 (point 3).', 'Before this point: location was switched off',
  ]);
  assert.strictEqual(x.out.other, 2); assert.strictEqual(x.out.otherText, 'The other side of the gap: point 3 at 12:00');
  x = find('2026-12-11T12:00'); // a day with no point: the closest is on another day, and a flagged gap with an unknown reason prints no reason line
  assert.ok(x.r.inGap);
  assert.strictEqual(x.out.lines.at(-1), 'No point was recorded on that day.');
  assert.ok(!x.out.lines.some((l) => /Before this point/.test(l)), 'an unknown reason code prints nothing');
  assert.ok(x.out.lines.some((l) => /Nothing was recorded between 12:05 \(point 4\) and 09:00 \(point 5\)\./.test(l)));
  // a still period: the stay line replaces the distance line
  const still = momentIndex([pt('2026-12-10T08:00', 1), { t: at('2026-12-10T09:00'), num: 2, f: { properties: { replaced_timestamp: new Date(at('2026-12-10T11:00')).toISOString(), movement: 'stopped' } } }, pt('2026-12-10T15:00', 3)]);
  const q = at('2026-12-10T10:00'); const r = findInIndex(still, q);
  assert.ok(r.inStay && !r.inGap);
  assert.deepStrictEqual(momentLines(r, still, q, PARIS).lines, ['Activity then: still', 'The phone stayed here from 09:00 to 11:00, so nothing is missing.']);
  console.log('moment: lines with the phone wording (exact, before, after, gap with reason, other side, no day, still): OK');
}

// ---- MV4: gap reason no_gps_fix, and a point whose movement is unknown (no usable position)
{
  const at = (s) => fromInputValue(s, PARIS);
  const pt = (s, num, props = {}) => P(at(s), props, num);
  const idx = momentIndex([
    pt('2026-12-10T08:00', 1, { movement: 'walking' }),
    pt('2026-12-10T08:40', 2, { gap_reason: 'no_gps_fix', movement: 'unknown' }), pt('2026-12-10T08:45', 3, { movement: 'unknown' }),
  ]);
  const q = at('2026-12-10T08:20'); const r = findInIndex(idx, q);
  const lines = momentLines(r, idx, q, PARIS).lines;
  assert.ok(r.inGap);
  assert.ok(lines.includes('Before this point: there was no GPS signal'), 'the no_gps_fix reason is told');
  // a moment on the unknown point: no activity line (never walking, still or in a vehicle)
  const q2 = at('2026-12-10T08:45'); const r2 = findInIndex(idx, q2);
  assert.ok(!momentLines(r2, idx, q2, PARIS).lines.some((l) => /^Activity then/.test(l)), 'movement unknown prints no activity');
  console.log('moment: no_gps_fix reason and unknown movement: OK');
}

console.log('moment.test: all OK');
