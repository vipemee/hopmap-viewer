/**
 * PD-6: Murena sign-in through the browser, in the real app, against a Nextcloud in memory. The system's browser is not
 * opened: the address it would get is noted, and the test agrees (or not) in its place.
 *
 *   npx electron test/e2e-signin.cjs        (E2E_SHOT_DIR=<folder>: pictures of the window)
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const nodeCrypto = require('crypto');
const { shell } = require('electron');
const { fakeCloud } = require('pond-desktop/testing');
const AUDIT = require('./contrast-audit.cjs');
const { inData, js, waitFor, sleep, openApp, shot, main, ok } = require('./e2e-app.cjs');

const P = 'a-passphrase-kept-since-the-pairing';
const COPY = 'HopMap/solo/mydevice/keystore.sealed.viewer';
function seal(text) { // FNDMKEY1 || salt || iv || AES-256-GCM(PBKDF2 600k)
  const salt = nodeCrypto.randomBytes(16), iv = nodeCrypto.randomBytes(12);
  const c = nodeCrypto.createCipheriv('aes-256-gcm', nodeCrypto.pbkdf2Sync(P, salt, 600000, 32, 'sha256'), iv);
  return Buffer.concat([Buffer.from('FNDMKEY1'), salt, iv, c.update(text), c.final(), c.getAuthTag()]);
}
const trace = JSON.stringify({
  v: 2, kind: 'hopmap-trace', exportedAt: new Date().toISOString(),
  filtered: [0, 1, 2].map((i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [10 + i / 1000, 10] }, properties: { timestamp: new Date(Date.UTC(2026, 11, 7, 10, i)).toISOString(), accuracy_m: 8 } })),
});

async function until(what, told, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (what()) return;
  throw new Error('not in time: ' + told);
}
const click = (id) => js(`document.getElementById('${id}').click()`);
const status = () => js(`document.getElementById('davStatus').textContent`);

main('browser sign-in', async () => {
  const opened = [], said = [];
  shell.openExternal = async (address) => { opened.push(address); };
  for (const name of ['log', 'info', 'warn', 'error']) { const was = console[name]; console[name] = (...a) => { said.push(a.join(' ')); was(...a); }; }
  const cloud = await fakeCloud({ password: 'given-to-the-program-only' });
  const { login, password } = cloud.account;
  const secret = [password];
  const win = await openApp();
  win.webContents.on('console-message', (e) => said.push(String(e.message)));
  const agree = () => { cloud.revoked = false; cloud.approve(); };
  const token = () => cloud.loginUrl.split('/').pop();
  const audit = async (what) => { const bad = await js(AUDIT); assert.deepStrictEqual(bad, [], 'contrast: ' + what); };

  /** From the first step to the browser. */
  const goToBrowser = async () => {
    const n = opened.length;
    await waitFor(`!!document.getElementById('signInBtn')`, 'the first step');
    await js(`document.getElementById('davServer').value = ${JSON.stringify(cloud.url)}`);
    await click('signInBtn');
    await until(() => opened.length > n, 'the browser');
    assert.strictEqual(opened.at(-1), cloud.loginUrl);
    secret.push(token());
    await waitFor(`!!document.getElementById('signInBack')`, 'the wait');
  };
  const nothingKept = async (why) => {
    await until(() => cloud.revoked, 'the app password taken back: ' + why);
    assert.ok(!fs.existsSync(inData('webdav.sealed')), 'no file: ' + why);
  };

  // Back, then the user agrees in the browser all the same.
  await click('pairBtn');
  await waitFor(`document.activeElement.id === 'signInBtn'`, 'the browser is the first choice');
  assert.ok(await js(`!document.getElementById('typedSignIn').open && !!document.getElementById('davPassword')`), 'the app password is the second one');
  await shot('signin-1-en'); await audit('first step');
  await js(`document.getElementById('typedSignIn').open = true`);
  await shot('signin-1-typed-en'); await audit('first step, app password');
  await goToBrowser();
  await shot('signin-2-en'); await audit('the wait');
  await click('signInBack');
  await waitFor(`!!document.getElementById('signInBtn')`, 'the first step again');
  agree();
  await nothingKept('agreed to after Back');
  assert.ok(await js(`!!document.getElementById('signInBtn')`), 'the late answer changes nothing in the window');
  ok('Back, then agreed to in the browser: the app password is taken back');

  // Cancel closes the window.
  await goToBrowser();
  await click('pairModalCancel');
  await waitFor(`document.getElementById('pairModal').hidden`, 'the window closed');
  agree();
  await nothingKept('agreed to after Cancel');
  ok('Cancel, then agreed to in the browser: the app password is taken back');

  // Agreed to: on to the QR code. Cancelling a first pairing forgets the account.
  const signIn = async () => { await click('pairBtn'); await goToBrowser(); agree(); await waitFor(`!!document.querySelector('#pairQr img')`, 'the QR code'); };
  await signIn();
  assert.ok(fs.existsSync(inData('webdav.sealed')) && !cloud.revoked);
  assert.ok((await status()).includes(login));
  await click('pairModalCancel');
  await nothingKept('a first pairing cancelled');
  ok('signed in: QR code; a first pairing cancelled forgets the account');

  // With a paired phone: the app signs in again by itself, the trace opens, and the page never had the password.
  cloud.put(COPY, seal(trace));
  await js(`window.electronSecret.set(${JSON.stringify(JSON.stringify({ v: 3, pairings: [{ passphrase: P, sealedPath: COPY, style: 0 }] }))})`);
  const reload = async () => { const loaded = new Promise((r) => { win.webContents.once('did-finish-load', r); }); win.webContents.reload(); await loaded; await waitFor(`!!document.getElementById('pairBtn')`, 'the page'); };
  await reload();
  await signIn();
  await reload();
  const opens = () => waitFor(`/^Trace 3 pt/.test(document.getElementById('davStatus').textContent)`, 'the trace, without signing in again');
  await opens();
  const kept = await js(`window.electronWebdav.get()`);
  assert.deepStrictEqual(JSON.parse(kept.value), { server: cloud.url, login, browser: true });
  assert.ok(!(await js(`document.documentElement.outerHTML + JSON.stringify(localStorage) + JSON.stringify(sessionStorage)`)).includes(password));
  ok('started again: signed in by itself, the password stays out of the page');

  await js(`document.getElementById('advancedMenu').open = true`);
  await click('forgetSecretBtn');
  await waitFor(`/^Saved account forgotten/.test(document.getElementById('davStatus').textContent)`, 'forgotten');
  await nothingKept('Forget saved account');
  assert.ok(!fs.existsSync(inData('account.sealed')) && !/could not be told/.test(await status()));
  ok('"Forget saved account": the app password is taken back');

  // French, for the pictures and the words.
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setUserAgentOverride', { userAgent: win.webContents.getUserAgent(), acceptLanguage: 'fr-FR' });
  await reload();
  await click('pairBtn');
  await waitFor(`/Se connecter avec le navigateur/.test(document.getElementById('pairModalBody').textContent)`, 'French');
  await shot('signin-1-fr');
  await js(`document.getElementById('typedSignIn').open = true`);
  await shot('signin-1-typed-fr');
  await goToBrowser();
  await shot('signin-2-fr'); await audit('the wait, French');
  agree();
  await waitFor(`!!document.querySelector('#pairQr img')`, 'the QR code');
  win.webContents.debugger.detach();
  ok('French: the same steps');

  // Without a network: forgotten here, and the user knows what is left.
  await js(`window.electronSecret.set(${JSON.stringify(JSON.stringify({ v: 3, pairings: [{ passphrase: P, sealedPath: COPY, style: 0 }] }))})`);
  await reload();
  await opens();
  await cloud.close();
  await click('forgetSecretBtn');
  await waitFor(`/^Saved account forgotten.*could not be told.*HopMap Viewer/.test(document.getElementById('davStatus').textContent)`, 'what is left on the server');
  assert.ok(!fs.existsSync(inData('webdav.sealed')) && !fs.existsSync(inData('account.sealed')));
  ok('"Forget saved account" without a network: forgotten here, the user is told');

  // A server that does not answer: a plain sentence, and the first step again.
  await click('pairBtn');
  await waitFor(`!!document.getElementById('signInBtn')`, 'the first step');
  await js(`document.getElementById('davServer').value = 'http://127.0.0.1:9'`);
  await click('signInBtn');
  await waitFor(`/could not be reached/.test((document.getElementById('pairModalStatus') || {}).textContent)`, 'the reason');
  assert.strictEqual(await js(`document.getElementById('davServer').value`), 'http://127.0.0.1:9');
  ok('server that does not answer: said, and the address stays');

  for (const s of secret) assert.ok(!said.some((line) => line.includes(s)), 'a secret in the log');
  ok('no password and no token in the log');
});
