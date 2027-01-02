/** What the window shows: Murena live or an import, the pages, the side panels. */
import { t } from './i18n/index.mjs';
import { app } from './state.mjs';
import { $, setDevTitle, setStatus } from './page.mjs';
import { map } from './map.mjs';
import { clearTrace } from './trace-view.mjs';
import { renderPhases, renderPhasesView } from './phases-ui.mjs';
import { backups, displayBackup, roleOf } from './backup-report.mjs';
import { lastImported } from './import-ui.mjs';
import { clearOverlays, updateLiveBtn, deviceTitle } from './phones-ui.mjs';
import { syncParking, daysView, statsView } from './days-ui.mjs';
import { refreshScan } from './refresh.mjs';
import { renderGroups } from './group-ui.mjs';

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

export function setupTabs() {
  const ti = $('tabImport'); const tm = $('tabMurena');
  const vi = $('viewImport'); const vm = $('viewMurena');
  if (!ti || !tm || !vi || !vm) return;
  const show = (mode) => {
    // Immediately clear the existing trace so the map feels responsive
    // while the new mode's data is being prepared.
    clearTrace();
    clearOverlays();
    appMode = mode;
    renderGroups(); // an import shows nobody else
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

export function setupViewTabs() {
  $('viewMap') && ($('viewMap').onclick = () => showView('map'));
  $('viewAnalysis') && ($('viewAnalysis').onclick = () => showView('analysis'));
  $('viewPhases') && ($('viewPhases').onclick = () => showView('phases'));
  $('viewDays') && ($('viewDays').onclick = () => showView('days'));
  $('viewStats') && ($('viewStats').onclick = () => showView('stats'));
}

/* ---------- collapsible left/right docks ---------- */

function toggleDock(cls) {
  document.body.classList.toggle(cls);
  setTimeout(() => map.invalidateSize(), 60); // let the map use the freed space
}
$('leftCollapse').onclick = () => toggleDock('left-collapsed');
$('leftTab').onclick = () => toggleDock('left-collapsed');
$('rightCollapse').onclick = () => toggleDock('right-collapsed');
$('rightTab').onclick = () => toggleDock('right-collapsed');
