/**
 * HopMap Viewer — Electron main process.
 *
 * Starts the local server in-process (127.0.0.1 only, random free port)
 * and opens it in a desktop window. The server still decrypts nothing:
 * all decryption happens in the renderer (WebCrypto). Network traffic: OSM
 * tiles and the WebDAV calls to the user's own Murena account, nothing else.
 *
 * Security boundary (work plan W0-4):
 *  - every IPC handler checks that the call comes from the main frame of
 *    the app's own loopback origin;
 *  - the window never navigates away from the app origin: external links
 *    open in the system browser (http/https only);
 *  - local files are read only when the user picked them in a native dialog
 *    opened by this process (paths are remembered in import-history.json).
 */
'use strict';

const { app, BrowserWindow, ipcMain, safeStorage, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { startServer, signIn, signOut } = require('../server.js');
const { createAccount } = require('./sign-in.cjs');
const crypto = require('crypto');
const { hasKeychain, secretFile } = require('pond-desktop/secrets');
const { isLoopback } = require('pond-desktop/dav');
const login = require('pond-desktop/login');
const { onlyOne, openInBrowser, pageCalls, secureWindow, trusted } = require('pond-desktop/shell');

const { pathToFileURL } = require('url');

/* The same catalogues as the renderer (src/i18n/), in the language of the app (OS language). */
let i18nModule = null;
function i18n() {
  if (!i18nModule) {
    i18nModule = import(pathToFileURL(path.join(__dirname, '..', 'src', 'i18n', 'index.mjs')).href)
      .then((m) => { m.useLanguages([app.getLocale()]); return m; });
  }
  return i18nModule;
}

/* Electron's default menu is English: in another language, replace it (the bar stays hidden, Alt shows it). */
async function localizeMenu() {
  const { t, getLocale } = await i18n();
  if (getLocale() === 'en') return;
  const role = (r, key) => ({ role: r, label: t(key) });
  const sep = { type: 'separator' };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: t('menu_file'), submenu: [process.platform === 'darwin' ? role('close', 'menu_close') : role('quit', 'menu_quit')] },
    { label: t('menu_edit'), submenu: [role('undo', 'menu_undo'), role('redo', 'menu_redo'), sep, role('cut', 'menu_cut'), role('copy', 'menu_copy'), role('paste', 'menu_paste'), role('selectAll', 'menu_select_all')] },
    { label: t('menu_view'), submenu: [role('reload', 'menu_reload'), role('forceReload', 'menu_force_reload'), role('toggleDevTools', 'menu_devtools'), sep, role('resetZoom', 'menu_zoom_reset'), role('zoomIn', 'menu_zoom_in'), role('zoomOut', 'menu_zoom_out'), sep, role('togglefullscreen', 'menu_fullscreen')] },
    { label: t('menu_window'), submenu: [role('minimize', 'menu_minimize'), role('close', 'menu_close')] },
  ]));
}

const MAX_IMPORT_BYTES = 50 * 1024 * 1024; // a backup export is a few MB at most
const IMPORT_EXT = /\.(json|geojson)$/i;

let server = null;
let mainWindow = null;
let appOrigin = null; // e.g. http://127.0.0.1:53124, set once the server listens

/* ---------- IPC guard ----------
 * Only the main frame of our own window, at our own origin, may call the bridge. */

const isAppUrl = (url) => { try { return new URL(url).origin === appOrigin; } catch (e) { return false; } };
const page = { window: () => mainWindow, isPage: isAppUrl };
const handle = pageCalls(ipcMain, page);

// Synchronous on purpose: the preload needs the token before the page's scripts run.
ipcMain.on('hopmap-api-token', (event) => {
  try {
    event.returnValue = trusted(event, page) ? apiToken : '';
  } catch (e) { event.returnValue = ''; } // the frame is gone
});

/* ---------- OS-secret storage of the pairing key ----------
 * safeStorage encrypts with the OS keychain (DPAPI / Keychain / libsecret).
 * Holds { v: 3, pairings: [{ passphrase, sealedPath, style }] }, or the older { v: 2, passphrase, sealedPath }. The ciphertext lives in
 * userData/account.sealed. If the OS provides no secret service (isEncryptionAvailable
 * false, e.g. headless Linux), the app falls back to memory-only. */

/* On Linux without a keyring Electron falls back to a hard-coded password ("basic_text"): the library
 * takes that for "no keychain". The page is told { available, value }; what cannot be read is null: the
 * user then pairs or signs in again. */
function keptSecret(name) {
  const file = () => secretFile(safeStorage, path.join(app.getPath('userData'), name));
  return {
    async get() {
      if (!(await hasKeychain(safeStorage))) return { available: false, value: null };
      try {
        return { available: true, value: await file().read() };
      } catch (e) {
        return { available: true, value: null };
      }
    },
    async set(value) {
      if (typeof value !== 'string' || !value || !(await hasKeychain(safeStorage))) return false;
      await file().write(value);
      return true;
    },
    async clear() {
      try { await file().clear(); } catch (e) { /* as if not present */ }
      return true;
    },
  };
}

const account = keptSecret('account.sealed');
handle('hopmap-secret-get', () => account.get());
handle('hopmap-secret-set', (value) => account.set(value));
handle('hopmap-secret-clear', () => account.clear());

/* The Murena account, in the same storage (userData/webdav.sealed), so that the desktop app reconnects without asking
 * again. A sign-in through the browser is done here: its password never goes to the page (electron/sign-in.cjs). */

const murena = createAccount({
  kept: keptSecret('webdav.sealed'), connect: signIn, disconnect: signOut, lib: login,
  userAgent: `HopMap Viewer ${app.getVersion()}`, // the name of the app password in the account's settings
  open: (address) => openInBrowser(shell, address, { plain: isLoopback(new URL(address).hostname) }),
});
handle('hopmap-webdav-get', () => murena.get());
handle('hopmap-webdav-set', (value) => murena.set(value));
handle('hopmap-webdav-clear', () => murena.forget());
handle('hopmap-signin-start', async (server) => {
  const answer = await murena.start(server);
  if (!answer.cancelled) showWindow(); // the user is in the browser
  return answer;
});
handle('hopmap-signin-cancel', () => murena.cancel());
handle('hopmap-signin-reconnect', () => murena.reconnect());

/* ---------- import history ----------
 * Plain JSON in userData (paths are not secret). Entries are written ONLY by
 * this process, when the user picks a file in the native dialog below. */

function historyFile() { return path.join(app.getPath('userData'), 'import-history.json'); }

function readHistory() {
  try {
    const h = JSON.parse(fs.readFileSync(historyFile(), 'utf8'));
    return Array.isArray(h) ? h.filter((p) => typeof p === 'string') : [];
  } catch (e) { return []; }
}

function addHistory(p) {
  const h = [p, ...readHistory().filter((x) => x !== p)].slice(0, 20);
  try { fs.writeFileSync(historyFile(), JSON.stringify(h, null, 2)); } catch (e) { /* ignore */ }
  return h;
}

function readImportFile(p) {
  const st = fs.statSync(p);
  if (!st.isFile() || st.size > MAX_IMPORT_BYTES) return null;
  return { name: path.basename(p), text: fs.readFileSync(p, 'utf8') };
}

handle('hopmap-history-list', () => readHistory());

/* The user picks a backup/GeoJSON file in a native dialog opened by the main process. */
handle('hopmap-import-pick', async () => {
  const { t } = await i18n();
  const res = await dialog.showOpenDialog(mainWindow, {
    title: t('dialog_import_title'),
    properties: ['openFile'],
    filters: [{ name: t('dialog_import_filter'), extensions: ['json', 'geojson'] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const p = res.filePaths[0];
  const data = readImportFile(p);
  if (data) addHistory(p);
  return data;
});

/* Re-import from "Recent imports": only paths that a dialog pick recorded in history. */
handle('hopmap-import-read', (p) => {
  try {
    if (typeof p !== 'string' || !IMPORT_EXT.test(p) || !readHistory().includes(p)) return null;
    if (!fs.existsSync(p)) return null;
    return readImportFile(p);
  } catch (e) { return null; }
});

/* Every page of the program, also one that a later change or a library would open: no <webview>, no window of its
 * own, nowhere else than the app, no permission. The window below gets its own answers on top (pond-desktop/shell). */
app.on('web-contents-created', (_, contents) => {
  const stay = (event, url) => { if (!isAppUrl(url)) event.preventDefault(); };
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('will-navigate', stay);
  contents.on('will-redirect', stay);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.session.setPermissionRequestHandler((_wc, _what, answer) => answer(false));
  contents.session.setPermissionCheckHandler(() => false);
});

// One instance only: a second launch just focuses the existing window.
function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}
const gotLock = onlyOne(app, showWindow);
if (!gotLock) app.quit();

/* Per-launch secret of the local API: given to the server and to our own window only (IPC below), never
 * written into the served HTML. */
const apiToken = crypto.randomBytes(24).toString('hex');

async function createWindow() {
  server = await startServer({
    port: 0, // random free port: never clashes with a running `npm start`
    token: apiToken,
  });
  appOrigin = `http://127.0.0.1:${server.address().port}`;

  // No Node in the page, no permission, no other page in the window: links open in the system browser.
  mainWindow = secureWindow({ BrowserWindow }, {
    isPage: isAppUrl,
    outside: (url) => openInBrowser(shell, url, { plain: true }),
    options: {
      width: 1280,
      height: 800,
      title: 'HopMap Viewer',
      icon: path.join(__dirname, 'icon.png'), // same pin icon as the Android app
      webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
    },
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  await mainWindow.loadURL(`${appOrigin}/`);
}

app.whenReady().then(() => {
  if (!gotLock) return;
  localizeMenu().catch((e) => console.error('menu:', e.message)); // the default menu stays
  createWindow();
});

app.on('window-all-closed', () => {
  if (server) server.close();
  murena.cancel();
  murena.leave().finally(() => app.quit());
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && gotLock) createWindow();
});
