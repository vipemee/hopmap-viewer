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
const { pathToFileURL } = require('url');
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

  // CR-X3 (docs/SEAL-V2.md): the phone goes over to seal version 2; an older copy is refused, also after a restart.
  const { sealV1, sealV2 } = await import(pathToFileURL(path.join(__dirname, 'fixtures-seal.mjs')).href);
  const put2 = (name, gen, text, as = name) => cloud.put(STORE + '/' + name, sealV2(text, { passphrase: P, deviceId: 'mydevice', name: as, gen }).file);
  const BASE = 'keystore.sealed.viewer', MARKER = 'viewer-unpaired.sealed';
  const refresh = () => js(`document.getElementById('refreshBtn').click()`);
  const status = (re) => `${re}.test(document.getElementById('davStatus').textContent)`;
  const saved = async () => JSON.parse((await safeStorage.decryptStringAsync(fs.readFileSync(inData('account.sealed')))).result).pairings[0];
  put2(BASE, 10, trace(4));
  cloud.put(STORE + '/days/2026-12.sealed', sealV1(JSON.stringify({ v: 1, kind: 'hopmap-days', month: '2026-12', seq: 1, days: [{ v: 1, date: '2026-12-07', tz_offset_min: 0, rev: 1, totals: {}, byMode: {}, stays: [], trips: [] }] }), P));
  await refresh();
  await waitFor(status('/Trace 4 pt/'), 'a base of seal version 2');
  await js(`document.getElementById('viewDays').click()`);
  await waitFor(`!!document.querySelector('#daysView table.cal-grid')`, 'day summaries of version 1 next to it');
  await js(`document.getElementById('viewMap').click()`);
  assert.ok(!(await js(status('/older copy/'))), 'a mixed period is no error');
  for (let i = 0; i < 50 && !(await saved()).seen; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepStrictEqual((await saved()).seen, { [BASE]: '10' });
  assert.strictEqual((await saved()).passphrase, P);
  ok('seal version 2 opened next to version 1, its generation kept with the key');

  put2(BASE, 9, trace(9));
  await refresh();
  await waitFor(status('/Trace 4 pt.*older copy/'), 'the last good trace and the message');
  await reload();
  await waitFor(status('/^The server returned an older copy/'), 'the older copy refused after a restart');
  assert.ok(await js(`document.querySelectorAll('.dev-row').length === 1 && document.getElementById('pairHint').hidden`), 'the phone stays paired');
  put2(BASE, 11, trace(5));
  await refresh();
  await waitFor(status('/Trace 5 pt/') + ' && !' + status('/older copy/'), 'the next good copy');
  cloud.put(STORE + '/' + BASE, sealV1(trace(6), P));
  await refresh();
  await waitFor(status('/Trace 5 pt.*older copy/'), 'version 1 refused after version 2');
  ok('older copy refused: last good trace and a message, also after a restart; the next good one is opened');

  // V-M1: a phone that shares only its last position, first with a trace left from before, then without any viewer copy.
  const { sealWatchFile, KIND_STATUS } = await import(pathToFileURL(path.join(__dirname, '../src/watch-request.mjs')).href);
  const putStatus = async (seq, extra) => {
    const at = Date.now();
    cloud.put(STORE + '/status.sealed', await sealWatchFile(KIND_STATUS, { v: 1, kind: 'status', seq, at, state: 'walking', declaredMs: 300000, nextNewsBy: at + 525000, reason: 'none', lastFixAt: at, ...extra }, P, 'mydevice'));
    await refresh();
  };
  const fix = { t: Date.now(), lat: 48.86, lon: 2.36, accM: 9 };
  const inMinimum = `!/(^| )err/.test(document.getElementById('davStatus').className) && document.getElementById('pairHint').hidden && document.querySelectorAll('.dev-row').length === 1 && document.querySelector('.dev-row').textContent.includes('last position only')`;
  put2(BASE, 12, trace(3));
  await putStatus(1, { dataMode: 'minimum', fix });
  await waitFor(status('/^This phone shares only its last position\\. Position of .* The trace on the map is an older one/') + ' && ' + inMinimum, 'the plain line, with an older trace');
  await waitFor(`document.querySelectorAll('.frog-icon').length === 2 && document.querySelectorAll('.frog-icon.not-current').length === 1`, 'the last position, the end of the old trace dimmed');
  cloud.remove(STORE + '/' + BASE);
  cloud.remove(STORE + '/days');
  await refresh();
  const alone = status('/^This phone shares only its last position\\. Position of [^.]*\\.$/') + ' && ' + inMinimum + ` && document.querySelectorAll('.frog-icon').length === 1 && !document.querySelector('.frog-icon.not-current')`;
  await waitFor(alone, 'no viewer copy: no error, the last position alone');
  await js(`document.getElementById('viewDays').click()`);
  await waitFor(`document.querySelector('#daysView .card').textContent === 'This phone shares only its last position.'`, 'Days page');
  await js(`document.getElementById('viewMap').click()`);
  await reload();
  await waitFor(alone, 'the same after a restart');
  assert.strictEqual((await saved()).seen[BASE], '12', 'the pairing and its generations stay');
  put2(BASE, 13, trace(5));
  await putStatus(2, {});
  await waitFor(status('/^Trace 5 pt/'), 'back to the full mode');
  ok('data mode "minimum": plain line, last position, no error without a viewer copy; then full again');

  const unpaired = JSON.stringify({ v: 1, kind: 'hopmap-viewer-unpaired' });
  put2(MARKER, 20, JSON.stringify({ v: 1, kind: 'other' }));
  await refresh();
  for (let i = 0; i < 100 && !(await saved()).seen[MARKER]; i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 1100)); // another date: WebDAV has 1 s resolution
  put2(MARKER, 19, unpaired);
  await refresh();
  await waitFor(status('/Trace 5 pt.*older copy/'), 'the trace, with an older unpair marker on the server');
  await new Promise((r) => setTimeout(r, 1500));
  assert.strictEqual((await saved()).passphrase, P, 'an older unpair marker forgets nothing');
  put2(MARKER, 21, unpaired);
  await refresh();
  await waitFor(status('/its data was removed/'), 'the phone forgotten');
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!fs.existsSync(inData('account.sealed')), 'the key and the generations are gone');
  ok('unpair marker of version 2: an older one is refused, the right one forgets the key and its generations');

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
