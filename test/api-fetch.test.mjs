// CR-B2: the local API fetch carries the required headers and never hangs forever.
import assert from 'assert';
import { makeApiFetch, API_TIMEOUT_MS, NetworkError, isNetworkError, fetchBytes } from '../src/api-fetch.mjs';
import { unsealKeystore } from '../src/decrypt.js';

assert.strictEqual(API_TIMEOUT_MS, 60000);

// A fetch that never answers, but honours its AbortSignal like the browser's.
const never = (url, opts) => new Promise((resolve, reject) => {
  opts.signal.addEventListener('abort', () => { const e = new Error('The operation was aborted.'); e.name = 'AbortError'; reject(e); });
});

{
  let seen = null;
  const f = makeApiFetch({ fetchImpl: async (u, o) => { seen = o; return { ok: true, status: 200 }; }, token: 'tok' });
  const r = await f('/api/x', { method: 'DELETE', headers: { 'If-None-Match': '"e"' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(seen.method, 'DELETE');
  assert.strictEqual(seen.headers['X-HopMap-Client'], '1');
  assert.strictEqual(seen.headers['X-HopMap-Token'], 'tok');
  assert.strictEqual(seen.headers['If-None-Match'], '"e"');
  assert.ok(seen.signal, 'every request carries a signal');
  console.log('headers and signal: OK');
}

{
  const f = makeApiFetch({ fetchImpl: never, token: 't', timeoutMs: 50 });
  const t0 = Date.now();
  await assert.rejects(f('/api/webdav/file?path=x'), (e) => {
    assert.ok(/HTTP/.test(e.message) && /network/.test(e.message), 'message is classified as a network error by the callers: ' + e.message);
    assert.ok(/timed out/.test(e.message));
    assert.ok(e instanceof NetworkError && isNetworkError(e), 'a time-out is a NetworkError');
    return true;
  });
  assert.ok(Date.now() - t0 < 2000, 'gives up at the limit');
  console.log('a request that never answers rejects at the limit, as a network error: OK');
}

{
  // The caller's own abort is passed through unchanged (not reported as a time-out).
  const f = makeApiFetch({ fetchImpl: never, token: 't', timeoutMs: 5000 });
  const ctl = new AbortController();
  const p = f('/api/x', { signal: ctl.signal });
  ctl.abort();
  await assert.rejects(p, (e) => e.name === 'AbortError');
  console.log('caller abort passes through: OK');
}

{
  // A network failure (TypeError "Failed to fetch", web version after a server restart) is a NetworkError (CR-B6).
  const f = makeApiFetch({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, token: 't' });
  await assert.rejects(f('/api/x'), (e) => isNetworkError(e) && /Failed to fetch/.test(e.message));
  console.log('network failure is a NetworkError: OK');
}
// CR-B6: fetchBytes turns every HTTP status into a NetworkError (retry), and a body cut while read too.
{
  const resp = (status, body, failBody = false) => async () => ({ ok: status >= 200 && status < 300, status, arrayBuffer: async () => { if (failBody) throw new TypeError('network error'); return new Uint8Array(body).buffer; } });
  const ok = await fetchBytes(resp(200, [1, 2, 3]), 'HopMap/x');
  assert.deepStrictEqual([...ok], [1, 2, 3]);
  for (const st of [401, 404, 500, 502]) {
    await assert.rejects(fetchBytes(resp(st, []), 'HopMap/x'), (e) => isNetworkError(e) && e.status === st && /HTTP /.test(e.message), 'status ' + st);
  }
  await assert.rejects(fetchBytes(resp(200, [], true), 'HopMap/x'), (e) => isNetworkError(e), 'body cut');
  // Format errors are NOT network errors: they are final until the file changes.
  for (const e of [new Error('This trace was sealed for another pairing.'), new Error('Unknown sealed file format'), new SyntaxError('bad json')]) assert.ok(!isNetworkError(e), e.message);
  console.log('fetchBytes: every HTTP status and a cut body are NetworkErrors; format errors are not: OK');
}
// CR-B6: an empty or truncated sealed file has its own error (not "sealed for another pairing").
for (const n of [0, 8, 51]) {
  await assert.rejects(unsealKeystore(new Uint8Array(n), 'p'), (e) => e.name === 'TruncatedSealError' && /empty or incomplete/.test(e.message) && !isNetworkError(e), n + ' bytes');
}
console.log('truncated sealed file: own message: OK');
console.log('api-fetch test OK');
process.exit(0); // the success path leaves the 60 s body timers running on purpose
