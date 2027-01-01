/**
 * The Murena account of the desktop app (PD-6). Two ways to sign in:
 *  - in the browser (Nextcloud Login Flow v2): the program gets an app password of its own. The page never sees it,
 *    and it is taken back (revoked) when the account is forgotten, replaced, or was agreed to after Cancel;
 *  - with an app password that the user typed in the page. It belongs to the user: it is never revoked here.
 * Kept as { server, login, password } like all versions before, with browser: true for the first kind.
 */
'use strict';

const LATE_MS = 5 * 60_000;      // after Cancel, how long an answer of the browser is still waited for, to take it back
const REVOKE_TIMEOUT_MS = 10_000; // "Forget saved account" waits for this at most

/**
 * @param o.kept       where the account is kept: { get, set, clear } (keptSecret in main.cjs)
 * @param o.connect    ({ server, login, password }) => { status, body }: signs the local server in
 * @param o.disconnect () => signs it out
 * @param o.open       (address) => shows it in the system's browser; false when it could not
 * @param o.userAgent  the name of the app password in the account's settings
 * @param o.lib        { signIn, revoke } of pond-desktop/login
 */
function createAccount({ kept, connect, disconnect, open, userAgent, lib, lateMs = LATE_MS, everyMs }) {
  let own = null;       // the account signed in through the browser: { server, login, password, browser: true }
  let unsaved = false;  // own is in memory only (no keychain)
  let waiting = null;   // the sign-in that is going on

  const parse = (value) => {
    try {
      const { server, login, password, browser } = JSON.parse(value);
      if ([server, login, password].some((x) => typeof x !== 'string' || !x)) return null;
      return { server, login, password, ...(browser === true ? { browser } : {}) };
    } catch (e) { return null; }
  };
  const takeBack = (account) => lib.revoke(account, { userAgent, timeoutMs: REVOKE_TIMEOUT_MS });

  /** The browser account in use, from memory or from the keychain. */
  async function current() {
    if (own) return own;
    const account = parse((await kept.get()).value);
    return account?.browser ? account : null;
  }

  /** What an error means for the user, without an address or a name in it. */
  function reason(e) {
    if (e.code === 'offline') return 'offline';
    if (/^(not an address|HTTPS is mandatory)$/.test(e.message)) return 'address';
    return e.code === 'noBrowser' ? 'noBrowser' : 'server';
  }

  function cancel() {
    const mine = waiting;
    if (!mine) return;
    waiting = null;
    mine.cancelled = true;
    mine.done({ cancelled: true });
    // The user may still agree in the browser: listen a while longer, or that password would stay on the account.
    if (mine.opened) setTimeout(() => mine.stop.abort(), lateMs).unref();
    else mine.stop.abort();
  }

  /** A sign-in that failed on this computer after the password came: the password goes back, and nothing of it stays. The
   *  earlier account, if there was one, is in use again; when it is no longer the one kept, it is for this session only. */
  async function undo(got, before) {
    disconnect();
    takeBack(got);
    const stored = async () => { try { return parse((await kept.get()).value); } catch (e) { return null; } };
    if ((await stored())?.password === got.password) await kept.clear().catch(() => {});
    own = before;
    unsaved = !!before && (await stored())?.password !== before.password;
  }

  /** Signs in through the browser: { login, server }, { cancelled: true } or { error }. */
  function start(server) {
    cancel();
    const mine = { cancelled: false, opened: false, stop: new AbortController(), done: null };
    waiting = mine;
    const answer = new Promise((resolve) => { mine.done = resolve; });
    (async () => {
      const got = await lib.signIn({
        server: String(server || '').trim() || 'https://murena.io', userAgent, signal: mine.stop.signal, ...(everyMs ? { everyMs } : {}),
        open: async (address) => {
          if (mine.cancelled) return;
          mine.opened = true;
          if ((await open(address)) === false) throw Object.assign(new Error('no browser'), { code: 'noBrowser' });
        },
      });
      if (!got) return mine.done({ error: 'late' });
      // The user may cancel at any moment: whoever sees it first gives the password back.
      if (mine.cancelled) return void takeBack(got);
      let before = null;
      try {
        before = await current();
        const { status, body } = await connect(got);
        if (mine.cancelled || status !== 200) {
          if (status === 200) disconnect();
          takeBack(got);
          return mine.done({ error: 'account', status, detail: body.error });
        }
        const saved = await kept.set(JSON.stringify({ ...got, browser: true }));
        own = { ...got, browser: true };
        unsaved = !saved;
      } catch (e) {
        await undo(got, before);
        return mine.done({ error: 'local' });
      }
      if (before && before.password !== got.password) takeBack(before);
      if (mine.cancelled) { disconnect(); await forget(); return; }
      mine.done({ login: got.login, server: got.server });
    })().catch((e) => mine.done({ error: reason(e) })).finally(() => { if (waiting === mine) waiting = null; });
    return answer;
  }

  /** At start: signs in again with what is kept, for an account whose password the page does not get. */
  async function reconnect() {
    const account = await current();
    if (!account) return { status: 401, body: {} };
    const { status, body } = await connect(account);
    return { status, error: body.error };
  }

  /** For the page: what is kept, without the password of a browser sign-in. */
  async function get() {
    const { available, value } = await kept.get();
    const account = own || parse(value);
    return { available, value: account?.browser ? JSON.stringify({ server: account.server, login: account.login, browser: true }) : value };
  }

  /** An account that the user typed: it replaces the other, whose own password is given back. */
  async function set(value) {
    const account = parse(value);
    if (!account) return false;
    const before = await current();
    const { server, login, password } = account;
    const saved = await kept.set(JSON.stringify({ server, login, password }));
    if (before) {
      own = null;
      if (!saved) await kept.clear();
      if (before.password !== password) takeBack(before);
    }
    return saved;
  }

  /** Forgets the account here, always. False when its app password is still on the server: it could not be told. */
  async function forget() {
    const account = await current();
    own = null;
    unsaved = false;
    await kept.clear();
    return account ? takeBack(account) : true;
  }

  /** At the end of the program: what is only in memory would stay on the account for good. */
  const leave = () => (own && unsaved ? forget() : Promise.resolve(true));

  return { start, cancel, reconnect, get, set, forget, leave };
}

module.exports = { createAccount };
