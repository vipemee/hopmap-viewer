/**
 * End-to-end test of pairing v2 + relaunch, in the real Electron app, against an in-memory fake
 * WebDAV server (plain http on 127.0.0.1). The test plays the phone:
 *   1. connect in the pairing modal, wait for the QR code;
 *   2. answer HopMap/pairing/<id>.resp.json exactly like Pairing.kt does;
 *   3. check the SAS shown by the viewer, then publish keystore.sealed.viewer ("Matches");
 *   4. check the trace is displayed, the pairing is kept after a reload (W0-3) and a re-seal is picked up.
 * A stale keystore.sealed.viewer of another device is present: the viewer must skip it.
 *
 * The page's RNG and clock are pinned while the QR is generated, so the test can rebuild the
 * session (it cannot read the QR image). Nothing in the app exposes the QR secret.
 *
 *   npx electron test/e2e-pairing.cjs
 */
'use strict';

const { app, BrowserWindow } = require('electron');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const AUDIT = require('./contrast-audit.cjs');

// The assertions below read the English texts, whatever the language of the computer (French: last step).
app.commandLine.appendSwitch('lang', 'en-US');
// A window behind another one runs its timers once a second: the test would take much longer.
for (const s of ['disable-background-timer-throttling', 'disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(s);

// CI on Linux (see .github/workflows/ci.yml): no SUID sandbox, and a real keyring backend for safeStorage.
if (process.platform === 'linux' && process.env.CI) {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hopmap-e2e-'));
app.setPath('userData', tmp); // own keychain files + own single-instance lock

const LOGIN = 'alice@example.org';
const APP_PASSWORD = 'app-pass-123';
const BASE = '/remote.php/webdav/';

/* ---------- fake WebDAV ---------- */

const davStats = { statusGets: 0, status304: 0, sealedDelayMs: 0, sealedFail: false };
const files = new Map(); // 'HopMap/solo/x/pos.bin' -> { body, mtime }
const dirs = new Set(['']);
function addDirs(rel) {
  const segs = rel.split('/');
  for (let i = 1; i <= segs.length; i++) dirs.add(segs.slice(0, i).join('/'));
}
function putFile(rel, body) {
  addDirs(rel.split('/').slice(0, -1).join('/'));
  // Distinct, increasing mtimes even within the same second (WebDAV has 1 s resolution).
  const last = Math.max(0, ...[...files.values()].map((f) => f.mtime.getTime()));
  files.set(rel, { body: Buffer.from(body), mtime: new Date(Math.max(Date.now(), last + 1000)) });
}

function propEntry(rel, isDir) {
  const href = BASE + rel.split('/').filter(Boolean).map(encodeURIComponent).join('/') + (isDir ? '/' : '');
  const f = files.get(rel);
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>` +
    (isDir ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontentlength>${f.body.length}</d:getcontentlength><d:getlastmodified>${f.mtime.toUTCString()}</d:getlastmodified>`) +
    '</d:prop></d:propstat></d:response>';
}

function davServer() {
  return http.createServer((req, res) => {
    const auth = Buffer.from((req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
    if (auth !== LOGIN + ':' + APP_PASSWORD) { res.writeHead(401); res.end(); return; }
    const u = new URL(req.url, 'http://x');
    if (!u.pathname.startsWith(BASE.slice(0, -1))) { res.writeHead(404); res.end(); return; }
    const rel = decodeURIComponent(u.pathname.slice(BASE.length)).replace(/\/+$/, '');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const m = req.method;
      if (m === 'PROPFIND') {
        if (dirs.has(rel)) {
          const kids = new Set();
          for (const d of dirs) if (d && d !== rel && d.startsWith(rel ? rel + '/' : '') && !d.slice(rel ? rel.length + 1 : 0).includes('/')) kids.add(propEntry(d, true));
          for (const f of files.keys()) if (f.startsWith(rel ? rel + '/' : '') && !f.slice(rel ? rel.length + 1 : 0).includes('/')) kids.add(propEntry(f, false));
          const self = propEntry(rel, true);
          res.writeHead(207, { 'Content-Type': 'application/xml' });
          res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${self}${req.headers.depth === '0' ? '' : [...kids].join('')}</d:multistatus>`);
        } else if (files.has(rel)) {
          res.writeHead(207); res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${propEntry(rel, false)}</d:multistatus>`);
        } else { res.writeHead(404); res.end(); }
      } else if (m === 'GET') {
        const f = files.get(rel);
        if (!f) { res.writeHead(404); res.end(); return; }
        const etag = '"' + require('crypto').createHash('md5').update(f.body).digest('hex') + '"';
        if (rel.endsWith('/status.sealed')) davStats.statusGets++;
        if (req.headers['if-none-match'] === etag) { if (rel.endsWith('/status.sealed')) davStats.status304++; res.writeHead(304, { ETag: etag }); res.end(); return; }
        if (rel.endsWith('/keystore.sealed.viewer') && davStats.sealedFail) { res.writeHead(500); res.end(); return; }
        if (rel.endsWith('/keystore.sealed.viewer') && davStats.sealedDelayMs) { setTimeout(() => { res.writeHead(200, { ETag: etag }); res.end(f.body); }, davStats.sealedDelayMs); return; }
        res.writeHead(200, { ETag: etag }); res.end(f.body);
      } else if (m === 'PUT') {
        if (!dirs.has(rel.split('/').slice(0, -1).join('/'))) { res.writeHead(409); res.end(); return; }
        putFile(rel, Buffer.concat(chunks)); res.writeHead(201); res.end();
      } else if (m === 'DELETE') {
        res.writeHead(files.delete(rel) ? 204 : 404); res.end();
      } else if (m === 'MKCOL') {
        if (dirs.has(rel)) { res.writeHead(405); res.end(); return; }
        addDirs(rel); res.writeHead(201); res.end();
      } else { res.writeHead(405); res.end(); }
    });
  });
}

/* ---------- phone side ---------- */

const nodeCrypto = require('crypto');
function watchKey(kind, dev, pass) {
  return Buffer.from(nodeCrypto.hkdfSync('sha256', Buffer.from(pass, 'utf8'), Buffer.from('HopMap-watch-v1', 'utf8'),
    Buffer.from((kind === 1 ? 'watch.req|' : 'status.sealed|') + dev, 'utf8'), 32));
}
const watchAad = (kind, dev) => Buffer.concat([Buffer.from('HMW1', 'ascii'), Buffer.from([kind]), Buffer.from(dev, 'ascii')]);
function phoneSealWatch(kind, obj, dev, pass) {
  const n = nodeCrypto.randomBytes(12);
  const c = nodeCrypto.createCipheriv('aes-256-gcm', watchKey(kind, dev, pass), n); c.setAAD(watchAad(kind, dev));
  const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final(), c.getAuthTag()]);
  return Buffer.concat([Buffer.from('HMW1', 'ascii'), Buffer.from([kind]), n, ct]);
}
function phoneOpenWatch(b, kind, dev, pass) {
  if (b.subarray(0, 4).toString('ascii') !== 'HMW1' || b[4] !== kind) throw new Error('bad magic/kind');
  const d = nodeCrypto.createDecipheriv('aes-256-gcm', watchKey(kind, dev, pass), b.subarray(5, 17)); d.setAAD(watchAad(kind, dev));
  d.setAuthTag(b.subarray(b.length - 16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(17, b.length - 16)), d.final()]).toString('utf8'));
}


async function seal(text, passphrase) { // SealedKey.seal: FNDMKEY1 || salt || iv || AES-GCM(PBKDF2 600k)
  const subtle = globalThis.crypto.subtle;
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const km = await subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
  return Buffer.concat([Buffer.from('FNDMKEY1'), salt, iv, ct]);
}

// PHASES v1 fixture (hopmap docs/PHASES.md): phases_version 1; the label group is written where it changes and carried forward
// inside the file: points 0-1 are a walk phase (phase_id = the start time of its first point), the others a vehicle phase.
const T7 = (i) => Date.UTC(2026, 11, 7, 10, i);
function trace(n) {
  const pt = (i) => {
    const labels = i === 0 ? { activity: 'walk', phase_id: T7(0), activity_conf: 80, refined: false } : i === 2 ? { activity: 'vehicle', phase_id: T7(2), activity_conf: 90, refined: true } : {};
    return { type: 'Feature', geometry: { type: 'Point', coordinates: [2.35 + i / 1000, 48.85] }, properties: { timestamp: new Date(T7(i)).toISOString(), accuracy_m: 8, movement: i < 2 ? 'walking' : 'vehicle', ...labels } };
  };
  const filtered = Array.from({ length: n }, (_, i) => pt(i));
  return JSON.stringify({ v: 2, kind: 'hopmap-trace', exportedAt: new Date().toISOString(), phases_version: 1, refine_version: 1, filtered, raw: [...filtered, pt(n)] });
}
// the same trace as a phone without phases wrote it: movement words only, no phases_version
function traceOld(n) {
  const filtered = Array.from({ length: n }, (_, i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [2.35 + i / 1000, 48.85] }, properties: { timestamp: new Date(T7(i)).toISOString(), accuracy_m: 8, movement: i < 2 ? 'walking' : 'vehicle' } }));
  return JSON.stringify({ v: 2, kind: 'hopmap-trace', exportedAt: new Date().toISOString(), filtered });
}

/* ---------- helpers ---------- */

/** E2E_SHOT_DIR=<folder>: also saves a PNG of the pairing modal at the main steps (README screenshots). */
async function modalShot(name) {
  const dir = process.env.E2E_SHOT_DIR;
  if (!dir) return;
  await new Promise((r) => setTimeout(r, 400));
  const r = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.modal-card').getBoundingClientRect(); return { x: Math.floor(b.x) - 12, y: Math.floor(b.y) - 12, width: Math.ceil(b.width) + 24, height: Math.ceil(b.height) + 24 }; })()`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name + '.png'), (await win.webContents.capturePage(r)).toPNG());
}

let win;
const js = (code) => win.webContents.executeJavaScript(code, true);
async function waitFor(code, what, ms = 60000) {
  const t0 = Date.now();
  for (;;) {
    const v = await js(code).catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) {
      const st = await js(`(document.getElementById('davStatus')||{}).textContent + ' | ' + (document.getElementById('pairModalBody')||{}).textContent`).catch(() => '');
      // what the status popup shows right now (useful permanently: a sentence that never appears is otherwise a blank)
      const diag = await js(`(() => { const q = (s) => document.querySelectorAll(s).length; const sent = window.__sentence ? window.__sentence() : '(no __sentence)'; const badge = window.__badge ? window.__badge() : null;
        const pop = document.querySelector('.leaflet-popup-content'); return JSON.stringify({ sentence: sent, badge, frogIcons: q('.frog-icon'), notCurrent: q('.frog-icon.not-current'), markers: q('.leaflet-marker-icon'), popupOpen: !!pop, popupText: pop ? pop.textContent.slice(0, 300) : '', statusSentenceBox: (document.getElementById('statusSentence') || {}).textContent || '', watchLine: (document.getElementById('watchLine') || {}).textContent || '', status: (document.getElementById('status') || {}).textContent || '' }); })()`).catch((e) => 'diag failed: ' + e.message);
      throw new Error('timeout waiting for ' + what + ' - page: ' + st.replace(/\s+/g, ' ').slice(0, 400) + ' | state: ' + String(diag).slice(0, 900));
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}
const ok = (msg) => console.log(msg + ': OK');

/** Pattern of a time in a status sentence: "23:34", with its day in front ("30.12 23:34") when, and only when, that is not today. */
function clockPattern(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  const day = d.toDateString() === new Date().toDateString() ? '' : `${two(d.getDate())}\\.${two(d.getMonth() + 1)} `;
  return day + '\\d\\d:\\d\\d';
}

/* The test plays the phone. beginPairing: open the modal, connect, wait for the QR, and rebuild the
 * session from the pinned RNG/clock. phoneResponse: write HopMap/pairing/<id>.resp.json like Pairing.kt. */
let Pair, x25519, x25519Public, davUrl;

async function beginPairing() {
  // Pin RNG + clock BEFORE the modal opens: when already connected it goes straight to the QR.
  await js(`(() => {
    window.__rng = []; window.__realRng = crypto.getRandomValues.bind(crypto); window.__realNow = Date.now;
    const T = Date.now(); window.__T = T; Date.now = () => T;
    crypto.getRandomValues = (a) => { window.__realRng(a); window.__rng.push(Array.from(a)); return a; };
    document.getElementById('pairBtn').click();
  })()`);
  await waitFor(`!!document.getElementById('davEmail') || !!document.querySelector('#pairQr img')`, 'connect step or QR');
  await js(`(() => {
    const e = document.getElementById('davEmail');
    if (!e) return;
    e.value = ${JSON.stringify(LOGIN)};
    document.getElementById('davPassword').value = ${JSON.stringify(APP_PASSWORD)};
    document.getElementById('davServer').value = ${JSON.stringify(davUrl)};
    document.getElementById('pairConnectBtn').click();
  })()`);
  await waitFor(`!!document.querySelector('#pairQr img')`, 'QR code');
  const [rng, T] = await js(`(() => { const r = window.__rng; crypto.getRandomValues = window.__realRng; Date.now = window.__realNow; return [r, window.__T]; })()`);
  const [vkPriv, id, s] = rng.slice(-3).map((a) => Uint8Array.from(a));
  return Pair.newSession({ vkPriv, id, s, exp: Math.floor(T / 1000) + 540 });
}

async function phoneResponse(sess, { tamper = false } = {}) {
  const subtle = globalThis.crypto.subtle;
  const phonePriv = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const P = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const pk = await x25519Public(phonePriv);
  const th = await Pair.transcriptHash(sess, pk);
  const { kEnc, kSas } = await Pair.deriveKeys(await x25519(phonePriv, sess.vk), sess.s, th);
  const aes = await subtle.importKey('raw', kEnc, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: th }, aes, P));
  if (tamper) ct[0] ^= 0xff;
  const sas = await Pair.sasOf(kSas);
  const respRel = `HopMap/pairing/${sess.idHex}.resp.json`;
  addDirs('HopMap/pairing');
  putFile(respRel, JSON.stringify({ v: 2, pk: Pair.b64(pk), nonce: Pair.b64(nonce), ct: Pair.b64(ct), createdAt: Date.now() }));
  return { sas, P, respRel };
}

async function run() {
  Pair = await import(pathToFileURL(path.join(__dirname, '../src/pairing.mjs')).href);
  ({ x25519, x25519Public } = Pair);
  const subtle = globalThis.crypto.subtle;

  const dav = davServer();
  await new Promise((r) => dav.listen(0, '127.0.0.1', r));
  davUrl = `http://127.0.0.1:${dav.address().port}`;
  putFile('HopMap/solo/aaaa-other/pos.bin', 'mls');
  putFile('HopMap/solo/aaaa-other/keystore.sealed.viewer', await seal(trace(9), 'another-pairing'));
  putFile('HopMap/solo/mydevice/pos.bin', 'mls');

  require('../electron/main.cjs');
  await new Promise((resolve) => {
    const check = () => {
      win = BrowserWindow.getAllWindows()[0];
      if (win && !win.webContents.isLoading() && win.webContents.getURL().startsWith('http')) resolve();
      else setTimeout(check, 100);
    };
    check();
  });
  await waitFor(`!!document.getElementById('pairBtn')`, 'page');
  ok('app window loaded');

  // Local API token: delivered over IPC, never in the served HTML; calls without it are refused.
  const tokenCheck = await js(`(async () => {
    const html = await (await fetch('/')).text();
    const noToken = await fetch('/api/webdav/scan?path=HopMap', { headers: { 'X-HopMap-Client': '1' } });
    const withToken = await fetch('/api/webdav/scan?path=HopMap', { headers: { 'X-HopMap-Client': '1', 'X-HopMap-Token': window.hopmapApiToken } });
    return { len: (window.hopmapApiToken || '').length, inHtml: html.includes(window.hopmapApiToken), noTokenMeta: !html.includes('hopmap-token'), noToken: noToken.status, withToken: withToken.status };
  })()`);
  if (tokenCheck.len < 32 || tokenCheck.inHtml || !tokenCheck.noTokenMeta) throw new Error('API token delivery wrong: ' + JSON.stringify(tokenCheck));
  if (tokenCheck.noToken !== 403 || tokenCheck.withToken !== 401) throw new Error('API token enforcement wrong: ' + JSON.stringify(tokenCheck));
  ok('API token: delivered over IPC (not in the HTML), required by the API (403 without, 401 not-logged-in with)');

  // Not paired yet: the lost-phone warning is visible.
  await waitFor(`!document.getElementById('pairHint').hidden`, 'pair hint');
  ok('"not paired" warning shown');

  // 1-3/ connect, QR
  const sess = await beginPairing();
  ok('QR shown (session ' + sess.idHex.slice(0, 8) + '…)');
  await modalShot('pairing-1-qr');
  const bad1 = await js(AUDIT);
  if (bad1.length) throw new Error('contrast (pairing modal, QR step):\n  ' + bad1.join('\n  '));
  ok('contrast audit: pairing modal (QR step) passes WCAG AA');

  // Phone: Pairing.start → response file (create-only), keeps P.
  const { sas, P, respRel } = await phoneResponse(sess);

  // 4/ SAS
  const shown = await waitFor(`(document.getElementById('pairSas') || {}).textContent`, 'SAS');
  if (shown !== sas) throw new Error(`SAS mismatch: viewer ${shown}, phone ${sas}`);
  ok('viewer shows the same SAS as the phone (' + sas + ')');
  await modalShot('pairing-2-codes');
  await waitFor(`true`, 'tick', 1000);
  for (let i = 0; i < 50 && files.has(respRel); i++) await new Promise((r) => setTimeout(r, 100));
  if (files.has(respRel)) throw new Error('response file not deleted by the viewer');
  ok('response file deleted after use');

  // Phone: "Matches" → keystore.sealed.viewer sealed with P.
  const passphrase = Pair.passphraseOf(P);
  putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(2), passphrase));
  await waitFor(`/Paired/.test(document.getElementById('pairModalBody').textContent)`, 'paired step', 90000);
  await waitFor(`/Trace 2 pt\\(s\\) \\/ raw 3 pt\\(s\\)/.test(document.getElementById('davStatus').textContent)`, 'trace displayed');
  ok('paired, the other device\'s stale copy skipped, trace displayed');
  await modalShot('pairing-3-done');
  if (!fs.existsSync(path.join(tmp, 'account.sealed'))) throw new Error('pairing key not stored in the OS keychain');
  ok('pairing key stored with safeStorage');
  await js(`document.getElementById('pairModalClose').click()`);
  await waitFor(`document.getElementById('pairModal').hidden && document.getElementById('pairHint').hidden`, 'modal closed');

  // W0-3: relaunch (reload) → reconnect from the keychain, open the viewer copy, no re-pairing.
  win.webContents.reload();
  await new Promise((r) => win.webContents.once('did-finish-load', r));
  await waitFor(`/Trace 2 pt\\(s\\)/.test((document.getElementById('davStatus')||{}).textContent)`, 'trace after reload');
  ok('reload: trace reopened from the saved pairing');

  // Periodic re-seal by the phone → picked up on refresh.
  putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(5), passphrase));
  await js(`document.getElementById('refreshBtn').click()`);
  await waitFor(`/Trace 5 pt\\(s\\)/.test(document.getElementById('davStatus').textContent)`, 're-sealed trace');
  ok('re-sealed trace picked up on refresh');

  // V-D7: a slow download shows ONE plain text line (no animation) after about 0.4 s and removes it when done; a failure leaves an error line and no busy line.
  {
    const seeBusy = `(() => { const b = document.getElementById('busyLine'); return b && !b.hidden ? b.textContent : ''; })()`;
    if (await js(seeBusy)) throw new Error('busy line shown while idle');
    davStats.sealedDelayMs = 1500;
    putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(6), passphrase));
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Opening the phone copy/.test(${seeBusy})`, 'busy line while the phone copy opens', 8000);
    const shape = await js(`(() => { const b = document.getElementById('busyLine'); return { kids: b.children.length, anim: getComputedStyle(b).animationName, role: b.getAttribute('role') }; })()`);
    if (shape.kids !== 0 || shape.anim !== 'none' || shape.role !== 'status') throw new Error('busy line must be plain text: ' + JSON.stringify(shape));
    await waitFor(`/Trace 6 pt\\(s\\)/.test(document.getElementById('davStatus').textContent) && !${seeBusy}`, 'trace 6 and the busy line gone', 20000);
    davStats.sealedDelayMs = 0;
    ok('slow download: plain text busy line "Opening the phone copy..." after 0.4 s, gone when done');

    davStats.sealedFail = true;
    putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(5), passphrase));
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Cannot read the trace/.test(document.getElementById('davStatus').textContent) && /err/.test(document.getElementById('davStatus').className) && !${seeBusy}`, 'error line on a failed download, busy line gone', 20000);
    davStats.sealedFail = false;
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Trace 5 pt\\(s\\)/.test(document.getElementById('davStatus').textContent)`, 'trace 5 again after the failure', 20000);
    ok('failed download: plain error line, no busy line left, recovered at the next refresh');
  }

  // V-F8: new phone build: base without raw + baseId, small deltas (one of an older base is ignored).
  {
    const feat = (i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [2.35 + i / 1000, 48.85] }, properties: { timestamp: new Date(Date.UTC(2026, 11, 7, 10, i)).toISOString(), accuracy_m: 8, movement: 'walking' } });
    const noRawBase = (n) => JSON.stringify({ v: 2, kind: 'hopmap-trace', exportedAt: new Date().toISOString(), baseId: '777', filtered: Array.from({ length: n }, (_, i) => feat(i)) });
    const delta = (baseId, seq, idx) => JSON.stringify({ v: 3, kind: 'hopmap-trace-delta', baseId, seq, exportedAt: new Date().toISOString(), filtered: idx.map(feat) });
    putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(noRawBase(4), passphrase));
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Trace 4 pt\\(s\\) \\/ raw stays on the phone/.test(document.getElementById('davStatus').textContent)`, 'trace without raw (setting off, no deltas)');
    ok('envelope without raw displayed, no crash');
    await js(`document.getElementById('modeRaw').click()`);
    await waitFor(`/stay on the phone/.test(document.getElementById('davStatus').textContent)`, 'raw view message');
    ok('raw view says raw measurements stay on the phone');
    putFile('HopMap/solo/mydevice/viewer-delta/777-000000.sealed', await seal(delta('777', 0, [4, 5]), passphrase));
    putFile('HopMap/solo/mydevice/viewer-delta/777-000002.sealed', await seal(delta('777', 2, [7]), passphrase)); // seq 1 missing
    putFile('HopMap/solo/mydevice/viewer-delta/555-000000.sealed', await seal(delta('555', 0, [20, 21, 22]), passphrase)); // older base
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Trace 7 pt\\(s\\) \\/ raw stays on the phone/.test(document.getElementById('davStatus').textContent)`, 'base + deltas merged');
    ok('base + deltas merged (other base ignored, seq gap tolerated)');
    putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(5), passphrase));
    files.delete('HopMap/solo/mydevice/viewer-delta/777-000000.sealed');
    files.delete('HopMap/solo/mydevice/viewer-delta/777-000002.sealed');
    files.delete('HopMap/solo/mydevice/viewer-delta/555-000000.sealed');
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Trace 5 pt\\(s\\) \\/ raw 6 pt\\(s\\)/.test(document.getElementById('davStatus').textContent)`, 'old envelope with raw again');
    ok('old envelope with raw still displayed');
  }

  // V-D1, V-D3, V-D4, V-D6: day summaries (days/<yyyy-mm>.sealed) and the parking record (parking.sealed), absent then present then absent.
  {
    const DAYS = 'HopMap/solo/mydevice/days/2026-12.sealed', OLDER = 'HopMap/solo/mydevice/days/2026-11.sealed', PARK = 'HopMap/solo/mydevice/parking.sealed';
    const at = (h, m) => Date.UTC(2026, 11, 7, h, m);
    const dayRec = (date, extra) => ({
      v: 1, date, tz_offset_min: 0, rev: 2, builtAt: 1, final: true, atLeast: false, steps: null, unknown_new_field: { a: 1 },
      totals: { moving_s: 600, still_s: 80000, gap_s: 0, distance_m: 1200 },
      byMode: { walk: { s: 600, m: 1200, trips: 1, hist: [[4, 300], [5, 300]] } },
      stays: [{ start: Date.UTC(2026, 11, 7, 0, 0), end: at(10, 0), place: 1, gaps: [{ start: at(5, 0), end: at(6, 0), reason: 'location_off', movement: null }] }, { start: at(10, 4), end: at(23, 0), place: 2, gaps: [] }],
      trips: [{ id: at(10, 0), start: at(10, 0), end: at(10, 4), mode_guess: 'walk', confidence: 0.8, mode_user: null, distance_m: 1200, moving_s: 600, mean_kmh: 7.2, p5_kmh: 4.1, p50_kmh: 4.9, p95_kmh: 5.9, gaps: [] }],
      ...extra,
    });
    const month = { v: 1, kind: 'hopmap-days', month: '2026-12', seq: 4, exportedAt: new Date().toISOString(), future_field: 1,
      days: [dayRec('2026-12-07', { atLeast: true, steps: 8412 }), dayRec('2026-12-06', { date: '2026-12-06', trips: [], stays: [], byMode: {}, totals: { moving_s: 0, still_s: 86000, gap_s: 0, distance_m: 0 } }), { ...dayRec('2026-12-05'), v: 2 }] };
    const parking = { v: 1, kind: 'parking', at: at(10, 1), lat: 48.85, lon: 2.35, accM: 8, tripStart: at(10, 0), manual: false, extra: true };
    const text = (sel) => js(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
    const NO_DAYS = 'This phone does not send day summaries';
    // the hidden test window does not run CSS transitions: freeze them so the contrast audit sees the final colours
    await js(`(() => { const st = document.createElement('style'); st.textContent = '*{transition:none!important}'; document.head.append(st); })()`);

    // absent: one plain line on both screens, no parking sign, nothing else
    await js(`document.getElementById('viewDays').click()`);
    await waitFor(`document.getElementById('daysView').textContent.includes(${JSON.stringify(NO_DAYS)})`, 'Days line without day summaries');
    await js(`document.getElementById('viewStats').click()`);
    await waitFor(`document.getElementById('statsView').textContent.includes(${JSON.stringify(NO_DAYS)})`, 'Stats line without day summaries');
    if (await js(`document.querySelectorAll('.parking-icon').length`)) throw new Error('parking sign shown without parking.sealed');
    ok('days/ and parking.sealed absent: one plain line on Days and Stats, no parking sign');

    // present: a month file (one day newer-version, ignored; unknown fields tolerated), an older-version month file, the parking record
    putFile(DAYS, await seal(JSON.stringify(month), passphrase));
    putFile(OLDER, await seal(JSON.stringify({ ...month, v: 2, month: '2026-11' }), passphrase));
    putFile(PARK, await seal(JSON.stringify(parking), passphrase));
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`document.querySelectorAll('.parking-icon').length === 1`, 'parking sign');
    await js(`document.querySelector('.parking-icon').click()`);
    await waitFor(`/Parked at (\\d\\d\\.\\d\\d )?\\d\\d:\\d\\d - 29\\d m from the phone position/.test((document.querySelector('.leaflet-popup-content') || {}).textContent || '')`, 'parking popup with the distance');
    ok('parking sign on the map, popup "Parked at HH:MM - N m from the phone position"');
    await js(`document.getElementById('viewDays').click()`);
    await waitFor(`!!document.querySelector('#daysView table.cal-grid')`, 'the Days tab opens on the calendar (V-OD a)');
    if ((await js(`[...document.querySelectorAll('#daysView .chip.on')].map((b) => b.textContent).join()`)) !== 'Calendar') throw new Error('Calendar chip not on by default');
    await js(`[...document.querySelectorAll('#daysView .chip')].find((b) => b.textContent === 'List').click()`);
    await waitFor(`document.querySelectorAll('#daysView .day-list .day-row').length === 2`, 'two day rows (the version-2 day and month file are ignored)');
    const rows = await js(`[...document.querySelectorAll('#daysView .day-list .day-row')].map((r) => r.textContent)`);
    if (!/at least 1\.2 km - 10 min in transit - 8,412 steps/.test(rows[0]) || !/No trip/.test(rows[1]) || /steps/.test(rows[1])) throw new Error('day rows: ' + JSON.stringify(rows));
    ok('Days list: newest first, "at least", steps only when present, v2 day and v2 file ignored');
    // V-U0: the activity colour is the shared palette (walk = #008662 on the light pages) and its text label is next to it
    const chip = await js(`(() => { const a = document.querySelector('#daysView .day-list .day-row .day-act'); return a ? { text: a.textContent, bg: getComputedStyle(a.querySelector('.act-chip')).backgroundColor } : null; })()`);
    if (!chip || !/^Walk /.test(chip.text) || chip.bg !== 'rgb(0, 134, 98)') throw new Error('day activity chip: ' + JSON.stringify(chip));
    ok('Days list: activity dot in the shared palette with its text label (Walk, #008662)');
    // V-U1: calendar of the Days tab (Dec 2026: 7 = a day with a walk, 6 = a recorded day without trip, 5 = the version-2 day, ignored so before the period)
    await js(`[...document.querySelectorAll('#daysView .chip')].find((b) => b.textContent === 'Calendar').click()`);
    await waitFor(`!!document.querySelector('#daysView table.cal-grid')`, 'calendar grid');
    const cal = await js(`(() => {
      const c = (d) => document.querySelector('#daysView [data-date="' + d + '"]');
      const off = [...document.querySelectorAll('#daysView .cal-cell')].find((x) => /^Sat 5 Dec/.test(x.getAttribute('aria-label') || ''));
      const dot = c('2026-12-07') && c('2026-12-07').querySelector('.cal-dot');
      return { title: document.querySelector('#daysView .days-date').textContent, label7: c('2026-12-07') && c('2026-12-07').getAttribute('aria-label'),
        dotColour: dot && getComputedStyle(dot).backgroundColor, dotSize: dot && dot.style.width, ring6: !!(c('2026-12-06') && c('2026-12-06').querySelector('.cal-ring')),
        label6: c('2026-12-06') && c('2026-12-06').getAttribute('aria-label'), off5: off ? { tag: off.tagName, dots: off.querySelectorAll('.cal-dot,.cal-ring').length, label: off.getAttribute('aria-label') } : null,
        legend: [...document.querySelectorAll('#daysView .cal-legend .day-act')].map((x) => x.textContent).slice(0, 6), tabStops: document.querySelectorAll('#daysView button.cal-cell[tabindex="0"]').length };
    })()`);
    if (cal.title !== 'December 2026' || !/Walk 10 min/.test(cal.label7 || '') || cal.dotColour !== 'rgb(0, 134, 98)' || cal.dotSize !== '8px') throw new Error('calendar day 7: ' + JSON.stringify(cal));
    if (!cal.ring6 || !/no trip/.test(cal.label6 || '')) throw new Error('calendar day 6 (recorded, no trip): ' + JSON.stringify(cal));
    if (!cal.off5 || cal.off5.tag === 'BUTTON' || cal.off5.dots !== 0 || !/outside the recorded period/.test(cal.off5.label)) throw new Error('calendar day 5 (not recorded): ' + JSON.stringify(cal.off5));
    if (cal.legend.join('|') !== 'Walk|Run|Bike|Vehicle|Public transport|Other' || cal.tabStops !== 1) throw new Error('calendar legend / tab stops: ' + JSON.stringify(cal));
    ok('calendar: December 2026, walk dot in the palette (8 px bucket for 10 min, label "Walk 10 min"), hollow ring for a recorded day without a trip, no mark for the day before the first summary (greyed), legend in slot order, one tab stop');
    // keyboard: arrows move over recorded days only; a click selects (day card), a second click opens the timeline
    await js(`document.querySelector('#daysView [data-date="2026-12-06"]').focus()`);
    await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))`);
    if ((await js(`document.activeElement.dataset.date`)) !== '2026-12-07') throw new Error('ArrowRight did not move to the next recorded day');
    await js(`document.activeElement.click()`);
    await waitFor(`!!document.querySelector('#daysView .cal-card') && /at least 1\\.2 km/.test(document.querySelector('#daysView .cal-card').textContent) && document.activeElement.dataset.date === '2026-12-07'`, 'day card under the grid, focus kept');
    if (process.env.E2E_CAL_SHOT) {
      win.showInactive(); await new Promise((r) => setTimeout(r, 1500));
      fs.writeFileSync(process.env.E2E_CAL_SHOT, (await win.webContents.capturePage()).toPNG());
    }
    const badC = await js(AUDIT);
    if (badC.length) throw new Error('contrast (Calendar): ' + JSON.stringify(badC.slice(0, 5)));
    await js(`document.activeElement.click()`);
    await waitFor(`/Place 1/.test(document.getElementById('daysView').textContent) && !!document.querySelector('#daysView .days-nav')`, 'timeline after the second click');
    await js(`[...document.querySelectorAll('#daysView .days-nav .mini')].find((b) => /Days$/.test(b.textContent)).click()`);
    await waitFor(`!!document.querySelector('#daysView table.cal-grid')`, 'back on the calendar');
    await js(`[...document.querySelectorAll('#daysView .chip')].find((b) => b.textContent === 'List').click()`);
    await waitFor(`document.querySelectorAll('#daysView .day-list .day-row').length === 2`, 'back on the list');
    ok('calendar: arrows skip unrecorded days, click = day card (focus kept), second click = timeline, contrast audit passes');
    await js(`document.querySelector('#daysView .day-list .day-row').click()`);
    await waitFor(`/Place 1/.test(document.getElementById('daysView').textContent) && /Place 2/.test(document.getElementById('daysView').textContent)`, 'day timeline');
    await js(`document.querySelector('#daysView .day-row.trip').click()`);
    await waitFor(`!!document.querySelector('#daysView .trip-card')`, 'trip card');
    const card = await text('#daysView .trip-card');
    if (!/Walk\? 10:00 - 10:04/.test(card) || !/Guessed by the phone/.test(card) || /confidence|max/i.test(card)) throw new Error('trip card: ' + card);
    if (/Not recorded/.test(await text('#daysView')) || (await js(`document.querySelectorAll('#daysView .day-row.gap').length`)) !== 0) throw new Error('a gap row is drawn (V-OD b)');
    await new Promise((r) => setTimeout(r, 500)); // let the tab colour transition end
    const badD = await js(AUDIT);
    if (badD.length) throw new Error('contrast (Days): ' + JSON.stringify(badD.slice(0, 5)));
    await js(`[...document.querySelectorAll('#daysView .trip-card button')].find((b) => b.textContent === 'Show on map').click()`);
    await waitFor(`!document.getElementById('mapWrap').hidden && /5 of 5 trace point\\(s\\) in this range/.test(document.getElementById('rangeInfo').textContent)`, 'trip shown on the map');
    ok('day timeline, trip card, "Show on map" restricts the map to the trip');
    await js(`document.getElementById('rangeAll').click()`);

    await js(`document.getElementById('viewStats').click()`);
    await waitFor(`/Last \\d+ days/.test(document.getElementById('statsView').textContent) && /Walk/.test(document.getElementById('statsView').textContent)`, 'stats rows');
    await js(`document.querySelector('#statsView .day-row.stat').click()`);
    const st = await text('#statsView');
    if (!/Typical \d+ km\/h - Fast \d+ km\/h - Slow \d+ km\/h/.test(st) || /max/i.test(st) || !/at least/.test(st) || !/Steps/.test(st)) throw new Error('stats: ' + st);
    await new Promise((r) => setTimeout(r, 500));
    const badS = await js(AUDIT);
    if (badS.length) throw new Error('contrast (Stats): ' + JSON.stringify(badS.slice(0, 5)));
    const bar = await js(`getComputedStyle(document.querySelector('#statsView .stats-bar')).backgroundColor`);
    if (bar !== 'rgb(0, 134, 98)') throw new Error('stats bar colour: ' + bar);
    ok('Stats: period label, "at least", typical / fast / slow, steps, no maximum; the walk bar uses the palette');
    await js(`document.getElementById('viewMap').click()`);

    // absent again: the phone switched both off (files deleted): the line comes back and the sign goes away
    files.delete(DAYS); files.delete(OLDER); files.delete(PARK);
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`document.querySelectorAll('.parking-icon').length === 0`, 'parking sign removed');
    await js(`document.getElementById('viewDays').click()`);
    await waitFor(`document.getElementById('daysView').textContent.includes(${JSON.stringify(NO_DAYS)})`, 'line back after deletion');
    await js(`document.getElementById('viewMap').click()`);
    ok('files deleted: the line is back, the parking sign is gone');
  }

  // V-F7: "Request position now": the sealed watch.req the phone can open, the answer read with a conditional GET, delete on stop.
  {
    const DEV = 'mydevice', WREQ = 'HopMap/solo/mydevice/watch.req', SEALED_STATUS = 'HopMap/solo/mydevice/status.sealed';
    await waitFor(`!document.getElementById('phoneStatus').hidden`, 'status box');
    // V-ST1: no permanent status line; the sentence is read from the popup of the touched marker (a click opens it, a second click closes it again)
    if (await js(`!!document.getElementById('statusSentence')`)) throw new Error('a permanent status line is still there');
    await js(`window.__sentence = () => { for (const el of document.querySelectorAll('.frog-icon')) { el.click(); const p = document.querySelector('.leaflet-popup-content .popup-status'); const txt = p ? p.textContent : ''; el.click(); if (txt) return txt; } return ''; }; window.__badge = () => { const b = document.querySelector('.frog-badge'); return b ? { text: b.getAttribute('aria-label'), title: b.title } : null; }; true`);
    if (files.has(WREQ)) throw new Error('watch.req written before any request');
    // V-F9: a phone without status.sealed: "Last seen", nothing else, no warning colour
    await waitFor(`/Last seen .*does not announce its status/.test(window.__sentence())`, 'old-phone sentence');
    if (await js(`!!window.__badge()`)) throw new Error('old phone shown with a warning badge');
    ok('old phone (no status.sealed): "Last seen" in the popup only, no "phone dead", no badge');
    const markers0 = await js(`document.querySelectorAll('.leaflet-marker-icon').length`);
    await js(`document.getElementById('watchBtn').click()`);
    await waitFor(`/Request sent at/.test(document.getElementById('watchLine').textContent)`, 'request sent line');
    if (!files.has(WREQ)) throw new Error('watch.req not written');
    const req = phoneOpenWatch(files.get(WREQ).body, 1, DEV, passphrase);
    if (req.v !== 1 || req.kind !== 'watch' || req.from !== 'viewer' || req.expiresAt - req.issuedAt !== 600000 || !/^[0-9a-f]{32}$/.test(req.req)) throw new Error('bad request: ' + JSON.stringify(req));
    if (Math.abs(req.issuedAt - Date.now()) > 60000) throw new Error('issuedAt not now');
    if (!/first answer can take a few minutes/.test(await js(`document.getElementById('watchLine').textContent`))) throw new Error('no slow-answer notice');
    ok('request: watch.req sealed (HKDF + AES-GCM), opens on the phone side, lease 10 min, "first answer can take a few minutes"');

    // the phone answers with a fresh fix; Refresh asks for a status read now
    const now = Date.now();
    const answer = { v: 1, kind: 'status', seq: 1, at: now, state: 'still', stillSince: now - 3600000, declaredMs: 1800000, nextNewsBy: now + 1800000 + 1350000, mode: 'watched', reason: 'none',
      watch: { req: req.req, state: 'active', until: now + 600000, answeredAt: now }, fix: { t: now, lat: 48.9, lon: 2.4, accM: 5 } };
    files.set('HopMap/solo/mydevice/status.sealed', { body: phoneSealWatch(2, answer, DEV, passphrase), mtime: new Date() }); addDirs('HopMap/solo/mydevice');
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Answered at/.test(document.getElementById('watchLine').textContent)`, 'answered line');
    await waitFor(`document.querySelectorAll('.leaflet-marker-icon').length > ${markers0}`, 'fresh position marker');
    ok('answer: status.sealed read, "Answered at", the fresh position is drawn');

    // conditional GET: the second read sends If-None-Match and gets a 304
    const before304 = davStats.status304;
    await new Promise((r) => setTimeout(r, 4500));
    await js(`document.getElementById('refreshBtn').click()`);
    for (let i = 0; i < 50 && davStats.status304 === before304; i++) await new Promise((r) => setTimeout(r, 100));
    if (davStats.status304 === before304) throw new Error('status.sealed not read with If-None-Match (no 304 seen)');
    ok('status.sealed read with a conditional GET (304 seen)');

    // V-F9: the sentence under the position, announced quiet period, then a reported problem (warning, marker dimmed), then back to normal
    await waitFor(`/^Here, still since ${clockPattern(answer.stillSince)} \\(status sent \\d\\d:\\d\\d\\)\\.$/.test(window.__sentence())`, 'still sentence');
    if (await js(`!!window.__badge()`)) throw new Error('announced quiet period shown with a warning badge');
    ok('announced quiet period: "Here, still since ... (status sent ...)" in the popup, no badge');
    let sent; // the last status of the phone
    const sendStatus = async (extra) => {
      const t0 = Date.now();
      seq += 1;
      sent = { v: 1, kind: 'status', seq, at: t0, state: 'still', stillSince: t0 - 600000, declaredMs: 1800000, nextNewsBy: t0 + 3150000, mode: 'normal', reason: 'still', ...extra };
      files.set(SEALED_STATUS, { body: phoneSealWatch(2, sent, DEV, passphrase), mtime: new Date() });
      await new Promise((r) => setTimeout(r, 4500));
      await js(`document.getElementById('refreshBtn').click()`);
    };
    let seq = 1;
    await sendStatus({ reason: 'location_off', reasonSince: Date.now() - 300000 });
    await waitFor(`/^Location is switched off on this phone since/.test(window.__sentence())`, 'location off sentence');
    if (!(await js(`!!window.__badge()`))) throw new Error('reported problem without the warning badge');
    await waitFor(`!!document.querySelector('.frog-icon.not-current')`, 'dimmed marker');
    ok('reported problem (location off): own sentence, warning tone, the last position is dimmed as not current');
    await sendStatus({ reason: 'last_gasp', gasp: 'battery_low', battery: { pct: 14, charging: false } });
    await waitFor(`/battery low \\(about 14 %\\)/.test(window.__sentence())`, 'last gasp sentence');
    ok('last gasp (battery low) sentence');
    // upload_failing (phone STATUS-REPORT.md): warning tone, own sentence per detail, never "no network", position dimmed
    await sendStatus({ reason: 'upload_failing', detail: 'corrupt', reasonSince: Date.now() - 300000 });
    await waitFor(`/^Uploads have been failing since .*a history file on the server is damaged/.test(window.__sentence())`, 'upload failing (corrupt) sentence');
    if (!(await js(`!!window.__badge()`))) throw new Error('upload_failing without the warning badge');
    await waitFor(`!!document.querySelector('.frog-icon.not-current')`, 'dimmed marker (upload failing)');
    await sendStatus({ reason: 'upload_failing', detail: 'future-value', reasonSince: Date.now() - 300000 });
    await waitFor(`/^Uploads have been failing since ${clockPattern(sent.reasonSince)}; positions are kept on the phone/.test(window.__sentence())`, 'upload failing plain sentence');
    ok('upload_failing: own sentence (corrupt, then an unknown detail gives the plain one), warning tone, position dimmed');
    // MV4 no_gps_fix: state unknown, warning tone, position not necessarily current
    await sendStatus({ state: 'unknown', reason: 'no_gps_fix', reasonSince: Date.now() - 300000 });
    await waitFor(`/^No GPS signal since ${clockPattern(sent.reasonSince)}: the phone only gets coarse positions, so the movement is unknown/.test(window.__sentence())`, 'no GPS signal sentence');
    if (!(await js(`!!window.__badge()`))) throw new Error('no_gps_fix without the warning badge');
    await waitFor(`!!document.querySelector('.frog-icon.not-current')`, 'dimmed marker (no GPS signal)');
    ok('no_gps_fix: own sentence, warning tone, position dimmed as not current');
    // ST1: a late status (past nextNewsBy): "Probably here, ...", the badge says so, the position is dimmed
    await sendStatus({ nextNewsBy: Date.now() - 600000, lastFixSrc: 'gps' });
    await waitFor(`/^Probably here, still since ${clockPattern(sent.stillSince)}; last check \\d\\d:\\d\\d\\.$/.test(window.__sentence()) && !!document.querySelector('.frog-icon.not-current')`, 'late sentence');
    if (!/^Warning: Probably here/.test((await js(`window.__badge()`) || {}).text || '')) throw new Error('late status: the badge has no accessible text');
    ok('late status: "Probably here ... last check ...", warning badge with its text, position dimmed');
    await sendStatus({ lastFixSrc: 'gps' });
    await waitFor(`/^Here, still since ${clockPattern(sent.stillSince)} \\(status sent \\d\\d:\\d\\d, last fix GPS\\)\\.$/.test(window.__sentence())`, 'fresh sentence with the source');
    ok('fresh status with lastFixSrc: the source is named');
    await sendStatus({});
    await waitFor(`/^Here, still since/.test(window.__sentence()) && !document.querySelector('.frog-icon.not-current') && !window.__badge()`, 'back to normal');
    ok('problem over: normal sentence, marker back to normal');
    // an old, replayed status (lower seq) is ignored
    const keep = files.get(SEALED_STATUS);
    files.set(SEALED_STATUS, { body: phoneSealWatch(2, { v: 1, kind: 'status', seq: 1, at: Date.now(), state: 'still', declaredMs: 1800000, nextNewsBy: Date.now() + 3150000, mode: 'normal', reason: 'location_off' }, DEV, passphrase), mtime: new Date() });
    await new Promise((r) => setTimeout(r, 4500));
    await js(`document.getElementById('refreshBtn').click()`);
    await new Promise((r) => setTimeout(r, 1500));
    if (!/^Here, still since/.test(await js(`window.__sentence()`))) throw new Error('a replayed lower seq was shown');
    files.set(SEALED_STATUS, keep);
    ok('replayed status with a lower seq ignored');

    // stop: watch.req deleted
    await js(`document.getElementById('watchBtn').click()`);
    for (let i = 0; i < 50 && files.has(WREQ); i++) await new Promise((r) => setTimeout(r, 100));
    if (files.has(WREQ)) throw new Error('watch.req not deleted on stop');
    await waitFor(`/withdrawn/.test(document.getElementById('watchLine').textContent)`, 'withdrawn line');
    ok('stop: watch.req deleted');
    files.delete(SEALED_STATUS);
  }

  // Colour hops by activity: one colour per phone by default, one per activity label of the phone when switched on.
  const hopColours = () => js(`[...new Set([...document.querySelectorAll('.leaflet-overlay-pane path[stroke-dasharray]')].map((e) => e.getAttribute('stroke')))].sort()`);
  const before = await hopColours();
  await js(`document.getElementById('motionColorToggle').click()`);
  await waitFor(`!document.getElementById('motionLegend').hidden`, 'motion legend');
  const during = await hopColours();
  if (before.length !== 1 || during.length < 2) throw new Error('hop colours: ' + JSON.stringify({ before, during }));
  await js(`document.getElementById('motionColorToggle').click()`);
  await waitFor(`document.getElementById('motionLegend').hidden`, 'motion legend hidden');
  ok('colour hops by activity: ' + before.length + ' colour by default, ' + during.length + ' when on');

  // PHASES v1 (V-C3, V-C5): the Phases tab lists the phone's phases (runs of phase_id), with no numbers computed here;
  // an older trace says so in one line, hides the colour toggle and shows no activity line.
  {
    await js(`document.getElementById('viewPhases').click()`);
    await waitFor(`/2 phase\\(s\\)/.test(document.getElementById('phasesView').textContent)`, 'two phases from the phone');
    const txt = await js(`document.getElementById('phasesView').textContent`);
    if (!/walk/.test(txt) || !/vehicle/.test(txt) || !/confidence 80 %/.test(txt) || !/refined/.test(txt)) throw new Error('phase cards: ' + txt);
    if (/km\/h|Medians|motion check|distance/.test(txt)) throw new Error('the Phases tab shows a number the viewer computed: ' + txt);
    if (await js(`document.getElementById('motionColorToggle').hidden`)) throw new Error('colour toggle hidden on a labelled trace');
    await js(`document.getElementById('viewMap').click()`);
    ok('Phases tab: the 2 phases of the phone (walk, vehicle), no computed numbers');

    putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(traceOld(5), passphrase));
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Trace 5 pt\\(s\\)/.test(document.getElementById('davStatus').textContent) && document.getElementById('motionColorToggle').hidden`, 'old trace: colour toggle hidden');
    await js(`document.getElementById('viewPhases').click()`);
    await waitFor(`/no phases from the app \\(recorded by an older version\\)/.test(document.getElementById('phasesView').textContent)`, 'one-line note on the Phases tab');
    if (await js(`document.querySelectorAll('#phasesView .phase-step').length`)) throw new Error('phases built from an old trace');
    if (!(await js(`!!document.getElementById('noPhasesDock')`))) throw new Error('no note in the dock');
    await js(`document.getElementById('viewMap').click()`);
    putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(5), passphrase));
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Trace 5 pt\\(s\\)/.test(document.getElementById('davStatus').textContent) && !document.getElementById('motionColorToggle').hidden`, 'labelled trace again');
    ok('old trace: one-line note, no phases, colour toggle hidden; labelled trace restored');
  }

  // V-U3: find a moment. The 5 filtered points are one minute apart from 10:00 to 10:04 UTC (the control works in the local zone).
  {
    const loc = `(ms) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 19); }`;
    const utc = (h, m, sec = 0) => 'Date.UTC(2026, 11, 7, ' + h + ', ' + m + ', ' + sec + ')';
    const ask = async (ms, withSeconds) => {
      await js(`(() => { const loc = ${loc}; const i = document.getElementById('momentInput'); const v = loc(${ms}); i.value = ${withSeconds ? 'v' : 'v.slice(0, 16)'}; })()`);
      await js(`document.getElementById('momentBtn').click()`);
    };
    const info = () => js(`document.getElementById('momentInfo').textContent`);
    const bounds = await js(`(() => { const loc = ${loc}; const i = document.getElementById('momentInput'); return { min: i.min, max: i.max, off: i.disabled, minOk: i.min === loc(${utc(10, 0)}).slice(0, 16), maxOk: i.max === loc(${utc(10, 4)}).slice(0, 16) }; })()`);
    if (bounds.off || !bounds.minOk || !bounds.maxOk) throw new Error('find a moment: min and max must be the displayed period: ' + JSON.stringify(bounds));
    await ask(utc(10, 2), false);
    await waitFor(`/A point was recorded exactly then\\./.test(document.getElementById('momentInfo').textContent) && [...document.querySelectorAll('.leaflet-popup-content')].some((e) => /^Point #3, /.test(e.textContent))`, 'exact moment answered with a popup');
    const pop = await js(`[...document.querySelectorAll('.leaflet-popup-content')].map((e) => e.textContent).find((x) => /^Point #3, /.test(x)) || ''`);
    if (!/^Point #3, /.test(pop) || !/exactly then/.test(pop)) throw new Error('moment popup: ' + pop);
    if (!/Filtered point 3\/5/.test(await js(`document.getElementById('pointInfo').textContent`))) throw new Error('the point panel must show point 3 of 5');
    await ask(utc(10, 2, 20), true);
    await waitFor(`/The closest point is under 1 min after what you asked\\./.test(document.getElementById('momentInfo').textContent) || /The closest point is under 1 min before what you asked\\./.test(document.getElementById('momentInfo').textContent)`, 'closest point with the time difference');
    await ask(utc(10, 20), false);
    await waitFor(`/outside the period shown/.test(document.getElementById('momentInfo').textContent)`, 'refusal outside the period');
    await js(`document.getElementById('momentInput').value = ''`);
    await js(`document.getElementById('momentBtn').click()`);
    if ((await info()) !== 'Enter a day and a time.') throw new Error('empty input: ' + (await info()));
    ok('find a moment: min and max = the displayed period, exact point with popup and point panel, time difference, refusal outside the period, empty input');
  }

  // Date range filter: from 10:03 UTC keeps 2 of the 5 trace points (1 min apart); "All" restores them.
  await js(`(() => {
    const d = new Date(Date.UTC(2026, 11, 7, 10, 3));
    const i = document.getElementById('rangeFrom');
    i.value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    i.dispatchEvent(new Event('change'));
  })()`);
  await waitFor(`/^2 of 5 trace point/.test(document.getElementById('rangeInfo').textContent)`, 'date range applied');
  await js(`document.getElementById('rangeAll').click()`);
  await waitFor(`document.getElementById('rangeInfo').hidden`, 'date range reset');
  ok('date range filter: 2 of 5 points, then All');

  // V-U3: an empty displayed period disables the control and says why
  await js(`(() => {
    const d = new Date(Date.UTC(2026, 11, 7, 12, 0));
    const i = document.getElementById('rangeFrom');
    i.value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    i.dispatchEvent(new Event('change'));
  })()`);
  await waitFor(`document.getElementById('momentInput').disabled && document.getElementById('momentBtn').disabled && document.getElementById('momentInfo').textContent === 'No point recorded in this period'`, 'find a moment disabled on an empty period');
  await js(`document.getElementById('rangeAll').click()`);
  await waitFor(`!document.getElementById('momentInput').disabled`, 'find a moment enabled again');
  ok('find a moment: empty period disables the control with "No point recorded in this period", enabled again with All');

  // Second phone on the same account: its own key, both stay paired.
  const selectDevice = (v) => js(`(() => { const e = document.getElementById('deviceSelect'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change')); })()`);
  const status = () => js(`document.getElementById('davStatus').textContent`);
  const animalOf = (dir) => js(`(document.querySelector('.dev-row[data-dir="${dir}"] svg') || {}).innerHTML`);
  const firstAnimal = await animalOf('HopMap/solo/mydevice');
  if (!firstAnimal) throw new Error('first phone has no animal in the Phones list');
  const s3 = await beginPairing();
  const second = await phoneResponse(s3);
  await waitFor(`!!document.getElementById('pairSas')`, 'second phone SAS');
  putFile('HopMap/solo/phone2/keystore.sealed.viewer', await seal(trace(4), Pair.passphraseOf(second.P)));
  await waitFor(`/Paired/.test(document.getElementById('pairModalBody').textContent)`, 'second phone paired', 90000);
  await js(`document.getElementById('pairModalClose').click()`);
  await waitFor(`document.getElementById('pairModal').hidden && /Trace 4 pt/.test(document.getElementById('davStatus').textContent)`, 'second phone trace shown');
  await selectDevice('HopMap/solo/mydevice');
  await waitFor(`/Trace 5 pt/.test(document.getElementById('davStatus').textContent)`, 'first phone still opens');
  await selectDevice('HopMap/solo/aaaa-other');
  await waitFor(`/not paired with/.test(document.getElementById('davStatus').textContent)`, 'unpaired phone message');
  ok('several phones: second pairing keeps the first, an unpaired phone is not shown');

  // Both keys survive a reload (v3 keychain format).
  win.webContents.reload();
  await new Promise((r) => win.webContents.once('did-finish-load', r));
  await waitFor(`/Trace 4 pt/.test((document.getElementById('davStatus')||{}).textContent)`, 'latest phone after reload');
  await selectDevice('HopMap/solo/mydevice');
  await waitFor(`/Trace 5 pt/.test(document.getElementById('davStatus').textContent)`, 'first phone after reload');
  ok('several phones: both keys reopened after a reload');

  // Both phones on the map at once, each with its own animal; the eye hides one or the other.
  const frogs = () => js(`document.querySelectorAll('.frog-icon').length`);
  await waitFor(`document.querySelectorAll('.dev-row').length === 2`, 'two phones listed');
  await waitFor(`document.querySelectorAll('.frog-icon').length === 2`, 'both phones drawn');
  const designs = await js(`[...document.querySelectorAll('.frog-icon svg')].map((e) => e.innerHTML)`);
  if (designs.length !== 2 || designs[0] === designs[1]) throw new Error('the two phones have the same marker design');
  const eye = (dir) => js(`document.querySelector('.dev-row[data-dir="${dir}"] .dev-eye').click()`);
  await eye('HopMap/solo/phone2');
  await waitFor(`document.querySelectorAll('.frog-icon').length === 1`, 'phone2 hidden');
  await eye('HopMap/solo/mydevice');
  await waitFor(`document.querySelectorAll('.frog-icon').length === 0`, 'both hidden');
  await eye('HopMap/solo/phone2');
  await eye('HopMap/solo/mydevice');
  await waitFor(`document.querySelectorAll('.frog-icon').length === 2`, 'both shown again');
  await js(`document.getElementById('advancedMenu').open = true`);
  const bad2 = await js(AUDIT);
  if (bad2.length) throw new Error('contrast (two phones view):\n  ' + bad2.join('\n  '));
  ok('contrast audit: two-phone view (Phones list, folders, point info, Advanced) passes WCAG AA');
  await js(`document.getElementById('advancedMenu').open = false`);
  if (process.env.E2E_SHOT) { // optional: screenshot of the two-phone view
    win.setSize(1400, 850); win.showInactive();
    await new Promise((r) => setTimeout(r, 2500));
    fs.writeFileSync(process.env.E2E_SHOT, (await win.webContents.capturePage()).toPNG());
  }
  if ((await animalOf('HopMap/solo/mydevice')) !== firstAnimal) throw new Error('the first phone changed animal after pairing a second one');
  if ((await animalOf('HopMap/solo/phone2')) === firstAnimal) throw new Error('both phones share one animal');
  ok('several phones: both on the map with different animals, hide/show per phone, animals stay put');

  // V-I1b: a phone with no name sent is never shown by its folder path; the owner can name it, and the name sticks.
  const rowName = (dir) => js(`document.querySelector('.dev-row[data-dir="${dir}"] .dev-txt b').textContent`);
  const optName = (dir) => js(`[...document.querySelectorAll('#deviceSelect option')].find((o) => o.value === ${JSON.stringify(dir)}).textContent`);
  const n2 = await rowName('HopMap/solo/phone2');
  if (/HopMap\/|solo\//.test(n2) || !/^Phone \(id phon\)$/.test(n2)) throw new Error('unnamed phone label: ' + n2);
  if (/HopMap\/solo/.test(await optName('HopMap/solo/aaaa-other'))) throw new Error('folder picker shows a folder path');
  await js(`document.querySelector('.dev-row[data-dir="HopMap/solo/phone2"] .dev-rename').click()`);
  await waitFor(`!document.getElementById('renameForm').hidden`, 'rename form open');
  await js(`(() => { const i = document.getElementById('renameInput'); i.value = 'Anna phone'; document.getElementById('renameForm').requestSubmit(); })()`);
  await waitFor(`document.querySelector('.dev-row[data-dir="HopMap/solo/phone2"] .dev-txt b').textContent === 'Anna phone'`, 'renamed in the Phones list');
  if (!/^Anna phone/.test(await optName('HopMap/solo/phone2'))) throw new Error('renamed phone not in the folder picker');
  if ((await rowName('HopMap/solo/mydevice')) === 'Anna phone') throw new Error('rename leaked to the other phone');
  ok('device name: unnamed phone shows "Phone (id xxxx)" never a path; owner rename shows in the Phones list and the folder picker');

  // V-I1c: the phone deleted its viewer copy (Delete all my trace on a build that deletes it): no old points stay on
  // screen, the pairing is kept, and the trace comes back when the phone uploads a copy again.
  {
    const P2 = 'HopMap/solo/phone2/keystore.sealed.viewer';
    await selectDevice('HopMap/solo/phone2');
    await waitFor(`/Trace 4 pt/.test(document.getElementById('davStatus').textContent)`, 'phone2 shown before its copy is deleted');
    files.delete(P2);
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/removed its copy of the trace/.test(document.getElementById('davStatus').textContent)`, 'deleted copy says so');
    await waitFor(`document.querySelectorAll('.frog-icon').length === 1`, 'the deleted phone is no longer drawn (only the other phone)');
    if (!(await js(`!!document.querySelector('[data-dir="HopMap/solo/phone2"]')`))) throw new Error('pairing lost after the copy was deleted');
    putFile(P2, await seal(trace(4), Pair.passphraseOf(second.P)));
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/Trace 4 pt/.test(document.getElementById('davStatus').textContent)`, 'trace back after a new copy');
    ok('phone deleted its viewer copy: no old points shown, pairing kept, trace back with the next copy');
  }

  // Hiding one phone while another one is still opening (the owner's "mix in traces"): the previously selected phone's
  // layers must not stay on screen as if they belonged to the new selection, and each eye hides exactly its own phone.
  {
    const frogCount = () => js(`document.querySelectorAll('.frog-icon').length`);
    const eyeOf = (dir) => js(`document.querySelector('.dev-row[data-dir="${dir}"] .dev-eye').click()`);
    await selectDevice('HopMap/solo/phone2');
    await waitFor(`/Trace 4 pt/.test(document.getElementById('davStatus').textContent)`, 'phone2 selected before the mix test');
    await waitFor(`document.querySelectorAll('.frog-icon').length === 2`, 'both phones drawn before the mix test');
    // the first phone uploads a new copy (new size) and its opening takes 6 s; the viewer learns about it by a refresh
    putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(6), passphrase));
    davStats.sealedDelayMs = 6000;
    await js(`document.getElementById('refreshBtn').click()`);
    await new Promise((r) => setTimeout(r, 1500));
    await selectDevice('HopMap/solo/mydevice'); // joins the slow opening
    // while it opens: only phone2 is on the map (as an overlay, from its cached copy), not as the selected trace
    await waitFor(`document.querySelectorAll('.frog-icon').length === 1`, 'while the new phone opens only the other phone is drawn', 4000);
    await eyeOf('HopMap/solo/phone2');
    await waitFor(`document.querySelectorAll('.frog-icon').length === 0`, 'hiding phone2 while the other opens leaves nothing of phone2 on the map', 4000);
    await waitFor(`/Trace 6 pt/.test(document.getElementById('davStatus').textContent)`, 'new phone opened', 30000);
    if ((await frogCount()) !== 1) throw new Error('after the open: only the selected phone should be drawn, got ' + (await frogCount()));
    await eyeOf('HopMap/solo/phone2');
    await waitFor(`document.querySelectorAll('.frog-icon').length === 2`, 'phone2 shown again');
    davStats.sealedDelayMs = 0;
    putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(5), passphrase)); // as before for the next steps
    ok('hiding one phone while another opens: no stale layer of the previous selection, each eye hides its own phone');
  }

  // V-I5: the phone list is built from the folders on the server. A folder without a pairing is "not paired" with a Pair
  // action (never a tick); a saved pairing whose folder is gone is shown once as "No longer on the server" and does not
  // count as paired; the Advanced > Phones diagnostic says so line by line.
  {
    const rows = () => js(`document.querySelectorAll('.dev-row').length`);
    await waitFor(`!!document.querySelector('.dev-extra[data-dir="HopMap/solo/aaaa-other"] .dev-pair')`, 'unpaired folder has a Pair action');
    const optText = await js(`[...document.querySelectorAll('#deviceSelect option')].find((o) => o.value === 'HopMap/solo/aaaa-other').textContent`);
    if (/✔/.test(optText) || !/not paired/.test(optText)) throw new Error('unpaired folder shown as paired: ' + optText);
    if ((await rows()) !== 2) throw new Error('only the two paired phones are .dev-row, got ' + (await rows()));
    // a folder with no viewer copy (the dev phone) is simply not paired
    putFile('HopMap/solo/cccc-dev/pos.bin', 'mls');
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/not paired/.test((document.querySelector('.dev-extra[data-dir="HopMap/solo/cccc-dev"]') || {}).textContent || '')`, 'a folder without viewer copy is "not paired"');
    // phone2's folder is deleted on the server while its key is still saved
    const kept = new Map([...files].filter(([k]) => k.startsWith('HopMap/solo/phone2/')));
    for (const k of kept.keys()) files.delete(k);
    dirs.delete('HopMap/solo/phone2');
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`/No longer on the server/.test((document.querySelector('.dev-extra[data-dir="HopMap/solo/phone2"]') || {}).textContent || '')`, 'a pairing without folder says "No longer on the server"');
    if (!(await js(`!!document.querySelector('.dev-extra[data-dir="HopMap/solo/phone2"] .dev-forget')`))) throw new Error('no Forget button for a gone phone');
    if ((await rows()) !== 1) throw new Error('the gone phone must not stay a paired row, got ' + (await rows()));
    if (await js(`[...document.querySelectorAll('#deviceSelect option')].some((o) => o.value === 'HopMap/solo/phone2')`)) throw new Error('the gone phone is still in the folder picker');
    const diag = await js(`document.getElementById('phonesDiag').textContent`);
    if (!/phone2\s+state=gone\s+pairing=yes/.test(diag) || !/aaaa-oth\s+state=not_paired\s+pairing=no/.test(diag)) throw new Error('diagnostic lines: ' + diag);
    // the folder comes back: paired again, nothing was forgotten
    for (const [k, v] of kept) files.set(k, v);
    addDirs('HopMap/solo/phone2');
    await js(`document.getElementById('refreshBtn').click()`);
    await waitFor(`document.querySelectorAll('.dev-row').length === 2`, 'phone2 paired again when its folder is back');
    files.delete('HopMap/solo/cccc-dev/pos.bin'); dirs.delete('HopMap/solo/cccc-dev');
    ok('phones list: unpaired folder = "not paired" + Pair, no copy = not paired, pairing without folder = "No longer on the server" (not paired, not in the picker), diagnostic lines');
  }

  // Forget one phone: the other stays paired.
  await selectDevice('HopMap/solo/phone2');
  await waitFor(`/Trace 4 pt/.test(document.getElementById('davStatus').textContent)`, 'phone2 selected');
  await js(`document.getElementById('forgetDeviceBtn').click()`);
  await waitFor(`/Key of this phone removed/.test(document.getElementById('davStatus').textContent)`, 'forget this phone');
  await waitFor(`/Trace 5 pt/.test(document.getElementById('davStatus').textContent)`, 'back on the first phone');
  ok('several phones: "Forget this phone" removes one key only');

  // Phone re-paired with another desktop: the copy is sealed with a different key.
  putFile('HopMap/solo/mydevice/keystore.sealed.viewer', await seal(trace(3), 'another-desktop-key'));
  await js(`document.getElementById('refreshBtn').click()`);
  await waitFor(`/no longer opens/.test(document.getElementById('davStatus').textContent)`, 'wrong-key message');
  ok('unhappy path: key no longer opens the file → clear message');

  // UPLOAD-LAYOUT 5.1 rule 3: a missing viewer copy is NOT an unpair (delete-all keeps the pairing): key kept.
  files.delete('HopMap/solo/mydevice/keystore.sealed.viewer');
  await js(`document.getElementById('refreshBtn').click()`);
  await waitFor(`/removed its copy of the trace/.test(document.getElementById('davStatus').textContent)`, 'missing-copy message');
  if (!fs.existsSync(path.join(tmp, 'account.sealed'))) throw new Error('key dropped on a missing copy');
  ok('missing viewer copy → "copy is missing", the key is kept (no auto-forget on a 404)');

  // Rule 2: a marker left by an earlier pairing (sealed with another P) is ignored.
  putFile('HopMap/solo/mydevice/viewer-unpaired.sealed', await seal(JSON.stringify({ v: 1, kind: 'hopmap-viewer-unpaired', unpairedAt: new Date().toISOString() }), 'an-earlier-pairing-key'));
  await js(`document.getElementById('refreshBtn').click()`);
  await waitFor(`/removed its copy of the trace/.test(document.getElementById('davStatus').textContent)`, 'leftover marker ignored');
  await new Promise((r) => setTimeout(r, 1500));
  if (!fs.existsSync(path.join(tmp, 'account.sealed'))) throw new Error('key dropped on a leftover marker');
  ok('unpair marker of an earlier pairing → ignored, key kept');

  // Rule 1: the phone unpaired this desktop: viewer-unpaired.sealed sealed with the current P.
  putFile('HopMap/solo/mydevice/viewer-unpaired.sealed', await seal(JSON.stringify({ v: 1, kind: 'hopmap-viewer-unpaired', unpairedAt: new Date(Date.now() + 1000).toISOString() }), passphrase));
  await js(`document.getElementById('refreshBtn').click()`);
  await waitFor(`/its data was removed/.test(document.getElementById('davStatus').textContent)`, 'unpaired message');
  await waitFor(`!document.getElementById('pairHint').hidden`, 'pairing offered again');
  if (fs.existsSync(path.join(tmp, 'account.sealed'))) throw new Error('key left after the phone unpaired');
  ok('unpair marker sealed with the current key → viewer forgets that phone by itself and offers pairing');

  // Forget saved account → keychain files removed, warning back.
  await js(`document.getElementById('forgetSecretBtn').click()`);
  await waitFor(`/Saved account forgotten/.test(document.getElementById('davStatus').textContent)`, 'forgotten');
  if (fs.existsSync(path.join(tmp, 'account.sealed')) || fs.existsSync(path.join(tmp, 'webdav.sealed'))) throw new Error('keychain files left after Forget');
  ok('"Forget saved account" removes the key and the login');
  // ---- unhappy paths (pairing modal) ----
  const closeModal = async () => {
    await js(`document.getElementById('pairModalClose').click()`);
    await waitFor(`document.getElementById('pairModal').hidden`, 'modal closed');
  };

  // Tampered response from a "phone": refused, clear failure, nothing paired.
  let s2 = await beginPairing();
  await phoneResponse(s2, { tamper: true });
  await waitFor(`/Pairing failed/.test(document.getElementById('pairModalBody').textContent)`, 'tampered response refused');
  await closeModal();
  if (fs.existsSync(path.join(tmp, 'account.sealed'))) throw new Error('a key was stored after a tampered response');
  ok('unhappy path: tampered response refused, nothing stored');

  // "Codes differ": the user aborts at the SAS step.
  s2 = await beginPairing();
  await phoneResponse(s2);
  await waitFor(`!!document.getElementById('pairSasMismatch')`, 'SAS step');
  await js(`document.getElementById('pairSasMismatch').click()`);
  await waitFor(`/codes did not match/.test(document.getElementById('pairModalBody').textContent)`, 'codes differ message');
  await closeModal();
  if (fs.existsSync(path.join(tmp, 'account.sealed'))) throw new Error('a key was stored after "Codes differ"');
  ok('unhappy path: "Codes differ" stops the pairing, nothing stored');

  // Cancel at the QR step, then re-open: a fresh session works.
  await beginPairing();
  await js(`document.getElementById('pairModalCancel').click()`);
  await waitFor(`document.getElementById('pairModal').hidden`, 'cancelled');
  s2 = await beginPairing();
  if (!s2.idHex) throw new Error('no session after cancel + re-open');
  await js(`document.getElementById('pairModalCancel').click()`);
  await waitFor(`document.getElementById('pairModal').hidden`, 'cancelled again');
  ok('unhappy path: Cancel then re-open gives a fresh QR session');

  // Wrong app password: refused with a clear message, no QR, nothing connected.
  await js(`document.getElementById('pairBtn').click()`);
  await waitFor(`!!document.getElementById('davEmail')`, 'connect step');
  await js(`(() => {
    document.getElementById('davEmail').value = ${JSON.stringify(LOGIN)};
    document.getElementById('davPassword').value = 'not-the-app-password';
    document.getElementById('davServer').value = ${JSON.stringify(davUrl)};
    document.getElementById('pairConnectBtn').click();
  })()`);
  await waitFor(`/refused the e-mail/.test(document.getElementById('pairModalBody').textContent)`, 'wrong password message');
  if (await js(`!!document.querySelector('#pairQr img')`)) throw new Error('a QR code was shown after a refused login');
  await js(`document.getElementById('pairModalCancel').click()`);
  await waitFor(`document.getElementById('pairModal').hidden`, 'cancelled after wrong password');
  ok('unhappy path: wrong app password refused with a clear message, no QR');

  // QR expiry: the page's clock jumps 11 minutes ahead; the viewer stops with the "expired" help text.
  await beginPairing();
  await js(`(() => { const real = window.__realNow; Date.now = () => real() + 11 * 60 * 1000; })()`);
  await waitFor(`/expired/.test(document.getElementById('pairModalBody').textContent)`, 'QR expiry message');
  if (!/clock is about 11 min ahead/.test(await js(`document.getElementById('pairModalBody').textContent`))) throw new Error('no clock-skew hint on the expired QR');
  await js(`void (Date.now = window.__realNow)`);
  await closeModal();
  ok('unhappy path: expired QR stops the pairing with help text');

  // French: the language of the browser decides, without any setting.
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setUserAgentOverride', { userAgent: win.webContents.getUserAgent(), acceptLanguage: 'fr-FR' });
  win.webContents.reload();
  await waitFor(`document.documentElement.lang === 'fr' && document.getElementById('viewDays').textContent.includes('Jours')`, 'French interface');
  const fr = await js(`[document.title, document.getElementById('modeFiltered').textContent, document.getElementById('pairBtn').textContent].join(' | ')`);
  if (!/trace locale.*Trace filtrée.*Associer/.test(fr)) throw new Error('French texts missing: ' + fr);
  ok('French browser language: French interface');

  dav.close();
}

app.whenReady().then(() => run().then(
  () => { console.log('e2e pairing: ALL OK'); app.exit(0); },
  (e) => { console.error('FAIL:', e.message); app.exit(1); },
));
// E2E_TIMEOUT_MS: a slow machine needs more than the 4 min default (the whole run took about 10 min on the owner's PC).
setTimeout(() => { console.error('FAIL: global timeout'); app.exit(1); }, Number(process.env.E2E_TIMEOUT_MS) || 240000);
