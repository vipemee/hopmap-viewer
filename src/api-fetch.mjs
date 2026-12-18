/**
 * fetch() for the local /api/* proxy (CR-B2): adds the headers the server requires (anti-CSRF / DNS
 * rebinding / other local users) and a time limit, so a request that never ends (a WebDAV answer cut in
 * the middle, a stalled connection) cannot keep the pairing poller or the status box busy forever.
 * The limit covers the answer AND the reading of its body. A time-out before the answer rejects with an
 * Error whose message names HTTP and the network, so the callers' existing "network error: retry later"
 * tests treat it as transient (never as a bad file).
 */
export const API_TIMEOUT_MS = 60000;

export function makeApiFetch({ fetchImpl, token, timeoutMs = API_TIMEOUT_MS }) {
  return async function apiFetch(url, opts = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const outer = opts.signal;
    if (outer) {
      if (outer.aborted) ctl.abort();
      else outer.addEventListener('abort', () => ctl.abort(), { once: true });
    }
    try {
      return await fetchImpl(url, { ...opts, signal: ctl.signal, headers: { 'X-HopMap-Client': '1', 'X-HopMap-Token': token, ...(opts.headers || {}) } });
    } catch (e) {
      clearTimeout(timer);
      if (ctl.signal.aborted && !(outer && outer.aborted)) {
        throw new Error(`HTTP request timed out after ${Math.round(timeoutMs / 1000)} s (network)`);
      }
      throw e;
    }
    // On success the timer keeps running: it also bounds the reading of the body (an abort after the body
    // was read does nothing).
  };
}
