// V-D1, V-D3, V-D4, V-D6 tests: sealing round trip against the documented format (hopmap docs/DAYS.md section 9),
// month merge, day list, timeline, statistics vs exact percentiles, parking, absence handling. Synthetic data only.
// Run with Electron's node: ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe test/days.test.mjs
import assert from 'assert';
import { webcrypto } from 'crypto';
import { unsealKeystore } from '../src/decrypt.js';
import {
  parseMonthName, dayFilesFor, parkingFileFor, readMonth, keepNewer, validDay, mergeDays, dayRows, dayTimeline, tripCard, dayName,
  clockTz, dateTz, dayRange, mergeHists, percentile, statsFor, statsNote, statsRowText, statsDetail, stepsText, isGapOnly,
  syncMonthReads, readParking, parkingDistanceM, parkingPopup, gapReasonText, modeLabel, fmtDist, fmtSecs, noDaysLine, tripTitle, partsOf, dayActivities,
} from '../src/days.mjs';

// ---- the seal, mirrored from the documented format (the phone's SealedKey, same as viewer-delta files)
const MAGIC = 'FNDMKEY1', ITER = 600000;
async function seal(obj, passphrase) {
  const enc = new TextEncoder(), subtle = webcrypto.subtle;
  const salt = webcrypto.getRandomValues(new Uint8Array(16)), iv = webcrypto.getRandomValues(new Uint8Array(12));
  const km = await subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
  const out = new Uint8Array(36 + ct.length);
  out.set(enc.encode(MAGIC), 0); out.set(salt, 8); out.set(iv, 24); out.set(ct, 36);
  return out;
}

// ---- synthetic days (offset +60 min: local midnight of 2026-12-11 = 2026-12-10T23:00:00Z)
const TZ = 60;
const mid = (date) => dayRange({ date, tz_offset_min: TZ }).from;
const at = (date, hh, mm) => mid(date) + (hh * 60 + mm) * 60000;
const trip = (date, h0, m0, h1, m1, extra = {}) => ({
  id: at(date, h0, m0), start: at(date, h0, m0), end: at(date, h1, m1), mode_guess: 'walk', confidence: 0.8, mode_user: null,
  distance_m: 900, moving_s: 700, mean_kmh: 4.6, p5_kmh: 3.0, p50_kmh: 4.5, p95_kmh: 6.1, gaps: [], ...extra,
});
const day = (date, extra = {}) => ({
  v: 1, date, tz_offset_min: TZ, rev: 1, builtAt: 1, final: true, atLeast: false, steps: null,
  totals: { moving_s: 700, still_s: 80000, gap_s: 0, distance_m: 900 },
  byMode: { walk: { s: 700, m: 900, trips: 1, hist: [[4, 400], [5, 300]] } },
  stays: [{ start: at(date, 0, 0), end: at(date, 8, 0), place: 1, gaps: [] }, { start: at(date, 8, 20), end: at(date, 23, 0), place: 2, gaps: [] }],
  trips: [trip(date, 8, 0, 8, 20)], ...extra,
});

// ---- 1. sealing round trip and file envelope
{
  const env = { v: 1, kind: 'hopmap-days', month: '2026-12', seq: 12, exportedAt: '2026-12-11T20:00:00Z', future_field: { x: 1 }, days: [day('2026-12-10'), day('2026-12-11', { rev: 3, atLeast: true, steps: 8412, unknown_new: 7 })] };
  const sealed = await seal(env, 'test-passphrase');
  assert.strictEqual(new TextDecoder().decode(sealed.slice(0, 8)), 'FNDMKEY1');
  const back = await unsealKeystore(sealed, 'test-passphrase');
  const m = readMonth(back);
  assert.strictEqual(m.month, '2026-12'); assert.strictEqual(m.seq, 12); assert.strictEqual(m.days.length, 2);
  await assert.rejects(() => unsealKeystore(sealed, 'another-passphrase'), /another pairing/);

  const park = { v: 1, kind: 'parking', at: at('2026-12-11', 8, 42), lat: 48.0, lon: 2.0, accM: 8, tripStart: 5, manual: false };
  const p = readParking(await unsealKeystore(await seal(park, 'test-passphrase'), 'test-passphrase'));
  assert.strictEqual(p.lat, 48.0); assert.strictEqual(p.manual, false);
  console.log('sealing round trip (days, parking), wrong key rejected, unknown fields tolerated: OK');
}

// ---- 2. file discovery
{
  assert.strictEqual(parseMonthName('2026-12.sealed'), '2026-12');
  for (const n of ['2026-13.sealed', '2026-12.bin', '2026-12.sealed.tmp', 'x.sealed', '', null, '2026-1.sealed']) assert.strictEqual(parseMonthName(n), null, String(n));
  const f = (name) => ({ type: 'file', name, path: 'days/' + name });
  const store = { type: 'dir', children: [
    { type: 'file', name: 'parking.sealed' }, { type: 'file', name: 'keystore.sealed.viewer' },
    { type: 'dir', name: 'days', children: [f('2026-12.sealed'), f('2026-11.sealed'), f('notes.txt'), f('2026-12.sealed.tmp')] },
  ] };
  assert.deepStrictEqual(dayFilesFor(store).map((n) => n.name), ['2026-11.sealed', '2026-12.sealed']);
  assert.strictEqual(parkingFileFor(store).name, 'parking.sealed');
  assert.deepStrictEqual(dayFilesFor({ type: 'dir', children: [] }), []);   // old phone / switch off: no folder
  assert.deepStrictEqual(dayFilesFor(null), []);
  assert.strictEqual(parkingFileFor({ type: 'dir', children: [{ type: 'dir', name: 'parking.sealed' }] }), null);
  assert.strictEqual(parkingFileFor(null), null);
  console.log('file discovery (days/, parking.sealed, absent): OK');
}

// ---- 3. versions, seq, merge
{
  assert.strictEqual(readMonth({ v: 2, kind: 'hopmap-days', days: [] }), null);           // version above 1: ignored
  assert.strictEqual(readMonth({ v: 1, kind: 'something-else', days: [] }), null);
  assert.strictEqual(readMonth({ v: 1, kind: 'hopmap-days' }), null);
  assert.strictEqual(readMonth(null), null);
  assert.strictEqual(keepNewer({ seq: 5 }, { seq: 3 }).seq, 5);                         // an older replay is ignored
  assert.strictEqual(keepNewer({ seq: 5 }, { seq: 6 }).seq, 6);
  assert.strictEqual(keepNewer(null, { seq: 1 }).seq, 1);
  assert.ok(!validDay({ ...day('2026-12-11'), v: 2 }));
  assert.ok(!validDay({ ...day('2026-12-11'), date: 'yesterday' }));
  assert.ok(!validDay({ ...day('2026-12-11'), empty: true }));
  assert.ok(validDay({ ...day('2026-12-11'), unknown_field: 1 }));
  const a = readMonth({ v: 1, kind: 'hopmap-days', seq: 1, days: [day('2026-12-10'), { ...day('2026-12-11'), rev: 2, steps: 10 }, { ...day('2026-12-09'), v: 2 }] });
  const b = readMonth({ v: 1, kind: 'hopmap-days', seq: 1, days: [{ ...day('2026-12-11'), rev: 5, steps: 99 }, { ...day('2026-12-11'), rev: 4, steps: 50 }] });
  const merged = mergeDays([a, b, null]);
  assert.deepStrictEqual([...merged.keys()].sort(), ['2026-12-10', '2026-12-11']);
  assert.strictEqual(merged.get('2026-12-11').steps, 99);   // highest rev wins
  console.log('versions, seq replay, rev merge, invalid days dropped: OK');
}

// ---- 4. Days list
{
  const days = mergeDays([readMonth({ v: 1, kind: 'hopmap-days', days: [
    day('2026-12-09', { totals: { moving_s: 720, still_s: 0, gap_s: 0, distance_m: 800 }, steps: 1904 }),
    day('2026-12-11', { atLeast: true, steps: 0, totals: { moving_s: 2400, still_s: 0, gap_s: 3000, distance_m: 4100 } }),
    day('2026-12-12', { steps: 8412, totals: { moving_s: 7800, still_s: 0, gap_s: 0, distance_m: 12300 } }),
    day('2026-11-02', { totals: { moving_s: 0, still_s: 86000, gap_s: 0, distance_m: 0 }, trips: [], byMode: {} }),
  ] })]);
  const rows = dayRows(days, '2026-12-12');
  assert.deepStrictEqual(rows.map((r) => r.date), ['2026-12-12', '2026-12-11', '2026-12-09', '2026-11-02']);   // newest first
  assert.deepStrictEqual(rows.map((r) => r.name), ['Today', 'Yesterday', 'Wed 9 Dec', 'Mon 2 Nov']);
  assert.strictEqual(rows[0].text, '12.3 km - 2 h 10 min in transit - 8,412 steps');
  assert.strictEqual(rows[1].text, 'at least 4.1 km - 40 min in transit');   // gap day: "at least"; steps 0 are not shown
  assert.strictEqual(rows[2].text, '800 m - 12 min in transit - 1,904 steps');
  assert.strictEqual(rows[3].text, 'No trip');   // two stays, no trip
  const cont = dayRows(new Map([['2026-12-03', day('2026-12-03', { totals: { moving_s: 0, still_s: 3600, gap_s: 0, distance_m: 0 }, trips: [], stays: [{ start: at('2026-12-03', 0, 0), end: at('2026-12-03', 1, 0), place: 2, cont: true, gaps: [] }] })]]), '2026-12-12');
  assert.strictEqual(cont[0].text, 'Place 2, all day');
  assert.strictEqual(dayRows(new Map([['2026-12-03', day('2026-12-03', { totals: { moving_s: 0, still_s: 3600, gap_s: 0, distance_m: 0 }, trips: [] , stays: [{ start: at('2026-12-03', 0, 0), end: at('2026-12-03', 1, 0), place: 2, gaps: [] }] })]]), '2026-12-12')[0].text, 'No trip');
  assert.ok(rows.every((r) => !/\b0 steps\b/.test(r.text)));
  assert.strictEqual(dayRows(new Map(), 'x').length, 0);
  assert.strictEqual(fmtDist(12345), '12.3 km'); assert.strictEqual(fmtDist(999), '999 m'); assert.strictEqual(fmtSecs(7800), '2 h 10 min');
  console.log('day list: order, names, "at least", steps rules: OK');
}

// ---- 5. Timeline
{
  const d = day('2026-12-11', {
    stays: [
      { start: at('2026-12-11', 0, 0), end: at('2026-12-11', 7, 40), place: 1, gaps: [] },
      { start: at('2026-12-11', 8, 5), end: at('2026-12-11', 17, 30), place: 2, gaps: [{ start: at('2026-12-11', 11, 0), end: at('2026-12-11', 13, 0), reason: 'location_off', movement: null }] },
    ],
    trips: [
      trip('2026-12-11', 7, 40, 8, 5, { mode_guess: 'vehicle', distance_m: 18000, moving_s: 1450, mean_kmh: 30.9, p50_kmh: 31.4, p95_kmh: 48.6, p5_kmh: 9 }),
      trip('2026-12-11', 17, 30, 18, 0, { mode_guess: 'vehicle', mode_user: 'train', gaps: [{ start: at('2026-12-11', 17, 40), end: at('2026-12-11', 17, 50), reason: 'weird_new_code', movement: null }] }),
      { id: 1, start: at('2026-12-11', 18, 0), end: at('2026-12-11', 21, 0), mode_guess: 'unknown', confidence: null, mode_user: null, distance_m: 0, moving_s: 0, hist: [], gaps: [{ start: at('2026-12-11', 18, 0), end: at('2026-12-11', 21, 0), reason: 'process_restarted', movement: 'vehicle' }] },
      trip('2026-12-11', 21, 0, 21, 10, { mode_guess: 'hoverboard' }),
    ],
  });
  const rows = dayTimeline(d);
  assert.deepStrictEqual(rows.map((r) => r.kind), ['stay', 'trip', 'stay', 'trip', 'trip']);   // no gap rows (V-OD b)
  assert.ok(!rows.some((r) => /Not recorded/.test(r.text)));
  assert.strictEqual(d.stays[1].gaps.length, 1);   // the data keeps its gap flags
  assert.strictEqual(rows[0].text, 'Place 1  00:00 - 07:40');   // zone of the phone (+60 min)
  assert.strictEqual(rows[1].text, 'Vehicle?  24 min - 18 km');
  assert.strictEqual(rows[3].label, 'Train');               // chosen on the phone: no "?"
  assert.ok(/^at least /.test(rows[3].detail));             // a trip with a gap is partial
  assert.strictEqual(rows[4].label, 'Other?');              // unknown mode: "Other", never an error
  assert.ok(isGapOnly(d.trips[2]) && !isGapOnly(d.trips[0]));
  // gap-only trips are not trips
  assert.strictEqual(rows.filter((r) => r.kind === 'trip').length, 3);
  const card = tripCard(d.trips[0], TZ);
  assert.strictEqual(card.title, 'Vehicle? 07:40 - 08:05');
  assert.strictEqual(card.numbers, '18 km - 24 min - 31 km/h avg');
  assert.strictEqual(card.speeds, 'Typical 31 km/h - Fast 49 km/h - Slow 9 km/h');
  assert.ok(/Guessed by the phone: Vehicle/.test(card.origin));
  const c2 = tripCard(d.trips[1], TZ);
  assert.ok(/Chosen on the phone: Train\. The phone guessed Vehicle\./.test(c2.origin));
  for (const c of [card, c2]) assert.ok(!/confidence|max/i.test(JSON.stringify(c)));
  assert.strictEqual(tripTitle({ mode_guess: 'walk', mode_user: 'car' }), 'Vehicle');
  assert.strictEqual(tripTitle({ mode_guess: 'walk', mode_user: 'other_vehicle' }), 'Vehicle');   // still chosen: no "?"
  assert.strictEqual(tripTitle({ mode_guess: 'vehicle', mode_user: null }), 'Vehicle?');
  assert.strictEqual(clockTz(at('2026-12-11', 8, 42), TZ), '08:42'); assert.strictEqual(dateTz(at('2026-12-11', 0, 0), TZ), '2026-12-11');
  assert.strictEqual(dayName('2026-12-11', '2026-12-12'), 'Yesterday');
  const r = dayRange({ date: '2026-12-11', tz_offset_min: TZ });
  assert.strictEqual(new Date(r.from).toISOString(), '2026-12-10T23:00:00.000Z'); assert.strictEqual(r.to - r.from, 86400000 - 1);
  assert.strictEqual(dayRange({ date: '2026-03-29', tz_offset_min: 60 }, 120).to - dayRange({ date: '2026-03-29', tz_offset_min: 60 }, 120).from, 23 * 3600000 - 1); // a 23 h day
  assert.strictEqual(gapReasonText('no_fix'), 'no position found'); assert.strictEqual(gapReasonText('no_gps_fix'), 'there was no GPS signal'); assert.strictEqual(gapReasonText('no_gps_fixx'), 'reason unknown'); assert.strictEqual(modeLabel('nonsense'), 'Other');
  console.log('timeline: stays, trips, no gap rows, gap-only, unknown mode and reason, trip card, zones: OK');
}

// ---- 6. statistics: merged histogram vs exact percentile (tolerance 1.0 km/h, DAYS.md 6.1)
{
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const exact = (samples, p) => { // exact time-weighted percentile of the raw samples
    const s = [...samples].sort((a, b) => a.v - b.v); const w = s.reduce((x, y) => x + y.w, 0); let c = 0;
    for (const x of s) { c += x.w; if (c >= p * w) return x.v; }
    return s[s.length - 1].v;
  };
  for (const [name, gen] of [
    ['walk', () => 3 + rnd() * 4],
    ['mixed', () => (rnd() < 0.5 ? 4 + rnd() * 2 : 30 + rnd() * 90)],
    ['slow', () => 1 + rnd() * 1.5],
    ['fast', () => 100 + rnd() * 49],
  ]) {
    const all = [], hists = [];
    for (let dd = 0; dd < 6; dd++) {            // six days, merged
      const bins = new Map();
      for (let i = 0; i < 400; i++) {
        const v = gen(), w = 5 + Math.floor(rnd() * 120);
        all.push({ v, w });
        const b = Math.floor(v); bins.set(b, (bins.get(b) || 0) + w);
      }
      hists.push([...bins.entries()].sort((a, b) => a[0] - b[0]));
    }
    const merged = mergeHists(hists);
    for (const p of [0.05, 0.5, 0.95]) {
      const got = percentile(merged, p), want = exact(all, p);
      assert.ok(Math.abs(got - want) <= 1.0, `${name} p${p * 100}: ${got} vs ${want}`);
    }
  }
  // exact walk of the rule on a hand example: 100 s at bin 4, 100 s at bin 6: p50 is the end of bin 4 (5.0)
  assert.strictEqual(percentile([[4, 100], [6, 100]], 0.5), 5);
  assert.strictEqual(percentile([[4, 100], [6, 100]], 0.25), 4.5);
  assert.strictEqual(percentile([], 0.5), null);
  // bins above 150 count in 150, merge adds bin by bin
  assert.deepStrictEqual(mergeHists([[[3, 10], [200, 5]], [[3, 5], [150, 1]], null, [[-1, 2]], [['x', 1]]]), [[0, 2], [3, 15], [150, 6]]);
  console.log('merged percentiles within 1.0 km/h of the exact ones (4 distributions x 3 percentiles): OK');
}

// ---- 7. Stats
{
  const today = '2026-12-12';
  const mk = (date, extra) => day(date, extra);
  const list = [
    mk('2026-12-12', { steps: 8000, byMode: { walk: { s: 600, m: 800, trips: 2, hist: [[4, 400], [5, 200]] }, vehicle: { s: 1300, m: 20000, trips: 1, hist: [[60, 1300]] } },
      trips: [trip('2026-12-12', 8, 0, 8, 10), trip('2026-12-12', 9, 0, 9, 10, { mode_user: 'car', mode_guess: 'vehicle' })] }),
    mk('2026-12-10', { atLeast: true, steps: 12000, byMode: { walk: { s: 600, m: 700, trips: 1, hist: [[4, 300], [5, 300]] }, car: { s: 600, m: 10000, trips: 1, hist: [[50, 600]] }, hoverboard: { s: 60, m: 100, trips: 1, hist: [[6, 60]] }, other: { s: 60, m: 100, trips: 1, hist: [[7, 60]] } } }),
    mk('2026-12-02', { steps: null }),                 // 10 days ago
    mk('2026-11-20', { steps: 0 }),                    // 22 days ago
    mk('2026-10-20'),                                  // outside the month
  ];
  const days = mergeDays([readMonth({ v: 1, kind: 'hopmap-days', days: list })]);
  const week = statsFor(days, 'week', today), month = statsFor(days, 'month', today), all = statsFor(days, 'all', today);
  assert.strictEqual(week.days, 2); assert.strictEqual(month.days, 4); assert.strictEqual(all.days, 5);
  assert.strictEqual(week.label, 'Last 7 days'); assert.strictEqual(month.label, 'Last 30 days');
  assert.strictEqual(all.label, 'Last 54 days');            // the whole recording period, labelled with the real number
  assert.strictEqual(statsFor(new Map([['2026-12-12', list[0]]]), 'all', today).label, 'Today');
  assert.strictEqual(statsFor(new Map([['2026-12-10', list[1]]]), 'all', today).label, 'Last 3 days');   // cut to the days since the first summary
  assert.strictEqual(statsFor(new Map([['2026-12-10', list[1]]]), 'week', today).label, 'Last 3 days');
  assert.strictEqual(statsFor(new Map(), 'all', today), null);
  assert.strictEqual(statsFor(days, 'week', '2026-06-01'), null);   // nothing at or before that date

  assert.ok(week.atLeast); assert.strictEqual(week.gapDays, 1);
  assert.strictEqual(week.guessed, 2);                       // one per day of the week; the corrected trip is not guessed
  assert.ok(/1 day had gaps/.test(statsNote(week)) && /2 trips are guessed/.test(statsNote(week)));
  assert.strictEqual(statsNote({ gapDays: 0, guessed: 0 }), '');
  const walk = week.rows.find((r) => r.key === 'walk');
  assert.strictEqual(walk.s, 1200); assert.strictEqual(walk.m, 1500); assert.strictEqual(walk.trips, 3);
  assert.ok(Math.abs(walk.meanKmh - 1500 / 1200 * 3.6) < 1e-9);   // metres / moving seconds, not a mean of percentiles
  assert.ok(Math.abs(walk.typical - 4.857) < 0.01 && walk.fast > walk.typical && walk.slow < walk.typical);
  const other = week.rows.find((r) => r.key === 'other');
  assert.strictEqual(other.s, 120); assert.strictEqual(other.label, 'Other');   // unknown mode strings join "Other"
  assert.deepStrictEqual(week.rows.map((r) => r.key), ['vehicle', 'walk', 'other']);   // by time spent; the old "car" is in "vehicle"
  const veh = week.rows.find((r) => r.key === 'vehicle');
  assert.deepStrictEqual([veh.label, veh.s, veh.m, veh.trips], ['Vehicle', 1900, 30000, 2]);   // 1300 + 600: totals add up
  assert.ok(Math.abs(week.rows.reduce((x, r) => x + r.share, 0) - 1) < 1e-9);
  assert.strictEqual(statsRowText(walk, true), 'at least 20 min - 1.5 km');
  assert.strictEqual(statsRowText(walk, false), '20 min - 1.5 km');
  assert.ok(/^Trips 3 - Mean speed 5 km\/h\nTypical 5 km\/h - Fast 5 km\/h - Slow 4 km\/h$/.test(statsDetail(walk)) || /Typical/.test(statsDetail(walk)));
  assert.deepStrictEqual(week.steps, { mean: 10000, best: 12000, days: 2 });
  assert.strictEqual(stepsText(week.steps), 'mean 10,000 a day - best 12,000');
  assert.strictEqual(month.steps.days, 2);                    // days without steps or with 0 do not count as 0
  const none = statsFor(new Map([['2026-12-12', mk('2026-12-12')]]), 'week', today);
  assert.strictEqual(none.steps, null); assert.strictEqual(stepsText(none.steps), '');
  // never a maximum anywhere
  for (const r of week.rows) assert.ok(!Object.keys(r).some((k) => /max/i.test(k)));
  assert.ok(!/max/i.test(statsDetail(walk)));
  console.log('stats: periods, labels, at least, guessed, unknown mode, steps, no maximum: OK');
}

// ---- 8. Parking
{
  const rec = { v: 1, kind: 'parking', at: Date.parse('2026-12-11T07:42:00Z'), lat: 48.0, lon: 2.0, accM: 8.0, tripStart: 1, manual: false };
  const p = readParking({ ...rec, extra: 1 });
  assert.ok(p && p.lat === 48 && p.accM === 8);
  for (const bad of [null, {}, { ...rec, v: 2 }, { ...rec, kind: 'other' }, { ...rec, lat: 95 }, { ...rec, lon: 'x' }, { ...rec, at: undefined }]) assert.strictEqual(readParking(bad), null);
  assert.strictEqual(readParking({ ...rec, manual: true }).manual, true);
  const pos = { lat: 48.00315, lon: 2.0 };
  const d = parkingDistanceM(p, pos);
  assert.ok(Math.abs(d - 350) < 2, String(d));
  assert.strictEqual(parkingDistanceM(p, null), null); assert.strictEqual(parkingDistanceM(null, pos), null);
  assert.strictEqual(parkingPopup(p, pos, () => '08:42'), 'Parked at 08:42 - 350 m from the phone position');
  assert.strictEqual(parkingPopup(p, { lat: 48.05, lon: 2.0 }, () => '08:42'), 'Parked at 08:42 - 5.6 km from the phone position');
  assert.strictEqual(parkingPopup(p, null, () => '08:42'), 'Parked at 08:42');
  console.log('parking: parse, bad records, distance, popup: OK');
}

// ---- 8b. Merged trips are displayed as received (DAYS.md item 32): `parts` is only a hint
{
  const base = (parts) => trip('2026-12-11', 7, 40, 8, 5, { mode_guess: 'walk', mode_user: 'walk', distance_m: 3000, moving_s: 1500, ...(parts === undefined ? {} : { parts }) });
  const d = day('2026-12-11', { trips: [base(3), base(undefined), base(1), base('3'), base(2.5), base(0), base(-4), base(null), base(1e9)] });
  const before = JSON.stringify(d);
  const rows = dayTimeline(d).filter((r) => r.kind === 'trip');
  assert.strictEqual(rows.length, 9, 'nine trips in, nine rows out: the viewer never merges nor splits');
  assert.strictEqual(tripCard(d.trips[0], TZ).merged, '3 trips of the same activity shown as one');
  assert.strictEqual(tripCard(d.trips[1], TZ).merged, '');
  for (const i of [2, 3, 4, 5, 6, 7, 8]) assert.strictEqual(tripCard(d.trips[i], TZ).merged, '', 'unknown parts ignored: ' + i);
  assert.deepStrictEqual([partsOf(d.trips[0]), partsOf(d.trips[2]), partsOf(null), partsOf({ parts: 2 })], [3, 1, 1, 2]);
  // the numbers of a merged trip are the received ones (no recomputation), and Stats count the byMode counts as received
  assert.strictEqual(tripCard(d.trips[0], TZ).numbers, tripCard(d.trips[1], TZ).numbers);
  assert.strictEqual(JSON.stringify(d), before, 'the day summary is never modified');
  const days = mergeDays([{ month: '2026-12', seq: 1, days: [{ ...d, byMode: { walk: { s: 1500, m: 3000, trips: 1, hist: [[7, 1500]] } } }] }]);
  assert.strictEqual(statsFor(days, 'all', '2026-12-11').rows[0].trips, 1, 'byMode counted as received (a merged trip once)');
  console.log('merged trips (parts) displayed as received: OK');
}

// ---- 8c. Activity families of a day (V-U0 palette): slot order, byMode as received, trips as the fallback
{
  const withBy = day('2026-12-11', { byMode: { train: { s: 600, m: 5000, trips: 1 }, walk: { s: 1200, m: 1500, trips: 2 }, vehicle: { s: 300, m: 4000, trips: 1 }, tram: { s: 60, m: 400, trips: 1 }, hoverboard: { s: 30, m: 10, trips: 1 }, bus: { s: 0, m: 0, trips: 0 } } });
  const acts = dayActivities(withBy);
  assert.deepStrictEqual(acts.map((a) => [a.id, a.s]), [['walk', 1200], ['car', 300], ['public', 660], ['other', 30]], 'slot order, train + tram = public, vehicle = car, unknown = other, empty bus dropped');
  const noBy = day('2026-12-11', { trips: [trip('2026-12-11', 7, 0, 7, 20, { mode_guess: 'vehicle', mode_user: 'bike', moving_s: 1000, distance_m: 5000 }), trip('2026-12-11', 8, 0, 8, 10, { mode_guess: 'walk', moving_s: 500, distance_m: 600 })] });
  delete noBy.byMode;
  assert.deepStrictEqual(dayActivities(noBy).map((a) => [a.id, a.s]), [['walk', 500], ['bike', 1000]]);
  assert.deepStrictEqual(dayActivities(day('2026-12-11', { byMode: {}, trips: [] })), []);
  assert.deepStrictEqual(dayActivities(null), []);
  console.log('day activity families: OK');
}

// ---- 9. Absence (V-D6)
{
  assert.strictEqual(noDaysLine(), 'This phone does not send day summaries');
  assert.strictEqual(mergeDays([]).size, 0); assert.strictEqual(dayRows(mergeDays([]), '2026-12-12').length, 0);
  assert.strictEqual(statsFor(mergeDays([readMonth({ v: 1, kind: 'hopmap-days', days: [{ v: 3, date: '2026-12-11' }] })]), 'all', '2026-12-12'), null);
  console.log('absence and unknown versions: OK');
}
// ---- 8. D-SPLIT (hopmap DAYS.md, 2026-12-15): a move over a long hole is trip, gap-only trip, trip (more and shorter trips)
{
  const gap = [{ start: at('2026-12-15', 16, 10), end: at('2026-12-15', 17, 35), reason: 'no_gps_fix', movement: null }];
  const d = day('2026-12-15', {
    atLeast: true,
    totals: { moving_s: 3000, still_s: 0, gap_s: 5100, distance_m: 52000 },
    stays: [{ start: at('2026-12-15', 0, 0), end: at('2026-12-15', 15, 0), place: 1, gaps: [] }, { start: at('2026-12-15', 18, 30), end: at('2026-12-15', 23, 59), place: 2, gaps: [] }],
    trips: [
      trip('2026-12-15', 15, 0, 16, 10, { mode_guess: 'vehicle', distance_m: 30000, moving_s: 1800 }),
      { id: 2, start: at('2026-12-15', 16, 10), end: at('2026-12-15', 17, 35), mode_guess: 'unknown', confidence: null, mode_user: null, distance_m: 0, moving_s: 0, hist: [], gaps: gap },
      trip('2026-12-15', 17, 35, 18, 30, { mode_guess: 'vehicle', distance_m: 22000, moving_s: 1200 }),
    ],
  });
  const rows = dayTimeline(d);
  assert.deepStrictEqual(rows.map((r) => r.kind), ['stay', 'trip', 'trip', 'stay']);        // the hole is not drawn, the two parts are two trips
  assert.ok(!rows.some((r) => /Not recorded/.test(r.text)));
  assert.strictEqual(rows[1].text, 'Vehicle?  30 min - 30 km'); assert.strictEqual(rows[2].text, 'Vehicle?  20 min - 22 km');
  assert.strictEqual(dayRows(new Map([[d.date, d]]), '2026-12-15')[0].text, 'at least 52 km - 50 min in transit');   // the day's figures (gap flag) are unchanged
  const st = statsFor(new Map([[d.date, d]]), 'week', '2026-12-15');
  assert.ok(st.atLeast);
  console.log('D-SPLIT: split trips and a gap-only trip: OK');
}
// CR-B1: switch phone and back. The reads are cleared on a phone change; a month still cached must come back
// without a new download, a changed month is downloaded again, a purged month leaves, a network error is retried.
{
  const cache = {};
  const reads = new Map();
  let downloads = [];
  const readOf = (path, seq) => ({ month: '2026-12', seq, days: [{ path }] });
  const load = async (f) => { downloads.push(f.path); if (f.fail) throw new Error(f.fail); return readOf(f.path, f.seq || 1); };
  const isFinal = (e) => !/HTTP|fetch|network/i.test(e.message);
  const A = [{ path: 'A/days/2026-11.sealed', mtime: 't1' }, { path: 'A/days/2026-12.sealed', mtime: 't1' }];
  const B = [{ path: 'B/days/2026-12.sealed', mtime: 't1' }];
  await syncMonthReads({ files: A, reads, cache, passphrase: 'pA', load, isFinal });
  assert.deepStrictEqual(downloads, A.map((f) => f.path));
  assert.strictEqual(reads.size, 2);
  reads.clear(); downloads = [];                                       // switch to phone B
  await syncMonthReads({ files: B, reads, cache, passphrase: 'pB', load, isFinal });
  assert.deepStrictEqual([...reads.keys()], [B[0].path]);
  reads.clear(); downloads = [];                                       // back to phone A: nothing changed on the server
  await syncMonthReads({ files: A, reads, cache, passphrase: 'pA', load, isFinal });
  assert.deepStrictEqual(downloads, [], 'cached months are not downloaded again');
  assert.deepStrictEqual([...reads.keys()].sort(), A.map((f) => f.path), 'cached months are listed again (the bug: Days said "no day")');
  // A changed month is downloaded again; a purged one leaves reads and cache.
  downloads = [];
  await syncMonthReads({ files: [{ ...A[1], mtime: 't2', seq: 2 }], reads, cache, passphrase: 'pA', load, isFinal });
  assert.deepStrictEqual(downloads, [A[1].path]);
  assert.deepStrictEqual([...reads.keys()], [A[1].path]);
  assert.strictEqual(reads.get(A[1].path).seq, 2);
  assert.ok(!cache[A[0].path], 'purged month dropped from the cache');
  // Network error: not cached, retried next time. Format error: cached as unreadable, not retried.
  const N = [{ path: 'C/days/2026-12.sealed', mtime: 't1', fail: 'C → HTTP 502' }, { path: 'C/days/2026-11.sealed', mtime: 't1', fail: 'bad seal' }];
  reads.clear(); downloads = [];
  await syncMonthReads({ files: N, reads, cache, passphrase: 'pC', load, isFinal });
  assert.strictEqual(reads.size, 0);
  downloads = [];
  await syncMonthReads({ files: N, reads, cache, passphrase: 'pC', load, isFinal });
  assert.deepStrictEqual(downloads, [N[0].path], 'only the network failure is retried');
  console.log('CR-B1: switch phone and back keeps the cached months listed: OK');
}
console.log('days.test: all OK');
