/** The phases of the phone (src/phases.mjs): the list of the right dock, the Phases page, one phase alone on the map. */
import { escHtml } from './html.mjs';
import { hasLabels, phaseCards, phaseRecords, noPhasesNote } from './phases.mjs';
import { t, dateLocale, num } from './i18n/index.mjs';
import { app } from './state.mjs';
import { fmtMeters, fmtSec, $, makeActionable, fmtTs, setStatus, kv } from './page.mjs';
import { map } from './map.mjs';
import { viewMode, rawPtsArr, filteredPtsArr, syncActivityToggle, traceLayer, rawLayerRef, rejectedLayerRef, syncModeLayers } from './trace-view.mjs';
import { daysState } from './days-ui.mjs';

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
export function renderPhasesView() {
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
