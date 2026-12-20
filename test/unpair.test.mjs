import assert from 'assert';
import { isCertainlyUnpaired, dropCacheForDevice } from '../src/unpair.mjs';

const probeOf = (v) => async () => { if (v instanceof Error) throw v; return v; };

// Certain: folder listed, file not listed, direct request says 404
assert.strictEqual(await isCertainlyUnpaired({ storeListed: true, sealedListed: false, probe: probeOf(404) }), true);

// Network error on the confirmation: not certain
assert.strictEqual(await isCertainlyUnpaired({ storeListed: true, sealedListed: false, probe: probeOf(new Error('ECONNRESET')) }), false);
// Server trouble (proxy maps WebDAV errors to 502), auth problems, rate limit: not certain
for (const s of [200, 401, 403, 423, 429, 500, 502, 503]) {
  assert.strictEqual(await isCertainlyUnpaired({ storeListed: true, sealedListed: false, probe: probeOf(s) }), false, 'status ' + s);
}
// Transient 404 in the listing only: the file is still there when requested directly (200) or listed
assert.strictEqual(await isCertainlyUnpaired({ storeListed: true, sealedListed: false, probe: probeOf(200) }), false);
assert.strictEqual(await isCertainlyUnpaired({ storeListed: true, sealedListed: true, probe: probeOf(404) }), false);
// Whole folder missing from the scan (workspace emptied, wrong account): never forget
assert.strictEqual(await isCertainlyUnpaired({ storeListed: false, sealedListed: false, probe: probeOf(404) }), false);
// The probe is not even called when the scan already says "not certain"
let called = false;
await isCertainlyUnpaired({ storeListed: true, sealedListed: true, probe: async () => { called = true; return 404; } });
assert.strictEqual(called, false);
// CR-X2: the delta cache of the unpaired phone is dropped, other phones (even with a similar name) are kept
{
  const cache = {
    'solo/dev1/viewer-delta/1-000000.sealed': { features: [] }, 'solo/dev1/viewer-delta/1-000001.sealed': { bad: true },
    'solo/dev10/viewer-delta/1-000000.sealed': { features: [] }, 'solo/dev2/viewer-delta/9-000000.sealed': { features: [] },
  };
  assert.strictEqual(dropCacheForDevice(cache, 'solo/dev1'), 2);
  assert.deepStrictEqual(Object.keys(cache).sort(), ['solo/dev10/viewer-delta/1-000000.sealed', 'solo/dev2/viewer-delta/9-000000.sealed']);
  assert.strictEqual(dropCacheForDevice(cache, 'solo/dev1/'), 0);   // trailing slash tolerated, nothing left
  assert.strictEqual(dropCacheForDevice(cache, 'solo/dev2/'), 1);
  assert.strictEqual(dropCacheForDevice({}, 'solo/dev1'), 0);
  console.log('CR-X2 delta cache drop OK');
}
console.log('unpair tests OK');
