/** The phones of the account: folders, names, the list, the traces of the phones that are not selected, live or trace view. */
import { dirOf, findNode, findFile } from './store-loader.mjs';
import { isOlderCopy } from './seal-memory.mjs';
import { POLL_IDLE_MS } from './watch-request.mjs';
import { isMinimum, NO_BASE, overlaySets } from './data-mode.mjs';
import { escHtml } from './html.mjs';
import { currentPosition } from './trace-display.mjs';
import { t, num, dateLocale } from './i18n/index.mjs';
import { isNetworkError } from './api-fetch.mjs';
import { remember, setCustomName, displayName, nameSource, isUnnamed } from './device-name.mjs';
import { STATE, classifyPhones, diagnosticLine } from './phones.mjs';
import { parsePrefs, modeOf, VIEW_LIVE, withMode, VIEW_TRACE } from './view-prefs.mjs';
import { app } from './state.mjs';
import { $, makeActionable, fmtTs, setDevTitle } from './page.mjs';
import { map, camera } from './map.mjs';
import { notePayloadLook, redrawLooks, deviceStyle, frogIcon, frogSvg } from './looks.mjs';
import { replay } from './replay.mjs';
import {
  clearTrace, toPtsLocal, applyRange, rangeNumbers, addHopTrace, showAllPts, currentMarkerHtml, syncModeLayers, viewMode, setViewMode,
  lastSets, drawTraceSets,
} from './trace-view.mjs';
import { SEALED_NAME, loader, copyState, pairingFor } from './phone-files.mjs';
import { openPairModal } from './pairing-ui.mjs';
import { statusCache, pollStatus, statusOf, renderStatusBox } from './watch-ui.mjs';
import { clearDays, syncParking } from './days-ui.mjs';
import { showStore, forgetPhone } from './refresh.mjs';
import { appMode } from './views.mjs';

export function renderTree(node) {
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
export function deviceTitle(storePath) {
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
export function rememberName(dir, sources) {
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
export function phoneName(dir) {
  return displayName(dir, nameSources(dir), deviceNames, customNames);
}
function nameSources(dir) {
  const env = dir === app.activeStore && app.sealedMeta ? app.sealedMeta : deviceInfo.get(dir)?.env;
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

export function renderDeviceSelect() {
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
    clearTrace(); app.sealedSets = null; app.sealedMeta = null; app.lastNewsMs = 0; clearDays();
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

/* ---------- several phones at once ----------
 * The selected phone (activeStore) has the full detail: ← → stepping, raw/filtered, phases. Every other
 * paired phone is drawn as an extra layer (its filtered trace, in its own animal and colour). A phone
 * can be hidden from the Phones list; hiding is a view setting, nothing is forgotten. */

export const hiddenDevices = new Set();   // device folders hidden on the map
export const deviceInfo = new Map();      // folder -> { env } of every phone whose trace was opened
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

export function removeOverlay(dir) {
  const o = overlays.get(dir);
  if (o && map.hasLayer(o.layer)) map.removeLayer(o.layer);
  overlays.delete(dir);
}
export function clearOverlays() { for (const d of [...overlays.keys()]) removeOverlay(d); }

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
export async function refreshOverlays() {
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
export function phoneEntries() {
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
