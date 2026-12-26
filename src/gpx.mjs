/**
 * V-D2: GPX 1.1 export from the filtered trace the viewer already holds (hopmap docs/DAYS.md section 7).
 * Works without day summaries. Pure: no DOM, no network.
 *
 *  - one <trk> per trip (name = effective activity, local date and start time: "Walk 2026-12-11 08:42");
 *    a whole day = one <trk> per trip in order; a range without summaries = one <trk> named "Trace <date> <time>";
 *  - one <trkseg> per continuous part: a gap (the viewer's gap rule, and any flagged gap of the phone) starts a new
 *    segment, points are never joined across a gap;
 *  - <time> in UTC always, <ele> only when the point has one, coordinates rounded to 6 decimals, no extension,
 *    no account data.
 * Points are { lat, lon, t (epoch ms), f (GeoJSON feature), num? }, sorted by time (src/trace-display.mjs).
 */
import { findGaps, splitAtGaps } from './trace-display.mjs';
import { clockTz, dateTz, effectiveMode, modeKey, isGapOnly, tzOf } from './days.mjs';
import { english } from './i18n/index.mjs';

/* The exported file (track names, file names) stays in English: it is a file format, read by other programs. */
const modeWord = (trip) => english('mode_' + modeKey(effectiveMode(trip)));

export const GPX_CREATOR = 'HopMap Viewer';

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

export function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** Points with from <= t <= to (null = open end). */
export function pointsBetween(pts, from, to) {
  return pts.filter((p) => isNum(p.t) && p.t > 0 && (from == null || p.t >= from) && (to == null || p.t <= to));
}

/** True when the interval between two consecutive points overlaps a gap the phone flagged ({ start, end }). */
function crossesFlagged(a, b, flagged) {
  for (const g of flagged) if (a.t <= g.end && b.t >= g.start) return true;
  return false;
}

/**
 * Continuous parts of pts (sorted by time): split at the viewer's gaps and at every flagged gap of the phone.
 * Returns an array of segments (arrays of points), never an empty segment.
 */
export function segmentsOf(pts, flaggedGaps = []) {
  if (!pts.length) return [];
  const cuts = findGaps(pts);
  const have = new Set(cuts.map((g) => g.i));
  if (flaggedGaps.length) {
    for (let i = 1; i < pts.length; i++) if (!have.has(i) && crossesFlagged(pts[i - 1], pts[i], flaggedGaps)) cuts.push({ i });
  }
  return splitAtGaps(pts, cuts).filter((s) => s.length);
}

/** Altitude of a point when it has one (GeoJSON third coordinate), else null. */
export function eleOf(p) {
  const c = p && p.f && p.f.geometry && p.f.geometry.coordinates;
  return Array.isArray(c) && isNum(c[2]) ? c[2] : null;
}

const r6 = (x) => (Math.round(x * 1e6) / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0');
const utc = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';

/** tracks: [{ name, segments: [[point]] }] -> GPX 1.1 text. A track with no segment is left out. */
export function buildGpx(tracks) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    `<gpx version="1.1" creator="${xmlEscape(GPX_CREATOR)}" xmlns="http://www.topografix.com/GPX/1/1">`];
  for (const tr of tracks) {
    const segs = (tr.segments || []).filter((s) => s.length);
    if (!segs.length) continue;
    out.push('  <trk>', `    <name>${xmlEscape(tr.name)}</name>`);
    for (const seg of segs) {
      out.push('    <trkseg>');
      for (const p of seg) {
        const ele = eleOf(p);
        out.push(`      <trkpt lat="${r6(p.lat)}" lon="${r6(p.lon)}">` + (ele != null ? `<ele>${Math.round(ele * 10) / 10}</ele>` : '') + `<time>${utc(p.t)}</time></trkpt>`);
      }
      out.push('    </trkseg>');
    }
    out.push('  </trk>');
  }
  out.push('</gpx>');
  return out.join('\n') + '\n';
}

/** "Walk 2026-12-11 08:42" in the zone of the phone (effective activity, no "?"). */
export function tripName(trip, offMin) {
  return `${modeWord(trip)} ${dateTz(trip.start, offMin)} ${clockTz(trip.start, offMin)}`;
}

/** The track of one trip: the trace points between its start and end, cut at its flagged gaps. null when it has no point. */
export function tripTrack(trip, pts, offMin) {
  const inside = pointsBetween(pts, trip.start, trip.end);
  const segments = segmentsOf(inside, Array.isArray(trip.gaps) ? trip.gaps.filter((g) => g && isNum(g.start) && isNum(g.end)) : []);
  return segments.length ? { name: tripName(trip, offMin), segments } : null;
}

/** One track per trip of a day, in time order; gap-only trips and trips without points are skipped. */
export function dayTracks(day, pts) {
  const off = tzOf(day);
  return (Array.isArray(day.trips) ? day.trips : [])
    .filter((t) => t && isNum(t.start) && isNum(t.end) && !isGapOnly(t))
    .sort((a, b) => a.start - b.start)
    .map((t) => tripTrack(t, pts, off))
    .filter(Boolean);
}

/** A range of the trace (from the map, no summary needed) as ONE track named "Trace <date> <time>" in the zone offMin. */
export function rangeTrack(pts, from, to, offMin) {
  const inside = pointsBetween(pts, from, to);
  const segments = segmentsOf(inside);
  if (!segments.length) return null;
  const t0 = inside[0].t;
  return { name: `Trace ${dateTz(t0, offMin)} ${clockTz(t0, offMin)}`, segments };
}

/** File names: "hopmap-walk-2026-12-11-0842.gpx", "hopmap-2026-12-11.gpx", "hopmap-trace-2026-12-11-0842.gpx". */
export function tripFileName(trip, offMin) {
  return `hopmap-${modeWord(trip).toLowerCase().replace(/\s+/g, '-')}-${dateTz(trip.start, offMin)}-${clockTz(trip.start, offMin).replace(':', '')}.gpx`;
}
export const dayFileName = (day) => `hopmap-${day.date}.gpx`;
export function rangeFileName(offMin, t) {
  return `hopmap-trace-${dateTz(t, offMin)}-${clockTz(t, offMin).replace(':', '')}.gpx`;
}
