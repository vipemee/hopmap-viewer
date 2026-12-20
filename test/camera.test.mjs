/** U9-5 / V-U4: the camera decision (fit once, never on a refresh). */
import assert from 'assert';
import { cameraAction, createCameraState } from '../src/camera.mjs';

// the trace view: only open / range / fit move the map, follow recentres on request, refresh never moves it
for (const r of ['open', 'range', 'fit']) assert.strictEqual(cameraAction({ live: false, reason: r }), 'fit', r);
assert.strictEqual(cameraAction({ live: false, reason: 'follow' }), 'follow');
for (const r of ['refresh', 'redraw', undefined, 'zzz']) assert.strictEqual(cameraAction({ live: false, reason: r }), 'none', String(r));
// the live view keeps following whatever the reason
for (const r of ['open', 'refresh', 'range', undefined]) assert.strictEqual(cameraAction({ live: true, reason: r }), 'follow', String(r));

// sequence: open once, then several refreshes (new points) do not move the map, a range change does, then refresh again
const cam = createCameraState();
const K = 'murena|dev1';
let r = cam.take(K); assert.strictEqual(r, 'open'); assert.strictEqual(cameraAction({ live: false, reason: r }), 'fit'); cam.moved(K);
for (let i = 0; i < 5; i++) { r = cam.take(K); assert.strictEqual(cameraAction({ live: false, reason: r }), 'none', 'refresh ' + i); cam.moved(K); }
cam.request('range'); r = cam.take(K); assert.strictEqual(cameraAction({ live: false, reason: r }), 'fit'); cam.moved(K);
assert.strictEqual(cam.take(K), 'refresh');                    // the request is consumed
cam.request('follow'); assert.strictEqual(cam.take(K), 'follow');
assert.strictEqual(cam.take('murena|dev2'), 'open');           // another phone: fit again
cam.moved('murena|dev2'); cam.reset(); assert.strictEqual(cam.take('murena|dev2'), 'open'); // forgotten then reopened
console.log('camera tests OK');
