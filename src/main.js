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
import { isMinimum, NO_BASE, minimumLine } from './data-mode.mjs';
import { deltasIgnoredNote, freshnessWarning } from './trace-merge.mjs';
import { t } from './i18n/index.mjs';
import { UNPAIR_MARKER } from './unpair.mjs';
import { isNetworkError } from './api-fetch.mjs';
import { makeSerialRunner } from 'pond-desktop/once';
import { STATE } from './phones.mjs';
import { app } from './state.mjs';
import { $, setStatus, busy, apiFetch, fmtTs, setDevTitle } from './page.mjs';
import { map, camera } from './map.mjs';
import { assignStyles } from './looks.mjs';
import { clearTrace, traceLayer, drawTraceSetsBusy } from './trace-view.mjs';
import { renderPhases, renderPhasesView } from './phases-ui.mjs';
import { backups, displayBackup, roleOf } from './backup-report.mjs';
import { lastImported, renderImportHistory } from './import-ui.mjs';
import { DAV_ROOT, loader, SEALED_NAME, pairingFor, forgetFiles, copyState, sealReader, parseSavedPairing, savePairings } from './phone-files.mjs';
import { hideFolders, reconnectBrowserAccount, doDavConnect, updateForgetBtn, forgetLogin } from './account-ui.mjs';
import { updatePairHint, stopPairing } from './pairing-ui.mjs';
import {
  renderTree, renderDeviceSelect, phoneEntries, refreshOverlays, updateLiveBtn, updateDeviceButtons, deviceTitle, phoneName, removeOverlay,
  renderDeviceList, deviceInfo, rememberName, clearOverlays, hiddenDevices,
} from './phones-ui.mjs';
import { pollStatus, statusOf, renderStatusBox, statusCache, newsTimeOf, watch, watchStopNow, removeWatchMarker } from './watch-ui.mjs';
import { clearDays, loadDays, syncParking, daysView, statsView } from './days-ui.mjs';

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

export async function showStore(storePath) {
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
    if (app.activeStore === storePath) { clearTrace(); app.sealedSets = null; app.sealedMeta = null; clearDays(); setDevTitle('🐸 ' + deviceTitle(storePath)); }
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
      if (app.activeStore === storePath) { clearTrace(); app.sealedSets = null; app.sealedMeta = null; app.lastNewsMs = 0; clearDays(); removeOverlay(storePath); renderStatusBox(); }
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
  app.sealedMeta = entry.env;
  app.sealedSets = entry.sets;
  app.lastNewsMs = newsTimeOf(entry, file || {});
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

$('refreshBtn').onclick = () => { app.forcePoll = true; refreshScan(); };
setupTabs();
setupViewTabs();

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
export async function forgetPhone(dir, doneMessage, opts) {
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
  clearTrace(); app.sealedSets = null; app.sealedMeta = null; clearDays();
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
  app.sealedMeta = null;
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

boot();
