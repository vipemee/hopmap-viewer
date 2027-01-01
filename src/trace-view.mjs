/** The displayed trace: drawing it, Filtered / Raw / Rejected, the date range, the downloads of the trace as GeoJSON. */
import { lastFixIso } from './last-fix.mjs';
import { escHtml } from './html.mjs';
import { pointClass, pointSourceText, drawnPoints, sortByTime, numberPoints, currentPosition } from './trace-display.mjs';
import { isDrawablePoint, latestFeatureTime } from './trace-merge.mjs';
import { addHopTrace as addHopTraceR } from './trace-render.mjs';
import { t } from './i18n/index.mjs';
import { withMode, VIEW_TRACE } from './view-prefs.mjs';
import { nextFrame } from './busy.mjs';
import { cameraAction } from './camera.mjs';
import { gapReasonWords } from './moment.mjs';
import { app } from './state.mjs';
import { $, fmtTs, setStatus, busy } from './page.mjs';
import { map, camera, updateFollowBtn } from './map.mjs';
import { ACTIVITY_COLORS, DEVICE_STYLES, frogIcon, notePayloadLook, redrawLooks, deviceStyle } from './looks.mjs';
import { stopReplay, startReplay } from './replay.mjs';
import {
  seenHtml, rejectedCauseMap, updateGjLabels, currentStepPts, stepTo, renderGeojsonBrowsable, computeRejectedCauses, buildRawNav, selectRaw,
  userStepTo,
} from './point-ui.mjs';
import { momentReset, updateMomentControl } from './moment-ui.mjs';
import { traceHasPhases, actMeta, clearPhase, renderPhases } from './phases-ui.mjs';
import { showFolders } from './account-ui.mjs';
import { mainHidden, overlays, hiddenDevices, redrawOverlays, isLive, savePrefs, updateLiveBtn } from './phones-ui.mjs';
import { removeWatchMarker } from './watch-ui.mjs';
import { syncParking } from './days-ui.mjs';
import { appMode } from './views.mjs';

export let traceLayer = null;   // polyline + markers

$('fitBtn').onclick = () => {
  const b = L.latLngBounds([]);
  const add = (pts) => { for (const p of pts) b.extend([p.lat, p.lon]); };
  if (!mainHidden()) add(viewMode === 'raw' && rawPtsArr.length ? rawPtsArr : filteredPtsArr);
  for (const [dir, o] of overlays) if (!hiddenDevices.has(dir)) add(o.pts);
  if (b.isValid()) map.fitBounds(b.pad(0.2));
};

/* ---------- map ---------- */

let noRawOnPhone = false; // the displayed sealed trace has no raw section (phone build F9-3 and later)
export let rawLayerRef = null; // raw-measurements layer of the dual view
export let rejectedLayerRef = null; // raw points that the filter of the phone left out
export let viewMode = 'filtered';   // 'filtered' | 'raw' — which trace ← → navigates
export let rejectedOn = true;       // rejected layer visibility (only meaningful in raw mode)
export let filteredPtsArr = [];     // filtered points, sorted by ts (navigation order)
export let rawPtsArr = [];          // raw points, sorted by ts (navigation order in raw mode)
export let filteredTsSet = new Set(); // timestamps present in the filtered trace
let colorByMotion = false;

/** The toggle and its legend exist only while the shown trace carries labels from the phone (V-C4 / V-C5). */
export function syncActivityToggle() {
  const has = traceHasPhases();
  const btn = $('motionColorToggle'), lg = $('motionLegend');
  if (btn) btn.hidden = !has;
  if (lg) {
    lg.hidden = !(has && colorByMotion);
    lg.innerHTML = Object.keys(ACTIVITY_COLORS).map((a) => `<span><i style="background:${ACTIVITY_COLORS[a]}"></i>${escHtml(actMeta(a).label)}</span>`).join('');
  }
}

/** V-F3: show the non-GPS (network, fused) and coarse (accuracy above 100 m) points too; hidden by default. */
export let showAllPts = false;

/** Tooltip of a pad: its number in the time-sorted trace (same as the phone), time, accuracy, why it looks different. */
function padLabel(p) {
  const props = p.f.properties || {};
  const c = pointClass(p);
  return '#' + p.num + (p.ts ? ' ' + fmtTs(p.dts || p.ts) : '') + (props.accuracy_m ? ` ±${Math.round(props.accuracy_m)} m` : '') +
    (c.nonGps ? t('pad_not_gps', { provider: props.provider }) : '') + (c.coarse ? t('pad_coarse') : '') + (pointSourceText(p) ? ' - ' + pointSourceText(p) : '');
}

/** Draws pts (sorted, numbered) on a layer: hidden points are left out, gaps are not joined, big traces are simplified. */
export function addHopTrace(layer, pts, onPadClick, style = DEVICE_STYLES[0], byActivity = false) {
  return addHopTraceR(L, map, layer, drawnPoints(pts, showAllPts), {
    style, byActivity, activityColors: ACTIVITY_COLORS, onPadClick, label: padLabel, gapReasonText: gapReasonWords,
  });
}

/** Popup of the current position: the latest usable point, never a newer coarse one (F8-4). */
export function currentMarkerHtml(cur, title) {
  const p = cur.point;
  const acc = p.f.properties?.accuracy_m;
  const ni = cur.newerIgnored;
  const src = pointSourceText(p);
  return `<b>${title}</b> #${p.num}<br>${seenHtml(p)}` + (acc ? '<br>' + escHtml(t('popup_accuracy', { m: Math.round(acc) })) : '') + (src ? '<br>' + escHtml(t('popup_source', { source: src })) : '') +
    (ni ? `<br><i>${escHtml(t('popup_newer', { n: ni.num, at: fmtTs(ni.dts || ni.ts), acc: ni.f.properties?.accuracy_m ? `, ±${Math.round(ni.f.properties.accuracy_m)} m` : '' }))}</i>` : '');
}

/** First-run state: until a trace is shown, a card on the map says what to do. */
export function updateEmptyState() {
  const el = $('emptyState');
  if (el) el.hidden = !(appMode === 'murena' && !traceLayer && !app.paired);
}

export function clearTrace() {
  lastSets = null;
  momentReset();
  stopReplay();
  rejectedCauseMap.clear();
  app.activePhase = -1;
  if (app.phaseLayer && map) { map.removeLayer(app.phaseLayer); app.phaseLayer = null; }
  if (traceLayer) { map.removeLayer(traceLayer); traceLayer = null; }
  if (rawLayerRef) { map.removeLayer(rawLayerRef); rawLayerRef = null; }
  if (rejectedLayerRef) { map.removeLayer(rejectedLayerRef); rejectedLayerRef = null; }
  removeWatchMarker();
  app.currentFrog = null;
  if (app.stepMarker) { map.removeLayer(app.stepMarker); app.stepMarker = null; }
  if (app.selCircle) { map.removeLayer(app.selCircle); app.selCircle = null; }
  updateEmptyState();
}

export function toPtsLocal(features, numOf) {
  // numOf (optional Map feature -> number): keeps the numbers of the whole trace when only a date range is shown (V-F6)
  const pts = sortByTime((features || [])
    .filter(isDrawablePoint) // CR-B9: a malformed point is skipped, it no longer stops the drawing
    // dts = displayed datetime: a kept (reused) point shows the replaced fix's datetime
    // (replaced_timestamp) instead of its own stale timestamp.
    .map((f) => {
      // timestamp is ISO-8601 text, but tolerate epoch milliseconds (number) too.
      const raw = f.properties?.timestamp;
      const t = typeof raw === 'number' ? raw : (Date.parse(raw || '') || 0);
      const ts = typeof raw === 'number' ? new Date(raw).toISOString() : String(raw || '');
      const dts = f.properties?.replaced_timestamp || ts;
      // fix = time of the last real GPS fix (heartbeat last_fix_ts), '' on older phones.
      return { f, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], ts, dts, t, fix: lastFixIso(f.properties) };
    }));
  numberPoints(pts); // 1-based, by time (V-F2, V-F6): the same numbers as the phone
  if (numOf) pts.forEach((p) => { if (numOf.has(p.f)) p.num = numOf.get(p.f); });
  return pts;
}

/** The Raw button explains itself when the phone keeps its raw measurements. */
function updateRawButton() {
  const b = $('modeRaw');
  if (!b) return;
  b.title = noRawOnPhone ? t('raw_on_phone') : '';
  b.style.opacity = noRawOnPhone ? '0.6' : '';
}

/** Switches the ← → navigation (and GeoJSON highlight) between the filtered and raw traces. */
export function setViewMode(mode) {
  if (mode === 'raw' && !app.rawNavPts.length) { setStatus(t(noRawOnPhone ? 'raw_on_phone' : rawPtsArr.length ? 'raw_only_provisional' : 'raw_none'), 'err'); return; }
  viewMode = mode;
  $('modeFiltered')?.classList.toggle('on', mode === 'filtered');
  $('modeRaw')?.classList.toggle('on', mode === 'raw');
  const rt = $('rejectedToggle');
  if (rt) rt.disabled = mode !== 'raw'; // rejected points only make sense in raw mode
  if (mode === 'filtered') setRejectedVisible(false);
  else { setRejectedVisible(rejectedOn); }
  clearPhase(); // an isolated phase layer (raw points) must not survive a mode switch
  syncModeLayers(); // filtered mode shows only the filtered layer, raw mode only the raw one
  updateGjLabels();
  updateMomentControl();
  const pts = currentStepPts();
  if (pts.length) stepTo(pts.length - 1);
}

/** Adds/removes the filtered and raw layers on the map according to the current mode. */
export function syncModeLayers() {
  if (!map) return;
  const showFiltered = viewMode === 'filtered';
  const shown = !mainHidden(); // the selected phone can be hidden from the Phones list
  if (traceLayer) {
    if (showFiltered && shown && !map.hasLayer(traceLayer)) traceLayer.addTo(map);
    if ((!showFiltered || !shown) && map.hasLayer(traceLayer)) map.removeLayer(traceLayer);
  }
  if (rawLayerRef) {
    if (!showFiltered && shown && !map.hasLayer(rawLayerRef)) rawLayerRef.addTo(map);
    if ((showFiltered || !shown) && map.hasLayer(rawLayerRef)) map.removeLayer(rawLayerRef);
  }
  applyRejectedLayer();
}

/** Shows/hides the rejected-points layer (raw points absent from the filtered trace). */
export function setRejectedVisible(v) {
  rejectedOn = v;
  const rt = $('rejectedToggle');
  if (rt) { rt.classList.toggle('on', v); rt.disabled = viewMode !== 'raw'; }
  applyRejectedLayer();
}

function applyRejectedLayer() {
  const layer = rejectedLayerRef;
  if (!layer || !map) return;
  if (viewMode === 'raw' && rejectedOn && !mainHidden()) { if (!map.hasLayer(layer)) layer.addTo(map); }
  else if (map.hasLayer(layer)) map.removeLayer(layer);
}

/**
 * Downloads the DECRYPTED trace as a local .geojson file (purely local: Blob + object URL,
 * nothing is sent anywhere). Filtered features first, then raw-only points flagged
 * with "rejected_by_filter": true so no decrypted point is lost.
 */
function downloadGeojson() {
  if (!filteredPtsArr.length && !rawPtsArr.length) { setStatus(t('dl_nothing'), 'err'); return; }
  const feats = filteredPtsArr.map((p) => p.f);
  const rawOnly = rawPtsArr
    .filter((p) => !filteredTsSet.has(p.ts))
    .map((p) => ({ ...p.f, properties: { ...(p.f.properties || {}), rejected_by_filter: true } }));
  const fc = { type: 'FeatureCollection', exportedAt: new Date().toISOString(), features: [...feats, ...rawOnly] };
  const blob = new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'hopmap-trace-decrypted.geojson';
  a.click();
  URL.revokeObjectURL(a.href);
  setStatus(t('dl_done', { name: 'hopmap-trace-decrypted.geojson', n: feats.length, m: rawOnly.length }), 'ok');
}

export function drawFeatures(features) {
  clearTrace();
  filteredPtsArr = toPtsLocal(features);
  noRawOnPhone = false; updateRawButton();
  rawPtsArr = []; // plain GeoJSON import has no raw section
  filteredTsSet = new Set(filteredPtsArr.map((p) => p.ts));
  app.rawNavPts = []; app.provGroups = new Map(); app.rawIdxOf = new Map();
  renderGeojsonBrowsable(filteredPtsArr, []);
  if (viewMode !== 'filtered') setViewMode('filtered'); // raw mode is impossible without raw points
  if ($('downloadGeojson')) $('downloadGeojson').disabled = !filteredPtsArr.length;
  renderPhases();
  const pts = filteredPtsArr;
  if (!pts.length) return;
  startReplay(pts);

  traceLayer = L.layerGroup();
  const latlngs = pts.map((p) => [p.lat, p.lon]);
  addHopTrace(traceLayer, pts, null, DEVICE_STYLES[0], colorByMotion);
  const cur = currentPosition(pts, showAllPts);
  const last = cur.point;
  const acc = last.f.properties?.accuracy_m;
  const marker = L.marker([last.lat, last.lon], { icon: frogIcon(), keyboard: false }).addTo(traceLayer);
  marker.bindPopup(currentMarkerHtml(cur, escHtml(t('current_position'))));
  if (acc) L.circle([last.lat, last.lon], { radius: acc, color: '#2e8b57', opacity: 0.35, fillOpacity: 0.06 }).addTo(traceLayer);
  traceLayer.addTo(map);
  updateEmptyState();
  const act = cameraAction({ live: false, reason: camera.take('geojson') });
  if (act === 'follow') map.setView([last.lat, last.lon], Math.max(map.getZoom(), 14));
  else if (act === 'fit') map.fitBounds(L.polyline(latlngs).getBounds().pad(0.2));
  camera.moved('geojson');
}

/**
 * drawTraceSets draws BOTH histories of a trace:
 *  - filtered: the displayed trace, PositionPolicy applied in the app;
 *  - raw (orange): every measured point, unfiltered (imported backups and old phones only).
 * The Filtered / Raw buttons of the right dock show one of them. The GeoJSON text view shows both.
 */

/* Date range (time filter over the displayed trace): null = open end. Applies to the sealed trace and
 * imported backups (drawTraceSets); a plain GeoJSON import is always shown whole. */
export let rangeFrom = null, rangeTo = null;
export let lastSets = null;      // unfiltered sets of the current display, to redraw when the range changes

function ptTime(f) {
  const raw = f.properties?.timestamp;
  return typeof raw === 'number' ? raw : Date.parse(raw || '');
}

export function applyRange(sets) {
  if (rangeFrom == null && rangeTo == null) return sets;
  const keep = (f) => {
    const t = ptTime(f);
    return Number.isFinite(t) && (rangeFrom == null || t >= rangeFrom) && (rangeTo == null || t <= rangeTo);
  };
  return { filtered: sets.filtered.filter(keep), raw: (sets.raw || []).filter(keep) };
}

/** Point numbers of the WHOLE trace (feature -> number) when a date range hides part of it, else null (V-F6). */
export function rangeNumbers(allFeatures) {
  if (rangeFrom == null && rangeTo == null) return null;
  return new Map(toPtsLocal(allFeatures).map((p) => [p.f, p.num]));
}

const toLocalInput = (ms) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
};

function lastTraceTime() {
  const f = lastSets && lastSets.filtered;
  const t = f && f.length ? latestFeatureTime(f) : NaN; // CR-B13: a loop, not Math.max(...array)
  return Number.isFinite(t) ? t : null;
}

export function setRange(from, to) {
  rangeFrom = from; rangeTo = to;
  $('rangeFrom').value = from == null ? '' : toLocalInput(from);
  $('rangeTo').value = to == null ? '' : toLocalInput(to);
  const span = from != null && to == null && lastTraceTime() != null ? lastTraceTime() - from : null;
  $('range1h').classList.toggle('on', span === 3600000);
  $('range24h').classList.toggle('on', span === 86400000);
  $('rangeAll').classList.toggle('on', from == null && to == null);
  if (lastSets) {
    app.followPosition = false; updateFollowBtn(); // show the whole selected range, not the last point
    camera.request('range');
    drawTraceSets(lastSets);
  }
  redrawOverlays();
}

$('rangeFrom').onchange = () => { const v = $('rangeFrom').value; setRange(v ? new Date(v).getTime() : null, rangeTo); };
// CR-B10: the field has minute precision; a typed To includes its whole minute (14:30 keeps 14:30:20).
$('rangeTo').onchange = () => { const v = $('rangeTo').value; setRange(rangeFrom, v ? new Date(v).getTime() + 59999 : null); };
$('range1h').onclick = () => { const t = lastTraceTime(); if (t != null) setRange(t - 3600000, null); };
$('range24h').onclick = () => { const t = lastTraceTime(); if (t != null) setRange(t - 86400000, null); };
$('rangeAll').onclick = () => setRange(null, null);

/** A big trace blocks the page while it is drawn: say so first (the line shows at once, one frame is given to paint it). */
const BIG_TRACE_POINTS = 5000;
export async function drawTraceSetsBusy(allSets) {
  const n = (allSets.filtered || []).length + (allSets.raw || []).length;
  if (n < BIG_TRACE_POINTS) { drawTraceSets(allSets); return; }
  await busy.run(t('busy_drawing', { n }), async () => { await nextFrame(); drawTraceSets(allSets); }, { delayMs: 0, errorText: (e) => t('err_drawing', { error: e.message }), swallow: true });
}

/** A map layer whose content is made the first time it is shown: thousands of raw points cost nothing until then. */
function layerWhenShown(fill) {
  const layer = L.layerGroup();
  const onAdd = layer.onAdd;
  layer.onAdd = function (m) {
    layer.onAdd = onAdd;
    fill(layer); // each one goes on the map as it is added
    return this;
  };
  return layer;
}

export function drawTraceSets(allSets) {
  const sets = applyRange(allSets);
  const ri = $('rangeInfo');
  if (ri) {
    const active = rangeFrom != null || rangeTo != null;
    ri.hidden = !active;
    if (active) ri.textContent = t('range_info', { n: sets.filtered.length, total: allSets.filtered.length }) +
      (sets.filtered.length ? '' : t('range_info_empty'));
  }
  clearTrace();       // also drops lastSets (Forget / mode switch must not keep a trace around)
  lastSets = allSets;
  queueMicrotask(syncParking); // V-I3: the parking flags follow the displayed trace
  noRawOnPhone = !!allSets.noRaw;
  updateRawButton();
  showFolders(); // a trace is displayed (paired/unlocked) → the folder section is relevant
  filteredPtsArr = toPtsLocal(sets.filtered, rangeNumbers(allSets.filtered));
  rawPtsArr = toPtsLocal(sets.raw || [], rangeNumbers(allSets.raw || []));
  filteredTsSet = new Set(filteredPtsArr.map((p) => p.ts));
  computeRejectedCauses();
  buildRawNav();
  if (noRawOnPhone && viewMode !== 'filtered') setViewMode('filtered'); // no raw to show: back to the filtered view
  updateMomentControl();
  renderGeojsonBrowsable(filteredPtsArr, rawPtsArr);
  renderPhases();
  const filteredPts = filteredPtsArr;
  const rawPts = rawPtsArr;
  const filteredTs = filteredTsSet;

  // Raw layer (drawn under the filtered one); click → highlight in the GeoJSON view.
  const tip = (key, p) => () => escHtml(t(key, { at: fmtTs(p.ts) }) + (p.f.properties?.accuracy_m ? ` ±${Math.round(p.f.properties.accuracy_m)} m` : ''));
  const tipAt = { direction: 'top', offset: [0, -6] };
  const rawLayer = layerWhenShown((layer) => rawPts.forEach((p, i) => {
    L.circleMarker([p.lat, p.lon], { radius: 3, color: '#d97706', fillOpacity: 0.7 })
      .bindTooltip(tip('map_raw_tip', p), tipAt)
      .on('click', () => { app.followPosition = false; updateFollowBtn(); selectRaw(i); })
      .addTo(layer);
  }));

  // Rejected layer: raw points NOT in the filtered trace (discarded by the accuracy filter).
  const rejectedLayer = layerWhenShown((layer) => rawPts.forEach((p) => {
    if (!filteredTs.has(p.ts)) {
      L.circleMarker([p.lat, p.lon], { radius: 4, color: '#dc2626', fillOpacity: 0.8 })
        .bindTooltip(tip('map_rejected_tip', p), tipAt)
        .addTo(layer);
    }
  }));

  // Filtered layer: polyline + markers + current position; click → ← → cursor + GeoJSON highlight.
  const filteredLayer = L.layerGroup();
  if (filteredPts.length) {
    const latlngs = filteredPts.map((p) => [p.lat, p.lon]);
    if (appMode === 'murena' && app.activeStore && notePayloadLook(app.activeStore, app.sealedSets ? app.sealedSets.filtered : [])) queueMicrotask(redrawLooks);
    const st = appMode === 'murena' && app.activeStore ? deviceStyle(app.activeStore) : DEVICE_STYLES[0];
    app.mainDrawnStyle = st;
    const live = isLive(app.activeStore);
    if (!live) addHopTrace(filteredLayer, filteredPts, (p) => userStepTo(filteredPtsArr.indexOf(p)), st, colorByMotion);
    const cur = currentPosition(filteredPts, showAllPts);
    const last = cur.point;
    const acc = last.f.properties?.accuracy_m;
    const marker = L.marker([last.lat, last.lon], { icon: frogIcon(st), keyboard: false }).addTo(filteredLayer);
    marker.bindPopup(currentMarkerHtml(cur, escHtml(t('current_position'))));
    app.currentFrog = marker;
    if (acc) L.circle([last.lat, last.lon], { radius: acc, color: st.arc, opacity: 0.35, fillOpacity: 0.06 }).addTo(filteredLayer);
    const camKey = appMode + '|' + (app.activeStore || '');
    const act = cameraAction({ live, reason: camera.take(camKey) });
    if (act === 'follow') {
      const zoom = Math.max(map.getZoom(), 14);
      map.setView([last.lat, last.lon], zoom);
    } else if (act === 'fit') {
      const all = [...latlngs, ...rawPts.map((p) => [p.lat, p.lon])];
      map.fitBounds(L.polyline(all).getBounds().pad(0.2));
    }
    camera.moved(camKey);
  }

  traceLayer = filteredLayer;
  rawLayerRef = rawLayer;
  rejectedLayerRef = rejectedLayer;
  // No layer-control checkboxes: the Filtered/Raw mode buttons in the right dock
  // exclusively show the corresponding layer (syncModeLayers).
  syncModeLayers();
  if ($('downloadGeojson')) $('downloadGeojson').disabled = false;
  updateEmptyState();
  const navPts = currentStepPts();
  if (navPts.length) stepTo(navPts.length - 1); // ← → cursor starts on the latest point of the current mode
}
$('followBtn').onclick = () => { app.followPosition = true; updateFollowBtn(); camera.request('follow'); if (app.sealedSets && appMode === 'murena') drawTraceSets(app.sealedSets); };

/* ---------- right dock: trace mode + rejected toggle ---------- */

$('modeFiltered').onclick = () => setViewMode('filtered');
$('modeRaw').onclick = () => {
  if (isLive(app.activeStore) && app.rawNavPts.length) { app.viewPrefs = withMode(app.viewPrefs, app.activeStore, VIEW_TRACE); savePrefs(); updateLiveBtn(); app.followPosition = false; if (lastSets) drawTraceSets(lastSets); redrawOverlays(); } // raw belongs to the trace view
  setViewMode('raw');
};
$('rejectedToggle').onclick = () => setRejectedVisible(!rejectedOn);
$('showAllPtsToggle').onclick = () => {
  showAllPts = !showAllPts;
  $('showAllPtsToggle').classList.toggle('on', showAllPts);
  $('showAllPtsToggle').setAttribute('aria-pressed', String(showAllPts));
  redrawInPlace();
};
$('motionColorToggle').onclick = () => {
  colorByMotion = !colorByMotion;
  $('motionColorToggle').classList.toggle('on', colorByMotion);
  $('motionColorToggle').setAttribute('aria-pressed', String(colorByMotion));
  syncActivityToggle();
  redrawInPlace();
};
function redrawInPlace() {
  const c = map.getCenter(), z = map.getZoom();
  const keepFollow = app.followPosition;
  app.followPosition = false; // redraw in place: do not jump to the latest point
  if (lastSets) drawTraceSets(lastSets);
  else if (filteredPtsArr.length && appMode === 'import') drawFeatures(filteredPtsArr.map((q) => q.f));
  redrawOverlays(); // CR-B7: the other phones follow the same display settings
  app.followPosition = keepFollow;
  map.setView(c, z, { animate: false });
}
$('downloadGeojson').onclick = downloadGeojson;
