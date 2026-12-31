/**
 * HopMap Viewer: the page. Reads the user's HopMap/ folder on their Murena workspace (WebDAV, through the local proxy in
 * server.js), opens keystore.sealed.viewer with the key received at pairing and shows the trace on an OSM map. Backups
 * exported by the app can also be imported and analysed locally.
 *
 * This file only starts it. Each part of the window has its module:
 *   page, state        what all parts use
 *   refresh            the refresh, forgetting a phone or the account
 *   phone-files        keys and files of the phones          account-ui, pairing-ui   sign-in and pairing window
 *   phones-ui          list of the phones, their traces      watch-ui, days-ui        status and request, Days and Stats
 *   map, looks         the map, the animals                  trace-view, point-ui, moment-ui, replay, phases-ui   the trace
 *   import-ui, backup-report   imported files                views                    pages and panels
 * The modules without "-ui" that these use (store-loader, trace-display, days, phases, ...) have no DOM and unit tests.
 */
import { readListing, dirOf, findNode, findFile } from './store-loader.mjs';
import { isOlderCopy } from './seal-memory.mjs';
import {
  POLL_IDLE_MS, newLease, WATCH_FILE, buildRequest, sealWatchFile, KIND_REQUEST, leaseWritten, leaseStop, STATUS_FILE, openWatchFile,
  KIND_STATUS, pickStatus, LEASE_MS, answerFor, leaseView, POLL_WATCHING_MS, leaseTick, MIN_WRITE_GAP_MS, leaseStart,
} from './watch-request.mjs';
import { isMinimum, NO_BASE, minimumLine, overlaySets, shownFix, isOldTrace, oldTraceNote } from './data-mode.mjs';
import { fmtClock, fmtSpan } from './clock-text.mjs';
import { evaluateStatus } from './status-report.mjs';
import { escHtml } from './html.mjs';
import { currentPosition, isDefinitive, drawnPoints } from './trace-display.mjs';
import { parkingPopup, todayIn } from './days.mjs';
import { buildGpx, dayFileName, dayTracks, tripTrack, tripFileName, pointsBetween, rangeTrack, rangeFileName } from './gpx.mjs';
import { createDaysView, createStatsView } from './days-view.mjs';
import { deltasIgnoredNote, freshnessWarning, latestFeatureTime } from './trace-merge.mjs';
import { t, num, dateLocale } from './i18n/index.mjs';
import { UNPAIR_MARKER } from './unpair.mjs';
import { isNetworkError } from './api-fetch.mjs';
import { makeSerialRunner, shareInFlight } from 'pond-desktop/once';
import { remember, setCustomName, displayName, nameSource, isUnnamed } from './device-name.mjs';
import { STATE, classifyPhones, diagnosticLine } from './phones.mjs';
import { parkingFlags, groupFlags, groupPopupText } from './parking-flags.mjs';
import { parsePrefs, modeOf, VIEW_LIVE, withMode, VIEW_TRACE, withParkingMerge } from './view-prefs.mjs';
import { nextFrame } from './busy.mjs';
import { app } from './state.mjs';
import { $, setStatus, busy, apiFetch, makeActionable, fmtTs, setDevTitle } from './page.mjs';
import { map, camera } from './map.mjs';
import { notePayloadLook, redrawLooks, deviceStyle, frogIcon, frogSvg, assignStyles } from './looks.mjs';
import { replay } from './replay.mjs';
import {
  clearTrace, traceLayer, drawTraceSetsBusy, toPtsLocal, applyRange, rangeNumbers, addHopTrace, showAllPts, currentMarkerHtml, syncModeLayers,
  viewMode, setViewMode, lastSets, drawTraceSets, filteredPtsArr, rangeFrom, rangeTo, setRange,
} from './trace-view.mjs';
import { renderPhases, renderPhasesView } from './phases-ui.mjs';
import { backups, displayBackup, roleOf } from './backup-report.mjs';
import { lastImported, renderImportHistory } from './import-ui.mjs';
import { DAV_ROOT, loader, SEALED_NAME, pairingFor, forgetFiles, copyState, sealReader, parseSavedPairing, savePairings } from './phone-files.mjs';
import { hideFolders, reconnectBrowserAccount, doDavConnect, updateForgetBtn, forgetLogin } from './account-ui.mjs';
import { updatePairHint, openPairModal, stopPairing } from './pairing-ui.mjs';

let sealedMeta = null;   // decrypted envelope (exportedAt, device info for the title)
/* V-D1 / V-D3: day summaries (days/<yyyy-mm>.sealed) and the parking record (parking.sealed) of the selected phone. */
export const daysState = { dir: null, reads: new Map(), noFiles: true, map: new Map(), parking: null, phonePos: null };
let parkingMarker = null;
let daysView = null, statsView = null; // created at the end of the file (setupTabs runs before)

/* ---------- scan ---------- */

/* CR-B3: one refresh at a time. The 30 s timer skips while one runs; another caller (Forget, pairing, Refresh)
 * gets one more pass after it. Never await refreshScan() from inside refreshScanNow (it would wait for itself). */
let scanFailed = ''; // what the last refresh said when it failed; '' after a good one
const scanRunner = makeSerialRunner(() => refreshScanNow());
export function refreshScan(opts) { return scanRunner(opts); }

async function refreshScanNow() {
  if (!app.davConnected) {
    app.scanData = { root: t('not_connected'), tree: { name: '', path: '.', type: 'dir', children: [] } };
    $('rootPath').textContent = app.scanData.root;
    renderTree(app.scanData.tree);
    renderDeviceSelect();
    hideFolders();
    updatePairHint();
    if (!app.paired) setStatus('', ''); // the empty-state card on the map says what to do
    return;
  }
  let j;
  try {
    j = await busy.run(t('busy_refresh'), () => readListing(apiFetch, DAV_ROOT));
  } catch (e) {
    // The last good list stays (scanData): a phone is never "No longer on the server" because of an answer that failed.
    scanFailed = e.code === 'badAnswer' ? t('err_listing_damaged') : t('err_workspace', { error: e.message });
    setStatus(scanFailed, 'err');
    return;
  }
  if (scanFailed && $('davStatus').textContent === scanFailed) setStatus('', '');
  scanFailed = '';
  app.scanData = j;
  $('rootPath').textContent = app.scanData.root;
  renderTree(app.scanData.tree);
  renderDeviceSelect();
  updatePairHint();
  // 3A / CR-X1: a phone that unpaired this desktop left a marker sealed with its P. The next pass shows what is left.
  if (await forgetUnpairedPhones()) { renderTree(app.scanData.tree); renderDeviceSelect(); updatePairHint(); return; }
  // Only in murena live mode: in import mode the displayed trace stays the imported one.
  if (appMode !== 'murena' || !app.paired) return;
  // V-I5: never stay on a folder that is gone from the server: take the last phone that is really paired
  const live = phoneEntries().filter((e) => e.paired).map((e) => e.dir);
  const cur = phoneEntries().find((e) => e.dir === app.activeStore);
  if (!app.activeStore || (cur && cur.state === STATE.GONE)) app.activeStore = live.length ? live[live.length - 1] : (app.paired.sealedPath ? dirOf(app.paired.sealedPath) : null);
  if (app.activeStore) await showStore(app.activeStore);
  await refreshOverlays();
}

/* ---------- unpair marker (hopmap UPLOAD-LAYOUT 5.1, owner decision 3A; src/unpair.mjs) ---------- */

/** Forgets every paired phone whose folder holds a viewer-unpaired.sealed that opens with its P (rule 1).
 *  A marker that does not open is a leftover of an earlier pairing (rule 2); an unreadable one is retried (rule 5).
 *  Returns true when a phone was forgotten. Runs inside refreshScanNow, so it forgets without a nested refresh. */
async function forgetUnpairedPhones() {
  if (!app.scanData || !app.pairings.length) return false;
  for (const pr of [...app.pairings]) {
    const dir = dirOf(pr.sealedPath);
    const node = findNode(app.scanData.tree, dir);
    const marker = node && findFile(node, UNPAIR_MARKER);
    if (!marker) continue;
    if ((await loader.readMarker(marker, pr)) === 'unpaired') { await forgetPhone(dir, t('unpair.autoForgotten'), { refresh: false }); return true; }
  }
  return false;
}

function renderTree(node) {
  const el = $('tree');
  el.innerHTML = '';
  el.appendChild(treeNode(node, 0));
}

/** A "store" = one device's folder: it holds keystore.sealed.viewer and/or pos.bin / pos/. */
function isStore(node) {
  return node.type === 'dir' && (node.children || []).some((c) =>
    c.name === SEALED_NAME || c.name === 'pos.bin' || (c.type === 'dir' && c.name === 'pos'));
}

function treeNode(node, depth) {
  const ul = document.createElement('ul');
  const li = document.createElement('li');
  const label = document.createElement('span');
  label.className = 'label';
  if (node.type === 'dir') {
    label.textContent = '📁 ' + node.name;
    li.className = 'dir';
    if (node.unlisted) {
      // CR-I1: a folder the viewer does not read (hist/, pos/, pairing/...) is not listed at each refresh.
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = t('tree_unlisted');
      label.appendChild(meta);
    }
    if (isStore(node)) {
      label.title = t('tree_show_device');
      label.onclick = () => selectStore(node.path);
      makeActionable(label);
    }
  } else {
    li.className = 'file';
    label.textContent = '📄 ' + node.name;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = ` ${t('size_kb', { n: num(node.size / 1024, 1) })} · ${fmtTs(node.mtime)}`;
    label.appendChild(meta);
    if (node.name === SEALED_NAME) label.insertAdjacentHTML('beforeend', `<span class="badge sealed">${escHtml(t('tree_sealed_badge'))}</span>`);
    else if (/\.bin$/.test(node.name)) label.insertAdjacentHTML('beforeend', '<span class="badge enc">MLS</span>');
  }
  li.appendChild(label);
  if (node.children && node.children.length) {
    for (const c of node.children) li.appendChild(treeNode(c, depth + 1));
  }
  ul.appendChild(li);
  return ul;
}

/** Device name for the centered title: device model from the sealed envelope when the app
 * publishes it, else the store folder name. */
function deviceTitle(storePath) {
  return phoneName(storePath);
}
try { app.viewPrefs = parsePrefs(localStorage.getItem('hopmap.viewPrefs')); } catch (e) { /* no storage: defaults */ }
export function savePrefs() { try { localStorage.setItem('hopmap.viewPrefs', JSON.stringify(app.viewPrefs)); } catch (e) { /* kept in memory */ } }
/** True when the phone in folder dir is shown as its last position only. Imports and plain files have no phone: always the trace. */
export const isLive = (dir) => appMode === 'murena' && !!dir && modeOf(app.viewPrefs, dir) === VIEW_LIVE;
export function updateLiveBtn() {
  const b = $('liveBtn');
  if (!b) return;
  const on = isLive(app.activeStore);
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
  b.hidden = !(appMode === 'murena' && !!app.activeStore);
}

/* V-I1: the phone's name (model) is remembered per folder id, so a phone is never shown by its id once seen. */
let deviceNames = {};
try { deviceNames = JSON.parse(localStorage.getItem('hopmap.deviceNames') || '{}') || {}; } catch (e) { deviceNames = {}; }
function rememberName(dir, sources) {
  const next = remember(deviceNames, dir, sources);
  if (next === deviceNames) return;
  deviceNames = next;
  try { localStorage.setItem('hopmap.deviceNames', JSON.stringify(deviceNames)); } catch (e) { /* private mode: kept in memory */ }
  if (app.scanData) renderDeviceSelect();
}
/* V-I1b: the name the owner gave a phone in this viewer (a guaranteed fallback while the phone sends no name), local, per folder. */
let customNames = {};
try { customNames = JSON.parse(localStorage.getItem('hopmap.deviceCustomNames') || '{}') || {}; } catch (e) { customNames = {}; }
function saveCustomName(dir, name) {
  customNames = setCustomName(customNames, dir, name);
  try { localStorage.setItem('hopmap.deviceCustomNames', JSON.stringify(customNames)); } catch (e) { /* kept in memory */ }
  refreshPhoneNames();
}
/** Name of the phone in folder dir: the owner's name, the opened envelope (only the one of THIS phone), status, remembered name, else "Phone (id ab12)". */
function phoneName(dir) {
  return displayName(dir, nameSources(dir), deviceNames, customNames);
}
function nameSources(dir) {
  const env = dir === app.activeStore && sealedMeta ? sealedMeta : deviceInfo.get(dir)?.env;
  return { env, deltas: deviceInfo.get(dir)?.deltas, status: statusCache.get(dir)?.status };
}
/** Redraws every place that shows a phone name. */
function refreshPhoneNames() {
  if (app.scanData) renderDeviceSelect();
  renderDeviceList();
  if (app.activeStore && appMode === 'murena') setDevTitle('🐸 ' + deviceTitle(app.activeStore));
}

/** All store folders anywhere in the tree. */
function collectStores(node, out = []) {
  if (node.type === 'dir') {
    if (isStore(node)) out.push(node.path);
    for (const c of node.children || []) collectStores(c, out);
  }
  return out;
}

/** Every keystore.sealed.viewer in the tree: [{ path, mtime, ... }]. */
export function collectSealed(node, out = []) {
  if (node.type === 'file' && node.name === SEALED_NAME) out.push(node);
  for (const c of node.children || []) collectSealed(c, out);
  return out;
}

function renderDeviceSelect() {
  const sel = $('deviceSelect');
  if (!sel || !app.scanData) return;
  const stores = collectStores(app.scanData.tree);
  const byDir = new Map(phoneEntries().map((e) => [e.dir, e]));
  const tag = { [STATE.PAIRED]: t('dev_tag_paired'), [STATE.NOT_PAIRED]: t('dev_tag_not_paired'), [STATE.COPY_MISSING]: t('dev_tag_copy_missing'), [STATE.KEY_STALE]: t('dev_tag_key_stale') };
  sel.innerHTML = stores.map((s) => { const n = phoneName(s); return `<option value="${escHtml(s)}" title="${escHtml(s)}">${escHtml(n)}${escHtml(tag[(byDir.get(s) || {}).state] || '')}</option>`; }).join('');
  if (app.activeStore && stores.includes(app.activeStore)) sel.value = app.activeStore;
}

function selectStore(p) {
  // The layers of the main trace (line, frog, parking flags, watch marker, replay, step marker) belong to ONE phone.
  // Switching to another phone must not leave them on the map while the new copy opens (it can take 30 s): the
  // eye of either phone would then hide the wrong thing. The previous phone comes back as an ordinary overlay.
  if (appMode === 'murena' && app.activeStore && p !== app.activeStore) {
    clearTrace(); app.sealedSets = null; sealedMeta = null; lastNewsMs = 0; clearDays();
    app.activeStore = p;
    refreshOverlays(); // the previous phone (cached copy) is drawn as an overlay at once; the new one is removed from the overlays
  }
  app.activeStore = p;
  updateLiveBtn();
  hiddenDevices.delete(p); // selecting a phone shows it
  setDevTitle('🐸 ' + deviceTitle(p));
  const sel = $('deviceSelect');
  if (sel && [...sel.options].some((o) => o.value === p)) sel.value = p;
  showStore(p).then(refreshOverlays);
}

/* ---------- the trace of the selected phone ---------- */

/** Freshness of the viewer copy: the phone uploads only when something is new, so an old copy is not "phone dead". */
function snapshotText(entry, file, hasStatus = false, storeNode = null) {
  const env = entry.env;
  const at = env && env.exportedAt ? fmtTs(env.exportedAt) : fmtTs(file.mtime);
  const baseT = new Date(env && env.exportedAt ? env.exportedAt : file.mtime).getTime();
  const deltaT = Math.max(-Infinity, ...entry.deltas.map((d) => Date.parse(d.exportedAt || '')).filter(Number.isFinite));
  const fromDelta = Number.isFinite(deltaT) && deltaT > baseT;
  const last = fromDelta ? deltaT : baseT;
  const declared = env && Number.isFinite(env.uploadIntervalMs) ? env.uploadIntervalMs : null;
  return t('snapshot_as_of', { at: fromDelta ? fmtTs(last) : at }) + deltasIgnoredNote(env, storeNode) + (hasStatus ? '' : freshnessWarning({
    lastUpdateMs: last, nowMs: Date.now(), hasBaseId: env && env.baseId != null, fromDelta, declaredIntervalMs: declared }));
}

async function showStore(storePath) {
  if (!app.scanData) return;
  updateLiveBtn();
  const storeNode = findNode(app.scanData.tree, storePath);
  if (!storeNode) return;
  const file = findFile(storeNode, SEALED_NAME);
  if (!app.paired) {
    setStatus(t('not_paired_yet'), 'err');
    return;
  }
  const pr = pairingFor(storePath);
  updateDeviceButtons();
  if (!pr) {
    // Another phone of the account that this desktop is not paired with: don't leave the previous phone's trace on screen.
    if (app.activeStore === storePath) { clearTrace(); app.sealedSets = null; sealedMeta = null; clearDays(); setDevTitle('🐸 ' + deviceTitle(storePath)); }
    setStatus(t('not_paired_phone', { name: phoneName(storePath) }), 'err');
    return;
  }
  if (!file) await pollStatus(storePath); // V-M1: no copy is normal for a phone that shares only its last position
  if (!file && !isMinimum(statusOf(storePath))) {
    // UPLOAD-LAYOUT 5.1 rule 3: a missing base is NOT an unpair (an unpair leaves viewer-unpaired.sealed, handled in
    // refreshScan). Keep P and the last trace on screen; old phones (up to 0.1.0-beta36) unpair without a marker, so
    // the message points to the manual "Forget this phone".
    // V-I1c: but when the file is CERTAINLY gone (folder listed, base not listed, a direct request answers 404), the
    // phone deleted its data ("Delete all my trace" on a build that deletes the copy instead of emptying it): showing the
    // old points would present deleted data as current. Drop the shown trace and every cache of this phone, keep the pairing.
    let gone = false;
    try { gone = (await apiFetch('/api/webdav/file?path=' + encodeURIComponent(storePath + '/' + SEALED_NAME))).status === 404; } catch (e) { gone = false; } // a network error or 5xx is not "gone"
    if (gone) {
      forgetFiles(storePath);
      delete copyState[storePath];
      if (app.activeStore === storePath) { clearTrace(); app.sealedSets = null; sealedMeta = null; lastNewsMs = 0; clearDays(); removeOverlay(storePath); renderStatusBox(); }
      setStatus(t('unpair.copyDeleted'), 'err');
      return;
    }
    setStatus(t('unpair.missingCopy'), 'err');
    return;
  }
  let entry;
  try {
    if (!statusCache.has(storePath)) await pollStatus(storePath);
    if (!file) loader.forgetTrace(storePath); // the old trace is no longer on the server
    entry = !file ? NO_BASE : await busy.run(t('busy_opening'), (task) => loader.openSealed(file, pr, storeNode, (done, total) => task.progress(t('busy_opening_n', { done, total }))));
    copyState[storePath] = 'ok';
  } catch (e) {
    if (!isNetworkError(e) && !isOlderCopy(e) && e.name !== 'TruncatedSealError') { copyState[storePath] = 'bad'; renderDeviceList(); }
    setStatus(isOlderCopy(e) ? e.message : isNetworkError(e)
        ? t('err_read_trace', { name: phoneName(storePath), error: e.message })
        : e.name === 'TruncatedSealError' // CR-B6: not "another pairing"
        ? t('err_copy_incomplete', { name: phoneName(storePath) })
        : t('err_key_stale'), 'err');
    return;
  }
  if (app.activeStore !== storePath || appMode !== 'murena') return; // the user moved on meanwhile
  const changed = app.sealedSets !== entry.sets;
  sealedMeta = entry.env;
  app.sealedSets = entry.sets;
  lastNewsMs = newsTimeOf(entry, file || {});
  deviceInfo.set(storePath, { env: entry.env, deltas: entry.deltas });
  rememberName(storePath, { env: entry.env, deltas: entry.deltas });
  if (changed || !traceLayer) await drawTraceSetsBusy(app.sealedSets); // redraw also after a mode switch cleared the map
  setDevTitle('🐸 ' + deviceTitle(storePath));
  const line = isMinimum(statusOf(storePath)) ? minimumLine(statusOf(storePath), app.sealedSets, fmtTs) : t('trace_status', { n: app.sealedSets.filtered.length, raw: app.sealedSets.noRaw ? t('trace_raw_on_phone') : t('trace_raw_count', { n: app.sealedSets.raw.length }), snapshot: snapshotText(entry, file, !!statusOf(storePath), storeNode) });
  const older = sealReader.olderNote(pr, storeNode);
  setStatus(line + older, older ? 'err' : 'ok');
  renderStatusBox();
  await loadDays(storePath, storeNode, pr); // after the trace: a failure here never hides the trace
  const olderNow = sealReader.olderNote(pr, storeNode); // a refused day summary or parking file is known only now
  if (olderNow !== older && app.activeStore === storePath && appMode === 'murena') setStatus(line + olderNow, olderNow ? 'err' : 'ok');
}

/* ---------- several phones at once ----------
 * The selected phone (activeStore) has the full detail: ← → stepping, raw/filtered, phases. Every other
 * paired phone is drawn as an extra layer (its filtered trace, in its own animal and colour). A phone
 * can be hidden from the Phones list; hiding is a view setting, nothing is forgotten. */

export const hiddenDevices = new Set();   // device folders hidden on the map
const deviceInfo = new Map();      // folder -> { env } of every phone whose trace was opened
export const overlays = new Map();        // folder -> { layer, sets, pts } for the phones other than the selected one

function baseLabel(dir) {
  return phoneName(dir);
}

/** Name of a phone; two phones of the same model get the start of their folder id appended. */
function deviceLabel(dir) {
  const b = baseLabel(dir);
  const dup = app.pairings.some((x) => dirOf(x.sealedPath) !== dir && baseLabel(dirOf(x.sealedPath)) === b);
  return dup ? b + ' · ' + (dir.split('/').pop() || '').slice(0, 4) : b;
}

export const mainHidden = () => appMode === 'murena' && !!app.activeStore && hiddenDevices.has(app.activeStore);

function removeOverlay(dir) {
  const o = overlays.get(dir);
  if (o && map.hasLayer(o.layer)) map.removeLayer(o.layer);
  overlays.delete(dir);
}
function clearOverlays() { for (const d of [...overlays.keys()]) removeOverlay(d); }

function drawOverlay(dir, sets) {
  const old = overlays.get(dir);
  if (old && map.hasLayer(old.layer)) map.removeLayer(old.layer);
  const pts = toPtsLocal(applyRange(sets).filtered, rangeNumbers(sets.filtered));
  const layer = L.layerGroup();
  if (notePayloadLook(dir, sets.filtered)) queueMicrotask(redrawLooks);
  if (pts.length) {
    const st = deviceStyle(dir);
    if (!isLive(dir)) addHopTrace(layer, pts, null, st);
    const cur = currentPosition(pts, showAllPts);
    const last = cur.point;
    L.marker([last.lat, last.lon], { icon: frogIcon(st), keyboard: false })
      .bindPopup(currentMarkerHtml(cur, escHtml(deviceLabel(dir))))
      .addTo(layer);
  }
  overlays.set(dir, { layer, sets, pts });
  if (appMode === 'murena' && !hiddenDevices.has(dir)) layer.addTo(map);
}

export function redrawOverlays() { for (const [dir, o] of [...overlays]) drawOverlay(dir, o.sets); }

/** Opens (cached by mtime) and draws the trace of every paired phone except the selected one. */
async function refreshOverlays() {
  if (appMode !== 'murena' || !app.scanData) return;
  const dirs = new Set(app.pairings.map((x) => dirOf(x.sealedPath)));
  for (const d of [...overlays.keys()]) if (!dirs.has(d) || d === app.activeStore) removeOverlay(d);
  for (const pr of app.pairings) {
    const dir = dirOf(pr.sealedPath);
    if (dir === app.activeStore) continue;
    const node = findNode(app.scanData.tree, dir);
    const file = node && findFile(node, SEALED_NAME);
    if (Date.now() - ((statusCache.get(dir) || {}).lastPollAt || 0) >= POLL_IDLE_MS) await pollStatus(dir); // its data mode
    const status = statusOf(dir);
    if (!file && !isMinimum(status)) { removeOverlay(dir); continue; }
    try {
      const entry = file ? await loader.openSealed(file, pr, node) : NO_BASE;
      copyState[dir] = 'ok';
      if (appMode !== 'murena' || dir === app.activeStore) continue; // the user moved on meanwhile
      deviceInfo.set(dir, { env: entry.env, deltas: entry.deltas });
      rememberName(dir, { env: entry.env, deltas: entry.deltas });
      const drawn = overlays.get(dir)?.sets, sets = overlaySets(status, entry.sets, drawn);
      if (!sets) removeOverlay(dir);
      else if (drawn !== sets) drawOverlay(dir, sets);
    } catch (e) { if (!isNetworkError(e) && !isOlderCopy(e) && e.name !== 'TruncatedSealError') copyState[dir] = 'bad'; /* this phone's key no longer opens its copy: it is simply not drawn; selecting it explains why */ }
  }
  applyVisibility();
}

/** Shows/hides every phone's layers according to hiddenDevices, then redraws the Phones list. */
function applyVisibility() {
  for (const [dir, o] of overlays) {
    const show = appMode === 'murena' && !hiddenDevices.has(dir);
    if (show && !map.hasLayer(o.layer)) o.layer.addTo(map);
    if (!show && map.hasLayer(o.layer)) map.removeLayer(o.layer);
  }
  syncModeLayers();
  for (const l of [app.stepMarker, app.selCircle, replay && replay.marker]) {
    if (!l) continue;
    if (mainHidden() && map.hasLayer(l)) map.removeLayer(l);
    else if (!mainHidden() && !map.hasLayer(l)) l.addTo(map);
  }
  syncParking();   // the parking flags of the selected phone follow its eye
  renderStatusBox(); // so does the fresh watch position (it re-evaluates the marker with the same rules as every 5 s)
  renderDeviceList();
}

function setDeviceVisible(dir, on) {
  if (on) hiddenDevices.delete(dir); else hiddenDevices.add(dir);
  applyVisibility();
}

/** V-I5: every phone the viewer knows, built from the FOLDERS on the server plus the saved pairings that no longer have one. */
function phoneEntries() {
  const scanOk = !!(app.davConnected && app.scanData && app.scanData.tree && app.scanData.root !== t('not_connected'));
  // the folders that look like a phone, plus any folder that a saved pairing points to and that still exists (an emptied
  // folder holds no copy and no pos.bin any more, but it is not "gone": the server still has it)
  const dirsOf = scanOk ? [...new Set([...collectStores(app.scanData.tree), ...app.pairings.map((x) => dirOf(x.sealedPath)).filter((d) => { const n = findNode(app.scanData.tree, d); return n && n.type === 'dir'; })])] : [];
  const folders = dirsOf.map((dir) => { const n = findNode(app.scanData.tree, dir); return { dir, hasCopy: !!(n && findFile(n, SEALED_NAME)) }; });
  return classifyPhones({ folders, pairingDirs: app.pairings.map((x) => dirOf(x.sealedPath)), copyState, scanOk, minimumDirs: app.pairings.map((x) => dirOf(x.sealedPath)).filter((d) => isMinimum(statusOf(d))) });
}
export const hasLivePair = () => phoneEntries().some((e) => e.paired);

/** Advanced > Phones: one plain line per phone, so the owner can paste it instead of a screenshot. */
function renderPhonesDiag() {
  const el = $('phonesDiag');
  if (!el) return;
  const lines = phoneEntries().map((e) => diagnosticLine(e, nameSource(e.dir, nameSources(e.dir), deviceNames, customNames)));
  el.textContent = lines.length ? lines.join('\n') : t('diag_none');
}

const EXTRA_TEXT = {
  [STATE.NOT_PAIRED]: t('phone_not_paired'),
  [STATE.COPY_MISSING]: t('phone_copy_missing'),
  [STATE.KEY_STALE]: t('phone_key_stale'),
  [STATE.GONE]: t('phone_gone'),
};

export function renderDeviceList() {
  const sec = $('devicesSection'), host = $('deviceList');
  if (!sec || !host) return;
  const entries = phoneEntries();
  sec.hidden = !entries.length;
  renderPhonesDiag();
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString(dateLocale(), { hour12: false, dateStyle: 'short', timeStyle: 'short' }); };
  const extra = entries.filter((e) => !e.paired).map((e) => {
    const label = e.state === STATE.GONE ? phoneName(e.dir) : deviceLabel(e.dir);
    const action = e.state === STATE.NOT_PAIRED
      ? `<button class="dev-pair mini" title="${escHtml(t('btn_pair_short_title'))}">${escHtml(t('btn_pair_short'))}</button>`
      : `<button class="dev-forget mini" title="${escHtml(t('btn_forget_short_title'))}">${escHtml(t('btn_forget_short'))}</button>`;
    return `<li class="dev-extra" data-dir="${escHtml(e.dir)}"><span class="dev-txt"><b>${escHtml(label)}</b><small>${escHtml(EXTRA_TEXT[e.state] || '')}</small></span>${action}<button class="dev-rename" title="${escHtml(t('rename_title'))}" aria-label="${escHtml(t('rename_aria', { name: label }))}">✎</button></li>`;
  }).join('');
  host.innerHTML = entries.filter((e) => e.paired).map((e) => e.dir).sort().map((dir) => {
    const st = deviceStyle(dir);
    const env = deviceInfo.get(dir)?.env;
    const hidden = hiddenDevices.has(dir);
    const main = dir === app.activeStore;
    const label = deviceLabel(dir);
    const sub = [main ? t('dev_selected') : '', st.name, isMinimum(statusOf(dir)) ? t('data_mode_short') : env && env.exportedAt ? t('dev_as_of', { at: when(env.exportedAt) }) : ''].filter(Boolean).join(' · ');
    return `<li class="dev-row${hidden ? ' off' : ''}${main ? ' main' : ''}" data-dir="${escHtml(dir)}">
      <button class="dev-eye" aria-pressed="${!hidden}" title="${escHtml(t(hidden ? 'dev_show_title' : 'dev_hide_title'))}" aria-label="${escHtml(t(hidden ? 'dev_show_aria' : 'dev_hide_aria', { name: label }))}">${hidden ? '🙈' : '👁'}</button>
      <button class="dev-rename" title="${escHtml(t('rename_title'))}" aria-label="${escHtml(t('rename_aria', { name: label }))}">✎</button>
      <button class="dev-pick" title="${escHtml(t('dev_pick_title'))}">${frogSvg(st, 30, 27)}<span class="dev-txt"><b>${escHtml(label)}</b><small>${escHtml(sub)}</small></span></button>
    </li>`;
  }).join('') + extra;
}

/* V-I1b: rename form (one for the Phones list and the folder picker). An empty name goes back to the automatic one. */
let renamingDir = null;
function openRename(dir) {
  renamingDir = dir;
  $('renameInput').value = customNames[dir] || '';
  $('renameInput').placeholder = isUnnamed(dir, nameSources(dir), deviceNames, customNames) ? t('rename_placeholder') : phoneName(dir);
  $('renameForm').hidden = false;
  $('renameInput').focus();
}
function closeRename() { renamingDir = null; $('renameForm').hidden = true; }
$('renameForm').onsubmit = (e) => { e.preventDefault(); if (renamingDir) saveCustomName(renamingDir, $('renameInput').value); closeRename(); };
$('renameCancel').onclick = closeRename;
$('renameFolderBtn').onclick = () => { const s = $('deviceSelect').value || app.activeStore; if (s) openRename(s); };

$('deviceList').onclick = (e) => {
  const li = e.target.closest('.dev-row, .dev-extra');
  if (!li) return;
  const dir = li.dataset.dir;
  if (e.target.closest('.dev-forget')) forgetPhone(dir, t('forgot_unpaired'));
  else if (e.target.closest('.dev-pair')) openPairModal();
  else if (e.target.closest('.dev-rename')) openRename(dir);
  else if (e.target.closest('.dev-eye')) setDeviceVisible(dir, hiddenDevices.has(dir));
  else if (e.target.closest('.dev-pick')) selectStore(dir);
};

/* ---------- sidebar toggle: Murena live vs Import backup ---------- */

export let appMode = 'murena';   // 'murena' (live refresh on) | 'import' (live refresh stopped)
let liveTimer = null;            // 30 s auto-refresh, only while in murena mode

function startLive() {
  if (liveTimer) return;
  refreshScan();
  liveTimer = setInterval(() => refreshScan({ ifIdle: true }), 30000); // CR-B3: never two refreshes at once
}

function stopLive() {
  if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
}

function setupTabs() {
  const ti = $('tabImport'); const tm = $('tabMurena');
  const vi = $('viewImport'); const vm = $('viewMurena');
  if (!ti || !tm || !vi || !vm) return;
  const show = (mode) => {
    // Immediately clear the existing trace so the map feels responsive
    // while the new mode's data is being prepared.
    clearTrace();
    clearOverlays();
    appMode = mode;
    updateLiveBtn();
    syncParking(); daysView?.render(); statsView?.render();
    ti.classList.toggle('on', mode === 'import');
    tm.classList.toggle('on', mode === 'murena');
    vi.hidden = mode !== 'import';
    vm.hidden = mode !== 'murena';
    // Mode badge in the right dock: murena live or the imported file name
    const badge = $('modeBadge');
    if (badge) {
      if (mode === 'murena') {
        badge.textContent = t('mode_badge_live');
        badge.classList.remove('import');
      } else {
        badge.textContent = lastImported ? `📥 ${lastImported}` : t('badge_import');
        badge.classList.add('import');
      }
    }
    // In murena live mode, only the trace is available — hide the backup
    // analysis tab (it requires an imported backup with logs/events).
    const anaTab = $('viewAnalysis');
    if (anaTab) anaTab.style.display = mode === 'murena' ? 'none' : '';
    if (mode === 'murena') {
      setDevTitle(app.activeStore ? '🐸 ' + deviceTitle(app.activeStore) : t('mode_badge_live'));
      startLive();
    } else {
      stopLive(); // import mode: everything displayed concerns the imported file only
      if (lastImported && backups[lastImported]) displayBackup(lastImported, roleOf(lastImported));
      else { setDevTitle(t('badge_import')); const gs = $('geojsonSection'); if (gs) gs.hidden = true; renderPhases(); setStatus(t('import_mode_status'), ''); }
    }
  };
  ti.onclick = () => show('import');
  tm.onclick = () => show('murena');
  show('murena');
}

/** Switches the main area between Map / Backup analysis / Compare views. */
export function showView(v) {
  const mapWrap = $('mapWrap'), rv = $('reportView'), pv = $('phasesView'), cv = $('compareView');
  const bMap = $('viewMap'), bAna = $('viewAnalysis'), bPh = $('viewPhases');
  const dv = $('daysView'), sv = $('statsView');
  if (dv) dv.hidden = v !== 'days';
  if (sv) sv.hidden = v !== 'stats';
  $('viewDays') && $('viewDays').classList.toggle('on', v === 'days');
  $('viewStats') && $('viewStats').classList.toggle('on', v === 'stats');
  if (v === 'days') daysView?.render();
  if (v === 'stats') statsView?.render();
  if (!mapWrap || !rv || !cv) return;
  mapWrap.hidden = v !== 'map';
  rv.hidden = v !== 'analysis';
  const phasesOpen = v === 'phases' && pv && pv.hidden;
  if (pv) pv.hidden = v !== 'phases';
  if (phasesOpen) renderPhasesView();
  cv.hidden = v !== 'compare';
  bMap && bMap.classList.toggle('on', v === 'map');
  bAna && bAna.classList.toggle('on', v === 'analysis');
  bPh && bPh.classList.toggle('on', v === 'phases');
  if (v === 'map' && map) setTimeout(() => map.invalidateSize(), 50);
}

function setupViewTabs() {
  $('viewMap') && ($('viewMap').onclick = () => showView('map'));
  $('viewAnalysis') && ($('viewAnalysis').onclick = () => showView('analysis'));
  $('viewPhases') && ($('viewPhases').onclick = () => showView('phases'));
  $('viewDays') && ($('viewDays').onclick = () => showView('days'));
  $('viewStats') && ($('viewStats').onclick = () => showView('stats'));
}

$('refreshBtn').onclick = () => { forcePoll = true; refreshScan(); };
setupTabs();
setupViewTabs();
$('deviceSelect').onchange = (e) => { if (e.target.value) selectStore(e.target.value); };

export function updateDeviceButtons() {
  const b = $('forgetDeviceBtn');
  if (b) b.hidden = !(app.activeStore && pairingFor(app.activeStore));
}
$('liveBtn').onclick = () => {
  if (!app.activeStore || appMode !== 'murena') return;
  app.viewPrefs = withMode(app.viewPrefs, app.activeStore, isLive(app.activeStore) ? VIEW_TRACE : VIEW_LIVE);
  savePrefs();
  updateLiveBtn();
  syncParking();
  if (isLive(app.activeStore) && viewMode !== 'filtered') setViewMode('filtered'); // raw points belong to the trace view
  app.followPosition = false;
  camera.request('open'); // switching between the live and the trace view
  if (lastSets) drawTraceSets(lastSets);
  redrawOverlays();
};
$('parkMergeM').onchange = () => {
  app.viewPrefs = withParkingMerge(app.viewPrefs, $('parkMergeM').value);
  $('parkMergeM').value = app.viewPrefs.parkingMergeM;
  savePrefs();
  syncParking();
};
$('parkMergeM').value = app.viewPrefs.parkingMergeM;
$('exportGpxRange').onclick = () => exportRange();

/* ---------- collapsible left/right docks ---------- */

function toggleDock(cls) {
  document.body.classList.toggle(cls);
  setTimeout(() => map.invalidateSize(), 60); // let the map use the freed space
}
$('leftCollapse').onclick = () => toggleDock('left-collapsed');
$('leftTab').onclick = () => toggleDock('left-collapsed');
$('rightCollapse').onclick = () => toggleDock('right-collapsed');
$('rightTab').onclick = () => toggleDock('right-collapsed');

/** Boot (W0-3): reconnect to Murena FIRST, then open keystore.sealed.viewer with the saved key.
 *  Desktop only: the web version keeps nothing between reloads. */
async function boot() {
  if (window.electronStore) renderImportHistory();
  if (window.electronSecret) {
    try {
      const r = await window.electronSecret.get();
      if (r && r.available && r.value) { app.pairings = parseSavedPairing(r.value); assignStyles(app.pairings); app.paired = app.pairings[app.pairings.length - 1] || null; }
    } catch (e) { /* keychain unavailable */ }
  }
  let connected = false;
  if (window.electronWebdav) {
    try {
      const r = await window.electronWebdav.get();
      if (r && r.value) {
        const c = JSON.parse(r.value);
        if (c && c.browser) connected = await reconnectBrowserAccount(c);
        else if (c && c.login && c.password) connected = await doDavConnect(c, { persist: false }); // refreshes too
      }
    } catch (e) { /* manual connect */ }
  }
  updatePairHint();
  updateForgetBtn();
  if (!connected) await refreshScan();
}

/* Forget a phone: drops its key, cached keystore and trace only (other paired phones stay). Used by
 * Advanced > "Forget this phone" and automatically when the phone unpaired this desktop. */
async function forgetPhone(dir, doneMessage, opts) {
  await busy.run(t('busy_forget'), () => forgetPhoneNow(dir, doneMessage, opts), { errorText: (e) => t('err_forget', { error: e.message }), swallow: true });
}
async function forgetPhoneNow(dir, doneMessage, { refresh = true } = {}) {
  camera.reset();
  if (watch.dir === dir && watch.lease.active) await watchStopNow('stopped'); // end an open position request first
  app.pairings = app.pairings.filter((x) => dirOf(x.sealedPath) !== dir);
  removeOverlay(dir); hiddenDevices.delete(dir); deviceInfo.delete(dir);
  if (app.paired && dirOf(app.paired.sealedPath) === dir) app.paired = app.pairings[app.pairings.length - 1] || null;
  // CR-B4 / UPLOAD-LAYOUT 5.1 rule 1: every decrypted or cached thing of this phone goes (base, every delta of
  // any baseId, days, parking, status, marker verdicts), so nothing is reused after a re-pair.
  forgetFiles(dir);
  await savePairings(); // the generations of its files go with it: they are a part of the pairing
  clearTrace(); app.sealedSets = null; sealedMeta = null; clearDays();
  app.activeStore = app.paired ? dirOf(app.paired.sealedPath) : null;
  updatePairHint(); updateForgetBtn();
  if (refresh) await refreshScan(); // not from inside a refresh (refreshScanNow re-renders itself)
  setStatus(doneMessage, 'ok');
}

$('forgetDeviceBtn').onclick = () => { if (app.activeStore) return forgetPhone(app.activeStore, t('forgot_key')); };

/* Forget saved account: removes the pairing key and the Murena login from the OS keychain, logs
 * out and clears the map. */
$('forgetSecretBtn').onclick = async () => {
  stopPairing();
  if (watch.lease.active) await watchStopNow('stopped'); // CR-B5: while still logged in, or the phone keeps the lease
  app.paired = null;
  app.pairings = [];
  await savePairings(); // nothing left to keep: the file goes
  const told = forgetLogin(); // its answer may take a while without a network: everything here goes at once
  await apiFetch('/api/webdav/logout').catch(() => {});
  clearOverlays(); hiddenDevices.clear(); deviceInfo.clear();
  app.davConnected = false;
  app.lastDavCreds = null;
  app.sealedSets = null;
  sealedMeta = null;
  app.activeStore = null;
  clearDays();
  // CR-B4: every cache of decrypted data goes, not only the sealed copies.
  loader.forgetAll();
  statusCache.clear();
  removeWatchMarker();
  if (appMode === 'murena') clearTrace();
  $('davDisconnectBtn').hidden = true;
  updateForgetBtn();
  await refreshScan();
  setStatus(t('forgot_account'), 'ok');
  if (!(await told)) setStatus(t('forgot_account') + ' ' + t('signin_left'), 'err');
};

/* ---------- V-F7: watch request, status.sealed polling, fresh position ----------
 * Contracts: hopmap docs/WATCH-REQUEST.md (the request) and STATUS-REPORT.md (the answer). Solo mode only: the
 * request is a file sealed with the viewer passphrase of the phone; group mode is phone-side. Timing rules
 * live in src/watch-request.mjs (unit-tested). Nothing here logs the passphrase, a file name with its content,
 * or a position. */
const deviceIdOf = (dir) => dir.split('/').pop();
export const watch = { dir: null, lease: newLease(), lastTryAt: 0, notice: '' };
export const statusCache = new Map();   // dir -> { etag, status, lastPollAt }
let forcePoll = false;           // the Refresh button asks for a status read right now
let statusBusy = false;
let watchMarker = null;          // the fresh position of a watch answer
let lastNewsMs = 0;              // when the active phone's trace was last uploaded

/** The status sentence of an evaluation, in words (the `laststate` key is resolved here). */
function statusSentenceOf(ev) {
  if (!ev) return '';
  const params = { ...ev.params };
  if (params.laststate) params.laststate = t(params.laststate);
  return t(ev.key, params);
}

/**
 * V-F9 / V-ST1: an overdue phone, or one that reported a problem, is never presented as a position: dim the marker and say so.
 * The status sentence is shown ONLY in the popup of the touched marker; a small warning badge (amber "!", with an
 * accessible text) flags a problem or a late status without touching; a normal status shows nothing.
 */
function applyCurrentDim(ev, m = app.currentFrog) {
  if (!m) return;
  const notCurrent = !!(ev && ev.notCurrent);
  const sentence = statusSentenceOf(ev);
  const el = m.getElement && m.getElement();
  if (el) {
    el.classList.toggle('not-current', notCurrent);
    let badge = el.querySelector('.frog-badge');
    if (ev && ev.badge) {
      const text = t('status_warning', { text: sentence });
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'frog-badge';
        badge.setAttribute('role', 'img');
        badge.textContent = '!';
        el.appendChild(badge);
      }
      badge.setAttribute('aria-label', text);
      badge.title = text;
    } else if (badge) badge.remove();
  }
  const pop = m.getPopup && m.getPopup();
  if (pop) {
    if (m._origPopup === undefined) m._origPopup = pop.getContent();
    const base = notCurrent && typeof m._origPopup === 'string' ? m._origPopup.replace(escHtml(t('current_position')), escHtml(t('status_not_current'))) : m._origPopup;
    pop.setContent(typeof base === 'string' && sentence ? `${base}<p class="popup-status ${escHtml(ev.tone)}">${escHtml(sentence)}</p>` : base);
  }
}

function newsTimeOf(entry, file) {
  const env = entry.env;
  const base = Date.parse(env && env.exportedAt) || Date.parse(file.mtime) || 0;
  const deltas = entry.deltas.map((d) => Date.parse(d.exportedAt || '')).filter(Number.isFinite);
  return Math.max(base, ...deltas);
}

const watchPath = (dir) => dir + '/' + WATCH_FILE;

async function watchWrite() {
  const dir = watch.dir, pr = pairingFor(dir);
  if (!pr) throw new Error('not paired');
  watch.lastTryAt = Date.now();
  const req = buildRequest(Date.now(), watch.lease.lastIssuedAt);
  const bytes = await sealWatchFile(KIND_REQUEST, req, pr.passphrase, deviceIdOf(dir));
  const r = await apiFetch('/api/webdav/file?path=' + encodeURIComponent(watchPath(dir)), { method: 'PUT', body: bytes });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  watch.lease = leaseWritten(watch.lease, Date.now(), req);
}

/** Best effort: the phone treats a missing file as the end of the lease; if it fails the lease just expires. */
async function watchDelete(dir, keepalive = false) {
  try { await apiFetch('/api/webdav/file?path=' + encodeURIComponent(watchPath(dir)), { method: 'DELETE', keepalive }); } catch (e) { /* lease expires by itself */ }
}

export async function watchStopNow(reason) {
  const r = leaseStop(watch.lease, reason);
  watch.lease = r.st;
  if (r.action === 'delete') await watchDelete(watch.dir);
}

/** Reads status.sealed with a conditional GET (If-None-Match / ETag); keeps the highest seq. */
async function pollStatus(dir) {
  const pr = pairingFor(dir);
  const c = statusCache.get(dir) || { etag: null, status: null, lastPollAt: 0 };
  const wasMinimum = isMinimum(c.status);
  c.lastPollAt = Date.now();
  statusCache.set(dir, c);
  if (!pr) return;
  try {
    const r = await apiFetch('/api/webdav/file?path=' + encodeURIComponent(dir + '/' + STATUS_FILE), { cache: 'no-store', headers: c.etag ? { 'If-None-Match': c.etag } : {} });
    if (r.status === 304) return;
    if (r.status === 404) { c.status = null; c.etag = null; return; }   // old phone, or the phone cleaned up
    if (!r.ok) return;                                                   // network trouble: keep what we know
    const obj = await openWatchFile(new Uint8Array(await r.arrayBuffer()), KIND_STATUS, pr.passphrase, deviceIdOf(dir));
    c.etag = r.headers.get('ETag') || null;
    if (obj) { c.status = pickStatus(c.status, obj); rememberName(dir, { status: c.status }); }                       // unreadable / foreign file: ignored
  } catch (e) { /* offline: try again next time */ } finally {
    // V-M1: another data mode changes which phones count as paired and what is shown of this one
    if (isMinimum(c.status) !== wasMinimum) { renderDeviceSelect(); updatePairHint(); refreshScan({ ifIdle: true }); }
  }
}

const statusOf = (dir) => (statusCache.get(dir) || {}).status || null;

export function removeWatchMarker() {
  if (watchMarker) { map.removeLayer(watchMarker); watchMarker = null; }
}

let lastPtMemo = { sets: null, t: 0 };
/** Time of the last point of the selected phone's trace (0: none). CR-B13: computed once per trace (asked every 5 s), in a loop. */
function lastPointMs() {
  if (lastPtMemo.sets !== app.sealedSets) lastPtMemo = { sets: app.sealedSets, t: app.sealedSets && app.sealedSets.filtered.length ? latestFeatureTime(app.sealedSets.filtered) : 0 };
  return lastPtMemo.t;
}
let centredOn = null; // V-M1: the phone sharing only its last position that the map was centred on (once, U9-5)
/** The fresh position of a watch answer, while it is newer than everything the trace shows. */
function updateWatchMarker(dir, status) {
  const fix = dir === app.activeStore ? shownFix(status) : null;
  const lastPt = lastPointMs();
  if (centredOn !== dir) centredOn = null;
  if (!fix || fix.t <= lastPt || appMode !== 'murena' || mainHidden()) { removeWatchMarker(); return; }
  if (watchMarker && watchMarker._fixT === fix.t) return;
  removeWatchMarker();
  const st = deviceStyle(dir);
  const acc = fix.accM ? `, ±${Math.round(fix.accM)} m` : '';
  const g = L.layerGroup();
  const m = L.marker([fix.lat, fix.lon], { icon: frogIcon(st), keyboard: false }).addTo(g);
  m.bindPopup(`<b>${escHtml(t(isMinimum(status) ? 'current_position' : 'watch_fix_title'))}</b><br>${escHtml(t('watch_fix_popup', { at: fmtClock(fix.t), acc }))}`);
  if (fix.accM) L.circle([fix.lat, fix.lon], { radius: fix.accM, color: st.arc, opacity: 0.35, fillOpacity: 0.06 }).addTo(g);
  g.addTo(map);
  g._fixT = fix.t;
  g._pin = m;
  watchMarker = g;
  if (isMinimum(status) && !centredOn) { centredOn = dir; map.setView([fix.lat, fix.lon], Math.max(map.getZoom(), 14), { animate: false }); }
  else if (app.followPosition) map.panTo([fix.lat, fix.lon]);
}

function watchLineText(view) {
  const now = Date.now();
  switch (view.name) {
    case 'sent': return t('watch_sent', { at: fmtClock(view.sentAt, now), every: fmtSpan(5 * 60000) }) + ' ' + t('watch_slow');
    case 'answered': return t('watch_answered', { at: fmtClock(view.answeredAt || view.sentAt, now) }) + ' ' + t('watch_until', { until: fmtClock(view.until, now) });
    case 'no_answer': return t('watch_no_answer', { minutes: Math.round(LEASE_MS / 60000) });
    case 'refused': return t('watch_refused');
    case 'rate_limited': return t('watch_rate_limited');
    case 'expired': return t('watch_expired');
    case 'stopped': return t('watch_stopped');
    default: return '';
  }
}

function renderStatusBox() {
  const box = $('phoneStatus');
  const dir = app.activeStore;
  const show = appMode === 'murena' && app.davConnected && !!dir && !!pairingFor(dir);
  box.hidden = !show;
  if (!show) { removeWatchMarker(); return; }
  const status = statusOf(dir);
  const seenP = filteredPtsArr.length ? currentPosition(filteredPtsArr, showAllPts).point : null;
  const minimum = isMinimum(status), oldTrace = isOldTrace(status, lastPointMs());
  const lastSeenMs = Math.max(seenP ? Date.parse(seenP.dts || seenP.ts) || seenP.t || 0 : 0, (minimum && shownFix(status)?.t) || 0);
  const ev = evaluateStatus(status, { nowMs: Date.now(), lastNewsMs, lastSeenMs });
  applyCurrentDim(oldTrace ? oldTraceNote(fmtTs(lastPointMs())) : ev);
  const mine = watch.dir === dir;
  const answer = mine ? answerFor(watch.lease, status) : null;
  const view = mine ? leaseView(watch.lease, Date.now(), answer) : { name: 'idle' };
  $('watchLine').textContent = watch.notice || watchLineText(view);
  const btn = $('watchBtn');
  const on = mine && watch.lease.active;
  btn.textContent = '📍 ' + t(on ? 'watch_button_stop' : 'watch_button');
  btn.setAttribute('aria-pressed', String(on));
  btn.title = t('watch_button_hint');
  updateWatchMarker(dir, ev && ev.notCurrent && !minimum ? null : status);
  if (minimum && watchMarker) applyCurrentDim(ev, watchMarker._pin); // the last position says itself how sure it is
}

/** Every 5 s: stop a request that lost its phone, poll the status when due, renew or end the lease, redraw. */
async function statusTick() {
  if (statusBusy) return;
  statusBusy = true;
  try {
    const dir = app.activeStore;
    const usable = appMode === 'murena' && app.davConnected && !!dir && !!pairingFor(dir);
    if (watch.lease.active && (!usable || watch.dir !== dir)) await watchStopNow('stopped'); // another phone, import mode, signed out
    if (usable) {
      const c = statusCache.get(dir) || { lastPollAt: 0 };
      const every = watch.lease.active ? POLL_WATCHING_MS : POLL_IDLE_MS;
      const now = Date.now();
      if ((forcePoll && now - c.lastPollAt >= 4000) || now - c.lastPollAt >= every) { forcePoll = false; await pollStatus(dir); }
      if (watch.lease.active) {
        const r = leaseTick(watch.lease, Date.now(), answerFor(watch.lease, statusOf(dir)));
        watch.lease = r.st;
        if (r.action === 'delete') await watchDelete(watch.dir);
        else if (r.action === 'write' && Date.now() - watch.lastTryAt >= MIN_WRITE_GAP_MS) {
          try { await watchWrite(); watch.notice = ''; } catch (e) { watch.notice = t('watch_write_failed'); }
        }
      }
    }
    renderStatusBox();
  } finally { statusBusy = false; }
}

$('watchBtn').onclick = async () => {
  const dir = app.activeStore;
  if (watch.lease.active && watch.dir === dir) { watch.notice = ''; await watchStopNow('stopped'); renderStatusBox(); return; }
  if (!dir || !pairingFor(dir)) return;
  const r = leaseStart(watch.lease, Date.now());
  if (r.tooSoon) { watch.notice = t('watch_too_soon'); renderStatusBox(); return; }
  watch.notice = '';
  watch.dir = dir;
  watch.lease = r.st;
  try { await watchWrite(); } catch (e) { watch.lease = { ...newLease(), lastIssuedAt: watch.lease.lastIssuedAt, lastWriteAt: watch.lease.lastWriteAt }; watch.notice = t('watch_write_failed'); }
  const c = statusCache.get(dir); if (c) c.lastPollAt = Date.now(); // the first status read comes in 30 s
  renderStatusBox();
};

setInterval(statusTick, 5000);
// Closing the window ends the request (best effort; the phone also ends it at the lease end).
window.addEventListener('pagehide', () => { if (watch.lease.active && watch.dir) { watchDelete(watch.dir, true); } });

/* ---------- V-D1, V-D2, V-D3, V-D4, V-D6: days, GPX, parking marker, stats ----------
 * Contract: hopmap docs/DAYS.md (v1). days/<yyyy-mm>.sealed and parking.sealed are sealed like the viewer-delta
 * files (same passphrase, src/store-loader.mjs). The phone sends them only if its two OFF-by-default switches are on;
 * absent files = one plain line. The decisions live in src/days.mjs and src/gpx.mjs (unit-tested). */

function clearDays() {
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
async function loadDays(storePath, storeNode, pr) {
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
  return { days: ok ? daysState.map : null, noFiles: ok && daysState.noFiles, minimum: ok && isMinimum(statusOf(app.activeStore)), today: todayIn(Date.now(), off), hasTrace: !!(lastSets || filteredPtsArr.length) };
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

boot();
