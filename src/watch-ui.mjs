/** "Request position now", the status of the phone and its fresh position on the map. */
import {
  newLease, WATCH_FILE, buildRequest, sealWatchFile, KIND_REQUEST, leaseWritten, leaseStop, STATUS_FILE, openWatchFile, KIND_STATUS,
  pickStatus, LEASE_MS, answerFor, leaseView, POLL_WATCHING_MS, POLL_IDLE_MS, leaseTick, MIN_WRITE_GAP_MS, leaseStart,
} from './watch-request.mjs';
import { isMinimum, shownFix, isOldTrace, oldTraceNote } from './data-mode.mjs';
import { fmtClock, fmtSpan } from './clock-text.mjs';
import { evaluateStatus } from './status-report.mjs';
import { escHtml } from './html.mjs';
import { currentPosition } from './trace-display.mjs';
import { latestFeatureTime } from './trace-merge.mjs';
import { t } from './i18n/index.mjs';
import { app } from './state.mjs';
import { apiFetch, $, fmtTs } from './page.mjs';
import { map } from './map.mjs';
import { deviceStyle, frogIcon } from './looks.mjs';
import { filteredPtsArr, showAllPts } from './trace-view.mjs';
import { pairingFor } from './phone-files.mjs';
import { updatePairHint } from './pairing-ui.mjs';
import { rememberName, renderDeviceSelect, mainHidden } from './phones-ui.mjs';
import { refreshScan } from './refresh.mjs';
import { appMode } from './views.mjs';

/* ---------- V-F7: watch request, status.sealed polling, fresh position ----------
 * Contracts: hopmap docs/WATCH-REQUEST.md (the request) and STATUS-REPORT.md (the answer). Solo mode only: the
 * request is a file sealed with the viewer passphrase of the phone; group mode is phone-side. Timing rules
 * live in src/watch-request.mjs (unit-tested). Nothing here logs the passphrase, a file name with its content,
 * or a position. */
const deviceIdOf = (dir) => dir.split('/').pop();
export const watch = { dir: null, lease: newLease(), lastTryAt: 0, notice: '' };
export const statusCache = new Map();   // dir -> { etag, status, lastPollAt }
let statusBusy = false;
let watchMarker = null;          // the fresh position of a watch answer

/** The status sentence of an evaluation, in words (the `laststate` key is resolved here). */
export function statusSentenceOf(ev) {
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
  dimMarker(ev, m);
  const notCurrent = !!(ev && ev.notCurrent);
  const sentence = statusSentenceOf(ev);
  const pop = m.getPopup && m.getPopup();
  if (pop) {
    if (m._origPopup === undefined) m._origPopup = pop.getContent();
    const base = notCurrent && typeof m._origPopup === 'string' ? m._origPopup.replace(escHtml(t('current_position')), escHtml(t('status_not_current'))) : m._origPopup;
    pop.setContent(typeof base === 'string' && sentence ? `${base}<p class="popup-status ${escHtml(ev.tone)}">${escHtml(sentence)}</p>` : base);
  }
}

/** The dimming and the badge of a marker, also of a member of the group. */
export function dimMarker(ev, m) {
  const el = m.getElement && m.getElement();
  if (!el) return;
  el.classList.toggle('not-current', !!(ev && ev.notCurrent));
  let badge = el.querySelector('.frog-badge');
  if (!ev || !ev.badge) { if (badge) badge.remove(); return; }
  const text = t('status_warning', { text: statusSentenceOf(ev) });
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'frog-badge';
    badge.setAttribute('role', 'img');
    badge.textContent = '!';
    el.appendChild(badge);
  }
  badge.setAttribute('aria-label', text);
  badge.title = text;
}

export function newsTimeOf(entry, file) {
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
export async function pollStatus(dir) {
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

export const statusOf = (dir) => (statusCache.get(dir) || {}).status || null;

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

export function renderStatusBox() {
  const box = $('phoneStatus');
  const dir = app.activeStore;
  const show = appMode === 'murena' && app.davConnected && !!dir && !!pairingFor(dir);
  box.hidden = !show;
  if (!show) { removeWatchMarker(); return; }
  const status = statusOf(dir);
  const seenP = filteredPtsArr.length ? currentPosition(filteredPtsArr, showAllPts).point : null;
  const minimum = isMinimum(status), oldTrace = isOldTrace(status, lastPointMs());
  const lastSeenMs = Math.max(seenP ? Date.parse(seenP.dts || seenP.ts) || seenP.t || 0 : 0, (minimum && shownFix(status)?.t) || 0);
  const ev = evaluateStatus(status, { nowMs: Date.now(), lastNewsMs: app.lastNewsMs, lastSeenMs });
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
      if ((app.forcePoll && now - c.lastPollAt >= 4000) || now - c.lastPollAt >= every) { app.forcePoll = false; await pollStatus(dir); }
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
