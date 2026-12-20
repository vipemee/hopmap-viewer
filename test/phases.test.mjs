// PHASES v1 reader tests (V-C3, V-C5, V-C8). The viewer READS labels; it never computes them.
// Run: ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe test/phases.test.mjs
import assert from 'assert';
import { traceSets } from '../src/decrypt.js';
import { deltaFeatures, mergeFeatures, combineSets } from '../src/trace-merge.mjs';
import {
  noPhasesNote, resolveLabels, fileInfo, pickLabels, activityOf, hasLabels, phaseIdOf, phaseRuns, phaseCards, phaseRecords,
  recordActivity, activityFromUserWord, normActivity, ACTIVITIES, NO_PHASES_NOTE,
} from '../src/phases.mjs';
import { feat, event, base, delta, oldBase, exampleDelta, T0, WALK_ID, VEHICLE_ID } from './fixtures-phases.mjs';

const lab = (f) => { const p = f.properties; return [p.activity, p.phase_id, p.activity_conf, p.refined]; };
const pt = (f) => ({ f, t: Date.parse(f.properties.timestamp) });

// ---- fileInfo: phases_version decides OLD or not
assert.strictEqual(fileInfo({}).labelled, false);
assert.strictEqual(fileInfo({ phases_version: 0 }).labelled, false);
assert.strictEqual(fileInfo({ phases_version: 1, refine_version: 3, phases_complete_until_ts: 5, tz_offset_min: 60 }).refineVersion, 3);
assert.strictEqual(fileInfo({ phases_version: 7 }).labelled, true);   // a higher version: read the fields known

// ---- phase_id is the start epoch ms of the first point (section 2)
assert.strictEqual(Date.parse(exampleDelta()[0].properties.timestamp), WALK_ID);

// ---- 1.1 carry-forward inside one file (the PHASES.md example)
{
  const input = exampleDelta();
  const snapshot = JSON.stringify(input);
  const out = resolveLabels(input, fileInfo(delta(input)));
  assert.strictEqual(JSON.stringify(input), snapshot, 'the input is not changed');
  assert.deepStrictEqual(lab(out[0]), ['walk', WALK_ID, 80, false]);
  assert.deepStrictEqual(lab(out[1]), ['walk', WALK_ID, 80, false], 'a feature without keys carries the group');
  assert.strictEqual(out[2], input[2], 'an event is left alone');
  assert.strictEqual(out[2].properties.activity, undefined);
  assert.deepStrictEqual(lab(out[3]), ['vehicle', VEHICLE_ID, 90, true]);
  assert.deepStrictEqual(lab(out[4]), ['vehicle', VEHICLE_ID, 90, true], 'the event did not break the chain');
}
// the first feature of a file without keys reads as the default; an explicit default group stays explicit
{
  const f = [feat(0), feat(30, { activity: 'rest', phase_id: 5, refined: true }), feat(60, { activity: 'unknown', phase_id: 0, refined: false }), feat(90)];
  const out = resolveLabels(f, { labelled: true, refineVersion: 1 });
  assert.deepStrictEqual(lab(out[0]), ['unknown', 0, undefined, false]);
  assert.deepStrictEqual(lab(out[1]), ['rest', 5, undefined, true]);
  assert.deepStrictEqual(lab(out[2]), ['unknown', 0, undefined, false], 'a stated default is not carried from the previous group');
  assert.deepStrictEqual(lab(out[3]), ['unknown', 0, undefined, false]);
}
// the confidence is dropped when the new group does not state it
{
  const out = resolveLabels([feat(0, { activity: 'walk', phase_id: 1, activity_conf: 70 }), feat(10, { activity: 'walk', phase_id: 1 })], { labelled: true });
  assert.strictEqual(out[0].properties.activity_conf, 70);
  assert.ok(!('activity_conf' in out[1].properties));
}
// unknown words read as unknown (section 7 rule 3), bad numbers as defaults
{
  const out = resolveLabels([feat(0, { activity: 'teleport', phase_id: -4, activity_conf: 400, refined: 'yes' })], { labelled: true });
  assert.deepStrictEqual(lab(out[0]), ['unknown', 0, undefined, false]);
  assert.strictEqual(normActivity('walk'), 'walk');
  assert.strictEqual(normActivity(null), 'unknown');
  assert.ok(ACTIVITIES.includes('parking'));
}

// ---- old files: untouched, no label at all, no local fallback (section 7 rule 1)
{
  const plain = [feat(0, {}, { movement: 'walking' }), feat(30, {}, { movement: 'vehicle' }), feat(60)];
  const out = resolveLabels(plain, fileInfo(oldBase(plain)));
  assert.strictEqual(out, plain);
  const pts = out.map(pt);
  assert.strictEqual(hasLabels(pts), false);
  assert.strictEqual(activityOf(pts[0]), null, 'movement is evidence, never a label');
  assert.deepStrictEqual(phaseRuns(pts), []);
  assert.deepStrictEqual(phaseCards(pts, new Map()), []);
  assert.strictEqual(noPhasesNote(pts), NO_PHASES_NOTE, 'one line on an old trace');
  assert.strictEqual(noPhasesNote([]), '', 'nothing to say about an empty trace');
  assert.strictEqual(noPhasesNote(resolveLabels([feat(0)], { labelled: true }).map(pt)), '', 'a labelled trace (even all unknown) has phases support');
}

// ---- per-file resolution BEFORE the merge: a delta never inherits from the base (section 1.1 rules 4 and 5)
{
  const b = base([feat(0, { activity: 'walk', phase_id: WALK_ID, refined: false }), feat(30)]);
  const d = delta([feat(60), feat(90, { activity: 'vehicle', phase_id: VEHICLE_ID, refined: false }), feat(120)]);
  const sets = traceSets(b);
  const dl = deltaFeatures(d, '1797000000000');
  assert.deepStrictEqual(lab(sets.filtered[1]), ['walk', WALK_ID, undefined, false]);
  assert.deepStrictEqual(lab(dl[0]), ['unknown', 0, undefined, false], 'the first feature of a delta without keys is the default, not the base group');
  const merged = combineSets(sets, [dl]).filtered;
  assert.strictEqual(merged.length, 5);
  assert.deepStrictEqual(merged.map((f) => f.properties.activity), ['walk', 'walk', 'unknown', 'vehicle', 'vehicle']);
}
// an old base with newer deltas: each file by its own rules (section 7 rule 5)
{
  const b = oldBase([feat(0), feat(30)]);
  const d = delta([feat(60, { activity: 'walk', phase_id: 60000 + T0 }), feat(90)]);
  const merged = combineSets(traceSets(b), [deltaFeatures(d, '1797000000000')]).filtered;
  assert.deepStrictEqual(merged.map((f) => f.properties.activity), [undefined, undefined, 'walk', 'walk']);
  assert.strictEqual(hasLabels(merged.map(pt)), true);
}

// ---- label precedence for one timestamp (section 5 rule 4); other properties stay with the first copy
{
  const first = resolveLabels([feat(0, { activity: 'walk', phase_id: 1 }, { accuracy_m: 5 })], { labelled: true, refineVersion: 1 })[0];
  const later = resolveLabels([feat(0, { activity: 'run', phase_id: 1, refined: true }, { accuracy_m: 99 })], { labelled: true, refineVersion: 2 })[0];
  const older = resolveLabels([feat(0, { activity: 'bike', phase_id: 1 }, { accuracy_m: 99 })], { labelled: true, refineVersion: 0 })[0];
  const same = resolveLabels([feat(0, { activity: 'vehicle', phase_id: 1 }, { accuracy_m: 99 })], { labelled: true, refineVersion: 1 })[0];
  assert.strictEqual(pickLabels(first, older), first, 'a lower refine_version never wins');
  const m = mergeFeatures([first], [later]);
  assert.strictEqual(m.length, 1);
  assert.strictEqual(m[0].properties.activity, 'run');
  assert.strictEqual(m[0].properties.refined, true);
  assert.strictEqual(m[0].properties.accuracy_m, 5, 'every other property from the first copy');
  assert.strictEqual(first.properties.activity, 'walk', 'the cached first copy is not modified');
  assert.strictEqual(mergeFeatures([first], [same])[0].properties.activity, 'vehicle', 'same version: the later file');
  const oldCopy = feat(0, {}, { accuracy_m: 1 });
  assert.strictEqual(pickLabels(first, oldCopy), first, 'an unlabelled copy takes no part');
}

// ---- runs of phase_id with day summaries off (section 3.1): no numbers at all
{
  const f = resolveLabels([
    feat(0, { activity: 'walk', phase_id: WALK_ID, activity_conf: 80 }), feat(30), feat(60),
    feat(90, { activity: 'unknown', phase_id: 0 }), feat(120),
    feat(600, { activity: 'vehicle', phase_id: VEHICLE_ID, refined: true }), feat(630),
    feat(900, { activity: 'walk', phase_id: WALK_ID }),   // the same id again after another phase: a new run
  ], { labelled: true, refineVersion: 1 });
  const pts = f.map(pt);
  assert.strictEqual(hasLabels(pts), true);
  const runs = phaseRuns(pts);
  assert.strictEqual(runs.length, 3);
  assert.deepStrictEqual(runs.map((r) => [r.activity, r.count, r.refined]), [['walk', 3, false], ['vehicle', 2, true], ['walk', 1, false]]);
  assert.strictEqual(runs[0].t0, T0); assert.strictEqual(runs[0].t1, T0 + 60000);
  assert.strictEqual(runs[0].activity_conf, 80);
  const cards = phaseCards(pts, new Map());
  assert.strictEqual(cards[0].distance_m, null); assert.strictEqual(cards[0].moving_ms, null);
  assert.ok(!('speed' in cards[0]));
  assert.strictEqual(phaseIdOf(pts[3]), 0);
}

// ---- day summaries on: the record of the same phase_id adds its numbers; user_activity wins (section 3)
{
  const pts = resolveLabels([feat(600, { activity: 'vehicle', phase_id: VEHICLE_ID }), feat(630)], { labelled: true }).map(pt);
  const days = new Map([['2026-12-20', { date: '2026-12-20', phases: [{ phase_id: VEHICLE_ID, start_ts: VEHICLE_ID, end_ts: VEHICLE_ID + 30000, activity: 'vehicle', user_activity: 'bike', distance_m: 18400, moving_ms: 1500000, point_count: 61, parking_ref: 'p-1' }] }]]);
  const recs = phaseRecords(days);
  assert.strictEqual(recs.size, 1);
  const c = phaseCards(pts, recs)[0];
  assert.strictEqual(c.activity, 'bike'); assert.strictEqual(c.user, true);
  assert.strictEqual(c.distance_m, 18400); assert.strictEqual(c.moving_ms, 1500000); assert.strictEqual(c.parking_ref, 'p-1');
  assert.strictEqual(c.count, 2, 'the count is of the points shown');
  assert.strictEqual(recordActivity({ activity: 'run' }), 'run');
  assert.strictEqual(recordActivity({ activity: 'walk', user_activity: 'other' }), 'unknown', 'a word outside the enum reads as unknown');
  assert.strictEqual(activityFromUserWord('train'), 'vehicle');
  assert.strictEqual(activityFromUserWord('other'), 'unknown');
  assert.strictEqual(activityFromUserWord('bike'), 'bike');
  assert.strictEqual(activityFromUserWord('x'), null);
  assert.strictEqual(phaseRecords(null).size, 0);
}

assert.match(NO_PHASES_NOTE, /no phases from the app \(recorded by an older version\)/);
console.log('phases test OK');
