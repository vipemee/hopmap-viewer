/**
 * What the short end-to-end tests share: the real app on a temporary userData folder, driven from its main process.
 * Never the user's own folder, account or window.
 */
'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hopmap-e2e-'));
app.setPath('userData', tmp);
if (!app.commandLine.hasSwitch('lang')) app.commandLine.appendSwitch('lang', 'en-US');
// A window behind another one runs its timers once a second: the tests would take much longer.
for (const s of ['disable-background-timer-throttling', 'disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(s);
if (process.platform === 'linux' && process.env.CI) { // no SUID sandbox, and a real keyring for safeStorage
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
let win = null;
const js = (code) => win.webContents.executeJavaScript(code, true);

async function waitFor(code, what, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const got = await js(code).catch(() => false);
    if (got) return got;
  }
  throw new Error('timeout waiting for ' + what + ' - page: ' + await js(`document.getElementById('davStatus').textContent + ' | ' + document.getElementById('pairModalBody').textContent`).catch(() => ''));
}

/** Starts the app itself; what it reads from userData must be there already. */
async function openApp() {
  require('../electron/main.cjs');
  while (!(win = BrowserWindow.getAllWindows()[0]) || win.webContents.isLoading() || !win.webContents.getURL().startsWith('http')) await sleep(100);
  await waitFor(`!!document.getElementById('pairBtn')`, 'the page');
  return win;
}

/** E2E_SHOT_DIR=<folder>: a picture of the window, to look at. */
async function shot(name) {
  if (!process.env.E2E_SHOT_DIR) return;
  await sleep(400);
  fs.mkdirSync(process.env.E2E_SHOT_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.E2E_SHOT_DIR, name + '.png'), (await win.webContents.capturePage()).toPNG());
}

/** Runs the test and ends the app: exit code 1 on an error or when it takes too long. */
function main(name, run) {
  app.whenReady().then(run).then(
    () => { console.log(`e2e ${name}: ALL OK`); app.exit(0); },
    (e) => { console.error('FAIL:', e.stack || e); app.exit(1); },
  );
  setTimeout(() => { console.error('FAIL: global timeout'); app.exit(1); }, Number(process.env.E2E_TIMEOUT_MS) || 240000);
}

module.exports = { inData: (name) => path.join(tmp, name), js, waitFor, sleep, openApp, shot, main, ok: (msg) => console.log(msg + ': OK') };
