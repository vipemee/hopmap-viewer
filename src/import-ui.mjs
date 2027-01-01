/** Imports: a GeoJSON trace or a backup of the app, and the recent imports of the desktop app. */
import { escHtml } from './html.mjs';
import { isDrawablePoint } from './trace-merge.mjs';
import { t } from './i18n/index.mjs';
import { setStatus, $, setDevTitle, busy } from './page.mjs';
import { camera } from './map.mjs';
import { drawFeatures, drawTraceSetsBusy } from './trace-view.mjs';
import { backups, backupTitle, refreshBackupSelectors, renderAnalysis, renderCompare } from './backup-report.mjs';
import { appMode } from './views.mjs';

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

export async function renderImportHistory() {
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
export let lastImported = null; // name of the last imported backup
$('backupFile').onchange = (e) => { const f = e.target.files[0]; if (f) importBackup(f); };

async function loadCompareFile(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  await importBackup(f);
  if (Object.keys(backups).length >= 2) { refreshBackupSelectors(); renderCompare(); }
}
$('refFile').onchange = (e) => loadCompareFile(e.target);
$('cmpFile').onchange = (e) => loadCompareFile(e.target);
