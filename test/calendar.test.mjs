/** V-U1: the calendar of the Days tab: sizing buckets, grouping per family, fixed slot order, month layout, only recorded days, keyboard moves. */
import assert from 'assert';
import {
  BUCKETS, bucketOf, dotSize, monthGrid, monthRange, defaultMonth, addMonths, addDays, monthTitle, moveFocus, entryFocus, legend, cellFor,
} from '../src/calendar.mjs';
import { mergeDays } from '../src/days.mjs';

const day = (date, byMode, extra = {}) => ({ v: 1, date, tz_offset_min: 60, rev: 1, byMode, trips: [], stays: [], totals: {}, ...extra });
const mk = (...days) => mergeDays([{ month: '', seq: 1, days }]);
const cell = (grid, date) => grid.weeks.flat().find((c) => c.date === date);

// ---- sizes: four buckets, not a continuous area
{
  assert.deepStrictEqual(BUCKETS.map((b) => b[1]), [8, 12, 16, 20]);
  const cases = [[-5, 0], [0, 0], [59, 0], [60, 1], [899, 1], [900, 2], [3599, 2], [3600, 3], [10799, 3], [10800, 4], [86400, 4], [NaN, 0], [Infinity, 0], ['x', 0], [null, 0]];
  for (const [s, b] of cases) assert.strictEqual(bucketOf(s), b, 'bucket of ' + s);
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5].map(dotSize), [0, 8, 12, 16, 20, 0]);
  const lg = legend();
  assert.deepStrictEqual(lg.families.map((f) => f.id), ['walk', 'run', 'bike', 'car', 'public', 'other']);
  assert.deepStrictEqual(lg.sizes.map((s) => s.text), ['under 15 min', '15 min to 1 h', '1 to 3 h', 'over 3 h']);
  console.log('calendar: duration buckets and legend: OK');
}

// ---- month layout: Monday first, 28 to 31 days, 4 to 6 weeks, neighbours complete the weeks
{
  const none = new Map();
  const dec = monthGrid('2026-12', none, '2026-12-12');           // 1 Dec 2026 is a Tuesday, 31 days: 5 weeks
  assert.strictEqual(dec.title, 'December 2026');
  assert.deepStrictEqual(dec.weekdays, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.strictEqual(dec.weeks.length, 5);
  assert.ok(dec.weeks.every((w) => w.length === 7));
  assert.strictEqual(dec.weeks[0][0].date, '2026-11-30'); assert.strictEqual(dec.weeks[0][0].inMonth, false);
  assert.strictEqual(dec.weeks[0][1].date, '2026-12-01'); assert.strictEqual(dec.weeks[0][1].inMonth, true);
  assert.strictEqual(dec.weeks[4][3].date, '2026-12-31');
  assert.strictEqual(dec.weeks[4][4].date, '2027-01-01'); assert.strictEqual(dec.weeks[4][4].inMonth, false);
  assert.strictEqual(dec.weeks.flat().filter((c) => c.inMonth).length, 31);
  const feb24 = monthGrid('2024-02', none, null);                 // leap year: 29 days, 1 Feb 2024 is a Thursday
  assert.strictEqual(feb24.weeks.flat().filter((c) => c.inMonth).length, 29);
  assert.strictEqual(feb24.weeks[0][3].date, '2024-02-01');
  const feb26 = monthGrid('2026-02', none, null);                 // 1 Feb 2026 is a Sunday: 28 days
  assert.strictEqual(feb26.weeks.flat().filter((c) => c.inMonth).length, 28);
  assert.strictEqual(feb26.weeks[0][6].date, '2026-02-01'); assert.strictEqual(feb26.weeks.length, 5);
  const feb21 = monthGrid('2021-02', none, null);                 // 1 Feb 2021 is a Monday, 28 days: exactly 4 weeks
  assert.strictEqual(feb21.weeks.length, 4); assert.strictEqual(feb21.weeks[0][0].date, '2021-02-01');
  const aug = monthGrid('2026-08', none, null);                   // 1 Aug 2026 is a Saturday, 31 days: 6 weeks
  assert.strictEqual(aug.weeks.length, 6);
  assert.strictEqual(monthGrid('nope', none, null), null);
  assert.strictEqual(addMonths('2026-12', 1), '2027-01'); assert.strictEqual(addMonths('2026-01', -1), '2025-12'); assert.strictEqual(addMonths('2026-05', -17), '2024-12');
  assert.strictEqual(addDays('2026-02-28', 1), '2026-03-01'); assert.strictEqual(addDays('2024-02-28', 1), '2024-02-29'); assert.strictEqual(addDays('2026-03-01', -1), '2026-02-28');
  assert.strictEqual(monthTitle('2026-01'), 'January 2026');
  console.log('calendar: month layout (Monday first, leap year, 4 to 6 weeks): OK');
}

// ---- dots: one per family per day, fixed slot order, grouping of the nine activities, sizes by bucket
{
  const days = mk(
    day('2026-12-10', { train: { s: 1200, m: 20000, trips: 1 }, walk: { s: 4800, m: 5000, trips: 3 }, vehicle: { s: 600, m: 9000, trips: 1 }, tram: { s: 1800, m: 8000, trips: 1 }, run: { s: 30, m: 100, trips: 1 }, hoverboard: { s: 20000, m: 1, trips: 1 }, bike: { s: 0, m: 0, trips: 0 } }),
    day('2026-12-11', {}),
    day('2026-12-12', { walk: { s: 3000, m: 3000, trips: 1 } }),
  );
  const g = monthGrid('2026-12', days, '2026-12-12');
  const c10 = cell(g, '2026-12-10');
  assert.strictEqual(c10.state, 'recorded');
  assert.deepStrictEqual(c10.dots.map((d) => d.id), ['walk', 'car', 'public', 'other'], 'fixed slot order, one dot per family; run under a minute and empty bike give no dot');
  assert.deepStrictEqual(c10.dots.map((d) => d.slot), [0, 3, 4, 5]);
  // walk 80 min (bucket 3), car 10 min (1), public = train 20 + tram 30 = 50 min (2), other 5 h 33 (4)
  assert.deepStrictEqual(c10.dots.map((d) => d.size), [16, 8, 12, 20]);
  assert.deepStrictEqual(c10.dots.map((d) => d.label), ['Walk 1 h 20 min', 'Vehicle 10 min', 'Public transport 50 min', 'Other 5 h 33 min']);
  assert.ok(/^Thu 10 Dec: Walk 1 h 20 min, Vehicle 10 min, Public transport 50 min, Other 5 h 33 min$/.test(c10.label), c10.label);
  // a recorded day without trips: a hollow ring, with its text; not a "not recorded" day
  const c11 = cell(g, '2026-12-11');
  assert.strictEqual(c11.state, 'empty'); assert.deepStrictEqual(c11.dots, []); assert.ok(/no trip/.test(c11.label));
  // today is named, with its date
  assert.ok(/^Today \(2026-12-12\): Walk 50 min$/.test(cell(g, '2026-12-12').label), cell(g, '2026-12-12').label);
  console.log('calendar: one dot per family, slot order, grouping, sizes, labels: OK');
}

// ---- only recorded days have marks; the others are plain or greyed, never data
{
  const days = mk(day('2026-12-03', { walk: { s: 600, m: 700, trips: 1 } }), day('2026-12-08', { car: { s: 900, m: 9000, trips: 1 } }));
  const g = monthGrid('2026-12', days, '2026-12-12');
  assert.strictEqual(cell(g, '2026-12-05').state, 'none', 'inside the period, no summary: nothing drawn');
  assert.deepStrictEqual(cell(g, '2026-12-05').dots, []);
  assert.ok(/nothing recorded/.test(cell(g, '2026-12-05').label));
  assert.strictEqual(cell(g, '2026-12-02').state, 'outside', 'before the first summary: greyed');
  assert.strictEqual(cell(g, '2026-12-12').state, 'none', 'today without summary yet is still inside the period');
  assert.strictEqual(cell(g, '2026-12-13').state, 'outside', 'after today: greyed');
  assert.ok(/outside the recorded period/.test(cell(g, '2026-12-20').label));
  for (const c of g.weeks.flat()) if (c.state === 'none' || c.state === 'outside') assert.deepStrictEqual(c.dots, [], c.date);
  assert.strictEqual(g.weeks.flat().filter((c) => c.dots.length).length, 2);
  // no summaries at all: nothing is drawn, nothing is "recorded"
  const e = monthGrid('2026-12', new Map(), '2026-12-12');
  assert.ok(e.weeks.flat().every((c) => c.dots.length === 0 && c.state === 'none'));
  // a month outside the recorded months
  assert.ok(monthGrid('2025-03', days, '2026-12-12').weeks.flat().every((c) => c.state === 'outside'));
  assert.deepStrictEqual(monthRange(days, '2026-12-12'), { first: '2026-12', last: '2026-12' });
  assert.deepStrictEqual(monthRange(mk(day('2026-10-30', {})), '2026-12-12'), { first: '2026-10', last: '2026-12' });
  assert.strictEqual(monthRange(new Map(), '2026-12-12'), null);
  assert.strictEqual(defaultMonth(days), '2026-12'); assert.strictEqual(defaultMonth(new Map()), null);
  console.log('calendar: only recorded days have marks, outside days greyed: OK');
}

// ---- merged trips: the day's byMode is used as received (a merged trip counts once)
{
  const d = day('2026-12-09', { walk: { s: 1500, m: 3000, trips: 1 } }, { trips: [{ start: 1, end: 2, mode_guess: 'walk', parts: 3, moving_s: 1500, distance_m: 3000 }] });
  const c = cellFor('2026-12-09', true, mk(d), '2026-12-12', { first: '2026-12-09', last: '2026-12-12' });
  assert.deepStrictEqual(c.dots.map((x) => x.label), ['Walk 25 min']);
}

// ---- keyboard: arrows move over recorded days only, inside the shown grid
{
  const days = mk(day('2026-12-02', { walk: { s: 600, m: 1, trips: 1 } }), day('2026-12-04', { walk: { s: 600, m: 1, trips: 1 } }), day('2026-12-05', {}), day('2026-12-11', { car: { s: 600, m: 1, trips: 1 } }));
  const g = monthGrid('2026-12', days, '2026-12-12');
  assert.strictEqual(moveFocus(g, '2026-12-02', 1), '2026-12-04');
  assert.strictEqual(moveFocus(g, '2026-12-04', 1), '2026-12-05', 'a recorded day without trip can be focused');
  assert.strictEqual(moveFocus(g, '2026-12-05', 1), '2026-12-11');
  assert.strictEqual(moveFocus(g, '2026-12-11', -1), '2026-12-05');
  assert.strictEqual(moveFocus(g, '2026-12-04', 7), '2026-12-11', 'down = next week');
  assert.strictEqual(moveFocus(g, '2026-12-11', -7), '2026-12-04');
  assert.strictEqual(moveFocus(g, '2026-12-11', 1), null, 'nothing after: stay');
  assert.strictEqual(moveFocus(g, '2026-12-02', -1), null);
  assert.strictEqual(entryFocus(g, '2026-12-04'), '2026-12-04');
  assert.strictEqual(entryFocus(g, null), '2026-12-11', 'newest recorded day');
  assert.strictEqual(entryFocus(monthGrid('2026-12', new Map(), null), null), null);
  console.log('calendar: keyboard moves: OK');
}
console.log('calendar.test: all OK');

