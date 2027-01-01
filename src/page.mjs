/** What every part of the page uses: the language, elements by id, the status line, the busy line, calls to the local server, times. */
import { escHtml } from './html.mjs';
import { useLanguages, applyStatic, t, dateLocale, num } from './i18n/index.mjs';
import { makeApiFetch } from './api-fetch.mjs';
import { createBusy } from './busy.mjs';
import { applyPalette } from './activity-style.mjs';
import { parsePrefs } from './view-prefs.mjs';
import { app } from './state.mjs';

document.documentElement.lang = useLanguages(typeof navigator !== 'undefined' ? navigator.languages : []);
applyStatic(); // the static HTML, before anything below rewrites a part of it

export const $ = (id) => document.getElementById(id);
applyPalette(document.documentElement, 'light'); // V-U0: the activity colours of the light pages (Days, Stats, calendar)

// The view of each phone and the parking distance, kept on this computer. Read here: other modules use them while they load.
try { app.viewPrefs = parsePrefs(localStorage.getItem('hopmap.viewPrefs')); } catch (e) { /* no storage: defaults */ }
export function savePrefs() { try { localStorage.setItem('hopmap.viewPrefs', JSON.stringify(app.viewPrefs)); } catch (e) { /* kept in memory */ } }

/** Makes a clickable non-button element reachable by keyboard (Tab, Enter / Space) and announced as a button. */
export function makeActionable(el) {
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
  });
}

/** Centered title on top of the main window: current device / imported backup. */
export function setDevTitle(t) {
  const el = $('devTitle');
  if (!el) return;
  el.textContent = t || '';
  el.hidden = !t;
}

/* V-D7: one plain text line (no animation) for any task longer than 0.4 s; an error line (the status box) on failure.
 * The helper and its rules are in src/busy.mjs (unit-tested). */
export const busy = createBusy({
  render: (lines) => { const el = $('busyLine'); if (!el) return; el.hidden = !lines.length; el.textContent = lines.length ? lines[lines.length - 1] : ''; },
  onError: (text) => setStatus(text, 'err'),
});

/* CR-S1: never in the HTML. Desktop: the preload (IPC). Web version: the fragment of the link printed by npm start
 * (#k=...): a fragment is never sent to the server, so another OS user who reaches the port cannot learn it. */
const API_TOKEN = window.hopmapApiToken || ((/(?:^#|&)k=([0-9a-f]{16,})/.exec(location.hash || '') || [])[1]) || '';

/** fetch() for the local /api/* proxy: the required headers and a 60 s limit (CR-B2, src/api-fetch.mjs). */
export const apiFetch = makeApiFetch({ fetchImpl: (u, o) => fetch(u, o), token: API_TOKEN });

/** Formats an ISO-8601 UTC timestamp in the browser's local time (handles UTC+1/+2). */
export function fmtTs(ts) {
  const d = new Date(ts);
  if (isNaN(d)) return t('invalid_time'); // never echo raw input: it can end up in innerHTML / tooltips
  const utc = d.toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
  return d.toLocaleString(dateLocale(), { hour12: false }) + '  (' + utc + ')';
}

export const fmtSec = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);
export const fmtMeters = (m) => (m >= 1000 ? num(m / 1000, 2) + ' km' : Math.round(m) + ' m');

export const kv = (k, v) => `<div><b>${escHtml(k)}</b></div><div>${escHtml(String(v))}</div>`;

export function setStatus(msg, cls) {
  const s = $('davStatus');
  if (!s) return;
  s.textContent = msg;
  s.className = 'status ' + (cls || '');
}
