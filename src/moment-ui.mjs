/** "Find a moment": the control of the right dock. The search itself is in src/moment.mjs. */
import { escHtml } from './html.mjs';
import { drawnPoints } from './trace-display.mjs';
import { t } from './i18n/index.mjs';
import { momentIndex, momentBounds, fromInputValue, outsideText, findInIndex, momentLines } from './moment.mjs';
import { app } from './state.mjs';
import { $, fmtTs } from './page.mjs';
import { map } from './map.mjs';
import { currentStepPts, userStepTo } from './point-ui.mjs';
import { viewMode, filteredPtsArr, showAllPts } from './trace-view.mjs';

/* ---------- V-U3: find a moment ----------
 * A datetime-local control limited to the displayed period; the map goes to the point closest in time (the displayed points:
 * filtered, or raw when the raw view is on). All the rules and the wording (the phone's) live in src/moment.mjs, unit-tested. */

let momentIdx = null;      // momentIndex of the displayed points
let momentPoints = [];     // the points that index was built from
let momentLayer = null;    // the other side of a gap, and the popup

function momentPts() { return viewMode === 'raw' ? app.rawNavPts : drawnPoints(filteredPtsArr, showAllPts); }

function momentClearMarks() {
  if (momentLayer) { map.removeLayer(momentLayer); momentLayer = null; }
}

export function momentReset() {
  momentIdx = null; momentPoints = [];
  momentClearMarks();
  const input = $('momentInput'), btn = $('momentBtn'), info = $('momentInfo');
  if (!input) return;
  input.disabled = true; btn.disabled = true; input.min = ''; input.max = '';
  info.textContent = '';
}

/** The control's min and max follow the displayed period; an empty period disables it and says why. */
export function updateMomentControl() {
  const input = $('momentInput'), btn = $('momentBtn'), info = $('momentInfo');
  if (!input) return;
  momentPoints = momentPts();
  momentIdx = momentIndex(momentPoints);
  momentClearMarks();
  if (!momentIdx.times.length) {
    input.disabled = true; btn.disabled = true; input.min = ''; input.max = '';
    info.textContent = t('find_moment_empty');
    return;
  }
  const b = momentBounds(momentIdx.times[0], momentLastMs());
  input.disabled = false; btn.disabled = false; input.min = b.minValue; input.max = b.maxValue;
  info.textContent = '';
}

/** Last instant of the displayed period: the last point, or the end of a still period if that is later. */
function momentLastMs() {
  let last = momentIdx.times[momentIdx.times.length - 1];
  for (const u of momentIdx.until) if (u > last) last = u;
  return last;
}

function findMomentNow() {
  if (!momentIdx || !momentIdx.times.length) return;
  const info = $('momentInfo');
  const ms = fromInputValue($('momentInput').value);
  if (ms == null) { info.textContent = t('find_moment_bad_input'); return; }
  const b = momentBounds(momentIdx.times[0], momentLastMs());
  const refused = outsideText(ms, b);
  if (refused) { momentClearMarks(); info.textContent = refused; return; }
  const r = findInIndex(momentIdx, ms);
  const p = momentPoints[momentIdx.src[r.index]];
  const si = currentStepPts().indexOf(p);
  momentClearMarks();
  if (si >= 0) userStepTo(si); // centres the map, selects the point (status line and point panel)
  const out = momentLines(r, momentIdx, ms);
  momentLayer = L.layerGroup().addTo(map);
  if (out.other !== null) {
    const o = momentPoints[momentIdx.src[out.other]];
    L.circleMarker([o.lat, o.lon], { radius: 7, color: '#51685a', weight: 3, fillColor: '#ffffff', fillOpacity: 0.9 })
      .bindTooltip(escHtml(out.otherText), { permanent: true, direction: 'top', offset: [0, -8] }).addTo(momentLayer);
  }
  const acc = p.f.properties?.accuracy_m;
  const head = t('find_moment_popup', { n: '#' + p.num, at: fmtTs(p.dts || p.ts) }) + (acc ? ', ' + t('find_moment_accuracy', { m: Math.round(acc) }) : '');
  L.popup({ autoPan: false, closeOnClick: false })
    .setLatLng([p.lat, p.lon])
    .setContent('<b>' + escHtml(head) + '</b><br>' + out.lines.map(escHtml).join('<br>'))
    .addTo(momentLayer);
  info.textContent = out.lines.join('\n');
}
$('momentBtn').onclick = findMomentNow;
$('momentInput').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); findMomentNow(); } };
