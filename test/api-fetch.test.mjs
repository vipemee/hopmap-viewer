// CR-B2: the local API fetch carries the required headers and never hangs forever.
import assert from 'assert';
import { makeApiFetch, API_TIMEOUT_MS } from '../src/api-fetch.mjs';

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
  // A network failure (TypeError "Failed to fetch") is passed through unchanged.
  const f = makeApiFetch({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, token: 't' });
  await assert.rejects(f('/api/x'), (e) => e instanceof TypeError && /fetch/.test(e.message));
  console.log('network failure passes through: OK');
}
console.log('api-fetch test OK');
process.exit(0); // the success path leaves the 60 s body timers running on purpose
