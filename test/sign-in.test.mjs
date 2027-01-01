// PD-6: the Murena account of the desktop app (electron/sign-in.cjs) against a Nextcloud in memory, without Electron.
import assert from 'node:assert';
import test from 'node:test';
import * as login from 'pond-desktop/login';
import { fakeCloud } from 'pond-desktop/testing';
import server from '../server.js';
import signInModule from '../electron/sign-in.cjs';

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function until(what, told) {
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(10)) if (await what()) return;
  throw new Error('not in time: ' + told);
}

/** The account on a cloud of its own; [keychain] false: nothing can be kept; [fail]: what throws. */
async function world({ keychain = true, lib = {}, open, fail = {} } = {}) {
  const cloud = await fakeCloud();
  const w = { cloud, file: null, opened: [], revoked: [], signedIn: false };
  const kept = {
    get: async () => (keychain ? { available: true, value: w.file } : { available: false, value: null }),
    set: async (v) => { fail.set?.(v, w); if (keychain) w.file = v; return keychain; },
    clear: async () => { w.file = null; return true; },
  };
  w.account = signInModule.createAccount({
    kept, userAgent: 'HopMap Viewer test', everyMs: 10, lateMs: 300,
    connect: async (creds) => { fail.connect?.(); const r = await server.signIn(creds); w.signedIn = r.status === 200; return r; },
    disconnect: () => { w.signedIn = false; server.signOut(); },
    open: open ?? (async (address) => { w.opened.push(address); return true; }),
    lib: { ...login, revoke: async (a, o) => { w.revoked.push(a.password); return login.revoke(a, o); }, ...lib },
  });
  /** The user agrees in the browser. */
  w.agree = async () => { const going = w.account.start(cloud.url); await until(() => w.opened.length, 'the browser'); cloud.approve(); return going; };
  return w;
}
const typed = (cloud) => JSON.stringify({ server: cloud.url, login: 'alice', password: 'typed-by-hand' });

test('signed in: kept, the password is not given to the page, reconnects, forgotten and taken back', async (ctx) => {
  const w = await world();
  ctx.after(() => w.cloud.close());
  const answer = await w.agree();
  assert.deepEqual(answer, { login: w.cloud.account.login, server: w.cloud.url });
  assert.deepEqual(w.opened, [w.cloud.loginUrl]);
  assert.deepEqual(JSON.parse(w.file), { server: w.cloud.url, login: w.cloud.account.login, password: w.cloud.account.password, browser: true });
  assert.ok(!JSON.stringify([answer, await w.account.get()]).includes(w.cloud.account.password));
  assert.equal((await w.account.reconnect()).status, 200);
  assert.equal(await w.account.forget(), true);
  assert.deepEqual([w.file, w.cloud.revoked, w.revoked.length], [null, true, 1]);
  assert.equal(await w.account.forget(), true, 'nothing left');
  assert.equal(w.revoked.length, 1);
});

test('forgotten without a network: gone here, and the user is told', async (ctx) => {
  const w = await world();
  ctx.after(() => w.cloud.close());
  await w.agree();
  await w.cloud.close();
  assert.equal(await w.account.forget(), false);
  assert.equal(w.file, null);
});

test('cancelled: an answer that comes later is taken back, nothing is kept', async (ctx) => {
  const w = await world();
  ctx.after(() => w.cloud.close());
  const going = w.account.start(w.cloud.url);
  await until(() => w.opened.length, 'the browser');
  w.account.cancel();
  assert.deepEqual(await going, { cancelled: true });
  w.cloud.approve();
  await until(() => w.cloud.revoked, 'the password taken back');
  assert.deepEqual([w.file, w.signedIn], [null, false]);
});

test('cancelled while the account is checked: the same', async (ctx) => {
  const w = await world();
  ctx.after(() => w.cloud.close());
  w.cloud.before = async () => { w.account.cancel(); };
  assert.deepEqual(await w.agree(), { cancelled: true });
  await until(() => w.cloud.revoked, 'the password taken back');
  await sleep(50);
  assert.deepEqual([w.file, w.signedIn], [null, false]);
});

test('cancelled before the browser opens: it does not open', async (ctx) => {
  const w = await world();
  ctx.after(() => w.cloud.close());
  const going = w.account.start(w.cloud.url);
  w.account.cancel();
  assert.deepEqual(await going, { cancelled: true });
  await sleep(200);
  assert.deepEqual(w.opened, []);
});

test('a typed password is never taken back, and replaces one of the browser, which is', async (ctx) => {
  const w = await world();
  ctx.after(() => w.cloud.close());
  assert.equal(await w.account.set(typed(w.cloud)), true);
  assert.equal(JSON.parse((await w.account.get()).value).password, 'typed-by-hand', 'the page gets it, as before');
  assert.equal(await w.account.forget(), true);
  assert.deepEqual([w.revoked, w.file], [[], null]);

  await w.agree();
  await w.account.set(typed(w.cloud));
  await until(() => w.cloud.revoked, 'the password of the browser');
  assert.deepEqual(w.revoked, [w.cloud.account.password]);
  // The page cannot have a typed one taken for one of the browser.
  await w.account.set(JSON.stringify({ ...JSON.parse(typed(w.cloud)), browser: true }));
  await w.account.forget();
  assert.deepEqual(w.revoked, [w.cloud.account.password]);
});

test('no keychain: in memory only, taken back when the program ends', async (ctx) => {
  const w = await world({ keychain: false });
  ctx.after(() => w.cloud.close());
  assert.ok((await w.agree()).login);
  assert.equal(w.file, null);
  assert.deepEqual(JSON.parse((await w.account.get()).value), { server: w.cloud.url, login: w.cloud.account.login, browser: true });
  assert.equal((await w.account.reconnect()).status, 200);
  assert.equal(await w.account.leave(), true);
  assert.equal(w.cloud.revoked, true);
});

test('kept in the keychain: nothing is taken back when the program ends', async (ctx) => {
  const w = await world();
  ctx.after(() => w.cloud.close());
  await w.agree();
  await w.account.leave();
  assert.deepEqual([w.revoked, w.cloud.revoked], [[], false]);
});

test('what goes wrong has a word for the user, without an address in it', async (ctx) => {
  const w = await world({ open: async () => false });
  ctx.after(() => w.cloud.close());
  assert.deepEqual(await w.account.start(w.cloud.url), { error: 'noBrowser' });
  assert.deepEqual(await w.account.start('http://example.org'), { error: 'address' });
  assert.deepEqual(await w.account.start('http://127.0.0.1:9'), { error: 'offline' });
  assert.deepEqual(await w.account.start(w.cloud.url + '/other'), { error: 'server' });
  assert.equal((await w.account.reconnect()).status, 401, 'nothing kept');
});

test('an error on this computer after the browser agreed: the password is taken back, nothing of it stays', async (ctx) => {
  const earlier = { server: 'http://127.0.0.1:9', login: 'bob', password: 'of an earlier sign-in', browser: true };
  const broken = () => { throw new Error('disk full'); };
  for (const [what, fail] of [
    ['connect', { connect: broken }],
    ['set, nothing written', { set: broken }],
    ['set, written all the same', { set: (v, w) => { w.file = v; broken(); } }],
  ]) {
    for (const before of [null, earlier]) {
      const w = await world({ fail });
      ctx.after(() => w.cloud.close());
      w.file = before && JSON.stringify(before);
      const why = what + (before ? ', with' : ', without') + ' an earlier account';
      assert.deepEqual(await w.agree(), { error: 'local' }, why);
      await until(() => w.cloud.revoked, 'the password taken back: ' + why);
      assert.deepEqual(w.revoked, [w.cloud.account.password], why);
      assert.equal(w.signedIn, false, why);
      assert.ok(!String(w.file).includes(w.cloud.account.password), why);
      // The earlier account is the one in use again.
      const { value } = await w.account.get();
      assert.equal(value && JSON.parse(value).login, before && 'bob', why);
      const lost = before && !w.file; // it was written over: for this session only, then given back
      await w.account.leave();
      assert.deepEqual(w.revoked.slice(1), lost ? [earlier.password] : [], why);
    }
  }
});

test('the account does not open the files: said, and the password is taken back', async (ctx) => {
  const w = await world();
  ctx.after(() => w.cloud.close());
  w.cloud.before = () => ({ status: 500 });
  const answer = await w.agree();
  assert.deepEqual([answer.error, answer.status], ['account', 502]);
  await until(() => w.cloud.revoked, 'the password taken back');
  assert.equal(w.file, null);
});
