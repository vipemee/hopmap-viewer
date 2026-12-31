/** The selected point: ← → steps, its marker and accuracy circle, the point panel, the GeoJSON text, why a raw point was rejected. */
import { escHtml } from './html.mjs';
import { pointSourceText } from './trace-display.mjs';
import { activityOf } from './phases.mjs';
import { t } from './i18n/index.mjs';
import { app } from './state.mjs';
import { fmtTs, $, setStatus, fmtSec, fmtMeters } from './page.mjs';
import { map, updateFollowBtn } from './map.mjs';
import { viewMode, filteredPtsArr, rawPtsArr, filteredTsSet, setViewMode, setRejectedVisible, rejectedOn } from './trace-view.mjs';
import { actMeta } from './phases-ui.mjs';

let stepIdx = -1;
export let rejectedCauseMap = new Map(); // raw ts -> { ref: kept point it was compared against, distM }

/* ---------- keyboard step-through (← →) over the filtered trace ---------- */

/** Popup lines: last seen + (when the phone sent last_fix_ts) position measured. */
export function seenHtml(p) {
  return t('seen_last', { at: fmtTs(p.dts || p.ts) }) + (p.fix ? '<br>' + t('seen_measured', { at: fmtTs(p.fix) }) : '');
}

function setSelCircle(p) {
  if (app.selCircle) { map.removeLayer(app.selCircle); app.selCircle = null; }
  const acc = p.f.properties?.accuracy_m;
  if (acc && acc > 0) {
    app.selCircle = L.circle([p.lat, p.lon], { radius: acc, color: '#f59e0b', opacity: 0.6, fillOpacity: 0.08 }).addTo(map);
  }
}

/** The GeoJSON text view: filtered + raw traces as per-point blocks (highlightable), in navigation order (sorted by ts) so
 * that data-idx/data-ridx match the ← → steps. It is written when the section is opened: for a big trace it is by far the
 * longest work of an opening (CR-I2). */
let gjShown = null; // the points the text must show: { fPts, rPts, written }
export function renderGeojsonBrowsable(fPts, rPts) {
  if (!$('geojsonRaw') || !$('geojsonSection')) return;
  $('geojsonSection').hidden = false;
  $('geojsonRaw').textContent = '';
  gjShown = { fPts: fPts || [], rPts: rPts || [], written: false };
  writeGeojson();
}

function writeGeojson() {
  if (!gjShown || gjShown.written || !$('geojsonSection').open) return;
  gjShown.written = true;
  const blocks = (pts, cls, attr) => pts.map((p, i) =>
    `<span class="${cls}" ${attr}="${i}">${escHtml(JSON.stringify(p.f, null, 2))}${i < pts.length - 1 ? ',' : ''}</span>`).join('');
  $('geojsonRaw').innerHTML =
    `<span class="gj-label f-label"></span>\n` +
    `{\n  "type": "FeatureCollection",\n  "features": [\n${blocks(gjShown.fPts, 'gj-point', 'data-idx')}  ]\n}\n\n` +
    `<span class="gj-label r-label"></span>\n` +
    `[\n${blocks(gjShown.rPts, 'gj-point raw-pt', 'data-ridx')}]`;
  updateGjLabels();
}
$('geojsonSection')?.addEventListener('toggle', () => { writeGeojson(); markGeojsonPoint(); });

/** Highlights the selected point in the GeoJSON text, when that is open. */
function markGeojsonPoint() {
  if (!gjShown?.written || !$('geojsonSection').open) return;
  $('geojsonRaw').querySelector('.gj-point.active')?.classList.remove('active');
  const raw = viewMode === 'raw';
  const p = currentStepPts()[stepIdx];
  if (!p) return;
  const el = $('geojsonRaw').querySelector(`.gj-point[${raw ? 'data-ridx' : 'data-idx'}="${raw ? (app.rawIdxOf.get(p) ?? stepIdx) : stepIdx}"]`);
  if (!el) return;
  el.classList.add('active');
  el.scrollIntoView({ block: 'center' });
}

/** Updates the GeoJSON section labels to show which section ← → currently steps through. */
export function updateGjLabels() {
  const fl = document.querySelector('.gj-label.f-label');
  const rl = document.querySelector('.gj-label.r-label');
  if (fl) fl.textContent = t('gj_filtered', { n: filteredPtsArr.length }) + (viewMode === 'filtered' ? t('gj_steps_click') : '');
  if (rl) rl.textContent = t('gj_raw', { n: rawPtsArr.length }) + (viewMode === 'raw' ? t('gj_steps') : '');
}

/** Points navigable with ← → in the current mode (raw mode steps through final points only). */
export function currentStepPts() { return viewMode === 'raw' ? app.rawNavPts : filteredPtsArr; }

/** Coarse fix received while waiting for the refined one (same acquisition cycle). */
function isProvisional(p) { return !!p.f.properties?.provisional; }

/**
 * Groups provisional raw fixes under the final (non-provisional) point that ends their
 * acquisition cycle: each provisional belongs to the NEXT final point in ts order.
 * Trailing provisionals with no final point attach to the last final one.
 */
export function buildRawNav() {
  app.rawNavPts = [];
  app.provGroups = new Map();
  app.rawIdxOf = new Map(rawPtsArr.map((p, i) => [p, i]));
  let pending = [];
  for (const p of rawPtsArr) {
    if (isProvisional(p)) { pending.push(p); continue; }
    app.rawNavPts.push(p);
    if (pending.length) { app.provGroups.set(p.ts, pending); pending = []; }
  }
  if (pending.length && app.rawNavPts.length) {
    const last = app.rawNavPts[app.rawNavPts.length - 1].ts;
    app.provGroups.set(last, (app.provGroups.get(last) || []).concat(pending));
  }
}

/** Is this raw point absent from the filtered trace (discarded by the filter)? */
function isRejected(p) { return viewMode === 'raw' && !filteredTsSet.has(p.ts); }

/**
 * For each rejected raw point, finds the kept (filtered) point the app compared it against
 * when rejecting it — PositionFilter.accept() compares each fix against the last ACCEPTED
 * point — plus the distance between the two. Both arrays are ts-sorted, so one merge walk.
 */
export function computeRejectedCauses() {
  rejectedCauseMap.clear();
  if (!rawPtsArr.length || !filteredPtsArr.length) return;
  let j = -1; // last filtered index with ts <= current raw point's ts
  for (const rp of rawPtsArr) {
    if (filteredTsSet.has(rp.ts)) continue;
    while (j + 1 < filteredPtsArr.length && filteredPtsArr[j + 1].ts <= rp.ts) j++;
    const ref = j >= 0 ? filteredPtsArr[j] : null;
    rejectedCauseMap.set(rp.ts, { ref, distM: ref ? haversineM(ref.lat, ref.lon, rp.lat, rp.lon) : null });
  }
}

/**
 * Rejection cause of a raw point, computed on demand if the precomputed map has no
 * entry (the map is cleared on every clearTrace, e.g. on tab switches). Both arrays
 * are ts-sorted, so scan backwards for the last kept point not after this one.
 * ISO-8601 UTC timestamps compare correctly as plain strings.
 */
function rejectionCause(p) {
  const hit = rejectedCauseMap.get(p.ts);
  if (hit) return hit;
  let ref = null;
  for (let k = filteredPtsArr.length - 1; k >= 0; k--) {
    if (filteredPtsArr[k].ts <= p.ts) { ref = filteredPtsArr[k]; break; }
  }
  const cause = { ref, distM: ref ? haversineM(ref.lat, ref.lon, p.lat, p.lon) : null };
  rejectedCauseMap.set(p.ts, cause);
  return cause;
}

/** Highlights a raw point (map click): switches to raw mode, then steps to it.
 *  Clicking a provisional fix steps to the final point of its acquisition cycle. */
export function selectRaw(i) {
  if (!rawPtsArr.length) return;
  if (viewMode !== 'raw') setViewMode('raw');
  const p = rawPtsArr[i];
  let target = p;
  if (isProvisional(p)) {
    for (let k = i + 1; k < rawPtsArr.length; k++) {
      if (!isProvisional(rawPtsArr[k])) { target = rawPtsArr[k]; break; }
    }
    if (target === p && app.rawNavPts.length) target = app.rawNavPts[app.rawNavPts.length - 1];
  }
  const ni = app.rawNavPts.indexOf(target);
  if (ni >= 0) stepTo(ni);
}

/** Map-click navigation: zoom on the clicked point and stop following the latest position. */
export function userStepTo(i) { app.followPosition = false; updateFollowBtn(); stepTo(i); }

/** Moves the ← → cursor to point i of the CURRENT mode: map marker + GeoJSON highlight + right dock. */
export function stepTo(i) {
  const pts = currentStepPts();
  if (!pts.length || !map) return;
  stepIdx = Math.max(0, Math.min(pts.length - 1, i));
  const p = pts[stepIdx];
  const rejected = isRejected(p);
  if (app.stepMarker) { map.removeLayer(app.stepMarker); app.stepMarker = null; }
  app.stepMarker = L.circleMarker([p.lat, p.lon], { radius: 9, color: rejected ? '#dc2626' : '#f59e0b', weight: 3, fillColor: rejected ? '#dc2626' : '#f59e0b', fillOpacity: 0.9 })
    .addTo(map)
    .bindTooltip(escHtml(`#${p.num} —${fmtTs(p.dts || p.ts)}` + (p.f.properties?.accuracy_m ? ` ±${Math.round(p.f.properties.accuracy_m)} m` : '') + (rejected ? t('tip_rejected') : '') + (viewMode === 'raw' && app.provGroups.get(p.ts)?.length ? t('tip_provisional', { n: app.provGroups.get(p.ts).length }) : '')), { direction: 'top' });
  setSelCircle(p); // accuracy circle of the selected point
  markGeojsonPoint();
  renderPointInfo(p, rejected);
  setStatus(t('point_status', { n: p.num, i: stepIdx + 1, total: pts.length, kind: t('kind_' + viewMode), at: fmtTs(p.dts || p.ts) }) + (p.f.properties?.accuracy_m ? t('point_status_acc', { m: Math.round(p.f.properties.accuracy_m) }) : '') + (rejected ? t('point_status_rejected') : ''), rejected ? 'err' : 'ok');
  // Focus the point so the accuracy circle is fully visible: fit the circle's bounds
  // when there is one, otherwise center on the point at a street-level zoom.
  if (app.selCircle) map.flyToBounds(app.selCircle.getBounds().pad(0.2), { maxZoom: 18 });
  else map.setView([p.lat, p.lon], Math.max(map.getZoom(), 15));
}

/** Fills the right dock with every field of the highlighted GeoJSON feature. */
function renderPointInfo(p, rejected) {
  const host = $('pointInfo');
  if (!host) return;
  if (!p) { host.innerHTML = `<p class="hint">${escHtml(t('point_none'))}</p>`; return; }
  const f = p.f || {};
  const props = f.properties || {};
  const coords = Array.isArray(f.geometry?.coordinates) ? f.geometry.coordinates : [];
  const isTs = (k, v) => /timestamp|time|date/i.test(k) && typeof v === 'string' && !isNaN(Date.parse(v));
  const rows = Object.entries(props).map(([k, v]) =>
    `<tr><td>${escHtml(k)}</td><td>${isTs(k, v) ? escHtml(fmtTs(v)) : escHtml(typeof v === 'object' ? JSON.stringify(v) : String(v))}</td></tr>`);
  if (!rows.length) rows.push(`<tr><td colspan="2" class="hint">${escHtml(t('pi_no_props'))}</td></tr>`);
  if (pointSourceText(p)) rows.unshift(`<tr><td>${escHtml(t('pi_source'))}</td><td>${escHtml(pointSourceText(p))}</td></tr>`);
  if (p.num) rows.unshift(`<tr><td>${escHtml(t('pi_number'))}</td><td>#${p.num} (${escHtml(t(props.row === p.num ? 'pi_row_phone' : 'pi_row_time'))})</td></tr>`);
  const pts = currentStepPts();
  // The activity the phone put on this very point (PHASES v1): read, never derived; nothing at all on an old trace
  let phaseLine = '';
  const act = activityOf(p);
  if (act) {
    const meta = actMeta(act);
    const extra = [Number.isInteger(props.activity_conf) ? props.activity_conf + ' %' : '', props.refined === true ? t('phase_refined') : ''].filter(Boolean).join(', ');
    phaseLine = `<div class="pt-phase cat-${act}">${meta.icon} ${escHtml(t('pi_activity', { label: meta.label }))}${extra ? ' (' + escHtml(extra) + ')' : ''}</div>`;
  }
  // Delta time to previous / next point (handles first, last, and single point)
  let deltaLine = '';
  if (pts.length > 1 && p.t) {
    const parts = [];
    if (stepIdx > 0) {
      const prev = pts[stepIdx - 1];
      if (prev.t) parts.push(`${escHtml(t('pi_prev'))} <b>${fmtSec((p.t - prev.t) / 1000)}</b>`);
    } else {
      parts.push(`${escHtml(t('pi_prev'))} <b>—</b> ${escHtml(t('pi_first'))}`);
    }
    if (stepIdx < pts.length - 1) {
      const next = pts[stepIdx + 1];
      if (next.t) parts.push(`${escHtml(t('pi_next'))} <b>${fmtSec((next.t - p.t) / 1000)}</b>`);
    } else {
      parts.push(`${escHtml(t('pi_next'))} <b>—</b> ${escHtml(t('pi_last'))}`);
    }
    deltaLine = `<div class="pt-delta">${parts.join(' &nbsp;·&nbsp; ')}</div>`;
  } else if (pts.length === 1) {
    deltaLine = `<div class="pt-delta">${escHtml(t('pi_single'))}</div>`;
  }
  // Why a rejected raw point was rejected: the kept point it was compared against + distance
  let rejectLine = '';
  if (rejected) {
    const cause = rejectionCause(p);
    if (cause && cause.ref) {
      const r = cause.ref;
      rejectLine = `<div class="pt-reject">${escHtml(t('pi_rejected_vs'))} <b>${escHtml(fmtTs(r.dts || r.ts))}</b>` +
        (r.f.properties?.accuracy_m ? ` (±${Math.round(r.f.properties.accuracy_m)} m)` : '') +
        `${escHtml(t('pi_distance'))} <b>${fmtMeters(cause.distM)}</b></div>`;
    } else {
      rejectLine = `<div class="pt-reject">${escHtml(t('pi_rejected_noref'))}</div>`;
    }
  }
  // Provisional fixes of the same acquisition cycle, shown under their final point
  let provLine = '';
  if (viewMode === 'raw' && !isProvisional(p)) {
    const provs = app.provGroups.get(p.ts) || [];
    if (provs.length) {
      provLine = `<div class="pt-prov"><b>${escHtml(t(provs.length > 1 ? 'pi_prov_many' : 'pi_prov_one', { n: provs.length }))}</b>` +
        provs.map((q) =>
          `<div class="pt-prov-item">· ${escHtml(fmtTs(q.dts || q.ts))}` +
          (q.f.properties?.accuracy_m ? ` ±${Math.round(q.f.properties.accuracy_m)} m` : '') +
          ` — ${fmtMeters(haversineM(q.lat, q.lon, p.lat, p.lon))}${escHtml(t('pi_from_final'))}` +
          (isRejected(q) ? escHtml(t('pi_prov_rejected')) : '') + `</div>`).join('') +
        `</div>`;
    }
  }
  host.innerHTML =
    `<div class="pt-head"><b>${escHtml(t(viewMode === 'raw' ? 'pi_head_raw' : 'pi_head_filtered', { i: stepIdx + 1, n: pts.length }))}</b>` +
    `<button id="ptRejectedBtn" class="mini ${rejected ? 'rej' : 'ok'}">${escHtml(t(rejected ? 'pi_btn_rejected' : 'pi_btn_kept'))}</button></div>` +
    phaseLine + deltaLine + rejectLine + provLine +
    `<table class="pt"><tr><td>${escHtml(t('pi_lat'))}</td><td>${escHtml(coords[1])}</td></tr><tr><td>${escHtml(t('pi_lon'))}</td><td>${escHtml(coords[0])}</td></tr>${rows.join('')}</table>`;
  const b = $('ptRejectedBtn');
  if (b) b.onclick = () => { if (viewMode === 'raw') setRejectedVisible(!rejectedOn); };
}

document.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT' || e.target.isContentEditable)) return;
  if (e.key === 'ArrowRight') { stepTo(stepIdx + 1); e.preventDefault(); }
  else if (e.key === 'ArrowLeft') { stepTo(stepIdx - 1); e.preventDefault(); }
});

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
