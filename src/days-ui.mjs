/** Days and Stats pages, the parking signs, GPX exports. */
import { isMinimum } from './data-mode.mjs';
import { fmtClock } from './clock-text.mjs';
import { escHtml } from './html.mjs';
import { isDefinitive, drawnPoints } from './trace-display.mjs';
import { parkingPopup, todayIn } from './days.mjs';
import { buildGpx, dayFileName, dayTracks, tripTrack, tripFileName, pointsBetween, rangeTrack, rangeFileName } from './gpx.mjs';
import { createDaysView, createStatsView } from './days-view.mjs';
import { t } from './i18n/index.mjs';
import { shareInFlight } from 'pond-desktop/once';
import { parkingFlags, groupFlags, groupPopupText } from './parking-flags.mjs';
import { withParkingMerge } from './view-prefs.mjs';
import { nextFrame } from './busy.mjs';
import { app } from './state.mjs';
import { $, busy, setStatus, savePrefs } from './page.mjs';
import { map } from './map.mjs';
import { filteredPtsArr, lastSets, toPtsLocal, showAllPts, rangeFrom, rangeTo, setRange } from './trace-view.mjs';
import { loader } from './phone-files.mjs';
import { mainHidden, isLive } from './phones-ui.mjs';
import { statusOf } from './watch-ui.mjs';
import { sendsGroup } from './group-ui.mjs';
import { appMode, showView } from './views.mjs';

/* V-D1 / V-D3: day summaries (days/<yyyy-mm>.sealed) and the parking record (parking.sealed) of the selected phone. */
export const daysState = { dir: null, reads: new Map(), noFiles: true, map: new Map(), parking: null, phonePos: null };
let parkingMarker = null;
export let daysView = null, statsView = null; // created at the end of the file
$('parkMergeM').onchange = () => {
  app.viewPrefs = withParkingMerge(app.viewPrefs, $('parkMergeM').value);
  $('parkMergeM').value = app.viewPrefs.parkingMergeM;
  savePrefs();
  syncParking();
};
$('parkMergeM').value = app.viewPrefs.parkingMergeM;
$('exportGpxRange').onclick = () => exportRange();

/* ---------- V-D1, V-D2, V-D3, V-D4, V-D6: days, GPX, parking marker, stats ----------
 * Contract: hopmap docs/DAYS.md (v1). days/<yyyy-mm>.sealed and parking.sealed are sealed like the viewer-delta
 * files (same passphrase, src/store-loader.mjs). The phone sends them only if its two OFF-by-default switches are on;
 * absent files = one plain line. The decisions live in src/days.mjs and src/gpx.mjs (unit-tested). */

export function clearDays() {
  daysState.dir = null; daysState.reads.clear(); daysState.map = new Map(); daysState.noFiles = true; daysState.parking = null; daysState.phonePos = null;
  syncParking(); daysView?.render(); statsView?.render();
}

/** Latest usable position of the trace (same filter as the current position of the map). */
function latestPosition(features) {
  let best = null, bestT = -Infinity, any = null, anyT = -Infinity;
  for (const f of features || []) {
    const c = f && f.geometry && f.geometry.coordinates;
    if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    const raw = f.properties && f.properties.timestamp;
    const tt = typeof raw === 'number' ? raw : Date.parse(raw || '');
    if (!Number.isFinite(tt)) continue;
    const p = { lat: c[1], lon: c[0], f };
    if (tt > anyT) { anyT = tt; any = p; }
    if (isDefinitive(p) && tt > bestT) { bestT = tt; best = p; }
  }
  const r = best || any;
  return r ? { lat: r.lat, lon: r.lon } : null;
}

const daysInFlight = new Map(); // CR-B3: store path -> running loadDaysFiles
export async function loadDays(storePath, storeNode, pr) {
  if (daysState.dir !== storePath) { daysState.reads.clear(); daysState.map = new Map(); daysState.parking = null; daysState.dir = storePath; }
  // Days are optional: a failure says so in one plain line and never touches the trace (V-D7).
  // CR-B3: one run per phone at a time (a second caller shares it).
  await shareInFlight(daysInFlight, storePath, () => busy.run(t('busy_days'), (task) => loadDaysFiles(storePath, storeNode, pr, task), { errorText: (e) => t('err_days', { error: e.message }), swallow: true }));
  if (app.activeStore === storePath) { syncParking(); daysView?.render(); statsView?.render(); }
}

async function loadDaysFiles(storePath, storeNode, pr, task) {
  daysState.phonePos = latestPosition(app.sealedSets && app.sealedSets.filtered);
  await loader.readDays(daysState, storeNode, pr, (done, total) => task.progress(t('busy_days_n', { done, total })));
}

/** The parking sign on the map: an icon only, popup "Parked at HH:MM - N m from the phone position". Hidden when absent. */
export function syncParking() {
  if (parkingMarker) { map.removeLayer(parkingMarker); parkingMarker = null; }
  const here = appMode === 'murena' && app.activeStore && daysState.dir === app.activeStore;
  const rec = here && !isMinimum(statusOf(app.activeStore)) ? daysState.parking : null; // V-M1: a record from before is not the present parking
  if (!here || mainHidden()) return;
  // V-I3: trace view = every parking of the displayed trace (the record + the day entries placed on the trace), flags closer
  // than the setting grouped into one; live view = only the latest parking (the record).
  const live = isLive(app.activeStore);
  const flags = parkingFlags({ record: rec, days: live ? [] : daysState.map.values(), pts: live ? [] : filteredPtsArr });
  if (!flags.length) return;
  parkingMarker = L.layerGroup().addTo(map);
  for (const g of groupFlags(flags, app.viewPrefs.parkingMergeM)) {
    const n = g.items.length;
    const icon = L.divIcon({ className: 'parking-icon', html: '<span aria-hidden="true">P' + (n > 1 ? '<sup>' + n + '</sup>' : '') + '</span>', iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12] });
    const m = L.marker([g.lat, g.lon], { icon, keyboard: false, alt: t('map_parking_alt') }).addTo(parkingMarker);
    const only = n === 1 && g.items[0].exact ? rec : null;   // the exact record keeps its distance to the phone position
    m.bindPopup(() => escHtml(only ? parkingPopup(only, daysState.phonePos, (ms) => fmtClock(ms)) : groupPopupText(g, (ms) => fmtClock(ms))));
  }
}

function daysModel() {
  const ok = appMode === 'murena' && app.activeStore && daysState.dir === app.activeStore;
  let latest = '', off = 0;
  if (ok) for (const [d, v] of daysState.map) if (d > latest) { latest = d; off = v.tz_offset_min || 0; }
  return { days: ok ? daysState.map : null, noFiles: ok && daysState.noFiles, minimum: ok && isMinimum(statusOf(app.activeStore)), group: ok && sendsGroup(app.activeStore), today: todayIn(Date.now(), off), hasTrace: !!(lastSets || filteredPtsArr.length) };
}

/** Every point of the filtered trace, as the map draws it (same display filter), sorted by time. */
function exportPoints() {
  const feats = lastSets ? lastSets.filtered : filteredPtsArr.map((p) => p.f);
  return drawnPoints(toPtsLocal(feats), showAllPts);
}

function downloadText(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/gpx+xml' }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

const localOffsetMin = (ms) => -new Date(ms).getTimezoneOffset();

function exportDone(name, tracks, nothing) {
  if (!tracks.length) { setStatus(nothing, 'err'); return; }
  downloadText(name, buildGpx(tracks));
  const parts = tracks.reduce((n, t) => n + t.segments.length, 0);
  setStatus(t('gpx_done', { name, tracks: tracks.length }) + (parts > tracks.length ? t('gpx_parts', { parts }) : '') + t('gpx_local'), 'ok');
}

/** Building a GPX of a big trace takes about 1 s per 200 000 points (measured): above BIG_GPX_POINTS the line shows first. */
const BIG_GPX_POINTS = 20000;
function exportBusy(fn) {
  const n = lastSets ? lastSets.filtered.length : filteredPtsArr.length;
  return busy.run(t('busy_gpx'), async () => { if (n >= BIG_GPX_POINTS) await nextFrame(); fn(); },
    { delayMs: n >= BIG_GPX_POINTS ? 0 : 400, errorText: (e) => t('err_gpx', { error: e.message }), swallow: true });
}
function exportDay(day) {
  return exportBusy(() => exportDone(dayFileName(day), dayTracks(day, exportPoints()), t('gpx_none_day')));
}
function exportTrip(day, trip) {
  return exportBusy(() => {
    const tr = tripTrack(trip, exportPoints(), day.tz_offset_min || 0);
    exportDone(tripFileName(trip, day.tz_offset_min || 0), tr ? [tr] : [], t('gpx_none_trip'));
  });
}
/** The shown range of the map (no day summary needed). */
function exportRange() {
  return exportBusy(() => {
    const pts = exportPoints();
    const inside = pointsBetween(pts, rangeFrom, rangeTo);
    const off = inside.length ? localOffsetMin(inside[0].t) : 0;
    const tr = rangeTrack(pts, rangeFrom, rangeTo, off);
    exportDone(tr ? rangeFileName(off, inside[0].t) : 'hopmap-trace.gpx', tr ? [tr] : [], t('gpx_none_range'));
  });
}

function showRangeOnMap(from, to) { showView('map'); setRange(from, to); }

daysView = createDaysView({ el: $('daysView'), model: daysModel, actions: { showRange: showRangeOnMap, exportDay, exportTrip, exportRange } });
statsView = createStatsView({ el: $('statsView'), model: daysModel });
