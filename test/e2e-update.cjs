/**
 * An update keeps what earlier versions saved: starts the real app on a userData folder with account.sealed,
 * webdav.sealed and import-history.json as 0.1.0-beta9 wrote them, against a WebDAV server in memory.
 * Then the cases without a usable keychain: nothing is written, nothing breaks.
 *
 *   npx electron test/e2e-update.cjs
 */
'use strict';

const { app, BrowserWindow, safeStorage } = require('electron');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fakeCloud } = require('pond-desktop/testing');

app.commandLine.appendSwitch('lang', 'en-US');
// A window behind another one runs its timers once a second: the test would take much longer.
for (const s of ['disable-background-timer-throttling', 'disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(s);
if (process.platform === 'linux' && process.env.CI) { // as in e2e-pairing.cjs
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hopmap-e2e-update-'));
app.setPath('userData', tmp);
const inData = (name) => path.join(tmp, name);

const P = 'a-passphrase-kept-since-the-pairing';
const STORE = 'HopMap/solo/mydevice';

async function seal(text, passphrase) { // SealedKey.seal: FNDMKEY1 || salt || iv || AES-GCM(PBKDF2 600k)
  const { subtle } = globalThis.crypto;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const km = await subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  return Buffer.concat([Buffer.from('FNDMKEY1'), salt, iv, Buffer.from(await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)))]);
}

function trace(n) {
  const filtered = Array.from({ length: n }, (_, i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [2.35 + i / 1000, 48.85] }, properties: { timestamp: new Date(Date.UTC(2026, 11, 7, 10, i)).toISOString(), accuracy_m: 8 } }));
  return JSON.stringify({ v: 2, kind: 'hopmap-trace', exportedAt: new Date().toISOString(), filtered });
}

let win;
const js = (code) => win.webContents.executeJavaScript(code, true);
async function waitFor(code, what, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    if (await js(code).catch(() => false)) return;
  }
  throw new Error('timeout waiting for ' + what + ' - page: ' + await js(`document.getElementById('davStatus').textContent`).catch(() => ''));
}
async function reload() {
  const loaded = new Promise((r) => win.webContents.once('did-finish-load', r));
  win.webContents.reload();
  await loaded;
}
const ok = (msg) => console.log(msg + ': OK');

async function run() {
  const cloud = await fakeCloud();
  cloud.put(STORE + '/keystore.sealed.viewer', await seal(trace(3), P));
  const { login, password } = cloud.account;

  // As 0.1.0-beta9: the bytes of safeStorage straight into the file. Older versions used the sync call.
  const pairing = JSON.stringify({ v: 3, pairings: [{ passphrase: P, sealedPath: STORE + '/keystore.sealed.viewer', style: 2 }] });
  const signIn = JSON.stringify({ server: cloud.url, login, password });
  const imported = path.join(tmp, 'trace.geojson');
  fs.writeFileSync(imported, '{"type":"FeatureCollection","features":[]}');
  fs.writeFileSync(inData('account.sealed'), await safeStorage.encryptStringAsync(pairing));
  fs.writeFileSync(inData('webdav.sealed'), safeStorage.encryptString(signIn));
  fs.writeFileSync(inData('import-history.json'), JSON.stringify([imported], null, 2));

  require('../electron/main.cjs');
  while (!(win = BrowserWindow.getAllWindows()[0]) || win.webContents.isLoading() || !win.webContents.getURL().startsWith('http')) await new Promise((r) => setTimeout(r, 100));

  await waitFor(`/Trace 3 pt\\(s\\)/.test(document.getElementById('davStatus').textContent)`, 'the trace, without pairing or signing in again');
  assert.deepStrictEqual(await js(`window.electronSecret.get()`), { available: true, value: pairing });
  assert.deepStrictEqual(await js(`window.electronWebdav.get()`), { available: true, value: signIn });
  assert.deepStrictEqual(await js(`window.electronStore.historyList()`), [imported]);
  assert.strictEqual((await js(`window.electronStore.readImport(${JSON.stringify(imported)})`)).name, 'trace.geojson');
  assert.strictEqual(await js(`window.electronStore.readImport(${JSON.stringify(inData('account.sealed'))})`), null, 'only files of the history');
  ok('files saved by an earlier version: trace opened, sign-in and import history kept');

  // PD-9: a folder listing cut on its way: the phone stays in the list with its trace, nothing is forgotten.
  const phones = `document.getElementById('deviceList').textContent + document.querySelectorAll('.frog-icon').length`;
  const before = await js(phones);
  cloud.before = ({ method, path: p }) => (method === 'PROPFIND' && p === 'HopMap/solo' ? 'cut' : undefined);
  await js(`document.getElementById('refreshBtn').click()`);
  await waitFor(`/Cannot read your workspace .*cut off/.test(document.getElementById('davStatus').textContent)`, 'the message of a cut listing');
  assert.strictEqual(await js(phones), before);
  assert.strictEqual((await js(`window.electronSecret.get()`)).value, pairing);
  cloud.before = null;
  await js(`document.getElementById('refreshBtn').click()`);
  await waitFor(`/Trace 3 pt\\(s\\)/.test(document.getElementById('davStatus').textContent)`, 'the message gone at the next refresh');
  ok('cut folder listing: a message, the phone and its trace stay');

  // What the app writes is the same kind of file: earlier versions read it.
  assert.strictEqual(await js(`window.electronSecret.set(${JSON.stringify(pairing)})`), true);
  assert.strictEqual((await safeStorage.decryptStringAsync(fs.readFileSync(inData('account.sealed')))).result, pairing);
  assert.deepStrictEqual(fs.readdirSync(tmp).filter((n) => n.endsWith('.tmp')), []);
  ok('a new file is read as before');

  // A file that cannot be read: nothing saved, as before, and the file stays.
  fs.writeFileSync(inData('account.sealed'), 'not a sealed file');
  assert.deepStrictEqual(await js(`window.electronSecret.get()`), { available: true, value: null });
  assert.strictEqual(fs.readFileSync(inData('account.sealed'), 'utf8'), 'not a sealed file');
  assert.strictEqual(await js(`window.electronSecret.clear()`), true);
  assert.strictEqual(await js(`window.electronSecret.clear()`), true, 'also when there is none');
  assert.ok(!fs.existsSync(inData('account.sealed')));
  ok('unreadable file: null, kept until it is cleared');

  // No keychain: in memory only.
  safeStorage.isAsyncEncryptionAvailable = async () => false;
  await js(`window.electronWebdav.clear()`);
  await reload();
  await waitFor(`!document.getElementById('pairHint').hidden`, '"not paired" without a keychain');
  assert.deepStrictEqual(await js(`window.electronSecret.get()`), { available: false, value: null });
  assert.strictEqual(await js(`window.electronSecret.set('x')`), false);
  assert.strictEqual(await js(`window.electronWebdav.set('x')`), false);
  await js(`document.getElementById('pairBtn').click()`);
  await js(`(() => {
    document.getElementById('davEmail').value = ${JSON.stringify(login)};
    document.getElementById('davPassword').value = ${JSON.stringify(password)};
    document.getElementById('davServer').value = ${JSON.stringify(cloud.url)};
    document.getElementById('pairConnectBtn').click();
  })()`);
  await waitFor(`!!document.querySelector('#pairQr img')`, 'QR code without a keychain');
  assert.ok(!fs.existsSync(inData('account.sealed')) && !fs.existsSync(inData('webdav.sealed')));
  ok('no keychain: signed in for this session only, no file written');

  await cloud.close();
}

app.whenReady().then(run).then(
  () => { console.log('e2e update: ALL OK'); app.exit(0); },
  (e) => { console.error('FAIL:', e.message); app.exit(1); },
);
setTimeout(() => { console.error('FAIL: global timeout'); app.exit(1); }, Number(process.env.E2E_TIMEOUT_MS) || 240000);
