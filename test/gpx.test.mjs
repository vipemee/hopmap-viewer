// V-D2 tests: GPX 1.1 export from the trace the viewer holds. Synthetic data only.
// Run with Electron's node: ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe test/gpx.test.mjs
import assert from 'assert';
import { buildGpx, segmentsOf, pointsBetween, tripTrack, dayTracks, rangeTrack, tripName, tripFileName, dayFileName, xmlEscape } from '../src/gpx.mjs';

const T0 = Date.parse('2026-12-11T07:00:00Z');   // 08:00 at +60 min
const MIN = 60000;
const pt = (min, lat = 48.0, lon = 2.0, alt) => ({
  lat, lon, t: T0 + min * MIN,
  f: { type: 'Feature', geometry: { type: 'Point', coordinates: alt == null ? [lon, lat] : [lon, lat, alt] }, properties: { timestamp: new Date(T0 + min * MIN).toISOString() } },
});
// a walk: one point per minute, 0.0002 degrees of latitude (22 m) each
const walk = (from, to, lat0 = 48.0) => { const o = []; for (let m = from; m <= to; m++) o.push(pt(m, lat0 + (m - from) * 0.0002, 2.0)); return o; };

// tiny well-formedness check (no XML parser in node): tags balance, attributes quoted, no stray "&"
function wellFormed(xml) {
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  const stack = [];
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g;
  let m, last = 0;
  const body = xml.replace(/^<\?xml[^>]*\?>/, '');
  while ((m = re.exec(body))) {
    const between = body.slice(last, m.index);
    assert.ok(!/[<>]/.test(between), 'stray angle bracket: ' + between);
    assert.ok(!/&(?!(amp|lt|gt|quot|apos);)/.test(between + m[3]), 'unescaped ampersand');
    last = re.lastIndex;
    if (m[4]) continue;
    if (m[1]) assert.strictEqual(stack.pop(), m[2], 'closing tag ' + m[2]); else stack.push(m[2]);
  }
  assert.ok(!/[<>]/.test(body.slice(last)));
  assert.strictEqual(stack.length, 0, 'unclosed tags');
}
const count = (s, re) => (s.match(re) || []).length;

// ---- 1. one continuous part = one segment
{
  const pts = walk(0, 9);
  const segs = segmentsOf(pts);
  assert.strictEqual(segs.length, 1); assert.strictEqual(segs[0].length, 10);
  assert.deepStrictEqual(segmentsOf([]), []);
  console.log('continuous trace: one segment: OK');
}

// ---- 2. only a gap the phone flagged starts a new segment (PHASES v1: no time or speed rule of the viewer)
{
  const pts = [...walk(0, 4), ...walk(30, 34, 48.01)];   // 1.1 km apart after 26 minutes, no flag: one segment
  assert.strictEqual(segmentsOf(pts).length, 1);
  const f = [...walk(0, 4), ...walk(30, 34, 48.01)];
  f[5].f.properties.gap_reason = 'location_off';          // the phone's flag on the point after the hole
  const segs = segmentsOf(f);
  assert.strictEqual(segs.length, 2);
  assert.strictEqual(segs[0].length, 5); assert.strictEqual(segs[1].length, 5);
  assert.ok(segs[0][4].t < segs[1][0].t);
  const still = [pt(0), pt(25), pt(50)];
  assert.strictEqual(segmentsOf(still).length, 1);
  // a gap flagged by the phone splits (a day record's gap)
  const flagged = segmentsOf(walk(0, 9), [{ start: T0 + 4.2 * MIN, end: T0 + 4.8 * MIN }]);
  assert.strictEqual(flagged.length, 2); assert.strictEqual(flagged[0].length, 5); assert.strictEqual(flagged[1].length, 5);
  assert.strictEqual(segmentsOf(walk(0, 9), [{ start: T0 + 20 * MIN, end: T0 + 30 * MIN }]).length, 1);   // outside: no split
  console.log('flagged gap, no viewer rule: OK');
}

// ---- 3. GPX text: valid, UTC, ele only when present, 6 decimals, escaping
{
  const a = pt(0, 48.1234567891, 2.9876543219, 123.456), b = pt(1, 48.5, -0.5);
  const xml = buildGpx([{ name: 'Walk 2026-12-11 08:00 <&"x">', segments: [[a, b]] }, { name: 'empty', segments: [] }]);
  wellFormed(xml);
  assert.ok(xml.includes('<gpx version="1.1" creator="HopMap Viewer" xmlns="http://www.topografix.com/GPX/1/1">'));
  assert.ok(xml.includes('<trkpt lat="48.123457" lon="2.987654"><ele>123.5</ele><time>2026-12-11T07:00:00Z</time></trkpt>'));
  assert.ok(xml.includes('<trkpt lat="48.5" lon="-0.5"><time>2026-12-11T07:01:00Z</time></trkpt>'));   // no <ele> without an altitude
  assert.strictEqual(count(xml, /<ele>/g), 1);
  assert.strictEqual(count(xml, /<trk>/g), 1);                                                     // a track without segment is left out
  assert.ok(xml.includes('Walk 2026-12-11 08:00 &lt;&amp;&quot;x&quot;&gt;'));
  assert.ok(!/extensions|account|Z\d/.test(xml));
  assert.strictEqual(xmlEscape("a&b<'"), 'a&amp;b&lt;&apos;');
  console.log('GPX 1.1 text: well formed, UTC time, ele only if present, 6 decimals, escaping: OK');
}

// ---- 4. a trip: points between start and end, name = effective activity, date and start time (zone of the phone)
{
  const pts = [...walk(-20, -10), ...walk(0, 9), ...walk(40, 50)];
  const trip = { start: T0, end: T0 + 9 * MIN, mode_guess: 'vehicle', mode_user: 'car', gaps: [] };
  const tr = tripTrack(trip, pts, 60);
  assert.strictEqual(tr.name, 'Vehicle 2026-12-11 08:00');
  assert.strictEqual(tr.segments.length, 1); assert.strictEqual(tr.segments[0].length, 10);
  assert.strictEqual(tripName({ ...trip, mode_user: null }, 60), 'Vehicle 2026-12-11 08:00');   // the guess without "?"
  assert.strictEqual(tripName({ ...trip, mode_user: null, mode_guess: 'weird' }, 60), 'Other 2026-12-11 08:00');
  assert.strictEqual(tripFileName(trip, 60), 'hopmap-vehicle-2026-12-11-0800.gpx');
  assert.strictEqual(tripFileName({ ...trip, mode_user: 'other_vehicle' }, 60), 'hopmap-vehicle-2026-12-11-0800.gpx');
  // a flagged gap of the trip splits its track in two segments, nothing is joined across it
  const gapped = tripTrack({ ...trip, gaps: [{ start: T0 + 4.1 * MIN, end: T0 + 4.9 * MIN, reason: 'no_fix' }] }, pts, 60);
  assert.strictEqual(gapped.segments.length, 2);
  assert.strictEqual(gapped.segments.reduce((n, s) => n + s.length, 0), 10);
  assert.strictEqual(tripTrack({ ...trip, start: T0 + 100 * MIN, end: T0 + 110 * MIN }, pts, 60), null);   // no point: nothing to export
  const xml = buildGpx([gapped]); wellFormed(xml);
  assert.strictEqual(count(xml, /<trkseg>/g), 2);
  console.log('trip track: window, name, flagged gap: OK');
}

// ---- 5. a day: one track per trip in order, gap-only trips skipped; a range without any summary
{
  const pts = [...walk(0, 9), ...walk(60, 69, 48.1)];
  const day = {
    date: '2026-12-11', tz_offset_min: 60,
    trips: [
      { start: T0 + 60 * MIN, end: T0 + 69 * MIN, mode_guess: 'bike', mode_user: null, distance_m: 900, moving_s: 500, gaps: [] },
      { start: T0, end: T0 + 9 * MIN, mode_guess: 'walk', mode_user: null, distance_m: 900, moving_s: 500, gaps: [] },
      { start: T0 + 20 * MIN, end: T0 + 50 * MIN, mode_guess: 'unknown', mode_user: null, distance_m: 0, moving_s: 0, gaps: [{ start: T0 + 20 * MIN, end: T0 + 50 * MIN, reason: 'no_fix' }] },
    ],
  };
  const tracks = dayTracks(day, pts);
  assert.deepStrictEqual(tracks.map((t) => t.name), ['Walk 2026-12-11 08:00', 'Bike 2026-12-11 09:00']);
  assert.strictEqual(dayFileName(day), 'hopmap-2026-12-11.gpx');
  const xml = buildGpx(tracks); wellFormed(xml);
  assert.strictEqual(count(xml, /<trk>/g), 2); assert.strictEqual(count(xml, /<trkpt /g), 20);
  assert.deepStrictEqual(dayTracks({ date: '2026-12-11', trips: [] }, pts), []);

  // no day summary at all: the range of the map is one track, one segment per continuous part
  const r = rangeTrack(pts, null, null, 60);
  assert.strictEqual(r.name, 'Trace 2026-12-11 08:00'); assert.strictEqual(r.segments.length, 1);   // 51 minutes apart but not flagged by the phone: no cut
  assert.strictEqual(rangeTrack(pts, T0 + 2 * MIN, T0 + 5 * MIN, 60).segments[0].length, 4);
  assert.strictEqual(rangeTrack(pts, T0 + 1000 * MIN, null, 60), null);
  assert.strictEqual(pointsBetween(pts, T0, T0 + 9 * MIN).length, 10);
  assert.strictEqual(buildGpx([]).includes('<trk>'), false); wellFormed(buildGpx([]));
  console.log('day tracks, gap-only skipped, range without summaries: OK');
}
console.log('gpx.test: all OK');
