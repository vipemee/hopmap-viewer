// The built program (npm run test:built): its fuses, and that it starts and reads what 0.1.0-beta9 saved.
//   node test/built.mjs [--flags for the program]
// Its userData folder is a temporary one; it is stopped by its own process id.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import fuses from '@electron/fuses';

const root = path.join(import.meta.dirname, '..');
const flags = process.argv.slice(2);
const program = path.join(root, 'release', ...(process.platform === 'win32' ? ['win-unpacked', 'HopMap Viewer.exe'] : ['linux-unpacked', 'hopmap-viewer']));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const { FuseV1Options, getCurrentFuseWire } = fuses;
const wire = await getCurrentFuseWire(program);
const want = {
  RunAsNode: false, EnableNodeOptionsEnvironmentVariable: false, EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true, OnlyLoadAppFromAsar: true, GrantFileProtocolExtraPrivileges: false,
};
for (const [name, on] of Object.entries(want)) assert.equal(wire[FuseV1Options[name]], (on ? '1' : '0').charCodeAt(0), name);
console.log('fuses: OK');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hopmap-built-'));
const saved = { account: JSON.stringify({ v: 3, pairings: [{ passphrase: 'kept', sealedPath: 'HopMap/solo/x/keystore.sealed.viewer', style: 1 }] }), webdav: JSON.stringify({ server: 'http://127.0.0.1:9', login: 'alice@example.org', password: 'kept' }) };
const electron = createRequire(import.meta.url)('electron');
const seed = spawnSync(electron, [...flags, path.join(import.meta.dirname, 'built-seed.cjs'), dir, saved.account, saved.webdav], { encoding: 'utf8', timeout: 60_000 });
assert.ok(fs.existsSync(path.join(dir, 'webdav.sealed')), 'nothing was saved: ' + seed.stderr);

const port = 20_000 + Math.floor(Math.random() * 20_000);
const p = spawn(program, [...flags, `--user-data-dir=${dir}`, `--remote-debugging-port=${port}`, '--lang=en-US'], {
  stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require=./not-there.js' }, // both without effect
});
try {
  let page = null;
  for (const end = Date.now() + 60_000; !page && Date.now() < end; await sleep(300)) {
    page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((all) => all.find((x) => x.type === 'page' && x.url.startsWith('http://127.0.0.1')), () => null);
  }
  assert.ok(page, 'the window did not open');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, no) => { socket.onopen = r; socket.onerror = no; });
  let n = 0;
  const js = (expression) => new Promise((resolve, no) => {
    const id = ++n;
    socket.addEventListener('message', function on(e) {
      const m = JSON.parse(e.data);
      if (m.id !== id) return;
      socket.removeEventListener('message', on);
      if (!m.result || m.result.exceptionDetails) no(new Error(JSON.stringify(m.error ?? m.result.exceptionDetails)));
      else resolve(m.result.result.value);
    });
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  for (const end = Date.now() + 30_000; Date.now() < end && !(await js('document.readyState === "complete" && !!window.electronSecret')); await sleep(200));
  assert.deepEqual(await js('window.electronSecret.get()'), { available: true, value: saved.account });
  assert.deepEqual(await js('window.electronWebdav.get()'), { available: true, value: saved.webdav });
  assert.equal(await js('navigator.permissions.query({ name: "geolocation" }).then((x) => x.state)'), 'denied');
  assert.equal(await js('window.open("about:blank") === null'), true);
  console.log('built program: starts, reads what beta9 saved, no permission, no other window: OK');
} finally {
  p.kill();
  await sleep(1000);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* the system's temporary folder */ }
}
process.exit(0);
