/**
 * fetch() for the local /api/* proxy (CR-B2): adds the headers the server requires (anti-CSRF / DNS
 * rebinding / other local users) and a time limit, so a request that never ends (a WebDAV answer cut in
 * the middle, a stalled connection) cannot keep the pairing poller or the status box busy forever.
 * The limit covers the answer AND the reading of its body.
 *
 * CR-B6: every failure to GET a file (no answer, time-out, HTTP error status) is a NetworkError, so the
 * callers tell "retry at the next refresh" from "this file is bad" by its class, not by matching text.
 */
import { t } from './i18n/index.mjs';

export const API_TIMEOUT_MS = 60000;

/** A transient failure to reach a file: retry later, never cache it as a bad file. */
export class NetworkError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'NetworkError';
    if (status != null) this.status = status;
  }
}

/** true for a NetworkError (also across bundles: by name), and for the browser's own fetch failures. */
export function isNetworkError(e) {
  return !!e && (e instanceof NetworkError || e.name === 'NetworkError' || e instanceof TypeError && /fetch|network/i.test(e.message));
}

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
      if (outer && outer.aborted) throw e; // the caller's own abort passes through unchanged
      if (ctl.signal.aborted) throw new NetworkError(t('err_timeout', { s: Math.round(timeoutMs / 1000) }));
      throw new NetworkError(t('err_network', { error: e && e.message ? e.message : e }));
    }
    // On success the timer keeps running: it also bounds the reading of the body (an abort after the body
    // was read does nothing).
  };
}

/** GET of a file through the proxy as bytes; any failure (network, time-out, HTTP status) is a NetworkError. */
export async function fetchBytes(apiFetch, p) {
  const r = await apiFetch('/api/webdav/file?path=' + encodeURIComponent(p));
  if (!r.ok) throw new NetworkError(p + ' → HTTP ' + r.status, r.status);
  try {
    return new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    throw new NetworkError(t('err_interrupted', { path: p }));
  }
}
