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
import { dirOf, readListing, findNode, findFile, createStoreLoader } from './store-loader.mjs';
import { createSealReader, isOlderCopy, cleanSeen } from './seal-memory.mjs';
import {
  POLL_IDLE_MS, newLease, WATCH_FILE, buildRequest, sealWatchFile, KIND_REQUEST, leaseWritten, leaseStop, STATUS_FILE, openWatchFile,
  KIND_STATUS, pickStatus, LEASE_MS, answerFor, leaseView, POLL_WATCHING_MS, leaseTick, MIN_WRITE_GAP_MS, leaseStart,
} from './watch-request.mjs';
import { isMinimum, NO_BASE, minimumLine, overlaySets, shownFix, isOldTrace, oldTraceNote } from './data-mode.mjs';
import { fmtClock, fmtSpan } from './clock-text.mjs';
import { evaluateStatus } from './status-report.mjs';
import * as Pair from './pairing.mjs';
import { escHtml } from './html.mjs';
import { currentPosition, isDefinitive, drawnPoints } from './trace-display.mjs';
import { parkingPopup, todayIn } from './days.mjs';
import { buildGpx, dayFileName, dayTracks, tripTrack, tripFileName, pointsBetween, rangeTrack, rangeFileName } from './gpx.mjs';
import { createDaysView, createStatsView } from './days-view.mjs';
import { deltasIgnoredNote, freshnessWarning, isDrawablePoint, latestFeatureTime } from './trace-merge.mjs';
import { hasLabels, phaseCards, phaseRecords, noPhasesNote } from './phases.mjs';
import { t, num, dateLocale } from './i18n/index.mjs';
import { UNPAIR_MARKER, dropDeviceCaches } from './unpair.mjs';
import { isNetworkError } from './api-fetch.mjs';
import { makeSerialRunner, shareInFlight } from 'pond-desktop/once';
import { qrMatrix, qrDataUrl } from 'pond-desktop/qr';
import { remember, setCustomName, displayName, nameSource, isUnnamed } from './device-name.mjs';
import { STATE, classifyPhones, diagnosticLine } from './phones.mjs';
import { parkingFlags, groupFlags, groupPopupText } from './parking-flags.mjs';
import { parsePrefs, modeOf, VIEW_LIVE, withMode, VIEW_TRACE, withParkingMerge } from './view-prefs.mjs';
import { nextFrame } from './busy.mjs';
import { app } from './state.mjs';
import { $, setStatus, busy, apiFetch, makeActionable, fmtTs, setDevTitle, fmtMeters, fmtSec, kv } from './page.mjs';
import { map, camera } from './map.mjs';
import { notePayloadLook, redrawLooks, deviceStyle, frogIcon, frogSvg, assignStyles } from './looks.mjs';
import { replay } from './replay.mjs';
import {
  clearTrace, traceLayer, drawTraceSetsBusy, toPtsLocal, applyRange, rangeNumbers, addHopTrace, showAllPts, currentMarkerHtml, syncModeLayers,
  drawFeatures, viewMode, rawPtsArr, filteredPtsArr, syncActivityToggle, rawLayerRef, rejectedLayerRef, drawTraceSets, updateEmptyState,
  setViewMode, lastSets, rangeFrom, rangeTo, setRange,
} from './trace-view.mjs';

/* The phone app writes everything under this folder of the account (HopMap/solo/<deviceId>/,
 * HopMap/pairing/). Fixed: the phone hard-codes it, so a custom root could only break pairing. */
const DAV_ROOT = 'HopMap';
const SEALED_NAME = Pair.VIEWER_SEALED_NAME; // keystore.sealed.viewer, sealed by the phone for this desktop
export let sealedSets = null;   // {filtered, raw} decrypted from keystore.sealed.viewer
let sealedMeta = null;   // decrypted envelope (exportedAt, device info for the title)
/* V-D1 / V-D3: day summaries (days/<yyyy-mm>.sealed) and the parking record (parking.sealed) of the selected phone. */
const daysState = { dir: null, reads: new Map(), noFiles: true, map: new Map(), parking: null, phonePos: null };
let parkingMarker = null;
let daysView = null, statsView = null; // created at the end of the file (setupTabs runs before)
/* Paired state: the viewer passphrase P (base64url) received from the phone, and the path of the
 * keystore.sealed.viewer it opens. Desktop: kept in the OS keychain; web version: memory only. */
export let paired = null;       // { passphrase, sealedPath } | null: the most recently paired phone
/* One key per phone (several phones can share a Murena account): the pairing of a device folder is
 * found by the folder of its keystore.sealed.viewer. `paired` is the latest one (opens first). */
export let pairings = [];       // [{ passphrase, sealedPath, style, seen }] (seen: generations of the files opened, src/seal-memory.mjs)
const sealReader = createSealReader({ onChange: (pr) => { if (pairings.includes(pr)) savePairings(); } });
const copyState = {};    // V-I5: phone folder -> 'ok' | 'bad' (its saved key opened / failed to open the viewer copy)
const pairingFor = (storePath) => pairings.find((x) => dirOf(x.sealedPath) === storePath) || null;
/** Writes the pairings as they are now, one write at a time: a late write never brings back a forgotten phone. */
const savePairings = makeSerialRunner(async () => {
  if (!window.electronSecret) return;
  try {
    if (pairings.length) await window.electronSecret.set(JSON.stringify({ v: 3, pairings }));
    else await window.electronSecret.clear();
  } catch (e) { /* keychain unavailable: memory only */ }
});
let scanData = null;
export let activeStore = null;  // folder of the selected device (HopMap/solo/<deviceId>)
let davConnected = false; // WebDAV session active (the ONLY data source — no local mirror)
let lastDavCreds = null;  // creds of the current session, memory only (desktop: also OS keychain)

/* ---------- scan ---------- */

/* CR-B3: one refresh at a time. The 30 s timer skips while one runs; another caller (Forget, pairing, Refresh)
 * gets one more pass after it. Never await refreshScan() from inside refreshScanNow (it would wait for itself). */
let scanFailed = ''; // what the last refresh said when it failed; '' after a good one
const scanRunner = makeSerialRunner(() => refreshScanNow());
function refreshScan(opts) { return scanRunner(opts); }

async function refreshScanNow() {
  if (!davConnected) {
    scanData = { root: t('not_connected'), tree: { name: '', path: '.', type: 'dir', children: [] } };
    $('rootPath').textContent = scanData.root;
    renderTree(scanData.tree);
    renderDeviceSelect();
    hideFolders();
    updatePairHint();
    if (!paired) setStatus('', ''); // the empty-state card on the map says what to do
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
  scanData = j;
  $('rootPath').textContent = scanData.root;
  renderTree(scanData.tree);
  renderDeviceSelect();
  updatePairHint();
  // 3A / CR-X1: a phone that unpaired this desktop left a marker sealed with its P. The next pass shows what is left.
  if (await forgetUnpairedPhones()) { renderTree(scanData.tree); renderDeviceSelect(); updatePairHint(); return; }
  // Only in murena live mode: in import mode the displayed trace stays the imported one.
  if (appMode !== 'murena' || !paired) return;
  // V-I5: never stay on a folder that is gone from the server: take the last phone that is really paired
  const live = phoneEntries().filter((e) => e.paired).map((e) => e.dir);
  const cur = phoneEntries().find((e) => e.dir === activeStore);
  if (!activeStore || (cur && cur.state === STATE.GONE)) activeStore = live.length ? live[live.length - 1] : (paired.sealedPath ? dirOf(paired.sealedPath) : null);
  if (activeStore) await showStore(activeStore);
  await refreshOverlays();
}

/* ---------- unpair marker (hopmap UPLOAD-LAYOUT 5.1, owner decision 3A; src/unpair.mjs) ---------- */

/** Forgets every paired phone whose folder holds a viewer-unpaired.sealed that opens with its P (rule 1).
 *  A marker that does not open is a leftover of an earlier pairing (rule 2); an unreadable one is retried (rule 5).
 *  Returns true when a phone was forgotten. Runs inside refreshScanNow, so it forgets without a nested refresh. */
async function forgetUnpairedPhones() {
  if (!scanData || !pairings.length) return false;
  for (const pr of [...pairings]) {
    const dir = dirOf(pr.sealedPath);
    const node = findNode(scanData.tree, dir);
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
  const on = isLive(activeStore);
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
  b.hidden = !(appMode === 'murena' && !!activeStore);
}

/* V-I1: the phone's name (model) is remembered per folder id, so a phone is never shown by its id once seen. */
let deviceNames = {};
try { deviceNames = JSON.parse(localStorage.getItem('hopmap.deviceNames') || '{}') || {}; } catch (e) { deviceNames = {}; }
function rememberName(dir, sources) {
  const next = remember(deviceNames, dir, sources);
  if (next === deviceNames) return;
  deviceNames = next;
  try { localStorage.setItem('hopmap.deviceNames', JSON.stringify(deviceNames)); } catch (e) { /* private mode: kept in memory */ }
  if (scanData) renderDeviceSelect();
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
  const env = dir === activeStore && sealedMeta ? sealedMeta : deviceInfo.get(dir)?.env;
  return { env, deltas: deviceInfo.get(dir)?.deltas, status: statusCache.get(dir)?.status };
}
/** Redraws every place that shows a phone name. */
function refreshPhoneNames() {
  if (scanData) renderDeviceSelect();
  renderDeviceList();
  if (activeStore && appMode === 'murena') setDevTitle('🐸 ' + deviceTitle(activeStore));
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
function collectSealed(node, out = []) {
  if (node.type === 'file' && node.name === SEALED_NAME) out.push(node);
  for (const c of node.children || []) collectSealed(c, out);
  return out;
}

function renderDeviceSelect() {
  const sel = $('deviceSelect');
  if (!sel || !scanData) return;
  const stores = collectStores(scanData.tree);
  const byDir = new Map(phoneEntries().map((e) => [e.dir, e]));
  const tag = { [STATE.PAIRED]: t('dev_tag_paired'), [STATE.NOT_PAIRED]: t('dev_tag_not_paired'), [STATE.COPY_MISSING]: t('dev_tag_copy_missing'), [STATE.KEY_STALE]: t('dev_tag_key_stale') };
  sel.innerHTML = stores.map((s) => { const n = phoneName(s); return `<option value="${escHtml(s)}" title="${escHtml(s)}">${escHtml(n)}${escHtml(tag[(byDir.get(s) || {}).state] || '')}</option>`; }).join('');
  if (activeStore && stores.includes(activeStore)) sel.value = activeStore;
}

function selectStore(p) {
  // The layers of the main trace (line, frog, parking flags, watch marker, replay, step marker) belong to ONE phone.
  // Switching to another phone must not leave them on the map while the new copy opens (it can take 30 s): the
  // eye of either phone would then hide the wrong thing. The previous phone comes back as an ordinary overlay.
  if (appMode === 'murena' && activeStore && p !== activeStore) {
    clearTrace(); sealedSets = null; sealedMeta = null; lastNewsMs = 0; clearDays();
    activeStore = p;
    refreshOverlays(); // the previous phone (cached copy) is drawn as an overlay at once; the new one is removed from the overlays
  }
  activeStore = p;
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
  if (!scanData) return;
  updateLiveBtn();
  const storeNode = findNode(scanData.tree, storePath);
  if (!storeNode) return;
  const file = findFile(storeNode, SEALED_NAME);
  if (!paired) {
    setStatus(t('not_paired_yet'), 'err');
    return;
  }
  const pr = pairingFor(storePath);
  updateDeviceButtons();
  if (!pr) {
    // Another phone of the account that this desktop is not paired with: don't leave the previous phone's trace on screen.
    if (activeStore === storePath) { clearTrace(); sealedSets = null; sealedMeta = null; clearDays(); setDevTitle('🐸 ' + deviceTitle(storePath)); }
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
      if (activeStore === storePath) { clearTrace(); sealedSets = null; sealedMeta = null; lastNewsMs = 0; clearDays(); removeOverlay(storePath); renderStatusBox(); }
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
  if (activeStore !== storePath || appMode !== 'murena') return; // the user moved on meanwhile
  const changed = sealedSets !== entry.sets;
  sealedMeta = entry.env;
  sealedSets = entry.sets;
  lastNewsMs = newsTimeOf(entry, file || {});
  deviceInfo.set(storePath, { env: entry.env, deltas: entry.deltas });
  rememberName(storePath, { env: entry.env, deltas: entry.deltas });
  if (changed || !traceLayer) await drawTraceSetsBusy(sealedSets); // redraw also after a mode switch cleared the map
  setDevTitle('🐸 ' + deviceTitle(storePath));
  const line = isMinimum(statusOf(storePath)) ? minimumLine(statusOf(storePath), sealedSets, fmtTs) : t('trace_status', { n: sealedSets.filtered.length, raw: sealedSets.noRaw ? t('trace_raw_on_phone') : t('trace_raw_count', { n: sealedSets.raw.length }), snapshot: snapshotText(entry, file, !!statusOf(storePath), storeNode) });
  const older = sealReader.olderNote(pr, storeNode);
  setStatus(line + older, older ? 'err' : 'ok');
  renderStatusBox();
  await loadDays(storePath, storeNode, pr); // after the trace: a failure here never hides the trace
  const olderNow = sealReader.olderNote(pr, storeNode); // a refused day summary or parking file is known only now
  if (olderNow !== older && activeStore === storePath && appMode === 'murena') setStatus(line + olderNow, olderNow ? 'err' : 'ok');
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
  const dup = pairings.some((x) => dirOf(x.sealedPath) !== dir && baseLabel(dirOf(x.sealedPath)) === b);
  return dup ? b + ' · ' + (dir.split('/').pop() || '').slice(0, 4) : b;
}

export const mainHidden = () => appMode === 'murena' && !!activeStore && hiddenDevices.has(activeStore);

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
  if (appMode !== 'murena' || !scanData) return;
  const dirs = new Set(pairings.map((x) => dirOf(x.sealedPath)));
  for (const d of [...overlays.keys()]) if (!dirs.has(d) || d === activeStore) removeOverlay(d);
  for (const pr of pairings) {
    const dir = dirOf(pr.sealedPath);
    if (dir === activeStore) continue;
    const node = findNode(scanData.tree, dir);
    const file = node && findFile(node, SEALED_NAME);
    if (Date.now() - ((statusCache.get(dir) || {}).lastPollAt || 0) >= POLL_IDLE_MS) await pollStatus(dir); // its data mode
    const status = statusOf(dir);
    if (!file && !isMinimum(status)) { removeOverlay(dir); continue; }
    try {
      const entry = file ? await loader.openSealed(file, pr, node) : NO_BASE;
      copyState[dir] = 'ok';
      if (appMode !== 'murena' || dir === activeStore) continue; // the user moved on meanwhile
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
  const scanOk = !!(davConnected && scanData && scanData.tree && scanData.root !== t('not_connected'));
  // the folders that look like a phone, plus any folder that a saved pairing points to and that still exists (an emptied
  // folder holds no copy and no pos.bin any more, but it is not "gone": the server still has it)
  const dirsOf = scanOk ? [...new Set([...collectStores(scanData.tree), ...pairings.map((x) => dirOf(x.sealedPath)).filter((d) => { const n = findNode(scanData.tree, d); return n && n.type === 'dir'; })])] : [];
  const folders = dirsOf.map((dir) => { const n = findNode(scanData.tree, dir); return { dir, hasCopy: !!(n && findFile(n, SEALED_NAME)) }; });
  return classifyPhones({ folders, pairingDirs: pairings.map((x) => dirOf(x.sealedPath)), copyState, scanOk, minimumDirs: pairings.map((x) => dirOf(x.sealedPath)).filter((d) => isMinimum(statusOf(d))) });
}
const hasLivePair = () => phoneEntries().some((e) => e.paired);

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
    const main = dir === activeStore;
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
$('renameFolderBtn').onclick = () => { const s = $('deviceSelect').value || activeStore; if (s) openRename(s); };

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
/** What was opened of the phones' files (src/store-loader.mjs), and the way to open more. */
const loader = createStoreLoader({ apiFetch, reader: sealReader });
/** Drops everything read from a phone's folder: files and status. */
function forgetFiles(dir) { loader.forget(dir); dropDeviceCaches(dir, statusCache); }

/* ---------- import plaintext GeoJSON ---------- */

async function importGeojsonText(name, j) {
  const all = j && j.type === 'FeatureCollection' && Array.isArray(j.features) ? j.features
    : j && j.type === 'Feature' ? [j] : [];
  // CR-B9: keep only points with two valid coordinates, and say how many were left out.
  const features = all.filter(isDrawablePoint);
  const dropped = all.length - features.length;
  camera.request("open"); drawFeatures(features);
  setStatus(t('imported_points', { n: features.length, name }) + (dropped ? t('imported_skipped', { n: dropped }) : ''), features.length ? 'ok' : 'err');
}

/** A backup exported by the app: HopMap, or FindMe (the app's name before 2026-12-07). */
function isAppBackup(j) {
  return !!(j && (j.app?.name === 'HopMap' || j.app?.name === 'FindMe') && j.exportedAt);
}

/**
 * Imports a diagnostic backup exported by the Android app (hopmap-backup-*.json, or
 * findme-backup-*.json from the old app, via the share sheet): renders device, settings,
 * location providers, events and log tail.
 */
async function importBackupText(name, j) {
  if (!isAppBackup(j)) {
    setStatus(t('err_not_backup'), 'err');
    return;
  }
  const events = j.events || [];
  backups[name] = j;
  // Cap stored backups to avoid unbounded memory growth (freeze after many imports)
  const keys = Object.keys(backups);
  if (keys.length > 20) {
    for (const k of keys.slice(0, keys.length - 20)) delete backups[k];
  }
  lastImported = name;
  // Update mode badge with the imported file name
  const badge = $('modeBadge');
  if (badge && appMode === 'import') { badge.textContent = `📥 ${name}`; badge.classList.add('import'); }
  if (appMode === 'import') setDevTitle(backupTitle(name, j));
  refreshBackupSelectors();
  renderAnalysis(name);
  if (Object.keys(backups).length >= 2) renderCompare();
  // If the backup contains a trace (opt-in category in the app), display it on the map.
  const filtered = j.traceFiltered || [];
  const raw = j.traceRaw || [];
  if (filtered.length || raw.length) {
    camera.request("open"); await drawTraceSetsBusy({ filtered, raw });
    setStatus(t('backup_imported_trace', { name, filtered: filtered.length, raw: raw.length, events: events.length }), 'ok');
  } else {
    setStatus(t('backup_imported_notrace', { name, version: j.app.version, events: events.length }), 'ok');
  }
}

async function importBackup(file) {
  await busy.run(t('busy_import'), async () => {
    const text = await file.text();
    let j;
    try { j = JSON.parse(text); } catch (e) {
      setStatus(t('err_backup_json', { error: e.message }), 'err');
      return;
    }
    if (isAppBackup(j)) await importBackupText(file.name, j);
    else await importGeojsonText(file.name, j); // plaintext GeoJSON trace
  }, { errorText: (e) => t('err_import', { error: e.message }), swallow: true });
}

/* ---------- import history (Electron desktop only) ----------
 * Supplied file paths are recorded in userData/import-history.json so past
 * imports can be recalled with one click (the file is re-read by the main
 * process). The web version has no access to local paths: section stays hidden. */

async function renderImportHistory() {
  const host = $('importHistory'), sec = $('historySection');
  if (!host || !sec || !window.electronStore) return;
  const h = await window.electronStore.historyList();
  sec.hidden = !h.length;
  host.innerHTML = h.length
    ? h.map((p) => `<button class="hist-item" data-path="${escHtml(p)}" title="${escHtml(p)}">${escHtml(p)}</button>`).join('')
    : `<p class="hint">${escHtml(t('history_none'))}</p>`;
  host.querySelectorAll('.hist-item').forEach((b) => {
    b.onclick = async () => {
      const r = await window.electronStore.readImport(b.dataset.path);
      if (!r) { setStatus(t('err_history_read', { path: b.dataset.path }), 'err'); return; }
      await importElectronFile(r);
    };
  });
}

/** Imports a file read by the desktop process ({ name, text }). */
async function importElectronFile(r) {
  await busy.run(t('busy_import'), async () => {
    let j;
    try { j = JSON.parse(r.text); } catch (e) { setStatus(t('err_import_json', { error: e.message }), 'err'); return; }
    if (isAppBackup(j)) await importBackupText(r.name, j);
    else await importGeojsonText(r.name, j);
    renderImportHistory();
  }, { errorText: (e) => t('err_import', { error: e.message }), swallow: true });
}

/* Desktop: the backup picker opens a native dialog in the main process, so the
 * renderer never receives (or needs) a local path. The web version keeps the file input. */
if (window.electronStore) {
  $('backupFile').addEventListener('click', async (e) => {
    e.preventDefault(); // suppress the browser file input
    const r = await window.electronStore.pickImport();
    if (r) await importElectronFile(r);
  });
}

/* ---------- sidebar toggle: Murena live vs Import backup ---------- */

export let appMode = 'murena';   // 'murena' (live refresh on) | 'import' (live refresh stopped)
let liveTimer = null;            // 30 s auto-refresh, only while in murena mode
let lastImported = null; // name of the last imported backup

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
      setDevTitle(activeStore ? '🐸 ' + deviceTitle(activeStore) : t('mode_badge_live'));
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

/* ---------- phases (right dock + Phases page) ----------
 * PHASES v1 (hopmap docs/PHASES.md): the phone decides the activities and the phases; this viewer only reads them.
 * Day summaries off: a phase is a run of consecutive points with the same non-zero phase_id (no numbers).
 * Day summaries on: the phone's phase record of the same phase_id adds distance, moving time, parking.
 * Nothing is measured, grouped by movement, inherited from a neighbour or judged here (src/phases.mjs). */

/** Icon and word of each activity of the phone (the word is the phone's, shown as it is). */
const ACT_META = {
  walk: { icon: '🚶', label: t('act_walk') }, run: { icon: '🏃', label: t('act_run') }, bike: { icon: '🚲', label: t('act_bike') },
  vehicle: { icon: '🚗', label: t('act_vehicle') }, rest: { icon: '🛑', label: t('act_rest') }, parking: { icon: '🅿️', label: t('act_parking') },
  unknown: { icon: '❓', label: t('act_unknown') },
};
export const actMeta = (a) => ACT_META[a] || ACT_META.unknown;

let lastPhases = [];   // the phase cards of the shown trace (right-dock timeline + phase isolation)

const phaseTimeText = (ms) => new Date(ms).toLocaleTimeString(dateLocale(), { hour12: false });
const phasePeriodText = (c) => `${new Date(c.t0).toLocaleString(dateLocale(), { hour12: false })} → ${phaseTimeText(c.t1)}`;
/** The phone's own numbers of a phase (only when its phase record is there): distance, moving time, parking. */
function phaseNumbersText(c) {
  const parts = [];
  if (c.distance_m != null) parts.push(t('phase_distance', { d: fmtMeters(c.distance_m) }));
  if (c.moving_ms != null) parts.push(t('phase_moving', { time: fmtSec(c.moving_ms / 1000) }));
  if (c.parking_ref) parts.push(t('phase_ends_parking'));
  if (parts.length && c.wholeTrip) parts.push(t('phase_whole_trip'));
  return parts.join(' · ');
}
/** Confidence and refinement as the phone says them. */
function phaseQualityText(c) {
  const parts = [];
  if (c.activity_conf != null) parts.push(t('phase_confidence', { n: c.activity_conf }));
  if (c.refined) parts.push(t('phase_refined'));
  if (c.user) parts.push(t('phase_user'));
  return parts.join(' · ');
}

/** Points the phases page lists: raw mode, the final raw points; else the filtered trace. */
function phasePoints() { return viewMode === 'raw' ? (app.rawNavPts.length ? app.rawNavPts : rawPtsArr) : filteredPtsArr; }

/** True when the shown trace carries the labels of the phone (a file with phases_version 1 or more). */
export function traceHasPhases() { return hasLabels(phasePoints()); }

export function renderPhases() {
  const host = $('phasesView');
  if (!host) return;
  const pts = phasePoints();
  const traceLabel = t(viewMode === 'raw' ? 'phases_trace_raw' : 'phases_trace_filtered');
  const title = escHtml(t('phases_title', { trace: traceLabel }));
  if (!pts || !pts.length) {
    lastPhases = [];
    host.innerHTML = `<h2>${title}</h2><p class="hint">${escHtml(t('phases_no_points'))}</p>`;
    renderPhaseTimeline();
    return;
  }
  if (!hasLabels(pts)) {
    lastPhases = [];
    host.innerHTML = `<h2>${title}</h2><p class="hint" id="noPhasesNote">${escHtml(t('phases_none_note'))}</p>`;
    renderPhaseTimeline();
    return;
  }
  const cards = phaseCards(pts, phaseRecords(daysState.map));
  lastPhases = cards;
  if (host.hidden) { host.innerHTML = ''; renderPhaseTimeline(); return; } // the page is written when it is shown (showView)
  const steps = cards.map((c, n) => {
    const meta = actMeta(c.activity);
    const q = phaseQualityText(c), nums = phaseNumbersText(c);
    return `<div class="phase-step cat-${escHtml(c.activity)}">
      <div class="phase-head"><span class="phase-icon">${meta.icon}</span>
        <b>#${n + 1} ${escHtml(meta.label)}</b>
        <span class="phase-meta">${escHtml(t('phases_pts', { n: c.count }))} · ${escHtml(phasePeriodText(c))}</span>
      </div>
      ${q || nums ? `<div class="phase-stats">${q ? `<span>${escHtml(q)}</span>` : ''}${nums ? `<span>${escHtml(nums)}</span>` : ''}</div>` : ''}
    </div>`;
  }).join('');
  host.innerHTML = `
    <h2>${title}</h2>
    <p class="hint">${escHtml(t('phases_summary', { points: pts.length, phases: cards.length }) + (daysState.map.size ? '' : t('phases_summary_days')))}</p>
    <div class="timeline">${steps || `<p class="hint">${escHtml(t('phases_none_in_phase'))}</p>`}</div>`;
  // Clicking a phase in the full view isolates it on the map (same as the right-dock timeline)
  host.querySelectorAll('.phase-step').forEach((el, n) => {
    el.style.cursor = 'pointer';
    el.title = t('phases_click_title');
    el.onclick = () => togglePhase(n);
    makeActionable(el);
  });
  renderPhaseTimeline();
}

/**
 * Mini phase timeline in the right dock (below the point info). Clicking a phase
 * isolates its points on the map (togglePhase); clicking it again restores the trace.
 */
function renderPhaseTimeline() {
  syncActivityToggle();   // the colour toggle follows whether the shown trace has labels
  const host = $('phaseTimeline');
  if (!host) return;
  if (!lastPhases.length) {
    const note = noPhasesNote(phasePoints());   // V-C5: an older trace says so in one line, no local fallback
    host.innerHTML = note ? `<p class="hint" id="noPhasesDock">${escHtml(note)}</p>` : '';
    return;
  }
  host.innerHTML = `<h3>${escHtml(t('phases_dock_title'))} <span class="hint">${escHtml(t('phases_dock_hint'))}</span></h3>` + lastPhases.map((c, n) => {
    const meta = actMeta(c.activity);
    return `<div class="phase-mini cat-${escHtml(c.activity)}${app.activePhase === n ? ' active' : ''}" data-phase="${n}">` +
      `<span class="phase-icon">${meta.icon}</span> <b>#${n + 1} ${escHtml(meta.label)}</b>` +
      `<span class="phase-meta">${escHtml(t('phases_pts', { n: c.count }))} · ${escHtml(phaseTimeText(c.t0))}→${escHtml(phaseTimeText(c.t1))}</span></div>`;
  }).join('');
  host.querySelectorAll('.phase-mini').forEach((el) => { el.onclick = () => togglePhase(+el.dataset.phase); makeActionable(el); });
  // Highlight the matching step in the full Phases view as well
  document.querySelectorAll('.phase-step').forEach((el, i) => el.classList.toggle('active', i === app.activePhase));
}

/** Isolates the points of phase n on the map (hides the mode layers); click again to clear. */
function togglePhase(n) {
  if (!map || app.activePhase === n) { clearPhase(); return; }
  const ph = lastPhases[n];
  if (!ph) return;
  app.activePhase = n;
  if (app.phaseLayer) { map.removeLayer(app.phaseLayer); app.phaseLayer = null; }
  app.phaseLayer = L.layerGroup();
  const latlngs = ph.points.map((p) => [p.lat, p.lon]);
  L.polyline(latlngs, { color: '#7c3aed', weight: 5, opacity: 0.85 }).addTo(app.phaseLayer);
  ph.points.forEach((p) => {
    L.circleMarker([p.lat, p.lon], { radius: 6, color: '#7c3aed', fillOpacity: 0.9 })
      .bindTooltip(escHtml(fmtTs(p.dts || p.ts)), { direction: 'top' })
      .addTo(app.phaseLayer);
  });
  // Show ONLY this phase's points: hide the current mode layers while it is active.
  if (traceLayer && map.hasLayer(traceLayer)) map.removeLayer(traceLayer);
  if (rawLayerRef && map.hasLayer(rawLayerRef)) map.removeLayer(rawLayerRef);
  if (rejectedLayerRef && map.hasLayer(rejectedLayerRef)) map.removeLayer(rejectedLayerRef);
  app.phaseLayer.addTo(map);
  map.fitBounds(app.phaseLayer.getBounds().pad(0.2));
  renderPhaseTimeline();
  renderPhasesView();
  setStatus(t('phase_isolated', { n: n + 1, count: ph.count }), 'ok');
}

/** Clears the phase isolation and restores the layers of the current mode. */
export function clearPhase() {
  app.activePhase = -1;
  if (app.phaseLayer && map) { map.removeLayer(app.phaseLayer); app.phaseLayer = null; }
  syncModeLayers();
  renderPhaseTimeline();
  renderPhasesView();
}

/** Phases page: the list, or only the selected phase (what the phone says + its points table). */
function renderPhasesView() {
  if (app.activePhase >= 0 && lastPhases[app.activePhase]) showPhaseDetail(app.activePhase);
  else renderPhases();
}

/** Renders the Phases page for a single phase: what the phone says about it + a table of all its points. */
function showPhaseDetail(n) {
  const host = $('phasesView');
  if (!host || host.hidden) return;
  const ph = lastPhases[n];
  if (!ph) { renderPhases(); return; }
  const meta = actMeta(ph.activity);
  const q = phaseQualityText(ph), nums = phaseNumbersText(ph);
  const ptRows = ph.points.map((p) =>
    `<tr><td style="white-space:nowrap">${escHtml(fmtTs(p.dts || p.ts))}</td>` +
    `<td>${p.f.properties?.accuracy_m != null ? Math.round(p.f.properties.accuracy_m) + ' m' : '—'}</td>` +
    `<td>${p.f.properties?.sampling_interval_ms != null ? num(p.f.properties.sampling_interval_ms / 1000) + ' s' : '—'}</td>` +
    `<td>${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}</td></tr>`).join('');
  host.innerHTML = `
    <h2>${escHtml(t('phase_detail_title', { n: n + 1 }))} — <span class="cat-${escHtml(ph.activity)}">${meta.icon} ${escHtml(meta.label)}</span></h2>
    <p><button id="phaseResetBtn" class="mini">${escHtml(t('phase_reset'))}</button></p>
    <div class="card"><h3>${escHtml(t('phase_says'))}</h3><div class="kv">
      ${kv(t('phase_period'), phasePeriodText(ph))}
      ${kv(t('phase_points'), String(ph.count))}
      ${q ? kv(t('phase_label'), q) : ''}
      ${nums ? kv(t('phase_numbers'), nums) : ''}
    </div></div>
    <div class="card"><h3>${escHtml(t('phase_points_of', { n: ph.count }))}</h3>
      <div class="ev-scroll"><table class="cmp">
        <tr>${['col_datetime', 'col_accuracy', 'col_interval', 'col_latlon'].map((k) => `<th>${escHtml(t(k))}</th>`).join('')}</tr>${ptRows}
      </table></div>
    </div>`;
  const rb = $('phaseResetBtn');
  if (rb) rb.onclick = () => clearPhase();
}

/* ---------- backup analysis & comparison ---------- */

const backups = {}; // file name -> parsed backup JSON

/** Derives metrics from a backup that explain the app's observed behavior. */
function analyzeBackup(j) {
  const log = j.diagnosticLog || '';
  const lines = log.split('\n');
  const fix = { count: 0, sumMs: 0, maxMs: 0, sumAcc: 0, accCount: 0, byProvider: {} };
  const reused = { count: 0, sumAge: 0, maxAge: 0 };
  let offline = 0, daemon = 0, errors = 0;
  for (const ln of lines) {
    let m = ln.match(/fresh (?:fused )?fix in (\d+) ms, provider=(\w+), accuracy=(-?[\d.]+) m/);
    if (m) {
      const ms = +m[1], prov = m[2], acc = +m[3];
      fix.count++; fix.sumMs += ms; fix.maxMs = Math.max(fix.maxMs, ms);
      if (acc >= 0) { fix.sumAcc += acc; fix.accCount++; }
      fix.byProvider[prov] = (fix.byProvider[prov] || 0) + 1;
      continue;
    }
    m = ln.match(/reused (?:fused )?last known \(age (\d+) s\)|fallback to last known \(age (\d+) s\)/);
    if (m) {
      const age = +(m[1] || m[2]);
      reused.count++; reused.sumAge += age; reused.maxAge = Math.max(reused.maxAge, age);
      continue;
    }
    if (/cycle error \(position queued\)/.test(ln)) offline++;
    if (/daemon: position published/.test(ln)) daemon++;
    if (/error|erreur/i.test(ln)) errors++;
  }
  const events = j.events || [];
  const evByType = {};
  for (const e of events) {
    const type = e.type || e.event || 'unknown';
    evByType[type] = (evByType[type] || 0) + 1;
  }
  const sensorNames = (j.sensors?.names || []).map(s => String(s).toLowerCase());
  const hasAccel = sensorNames.some(s => s.includes('accelerometer') || s.includes('acceleration'));
  const providers = (j.locationProviders || []);
  const gpsOn = providers.some(p => /gps/.test(p.name) && p.enabled);
  const netOn = providers.some(p => /network/.test(p.name) && p.enabled);
  return {
    app: j.app, exportedAt: j.exportedAt, device: j.device || {}, settings: j.settings || {},
    fix, reused, offline, daemon, errors, evByType, eventCount: events.length,
    sensorCount: j.sensors?.count ?? 0, hasAccel, gpsOn, netOn,
  };
}

function fmtMs(x) { return x >= 1000 ? num(x / 1000, 1) + ' s' : Math.round(x) + ' ms'; }

/** A true / false value of a backup in words; anything else is shown as it is. */
const yesNo = (v) => (v === true ? t('bool_true') : v === false ? t('bool_false') : v);

/** Switches the main area between Map / Backup analysis / Compare views. */
function showView(v) {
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

/** Human-readable analysis: what the backup implies for the app's results. */
function renderAnalysis(name) {
  const j = backups[name];
  const rv = $('reportView');
  if (!j || !rv) return;
  const a = analyzeBackup(j);
  const avgFix = a.fix.count ? a.fix.sumMs / a.fix.count : 0;
  const avgAcc = a.fix.accCount ? a.fix.sumAcc / a.fix.accCount : 0;
  const avgReuse = a.reused.count ? a.reused.sumAge / a.reused.count : 0;
  const reusePct = (a.fix.count + a.reused.count) ? Math.round(100 * a.reused.count / (a.fix.count + a.reused.count)) : 0;
  const implications = [];
  if (avgFix > 5000) implications.push(t('an_slow', { avg: fmtMs(avgFix) }));
  if (reusePct > 30) implications.push(t('an_reused', { pct: reusePct, age: Math.round(avgReuse) }));
  if (avgAcc > 100) implications.push(t('an_low_acc', { m: Math.round(avgAcc) }));
  if (!a.gpsOn && a.netOn) implications.push(t('an_gps_off'));
  if (!a.hasAccel) implications.push(t('an_no_accel'));
  if (a.offline > 0) implications.push(t('an_offline', { n: a.offline }));
  if (a.daemon > 0) implications.push(t('an_daemon', { n: a.daemon }));
  if (a.errors > 0) implications.push(t('an_errors', { n: a.errors }));
  if (a.settings.recordingActive === false) implications.push(t('an_recording_off'));
  const provStr = Object.entries(a.fix.byProvider).map(([p, c]) => `${p}: ${c}`).join(', ') || t('an_none');
  // Chronological event log (date + type + detail) — lets you check that wake-ups and
  // the adaptive motion rate were applied as expected.
  const EV_ICON = { alarm_wake: '⏰', significant_motion: '🌀', movement_state: '🔁', recording: '⏺', refresh: '🔄' };
  // What each event type triggers on the phone (see app: SyncScheduler / receivers).
  // For GPS-triggering events, precision comes from the associated raw points:
  // a point right AFTER the event = the cycle ran; a point just BEFORE and none after
  // = debounced (app logs "significant_motion debounced" when < motion_cycle_min_interval_ms).
  const EV_TRIGGERS = {
    alarm_wake: t('trig_full'),
    manual_refresh: t('trig_on_demand'),
    significant_motion: t('trig_motion'),
    movement_state: t('trig_label_only'),
    recording_on: t('trig_recording_only'),
    recording_off: t('trig_recording_only'),
    recording_gap: t('trig_info_only'),
    pairing_completed: t('trig_info_only'),
    heartbeat: t('trig_heartbeat'),
  };
  const trigFor = (type, et, pts) => {
    if (type === 'significant_motion' && et > 0) {
      const after = pts.filter((p) => p.t > et);
      if (after.length) return t('trig_motion_after');
      const before = pts.filter((p) => p.t <= et).pop();
      if (before) return t('trig_debounced_before', { s: Math.round((et - before.t) / 1000) });
      return t('trig_debounced');
    }
    if ((type === 'alarm_wake' || type === 'manual_refresh') && et > 0) {
      return t(pts.some((p) => p.t > et) ? 'trig_refresh_after' : 'trig_refresh_none');
    }
    return EV_TRIGGERS[type] || Object.entries(EV_TRIGGERS).find(([k]) => type.includes(k))?.[1] || '—';
  };
  // Raw trace points of the backup, to associate events with the points they relate to
  const rawPts = (j.traceRaw || [])
    .map((f) => ({ t: Date.parse(f.properties?.timestamp || '') || 0, ts: f.properties?.timestamp || '', acc: f.properties?.accuracy_m, mv: f.properties?.movement }))
    .filter((p) => p.t > 0)
    .sort((a, b) => a.t - b.t);
  const assocPts = (t) => rawPts.filter((p) => p.t >= t - 60000 && p.t <= t + 300000); // -1 min … +5 min
  const fmtPt = (p) => `${new Date(p.t).toLocaleTimeString(dateLocale(), { hour12: false })}` +
    (p.acc != null ? ` ±${Math.round(p.acc)}m` : '') + (p.mv ? ` ${p.mv}` : '');
  const evRows = (j.events || [])
    .slice()
    .sort((x, y) => String(x.ts || x.timestamp || '').localeCompare(String(y.ts || y.timestamp || '')))
    .map((e) => {
      const type = e.type || e.event || 'unknown';
      const icon = Object.entries(EV_ICON).find(([k]) => type.includes(k))?.[1] || '•';
      const et = Date.parse(e.ts || e.timestamp || '') || 0;
      const pts = et > 0 ? assocPts(et) : [];
      const ptsTxt = pts.length
        ? t('an_pts', { n: pts.length }) + pts.slice(0, 3).map(fmtPt).join(' · ') + (pts.length > 3 ? ' …' : '')
        : (rawPts.length ? '—' : t('an_no_trace'));
      return `<tr><td style="white-space:nowrap">${escHtml(fmtTs(e.ts || e.timestamp || ''))}</td>` +
        `<td>${icon} <b>${escHtml(type)}</b></td><td>${escHtml(trigFor(type, et, pts))}</td><td>${escHtml(e.detail || '')}</td>` +
        `<td>${escHtml(ptsTxt)}</td></tr>`;
    })
    .join('');
  rv.innerHTML = `
    <h2>${escHtml(t('an_title', { name }))}</h2>
    <div class="card"><h3>${escHtml(t('an_device'))}</h3><div class="kv">
      ${kv(t('an_app'), t('an_app_value', { name: a.app?.name || 'HopMap', version: a.app?.version || '?', code: a.app?.versionCode ?? '?' }))}
      ${kv(t('an_exported'), a.exportedAt)}
      ${kv(t('an_phone'), `${a.device.manufacturer || '?'} ${a.device.model || '?'} — Android ${a.device.android || '?'} (API ${a.device.sdkInt ?? '?'})`)}
      ${kv(t('an_performance'), t('an_performance_value', { ram: a.device.totalRamMb ?? '?', cores: a.device.cores ?? '?', sensors: a.sensorCount, accel: t(a.hasAccel ? 'yes' : 'no_upper') }))}
      ${kv(t('an_providers'), t('an_providers_value', { gps: t(a.gpsOn ? 'on' : 'off_upper'), net: t(a.netOn ? 'on' : 'off_upper') }))}
    </div></div>
    <div class="card"><h3>${escHtml(t('an_measured'))}</h3><div class="kv">
      ${kv(t('an_fresh'), t('an_fresh_value', { n: a.fix.count, avg: fmtMs(avgFix), max: fmtMs(a.fix.maxMs), acc: Math.round(avgAcc) }))}
      ${kv(t('an_fix_providers'), provStr)}
      ${kv(t('an_reused_label'), t('an_reused_value', { n: a.reused.count, age: Math.round(avgReuse), max: a.reused.maxAge }))}
      ${kv(t('an_offline_label'), `${a.offline} / ${a.daemon} / ${a.errors}`)}
      ${kv(t('an_events'), `${a.eventCount} (${Object.entries(a.evByType).map(([type, c]) => `${type}×${c}`).join(', ') || t('an_none')})`)}
    </div></div>
    <div class="card"><h3>${escHtml(t('an_events_title', { n: a.eventCount }))}</h3>
      <div class="ev-scroll"><table class="cmp">
        <tr>${['col_date', 'col_type', 'col_triggers', 'col_detail', 'col_points'].map((k) => `<th>${escHtml(t(k))}</th>`).join('')}</tr>
        ${evRows || `<tr><td colspan="5">${escHtml(t('an_no_events'))}</td></tr>`}
      </table></div>
    </div>
    <div class="card"><h3>${escHtml(t('an_settings'))}</h3><div class="kv">
      ${kv(t('an_retention'), t('an_days', { n: a.settings.retentionDays }))}
      ${kv(t('an_intervals'), t('an_intervals_value', { v: a.settings.intervalVehicle, w: a.settings.intervalWalking, s: a.settings.intervalStopped }))}
      ${kv(t('an_recording_active'), yesNo(a.settings.recordingActive))}
    </div></div>
    <div class="card implications"><h3>${escHtml(t('an_means'))}</h3><ul>
      ${implications.length ? implications.map(s => `<li>${escHtml(s)}</li>`).join('') : `<li>${escHtml(t('an_nothing'))}</li>`}
    </ul></div>`;
  showView('analysis');
}

function refreshBackupSelectors() {
  const names = Object.keys(backups);
  for (const id of ['backupSelect', 'refSelect']) {
    const sel = $(id);
    if (!sel) continue;
    sel.innerHTML = names.map(n => `<option>${escHtml(n)}</option>`).join('');
  }
  if (names.length >= 2 && $('refSelect')) $('refSelect').value = names[0]; // first import = reference (dev phone)
  if (names.length && $('backupSelect')) $('backupSelect').value = names[names.length - 1];
}

/** Role of an imported backup in the compare setup: 'reference' or 'compared'. */
function roleOf(name) {
  return name && $('refSelect') && name === $('refSelect').value ? 'reference' : 'compared';
}

/** Centered top title for an imported backup: json file name + device name. */
function backupTitle(name, j) {
  const d = j?.device || {};
  const dev = [d.manufacturer, d.model].filter(Boolean).join(' ') || (d.model || '');
  return `📥 ${name}` + (dev ? ` — ${dev}` : '');
}

/** Displays one imported backup: analysis page + its trace on the map (if any). */
function displayBackup(name, role) {
  if (!backups[name]) return;
  if (appMode === 'import') setDevTitle(backupTitle(name, backups[name]));
  if ($('backupSelect')) $('backupSelect').value = name;
  renderAnalysis(name); // switches to the analysis page
  const j = backups[name];
  const filtered = j.traceFiltered || [], raw = j.traceRaw || [];
  if (filtered.length || raw.length) camera.request("open"), drawTraceSets({ filtered, raw });
  else clearTrace(); // no trace in this export: map simply stays empty, no crash
  const badge = $('roleBadge');
  const roleText = t('role_' + (role || roleOf(name)));
  if (badge) badge.textContent = t('role_badge', { role: roleText, name });
  setStatus(t('displaying', { role: roleText, name }) + (filtered.length || raw.length ? t('displaying_trace', { filtered: filtered.length, raw: raw.length }) : t('displaying_no_trace')), 'ok');
}

/** Side-by-side HTML comparison of a backup vs the reference phone (dev phone). */
function renderCompare() {
  const refName = $('refSelect')?.value;
  const cmpName = $('backupSelect')?.value;
  const host = $('compareTable');
  if (!host || !refName || !cmpName || !backups[refName] || !backups[cmpName]) return;
  const r = analyzeBackup(backups[refName]);
  const c = analyzeBackup(backups[cmpName]);
  const avgFix = a => a.fix.count ? a.fix.sumMs / a.fix.count : 0;
  const avgAcc = a => a.fix.accCount ? Math.round(a.fix.sumAcc / a.fix.accCount) : 0;
  const row = (label, rv, cv) => {
    const diff = String(rv) !== String(cv);
    return `<tr><td>${escHtml(label)}</td><td class="${diff ? 'diff' : ''}">${escHtml(String(rv))}</td><td class="${diff ? 'diff' : ''}">${escHtml(String(cv))}</td></tr>`;
  };
  host.innerHTML = `
    <h2>${escHtml(t('cmp_title', { ref: refName, cmp: cmpName }))}</h2>
    <p class="hint">${escHtml(t('cmp_hint'))}</p>
    <table class="cmp">
      <tr><th>${escHtml(t('cmp_metric'))}</th><th>${escHtml(t('cmp_reference', { name: refName }))}</th><th>${escHtml(t('cmp_compared', { name: cmpName }))}</th></tr>
      ${row(t('cmp_app_version'), r.app?.version, c.app?.version)}
      ${row(t('cmp_device'), `${r.device.manufacturer} ${r.device.model}`, `${c.device.manufacturer} ${c.device.model}`)}
      ${row(t('cmp_android'), `${r.device.android}/${r.device.sdkInt}`, `${c.device.android}/${c.device.sdkInt}`)}
      ${row(t('cmp_ram'), r.device.totalRamMb, c.device.totalRamMb)}
      ${row(t('cmp_cores'), r.device.cores, c.device.cores)}
      ${row(t('cmp_sensors'), r.sensorCount, c.sensorCount)}
      ${row(t('cmp_accel'), yesNo(r.hasAccel), yesNo(c.hasAccel))}
      ${row(t('cmp_gps'), yesNo(r.gpsOn), yesNo(c.gpsOn))}
      ${row(t('an_fresh'), r.fix.count, c.fix.count)}
      ${row(t('cmp_latency'), fmtMs(avgFix(r)), fmtMs(avgFix(c)))}
      ${row(t('cmp_accuracy'), avgAcc(r), avgAcc(c))}
      ${row(t('an_reused_label'), r.reused.count, c.reused.count)}
      ${row(t('cmp_offline'), r.offline, c.offline)}
      ${row(t('cmp_daemon'), r.daemon, c.daemon)}
      ${row(t('cmp_errors'), r.errors, c.errors)}
      ${row(t('an_events'), r.eventCount, c.eventCount)}
      ${row(t('cmp_retention'), r.settings.retentionDays, c.settings.retentionDays)}
      ${row(t('cmp_intervals'), `${r.settings.intervalVehicle}/${r.settings.intervalWalking}/${r.settings.intervalStopped}`, `${c.settings.intervalVehicle}/${c.settings.intervalWalking}/${c.settings.intervalStopped}`)}
    </table>`;
}

$('refreshBtn').onclick = () => { forcePoll = true; refreshScan(); };
$('backupFile').onchange = (e) => { const f = e.target.files[0]; if (f) importBackup(f); };

/* ---------- advanced menu: compare phones ---------- */

$('advCompareBtn').onclick = () => {
  $('comparePickers').hidden = false;
  showView('compare');
  if (Object.keys(backups).length < 2) {
    const ct = $('compareTable');
    if (ct) ct.innerHTML = `<p class="hint">${escHtml(t('cmp_pick'))}</p>`;
  }
};

async function loadCompareFile(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  await importBackup(f);
  if (Object.keys(backups).length >= 2) { refreshBackupSelectors(); renderCompare(); }
}
$('refFile').onchange = (e) => loadCompareFile(e.target);
$('cmpFile').onchange = (e) => loadCompareFile(e.target);
$('viewRefBtn').onclick = () => displayBackup($('refSelect').value, 'reference');
$('viewCmpBtn').onclick = () => displayBackup($('backupSelect').value, 'compared');
setupTabs();
setupViewTabs();
$('backupSelect').onchange = () => { renderAnalysis($('backupSelect').value); renderCompare(); renderPhases(); };
$('refSelect').onchange = () => renderCompare();
$('deviceSelect').onchange = (e) => { if (e.target.value) selectStore(e.target.value); };

/* ---------- WebDAV connection (step 1 of the pairing modal) ---------- */

/** Says how the connection goes, in the panel and in the pairing window. */
function sayConnection(msg) {
  for (const id of ['davStatus', 'pairModalStatus']) if ($(id)) $(id).textContent = msg;
}

/** Signed in: creds = { server, login, password }, or { server, login, browser: true } (the page has no password then). */
async function signedIn(creds) {
  davConnected = true;
  lastDavCreds = creds;
  $('davDisconnectBtn').hidden = false;
  sayConnection(t('connected', { login: creds.login }));
  updateForgetBtn();
  await refreshScan();
  if (paired) showFolders(); // before pairing completes, folders stay hidden
}

/** Logs in to the Murena WebDAV account with a typed app password. Desktop: the login is kept in the OS keychain
 *  (safeStorage) so a relaunch reconnects; web version: memory only (never sessionStorage). */
async function doDavConnect(creds, { persist = true } = {}) {
  sayConnection(t('connecting'));
  try {
    const server = (creds.server || 'https://murena.io').trim();
    const login = (creds.login || '').trim();
    const password = creds.password || '';
    if (!login || !password) throw new Error(t('creds_required'));
    const r = await apiFetch('/api/webdav/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ server, login, password }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(friendlyDavError(r.status, j.error));
    if (persist && window.electronWebdav) await window.electronWebdav.set(JSON.stringify({ server, login, password })).catch(() => {});
    await signedIn({ server, login, password });
    return true;
  } catch (e) {
    sayConnection(t('connect_failed', { error: e.message }));
    return false;
  }
}

/** At start, after an earlier sign-in through the browser: the main process has the password. */
async function reconnectBrowserAccount(kept) {
  sayConnection(t('connecting'));
  const { status, error } = await window.electronSignIn.reconnect();
  if (status === 200) { await signedIn(kept); return true; }
  sayConnection(t('connect_failed', { error: status === 401 ? t('signin_refused') : friendlyDavError(status, error) }));
  return false;
}

/** Forgets the Murena login kept by the desktop app: false when the app password of a browser sign-in could not be
 *  taken back on the server (it is forgotten here all the same). */
async function forgetLogin() {
  return !window.electronWebdav || (await window.electronWebdav.clear().catch(() => true)) !== false;
}

function friendlyDavError(status, err) {
  if (status === 403) return t('dav_403');
  if (status === 401) return t('dav_401');
  if (status === 502) return t('dav_502', { error: err || t('network_error_word') });
  return err || 'HTTP ' + status;
}

export function showFolders() { const f = $('foldersSection'); if (f) f.hidden = false; }
function hideFolders() { const f = $('foldersSection'); if (f) f.hidden = true; }

function updateDeviceButtons() {
  const b = $('forgetDeviceBtn');
  if (b) b.hidden = !(activeStore && pairingFor(activeStore));
}

/** "Not paired" warning: without pairing, this desktop cannot locate a lost phone. */
function updatePairHint() {
  const h = $('pairHint');
  if (h) h.hidden = !!paired && hasLivePair();
  updateEmptyState();
  updateDeviceButtons();
  renderDeviceList();
  const b = $('pairBtn');
  if (b) b.textContent = t(paired && hasLivePair() ? 'pair_button_another' : 'pair_button');
}

function updateForgetBtn() {
  const b = $('forgetSecretBtn');
  if (b) b.hidden = !(window.electronSecret && (paired || lastDavCreds));
}

async function davDeleteFile(p) {
  const r = await apiFetch('/api/webdav/file?path=' + encodeURIComponent(p), { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw new Error('DELETE ' + p + ' → HTTP ' + r.status);
}

/* ---------- pairing v2 (HopMap docs/PAIRING-V2.md), centered modal ----------
 * 1/ connect to Murena → 2/ connection check → 3/ QR code (viewer key + secret + expiry; the phone
 * reads it with its own scanner, the server never sees it) → poll HopMap/pairing/<id>.resp.json →
 * 4/ both screens show the same 6-digit code; the phone seals keystore.sealed.viewer only after the
 * user taps "Matches" → the viewer finds it, opens it with P, keeps P in the OS keychain. */

const PAIR_TTL_SEC = 540;            // QR lifetime; the phone refuses more than its max (600 s by default)
const PAIR_POLL_MS = 3000;
const SEAL_WAIT_MS = 10 * 60 * 1000; // after the codes are shown, wait this long for the phone

let pairing = null; // { sess, respPath, phase: 'wait-resp'|'wait-seal', timer, busy, sas, passphrase, tried, sealDeadline }

function openPairModal() {
  lastFocus = document.activeElement;
  $('pairModal').hidden = false;
  $('pairModalClose').hidden = true;
  $('pairModalCancel').hidden = false;
  setModalBusy(false);
  if (davConnected) startPairSession();
  else renderConnectStep();
  focusModal();
}

/** Cancel (in progress) or Close (after success / failure). Cancelling a first pairing also
 *  logs out of Murena and forgets the login, so nothing stays connected for an unpaired desktop. */
async function closePairModal(cancelled) {
  stopPairing();
  window.electronSignIn?.cancel();
  $('pairModal').hidden = true;
  if (lastFocus && lastFocus.focus) lastFocus.focus();
  if (cancelled && !paired) {
    // All at once: the window may be opened again before the server answered.
    hideFolders();
    davConnected = false;
    lastDavCreds = null;
    $('davDisconnectBtn').hidden = true;
    $('davStatus').textContent = t('disconnected');
    updateForgetBtn();
    const told = forgetLogin();
    try { await apiFetch('/api/webdav/logout'); } catch (e) { /* ignore */ }
    if (!(await told)) setStatus(t('signin_left'), 'err');
  }
}

function renderConnectStep(prefill = {}) {
  setModalBusy(false);
  // Desktop: the browser first, a typed app password second. Web version: the app password only.
  const inBrowser = !!window.electronSignIn;
  const typed = `
    <p class="hint">${t(window.electronWebdav ? 'pair_step1_hint_keychain' : 'pair_step1_hint_memory')}</p>
    <input type="text" id="davEmail" placeholder="${escHtml(t('ph_email'))}" autocomplete="username" aria-label="${escHtml(t('ph_email'))}">
    <input type="password" id="davPassword" placeholder="${escHtml(t('ph_password'))}" autocomplete="off" aria-label="${escHtml(t('aria_password'))}">
    <p><button id="pairConnectBtn" class="${inBrowser ? '' : 'primary'}">${escHtml(t(inBrowser ? 'signin_typed_button' : 'pair_connect'))}</button></p>`;
  $('pairModalBody').innerHTML = `
    <p class="pair-step-title">${escHtml(t('pair_step1'))}</p>
    ${inBrowser ? `<p class="hint">${escHtml(t('signin_text'))}</p>
    <p class="center"><button id="signInBtn" class="primary">${escHtml(t('signin_button'))}</button></p>` : typed}
    <span id="pairModalStatus" class="status" role="status"></span>
    ${inBrowser ? `<details id="typedSignIn"><summary class="hint">${escHtml(t('signin_typed'))}</summary>${typed}</details>` : ''}
    <details id="otherServer"><summary class="hint">${escHtml(t('pair_other_server'))}</summary>
      <input type="text" id="davServer" placeholder="https://murena.io" autocomplete="off" aria-label="${escHtml(t('aria_server'))}">
    </details>`;
  $('davEmail').value = prefill.login || '';
  $('davServer').value = prefill.server && prefill.server !== 'https://murena.io' ? prefill.server : '';
  $('otherServer').open = !!$('davServer').value;
  if (inBrowser) $('typedSignIn').open = !!prefill.typed;
  if (prefill.error) $('pairModalStatus').textContent = prefill.error;
  const go = async () => {
    // Read the fields BEFORE renderCheckStep() replaces the modal body.
    const creds = {
      login: $('davEmail').value.trim(),
      password: $('davPassword').value,
      server: $('davServer').value.trim(),
    };
    $('pairConnectBtn').disabled = true;
    renderCheckStep();
    const ok = await doDavConnect(creds);
    if ($('pairModal').hidden) return; // cancelled meanwhile
    if (ok) startPairSession();
    else renderConnectStep({ login: creds.login, server: creds.server, typed: true, error: $('davStatus').textContent });
  };
  $('pairConnectBtn').onclick = go;
  $('davPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  if (inBrowser) $('signInBtn').onclick = () => signInWithBrowser($('davServer').value.trim());
  if (inBrowser && !prefill.typed) $('signInBtn').focus();
  else (prefill.login ? $('davPassword') : $('davEmail')).focus();
}

/** The browser shows Murena's own page; here only the wait is shown, until the user agreed, went back or cancelled. */
let signInSeq = 0;
async function signInWithBrowser(server) {
  const seq = ++signInSeq;
  $('pairModalBody').innerHTML =
    `<p class="pair-step-title">${escHtml(t('pair_step1'))}</p>
     <p><span class="spinner"></span><span class="pair-wait-text" role="status">${escHtml(t('signin_wait'))}</span></p>
     <p class="hint">${escHtml(t('signin_wait_hint'))}</p>
     <p class="center"><button id="signInBack" class="mini">${escHtml(t('signin_back'))}</button></p>`;
  $('signInBack').onclick = () => { signInSeq++; window.electronSignIn.cancel(); renderConnectStep({ server }); };
  $('signInBack').focus();
  const r = await window.electronSignIn.start(server).catch(() => ({ error: 'server' }));
  if (seq !== signInSeq || r.cancelled || $('pairModal').hidden) return; // the user went on otherwise: the main process gives the password back
  if (r.error) {
    const why = { offline: 'signin_err_offline', address: 'signin_err_address', noBrowser: 'signin_err_browser', late: 'signin_err_late' }[r.error];
    renderConnectStep({ server, error: r.error === 'account' ? t('connect_failed', { error: friendlyDavError(r.status, r.detail) }) : t(why || 'signin_err_server') });
    return;
  }
  renderCheckStep();
  await signedIn({ server: r.server, login: r.login, browser: true });
  if (!$('pairModal').hidden) startPairSession();
}

/** Disables every modal action button except Cancel while a step is busy. */
function setModalBusy(busy) {
  document.querySelectorAll('#pairModal .modal-actions button').forEach((b) => {
    if (b.id !== 'pairModalCancel') b.disabled = busy;
  });
}

function renderCheckStep() {
  setModalBusy(true);
  $('pairModalBody').innerHTML =
    `<p class="pair-step-title">${escHtml(t('pair_step2'))}</p>
     <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t('pair_step2_wait'))}</span></p>
     <span id="pairModalStatus" class="status" role="status"></span>`;
}

let pairStartSeq = 0;
async function startPairSession() {
  stopPairing(); // never two sessions / pollers
  const seq = ++pairStartSeq;
  const sess = await Pair.newSession({ ttlSec: PAIR_TTL_SEC });
  if (seq !== pairStartSeq) { Pair.wipeSession(sess); return; } // cancelled or restarted while the key was made
  pairing = { sess, respPath: Pair.responsePath(DAV_ROOT, sess), phase: 'wait-resp', timer: null, busy: false, tried: new Map() };
  renderQrStep(pairing);
  pairing.timer = setInterval(pollPairing, PAIR_POLL_MS);
}

/** Ends the session: stops polling, wipes the secrets, removes the response file if any. */
function stopPairing() {
  pairStartSeq++; // CR-B11: a session still being created when Cancel is pressed must not start polling
  const pr = pairing;
  if (!pr) return;
  pairing = null;
  clearInterval(pr.timer);
  Pair.wipeSession(pr.sess);
  pr.passphrase = null;
  if (davConnected) davDeleteFile(pr.respPath).catch(() => { /* best effort: the phone deletes it too */ });
}

function renderQrStep(pr) {
  setModalBusy(false);
  $('pairModalBody').innerHTML = `
    <p class="pair-step-title">${escHtml(t('pair_step3'))}</p>
    <p class="hint">${t('pair_step3_hint')}</p>
    <div id="pairQr" class="pair-qr" role="img" aria-label="${escHtml(t('pair_qr_aria'))}"></div>
    <p class="hint center" id="pairExpiry"></p>
    <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t('pair_waiting'))}</span></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
  const link = pr.sess.qr; // contains a secret: never logged, never sent anywhere
  const border = 2;
  const size = (qrMatrix(link).length + 2 * border) * 4; // 4 pixels per module
  $('pairQr').innerHTML = `<img src="${qrDataUrl(link, { border })}" width="${size}" height="${size}">`;
  updateQrCountdown(pr);
}

function updateQrCountdown(pr) {
  const el = $('pairExpiry');
  if (!el || pr.phase !== 'wait-resp') return;
  const left = Math.max(0, pr.sess.exp - Math.floor(Date.now() / 1000));
  el.textContent = t('pair.countdown', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` });
}

function renderSasStep(pr) {
  $('pairModalBody').innerHTML = `
    <p class="pair-step-title">${escHtml(t('pair_step4'))}</p>
    <p>${escHtml(t('pair_same_code'))}</p>
    <p class="pair-code" id="pairSas">${escHtml(pr.sas)}</p>
    <p class="hint">${t('pair_sas_hint')}</p>
    <p class="center"><button id="pairSasMismatch" class="mini">${escHtml(t('pair_codes_differ_btn'))}</button></p>
    <p><span class="spinner"></span><span class="pair-wait-text">${escHtml(t('pair_wait_publish'))}</span></p>
    <span id="pairModalStatus" class="status" role="status"></span>`;
  $('pairSasMismatch').onclick = () => renderFailedStep(t('pair_codes_differ'));
}

function renderDoneStep() {
  setModalBusy(false);
  $('pairModalCancel').hidden = true;
  $('pairModalClose').hidden = false;
  $('pairModalClose').disabled = false;
  showFolders();
  const keep = t(window.electronSecret ? 'pair_keep_keychain' : 'pair_keep_memory');
  $('pairModalBody').innerHTML =
    `<p class="pair-step-title">${escHtml(t('pair_done_title'))}</p>
     <p class="pair-wait-text">${escHtml(t('pair_done_text', { keep }))}</p>`;
  $('pairModalClose').focus();
}

function renderFailedStep(msg) {
  stopPairing();
  if (!paired) hideFolders();
  setModalBusy(false);
  $('pairModalCancel').hidden = true;
  $('pairModalClose').hidden = false;
  $('pairModalClose').disabled = false;
  $('pairModalBody').innerHTML =
    `<p class="pair-step-title">${escHtml(t('pair_failed_title'))}</p>
     <p class="pair-wait-text">${escHtml(msg)}</p>
     <p><button id="pairRetryBtn">${escHtml(t('pair_retry'))}</button></p>`;
  $('pairRetryBtn').onclick = () => {
    $('pairModalCancel').hidden = false;
    $('pairModalClose').hidden = true;
    if (davConnected) startPairSession(); else renderConnectStep(lastDavCreds || {});
  };
  $('pairRetryBtn').focus();
}

async function pollPairing() {
  const pr = pairing;
  if (!pr || pr.busy) return;
  pr.busy = true;
  try {
    if (pr.phase === 'wait-resp') await pollResponse(pr);
    else await pollSealed(pr);
  } catch (e) {
    if (pairing === pr) renderFailedStep(e.message);
  } finally {
    pr.busy = false;
  }
}

/** Remembers how far this PC's clock is from the WebDAV server's (Date header, seconds resolution). */
function noteServerClock(pr, r) {
  const t = Date.parse(r.headers.get('X-Dav-Date') || '');
  if (!isNaN(t)) pr.skewMs = Date.now() - t;
}

/** Hint text when this PC's clock differs from the server's by more than a minute, else ''. */
function clockSkewHint(skewMs) {
  if (typeof skewMs !== 'number' || Math.abs(skewMs) < 60000) return '';
  const min = Math.round(Math.abs(skewMs) / 60000);
  return t(skewMs > 0 ? 'pair.err.clockAhead' : 'pair.err.clockBehind', { minutes: min });
}

/** Phase 1: wait for HopMap/pairing/<id>.resp.json until the QR expires. */
async function pollResponse(pr) {
  updateQrCountdown(pr);
  if (Date.now() / 1000 > pr.sess.exp) {
    // One last request: the server's Date header tells whether this PC's clock is the reason.
    try { noteServerClock(pr, await apiFetch('/api/webdav/file?path=' + encodeURIComponent(pr.respPath))); } catch (e) { /* offline: no hint */ }
    const skew = clockSkewHint(pr.skewMs);
    throw new Error((skew ? skew + ' ' : '') + t('pair.err.expired'));
  }
  let r;
  try { r = await apiFetch('/api/webdav/file?path=' + encodeURIComponent(pr.respPath)); } catch (e) { return; }
  noteServerClock(pr, r);
  if (pairing !== pr || !r.ok) return; // 404: not answered yet; 423/502: transient
  const text = await r.text();
  let resp;
  try { resp = JSON.parse(text); } catch (e) { throw new Error(t('pair.err.unreadable')); }
  const opened = await Pair.openResponse(pr.sess, resp); // throws on any mismatch: never retried with another file
  if (pairing !== pr) { opened.p.fill(0); return; }
  opened.p.fill(0);
  Pair.wipeSession(pr.sess); // vk private key and s are no longer needed
  pr.passphrase = opened.passphrase;
  pr.sas = opened.sas;
  pr.phase = 'wait-seal';
  pr.sealDeadline = Date.now() + SEAL_WAIT_MS;
  davDeleteFile(pr.respPath).catch(() => {});
  renderSasStep(pr);
}

/** Phase 2: wait for a keystore.sealed.viewer under HopMap/solo/ that opens with P. Each file
 *  version is tried once, so another device's (or an older) copy costs one failed attempt. */
async function pollSealed(pr) {
  if (Date.now() > pr.sealDeadline) {
    throw new Error(t('pair.err.sealTimeout', { minutes: SEAL_WAIT_MS / 60000 }));
  }
  let tree;
  try {
    const r = await apiFetch('/api/webdav/scan?path=' + encodeURIComponent(DAV_ROOT + '/solo'));
    if (!r.ok) return; // 404: no device folder yet
    tree = (await r.json()).tree;
  } catch (e) { return; }
  for (const f of collectSealed(tree)) {
    if (pairing !== pr) return;
    if (pr.tried.get(f.path) === f.mtime) continue;
    pr.tried.set(f.path, f.mtime);
    const found = { passphrase: pr.passphrase, sealedPath: f.path };
    try {
      await busy.run(t('busy_opening'), () => loader.openSealed(f, found));
    } catch (e) {
      if (isNetworkError(e)) pr.tried.delete(f.path); // network: retry next time
      continue;
    }
    if (pairing !== pr) return;
    await busy.run(t('busy_pairing'), () => completePairing(pr, f, found));
    return;
  }
}

async function completePairing(pr, file, found) {
  paired = found;
  const prev = pairings.find((x) => dirOf(x.sealedPath) === dirOf(file.path));
  if (prev) paired.style = prev.style; // re-pairing a phone keeps its animal
  pairings = pairings.filter((x) => dirOf(x.sealedPath) !== dirOf(file.path)).concat(paired); // and replaces its key
  assignStyles(pairings);
  clearInterval(pr.timer);
  pairing = null;
  pr.passphrase = null;
  await savePairings();
  updateForgetBtn();
  sealedSets = null;
  activeStore = dirOf(file.path);
  if (appMode === 'murena') await refreshScan();
  renderDoneStep();
}

/** Saved pairings from the OS keychain: { v: 3, pairings: [{ passphrase, sealedPath }] } (or the older single { v: 2, ... }). Anything else (a v1
 *  FindMe passphrase) cannot open a HopMap trace: the user pairs again. */
function parseSavedPairing(value) {
  const ok = (x) => x && typeof x.passphrase === 'string' && typeof x.sealedPath === 'string';
  try {
    const j = JSON.parse(value);
    if (j && j.v === 3 && Array.isArray(j.pairings)) return j.pairings.filter(ok).map((x) => ({ passphrase: x.passphrase, sealedPath: x.sealedPath, style: Number.isInteger(x.style) ? x.style : undefined, seen: cleanSeen(x.seen) }));
    if (j && j.v === 2 && ok(j)) return [{ passphrase: j.passphrase, sealedPath: j.sealedPath }]; // single-phone format
  } catch (e) { /* not JSON: v1 */ }
  return [];
}

/* ---------- modal keyboard: Esc, focus trap, focus restore ---------- */

let lastFocus = null;

function focusModal() {
  const f = $('pairModal').querySelector('input, button:not([hidden]):not([disabled])');
  if (f) f.focus();
}

function dismissPairModal() {
  if ($('pairModal').hidden) return;
  closePairModal($('pairModalClose').hidden); // Cancel while in progress, Close after
}

document.addEventListener('keydown', (e) => {
  if ($('pairModal').hidden) return;
  if (e.key === 'Escape') { dismissPairModal(); return; }
  if (e.key !== 'Tab') return;
  const items = [...$('pairModal').querySelectorAll('button, input, summary, select')]
    .filter((x) => !x.disabled && x.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
$('pairModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) dismissPairModal(); });
$('pairBtn').onclick = openPairModal;
$('emptyPairBtn').onclick = openPairModal;
$('emptyImportBtn').onclick = () => $('tabImport').click();
$('pairModalCancel').onclick = () => closePairModal(true);
$('pairModalClose').onclick = () => closePairModal(false);

/* Disconnect: log out of Murena and forget the saved login. The pairing (key) is kept: connecting
 * again shows the trace without re-pairing. "Forget saved account" removes both. */
$('davDisconnectBtn').onclick = async () => {
  stopPairing();
  if (watch.lease.active) await watchStopNow('stopped'); // CR-B5: while still logged in, or the phone keeps the lease
  await apiFetch('/api/webdav/logout').catch(() => {});
  davConnected = false;
  lastDavCreds = null;
  const told = forgetLogin();
  $('davDisconnectBtn').hidden = true;
  setDevTitle(t('mode_badge_live'));
  $('davStatus').textContent = t('disconnected');
  updateForgetBtn();
  hideFolders();
  await refreshScan();
  if (!(await told)) setStatus(t('signin_left'), 'err');
};
$('liveBtn').onclick = () => {
  if (!activeStore || appMode !== 'murena') return;
  app.viewPrefs = withMode(app.viewPrefs, activeStore, isLive(activeStore) ? VIEW_TRACE : VIEW_LIVE);
  savePrefs();
  updateLiveBtn();
  syncParking();
  if (isLive(activeStore) && viewMode !== 'filtered') setViewMode('filtered'); // raw points belong to the trace view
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
      if (r && r.available && r.value) { pairings = parseSavedPairing(r.value); assignStyles(pairings); paired = pairings[pairings.length - 1] || null; }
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
  pairings = pairings.filter((x) => dirOf(x.sealedPath) !== dir);
  removeOverlay(dir); hiddenDevices.delete(dir); deviceInfo.delete(dir);
  if (paired && dirOf(paired.sealedPath) === dir) paired = pairings[pairings.length - 1] || null;
  // CR-B4 / UPLOAD-LAYOUT 5.1 rule 1: every decrypted or cached thing of this phone goes (base, every delta of
  // any baseId, days, parking, status, marker verdicts), so nothing is reused after a re-pair.
  forgetFiles(dir);
  await savePairings(); // the generations of its files go with it: they are a part of the pairing
  clearTrace(); sealedSets = null; sealedMeta = null; clearDays();
  activeStore = paired ? dirOf(paired.sealedPath) : null;
  updatePairHint(); updateForgetBtn();
  if (refresh) await refreshScan(); // not from inside a refresh (refreshScanNow re-renders itself)
  setStatus(doneMessage, 'ok');
}

$('forgetDeviceBtn').onclick = () => { if (activeStore) return forgetPhone(activeStore, t('forgot_key')); };

/* Forget saved account: removes the pairing key and the Murena login from the OS keychain, logs
 * out and clears the map. */
$('forgetSecretBtn').onclick = async () => {
  stopPairing();
  if (watch.lease.active) await watchStopNow('stopped'); // CR-B5: while still logged in, or the phone keeps the lease
  paired = null;
  pairings = [];
  await savePairings(); // nothing left to keep: the file goes
  const told = forgetLogin(); // its answer may take a while without a network: everything here goes at once
  await apiFetch('/api/webdav/logout').catch(() => {});
  clearOverlays(); hiddenDevices.clear(); deviceInfo.clear();
  davConnected = false;
  lastDavCreds = null;
  sealedSets = null;
  sealedMeta = null;
  activeStore = null;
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
const watch = { dir: null, lease: newLease(), lastTryAt: 0, notice: '' };
const statusCache = new Map();   // dir -> { etag, status, lastPollAt }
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

async function watchStopNow(reason) {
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
  if (lastPtMemo.sets !== sealedSets) lastPtMemo = { sets: sealedSets, t: sealedSets && sealedSets.filtered.length ? latestFeatureTime(sealedSets.filtered) : 0 };
  return lastPtMemo.t;
}
let centredOn = null; // V-M1: the phone sharing only its last position that the map was centred on (once, U9-5)
/** The fresh position of a watch answer, while it is newer than everything the trace shows. */
function updateWatchMarker(dir, status) {
  const fix = dir === activeStore ? shownFix(status) : null;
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
  const dir = activeStore;
  const show = appMode === 'murena' && davConnected && !!dir && !!pairingFor(dir);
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
    const dir = activeStore;
    const usable = appMode === 'murena' && davConnected && !!dir && !!pairingFor(dir);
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
  const dir = activeStore;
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
  if (activeStore === storePath) { syncParking(); daysView?.render(); statsView?.render(); }
}

async function loadDaysFiles(storePath, storeNode, pr, task) {
  daysState.phonePos = latestPosition(sealedSets && sealedSets.filtered);
  await loader.readDays(daysState, storeNode, pr, (done, total) => task.progress(t('busy_days_n', { done, total })));
}

/** The parking sign on the map: an icon only, popup "Parked at HH:MM - N m from the phone position". Hidden when absent. */
export function syncParking() {
  if (parkingMarker) { map.removeLayer(parkingMarker); parkingMarker = null; }
  const here = appMode === 'murena' && activeStore && daysState.dir === activeStore;
  const rec = here && !isMinimum(statusOf(activeStore)) ? daysState.parking : null; // V-M1: a record from before is not the present parking
  if (!here || mainHidden()) return;
  // V-I3: trace view = every parking of the displayed trace (the record + the day entries placed on the trace), flags closer
  // than the setting grouped into one; live view = only the latest parking (the record).
  const live = isLive(activeStore);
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
  const ok = appMode === 'murena' && activeStore && daysState.dir === activeStore;
  let latest = '', off = 0;
  if (ok) for (const [d, v] of daysState.map) if (d > latest) { latest = d; off = v.tz_offset_min || 0; }
  return { days: ok ? daysState.map : null, noFiles: ok && daysState.noFiles, minimum: ok && isMinimum(statusOf(activeStore)), today: todayIn(Date.now(), off), hasTrace: !!(lastSets || filteredPtsArr.length) };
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
