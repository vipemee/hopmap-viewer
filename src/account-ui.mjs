/** The Murena account: signing in with an app password or through the browser (electron/sign-in.cjs), out, and the saved login. */
import { t } from './i18n/index.mjs';
import { app } from './state.mjs';
import { $, apiFetch, setDevTitle, setStatus } from './page.mjs';
import { stopPairing } from './pairing-ui.mjs';
import { watch, watchStopNow } from './watch-ui.mjs';
import { refreshScan } from './refresh.mjs';
import { forgetGroups } from './group-ui.mjs';

/* ---------- WebDAV connection (step 1 of the pairing modal) ---------- */

/** Says how the connection goes, in the panel and in the pairing window. */
function sayConnection(msg) {
  for (const id of ['davStatus', 'pairModalStatus']) if ($(id)) $(id).textContent = msg;
}

/** Signed in: creds = { server, login, password }, or { server, login, browser: true } (the page has no password then). */
export async function signedIn(creds) {
  app.davConnected = true;
  app.lastDavCreds = creds;
  $('davDisconnectBtn').hidden = false;
  sayConnection(t('connected', { login: creds.login }));
  updateForgetBtn();
  await refreshScan();
  if (app.paired) showFolders(); // before pairing completes, folders stay hidden
}

/** Logs in to the Murena WebDAV account with a typed app password. Desktop: the login is kept in the OS keychain
 *  (safeStorage) so a relaunch reconnects; web version: memory only (never sessionStorage). */
export async function doDavConnect(creds, { persist = true } = {}) {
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
export async function reconnectBrowserAccount(kept) {
  sayConnection(t('connecting'));
  const { status, error } = await window.electronSignIn.reconnect();
  if (status === 200) { await signedIn(kept); return true; }
  sayConnection(t('connect_failed', { error: status === 401 ? t('signin_refused') : friendlyDavError(status, error) }));
  return false;
}

/** Forgets the Murena login kept by the desktop app: false when the app password of a browser sign-in could not be
 *  taken back on the server (it is forgotten here all the same). */
export async function forgetLogin() {
  return !window.electronWebdav || (await window.electronWebdav.clear().catch(() => true)) !== false;
}

export function friendlyDavError(status, err) {
  if (status === 403) return t('dav_403');
  if (status === 401) return t('dav_401');
  if (status === 502) return t('dav_502', { error: err || t('network_error_word') });
  return err || 'HTTP ' + status;
}

export function showFolders() { const f = $('foldersSection'); if (f) f.hidden = false; }
export function hideFolders() { const f = $('foldersSection'); if (f) f.hidden = true; }

export function updateForgetBtn() {
  const b = $('forgetSecretBtn');
  if (b) b.hidden = !(window.electronSecret && (app.paired || app.lastDavCreds));
}

/* Disconnect: log out of Murena and forget the saved login. The pairing (key) is kept: connecting
 * again shows the trace without re-pairing. "Forget saved account" removes both. */
$('davDisconnectBtn').onclick = async () => {
  stopPairing();
  app.davConnected = false; // a refresh that runs now brings nothing back
  forgetGroups();
  if (watch.lease.active) await watchStopNow('stopped'); // CR-B5: while still logged in, or the phone keeps the lease
  await apiFetch('/api/webdav/logout').catch(() => {});
  app.lastDavCreds = null;
  const told = forgetLogin();
  $('davDisconnectBtn').hidden = true;
  setDevTitle(t('mode_badge_live'));
  $('davStatus').textContent = t('disconnected');
  updateForgetBtn();
  hideFolders();
  await refreshScan();
  if (!(await told)) setStatus(t('signin_left'), 'err');
};
