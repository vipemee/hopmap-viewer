// V-F9 tests: sentence per case (hopmap docs/STATUS-REPORT.md section 5), old-phone tolerance, clock text. Synthetic data only.
// Run with Electron's node: ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe test/status-report.test.mjs
import assert from 'assert';
import { t } from '../src/i18n/index.mjs';
import en from '../src/i18n/en.mjs';
import { evaluateStatus, lastCheckOf, slackFor, DEFAULT_MOVING_DECLARED_MS } from '../src/status-report.mjs';
import { fmtClock, fmtSpan } from '../src/clock-text.mjs';

const M = 60000;
const at = (h, m = 0, day = 12) => new Date(2026, 11, day, h, m).getTime();   // local time: the clock text is local too
const NOW = at(10, 0);

// The sentence as the user reads it (the `laststate` key is resolved by the UI the same way)
const say = (ev) => { const p = { ...ev.params }; if (p.laststate) p.laststate = t(p.laststate); return t(ev.key, p); };
const status = (extra = {}) => ({ v: 1, kind: 'status', seq: 1, at: at(9, 40), state: 'still', stillSince: at(2, 10), declaredMs: 30 * M, nextNewsBy: at(9, 40) + 30 * M + slackFor(30 * M), mode: 'normal', reason: 'still', ...extra });

// ---- clock text
assert.strictEqual(fmtClock(at(2, 10), NOW), '02:10');
assert.strictEqual(fmtClock(at(23, 5, 11), NOW), '11.12 23:05');
assert.strictEqual(fmtClock(NaN, NOW), '');
assert.strictEqual(fmtSpan(20000), '20 s'); assert.strictEqual(fmtSpan(4 * M), '4 min');
assert.strictEqual(fmtSpan(15 * M, { approx: true }), '~15 min'); assert.strictEqual(fmtSpan(125 * M), '2 h 05');
assert.strictEqual(fmtSpan(-5), '0 s');

// ---- every key of the doc exists in the catalogue (the doc table, section 5)
for (const k of ['status_here_still', 'status_probably_still', 'status_detail_seen', 'status_detail_check', 'status_detail_check_src', 'status_src_gps', 'status_src_approx', 'status_detail_sent', 'status_detail_fix_src', 'status_warning', 'status_night_quiet', 'status_moving', 'status_overdue', 'status_location_off', 'status_permission_missing',
  'status_recording_disabled', 'status_battery_saver', 'status_no_network', 'status_no_gps_fix', 'status_state_unknown', 'status_state_unknown_now', 'status_upload_failing', 'status_upload_failing_corrupt', 'status_upload_failing_refused', 'status_last_gasp_battery_low', 'status_last_gasp_battery_low_nopct', 'status_last_gasp_shutdown',
  'status_last_gasp_location_off', 'status_last_gasp_permission_revoked', 'status_unknown_old_phone', 'watch_sent', 'watch_answered', 'watch_no_answer', 'watch_refused', 'watch_rate_limited']) {
  assert.ok(typeof en[k] === 'string' && en[k], 'missing key ' + k);
}

// ---- case 1: announced quiet period
{
  const ev = evaluateStatus(status(), { nowMs: NOW, lastNewsMs: at(9, 0) });
  assert.strictEqual(ev.key, 'status_here_still'); assert.strictEqual(ev.kind, 'quiet'); assert.strictEqual(ev.badge, false); assert.strictEqual(ev.tone, 'ok'); assert.strictEqual(ev.notCurrent, false);
  assert.strictEqual(say(ev), 'Here, still since 02:10 (status sent 09:40).');
  const night = evaluateStatus(status({ reason: 'night_quiet', mode: 'night', declaredMs: 15 * M, nextNewsBy: at(9, 40) + 15 * M + slackFor(15 * M) }), { nowMs: NOW, lastNewsMs: at(9, 0) });
  assert.strictEqual(night.key, 'status_night_quiet'); assert.strictEqual(say(night), 'Here, still since 02:10 (night mode, status sent 09:40).'); assert.strictEqual(night.badge, false);
}

// ---- case 2: overdue (the phone is silent past its promise)
{
  const late = at(11, 0);   // promise ran out at 10:32:30
  const ev = evaluateStatus(status(), { nowMs: late, lastNewsMs: at(9, 0) });
  assert.strictEqual(ev.key, 'status_probably_still'); assert.strictEqual(ev.tone, 'overdue'); assert.strictEqual(ev.notCurrent, true); assert.strictEqual(ev.badge, true);
  assert.strictEqual(say(ev), 'Probably here, still since 02:10; last check 09:40.');
  assert.strictEqual(say(evaluateStatus(status({ lastFixSrc: 'gps' }), { nowMs: late, lastNewsMs: at(9, 0) })), 'Probably here, still since 02:10; last check 09:40.', 'late sentence has no source');
  const mov = evaluateStatus(status({ state: 'vehicle', reason: 'none', declaredMs: 5 * M, nextNewsBy: at(9, 40) + 5 * M + slackFor(5 * M) }), { nowMs: at(10, 0), lastNewsMs: at(9, 40) });
  assert.strictEqual(mov.key, 'status_overdue'); assert.strictEqual(mov.notCurrent, true); assert.strictEqual(mov.badge, true);
  assert.strictEqual(say(mov), 'No news since 09:40 (expected every ~5 min). Last known: in a vehicle. It may be in a tunnel or without network. Do not assume this is the current position.');
  // only after the promise: right at the limit it is still "as announced"
  const edge = status();
  assert.strictEqual(evaluateStatus(edge, { nowMs: edge.nextNewsBy, lastNewsMs: at(9, 0) }).kind, 'quiet');
  assert.strictEqual(evaluateStatus(edge, { nowMs: edge.nextNewsBy + 30000, lastNewsMs: at(9, 0) }).kind, 'quiet', 'clock skew tolerated');
  assert.strictEqual(evaluateStatus(edge, { nowMs: edge.nextNewsBy + 2 * M, lastNewsMs: at(9, 0) }).kind, 'overdue');
}

// ---- case 3: reported problems, each with its own sentence and a warning tone
{
  const cases = [
    [{ reason: 'location_off', reasonSince: at(8, 15) }, 'status_location_off', 'Location is switched off on this phone since 08:15.', true],
    [{ reason: 'permission_missing', reasonSince: at(8, 15) }, 'status_permission_missing', 'HopMap has no location permission on this phone since 08:15.', true],
    [{ reason: 'recording_disabled', reasonSince: at(8, 15) }, 'status_recording_disabled', 'Recording is switched off on this phone since 08:15.', true],
    [{ reason: 'battery_saver', reasonSince: at(8, 15) }, 'status_battery_saver', 'Battery saver is on since 08:15: updates may be late.', false],
    [{ reason: 'no_network', reasonSince: at(7, 30) }, 'status_no_network', 'The phone had no network from 07:30; positions are kept on the phone and sent when it reconnects.', false],
    [{ reason: 'last_gasp', gasp: 'battery_low', battery: { pct: 14, charging: false } }, 'status_last_gasp_battery_low', 'Last message at 09:40: battery low (about 14 %). The phone may have switched off.', true],
    [{ reason: 'last_gasp', gasp: 'battery_low' }, 'status_last_gasp_battery_low_nopct', 'Last message at 09:40: battery low. The phone may have switched off.', true],
    [{ reason: 'last_gasp', gasp: 'shutdown' }, 'status_last_gasp_shutdown', 'Last message at 09:40: the phone was shutting down.', true],
    [{ reason: 'last_gasp', gasp: 'location_off' }, 'status_last_gasp_location_off', 'Last message at 09:40: location was switched off.', true],
    [{ reason: 'last_gasp', gasp: 'permission_revoked' }, 'status_last_gasp_permission_revoked', 'Last message at 09:40: the location permission was revoked.', true],
  ];
  for (const [extra, key, text, notCurrent] of cases) {
    const ev = evaluateStatus(status(extra), { nowMs: NOW, lastNewsMs: at(9, 0) });
    assert.strictEqual(ev.key, key, key); assert.strictEqual(ev.kind, 'reported'); assert.strictEqual(ev.tone, 'warn'); assert.strictEqual(say(ev), text); assert.strictEqual(ev.notCurrent, notCurrent, key);
  }
  // a reported reason wins over overdue (the phone said why it is silent)
  assert.strictEqual(evaluateStatus(status({ reason: 'location_off', reasonSince: at(8, 15) }), { nowMs: at(15, 0), lastNewsMs: at(9, 0) }).kind, 'reported');
  // ... but a problem announced BEFORE the last news is old: the phone has recovered and uploaded since
  const old = evaluateStatus(status({ reason: 'location_off', at: at(8, 20) }), { nowMs: NOW, lastNewsMs: at(9, 55) });
  assert.strictEqual(old.kind, 'moving');
  // an unknown reason or gasp (a newer phone) never crashes and never invents a sentence
  assert.strictEqual(evaluateStatus(status({ reason: 'something_new' }), { nowMs: NOW, lastNewsMs: at(9, 0) }).kind, 'quiet');
  assert.strictEqual(evaluateStatus(status({ reason: 'last_gasp', gasp: 'zzz' }), { nowMs: NOW, lastNewsMs: at(9, 0) }).kind, 'quiet');
}

// ---- CR-X4: a last_gasp that never ended (a later lastFixAt) is stale: the normal sentence, not "shutting down"
{
  const run = (extra) => evaluateStatus(status({ reason: 'last_gasp', gasp: 'shutdown', reasonSince: at(9, 30), ...extra }), { nowMs: NOW, lastNewsMs: at(9, 0) });
  const stale = run({ lastFixAt: at(9, 38) });
  assert.notStrictEqual(stale.kind, 'reported');
  assert.strictEqual(stale.notCurrent, false);
  assert.ok(!/shutting down/.test(say(stale)), say(stale));
  assert.strictEqual(stale.kind, 'quiet'); // same sentence as a still phone with no reason
  assert.strictEqual(stale.key, evaluateStatus(status(), { nowMs: NOW, lastNewsMs: at(9, 0) }).key);
  // no reasonSince: the status time stands in for it
  assert.strictEqual(run({ reasonSince: undefined, lastFixAt: at(9, 41) }).kind, 'quiet');
  assert.strictEqual(run({ reasonSince: undefined, lastFixAt: at(9, 39) }).kind, 'reported');
  // a fix BEFORE or AT the reason start does not clear it; no lastFixAt does not either
  assert.strictEqual(run({ lastFixAt: at(9, 30) }).kind, 'reported');
  assert.strictEqual(run({ lastFixAt: at(9, 10) }).kind, 'reported');
  assert.strictEqual(run({}).kind, 'reported');
  assert.strictEqual(run({ lastFixAt: 'x' }).kind, 'reported');
  // other reasons are untouched by lastFixAt
  assert.strictEqual(evaluateStatus(status({ reason: 'location_off', reasonSince: at(9, 30), lastFixAt: at(9, 38) }), { nowMs: NOW, lastNewsMs: at(9, 0) }).kind, 'reported');
}

// ---- upload_failing (STATUS-REPORT.md: after no_network in the priority order; detail corrupt | refused)
{
  const run = (extra, over = {}) => evaluateStatus(status(extra), { nowMs: NOW, lastNewsMs: at(9, 0), ...over });
  const since = at(8, 45);
  const cases = [
    [{}, 'status_upload_failing', 'Uploads have been failing since 08:45; positions are kept on the phone and sent when it works again.'],
    [{ detail: 'corrupt' }, 'status_upload_failing_corrupt', 'Uploads have been failing since 08:45: a history file on the server is damaged; the phone is repairing it. Positions are kept on the phone.'],
    [{ detail: 'refused' }, 'status_upload_failing_refused', 'Uploads have been failing since 08:45: the server refused them. Positions are kept on the phone and sent when it works again.'],
    [{ detail: 'something_new' }, 'status_upload_failing', null],   // unknown detail: the plain sentence
    [{ detail: 42 }, 'status_upload_failing', null], [{ detail: null }, 'status_upload_failing', null], [{ detail: '__proto__' }, 'status_upload_failing', null],
  ];
  for (const [extra, key, text] of cases) {
    const ev = run({ reason: 'upload_failing', reasonSince: since, ...extra });
    assert.strictEqual(ev.key, key, JSON.stringify(extra)); assert.strictEqual(ev.kind, 'reported'); assert.strictEqual(ev.tone, 'warn');
    assert.strictEqual(ev.notCurrent, true, 'uploads fail: the shown position is old');
    if (text) assert.strictEqual(say(ev), text);
    assert.ok(!/no network/i.test(say(ev)), 'never says "no network"');
  }
  // a detail on another reason changes nothing; no_network keeps its own sentence (the phone reports one reason, no_network ranks first)
  assert.strictEqual(run({ reason: 'no_network', reasonSince: since, detail: 'corrupt' }).key, 'status_no_network');
  assert.strictEqual(run({ reason: 'no_network', reasonSince: since }).notCurrent, false);
  // reported while the phone is silent: still the reported problem, not "overdue"
  assert.strictEqual(run({ reason: 'upload_failing', reasonSince: since, detail: 'refused' }, { nowMs: at(15, 0) }).kind, 'reported');
  // an upload_failing status older than the last news: the phone recovered and uploaded since
  assert.strictEqual(run({ reason: 'upload_failing', reasonSince: since, at: at(8, 50) }, { lastNewsMs: at(9, 55) }).kind, 'moving');
  // old phone / no reason: unaffected
  assert.strictEqual(run({}).key, 'status_here_still');
  assert.strictEqual(evaluateStatus(null, { nowMs: NOW, lastNewsMs: at(9, 0) }).key, 'status_unknown_old_phone');
}

// ---- case 4: moving, and a status made stale by newer uploads
{
  const mv = status({ state: 'walking', reason: 'none', at: at(9, 58), declaredMs: 5 * M, nextNewsBy: at(9, 58) + 5 * M + slackFor(5 * M) });
  const ev = evaluateStatus(mv, { nowMs: NOW, lastNewsMs: at(9, 55) });
  assert.strictEqual(ev.key, 'status_moving'); assert.strictEqual(say(ev), 'Moving, updated 2 min ago.');
  // positions keep arriving after an old "still" status: not overdue, not "still"
  const stale = evaluateStatus(status(), { nowMs: NOW, lastNewsMs: at(9, 57) });
  assert.strictEqual(stale.key, 'status_moving'); assert.strictEqual(stale.params.ago, '3 min');
  // ... and when those uploads stop, the usual moving slot (5 min + slack) is the promise
  assert.strictEqual(evaluateStatus(status(), { nowMs: at(9, 58), lastNewsMs: at(9, 50) }).kind, 'moving');
  const stale2 = evaluateStatus(status(), { nowMs: at(10, 20), lastNewsMs: at(9, 50) });
  assert.strictEqual(stale2.kind, 'overdue'); assert.ok(/Last known: moving\./.test(say(stale2)));
  assert.strictEqual(DEFAULT_MOVING_DECLARED_MS, 5 * M);
}

// ---- old phones and unusable status: "Last seen", never "phone dead", never a position claim
{
  for (const bad of [null, undefined, {}, { v: 2, kind: 'status', seq: 1, at: at(9, 0) }, 'junk', { v: 1, kind: 'status', seq: 1 }]) {
    const ev = evaluateStatus(bad, { nowMs: NOW, lastNewsMs: at(9, 0) });
    assert.strictEqual(ev.key, 'status_unknown_old_phone', JSON.stringify(bad));
    assert.strictEqual(say(ev), 'Last seen 09:00. (This phone does not announce its status.)');
    assert.strictEqual(ev.notCurrent, false); assert.strictEqual(ev.tone, 'info');
    assert.ok(!/dead|lost/i.test(say(ev)));
  }
  assert.strictEqual(evaluateStatus(null, { nowMs: NOW, lastNewsMs: 0 }), null, 'nothing known: nothing said');
  // a status with no promise at all says nothing about silence
  const nop = evaluateStatus({ v: 1, kind: 'status', seq: 1, at: at(9, 40), state: 'still' }, { nowMs: at(23, 0), lastNewsMs: at(9, 0) });
  assert.strictEqual(nop.key, 'status_unknown_old_phone');
  // declared interval without nextNewsBy: computed from the formula
  const calc = evaluateStatus({ v: 1, kind: 'status', seq: 1, at: at(9, 40), state: 'still', declaredMs: 30 * M, reason: 'still' }, { nowMs: NOW, lastNewsMs: at(9, 0) });
  assert.strictEqual(calc.kind, 'quiet');
  // unknown extra fields are harmless
  assert.strictEqual(evaluateStatus(status({ future: { a: 1 } }), { nowMs: NOW, lastNewsMs: at(9, 0) }).kind, 'quiet');
}

// ---- MV4: reason no_gps_fix (STATUS-REPORT.md: after battery_saver, before no_network), state unknown
{
  const run = (extra, over = {}) => evaluateStatus(status(extra), { nowMs: NOW, lastNewsMs: at(9, 0), ...over });
  const since = at(9, 5);
  const SENTENCE = 'No GPS signal since 09:05: the phone only gets coarse positions, so the movement is unknown. Positions are kept when it finds the signal again.';
  // alone: its own sentence, warning tone, the position is not necessarily current
  const ev = run({ state: 'unknown', reason: 'no_gps_fix', reasonSince: since });
  assert.strictEqual(ev.key, 'status_no_gps_fix'); assert.strictEqual(ev.kind, 'reported'); assert.strictEqual(ev.tone, 'warn'); assert.strictEqual(ev.notCurrent, true);
  assert.strictEqual(say(ev), SENTENCE);
  // without reasonSince: the time of the status; without any time the sentence is still given (no crash)
  assert.strictEqual(say(run({ state: 'unknown', reason: 'no_gps_fix', reasonSince: undefined })), SENTENCE.replace('09:05', '09:40'));
  assert.strictEqual(run({ state: 'unknown', reason: 'no_gps_fix', reasonSince: 'x' }).key, 'status_no_gps_fix');
  // still a reported problem while the phone is silent (not "overdue", not "moving")
  assert.strictEqual(run({ state: 'unknown', reason: 'no_gps_fix', reasonSince: since }, { nowMs: at(15, 0) }).kind, 'reported');
  // priority is the phone's (one reason per status): whatever reason arrives keeps its own sentence, no_gps_fix never borrows another
  for (const [reason, key] of [['location_off', 'status_location_off'], ['permission_missing', 'status_permission_missing'], ['recording_disabled', 'status_recording_disabled'],
    ['battery_saver', 'status_battery_saver'], ['no_network', 'status_no_network'], ['upload_failing', 'status_upload_failing']]) {
    assert.strictEqual(run({ state: 'unknown', reason, reasonSince: since }).key, key, reason + ' keeps its sentence even with state unknown');
  }
  // no_network does NOT make the position not-current, no_gps_fix does
  assert.strictEqual(run({ reason: 'no_network', reasonSince: since }).notCurrent, false);
  // the contract order, as the phone sends it: no_gps_fix ranks after battery_saver and before no_network (documented in the sentence table)
  // a status older than the last news: the phone found its signal and uploaded since
  assert.strictEqual(run({ state: 'unknown', reason: 'no_gps_fix', reasonSince: since, at: at(9, 20) }, { lastNewsMs: at(9, 55) }).kind, 'moving');
  // old phone and old statuses unaffected
  assert.strictEqual(run({}).key, 'status_here_still');
  assert.strictEqual(evaluateStatus(null, { nowMs: NOW, lastNewsMs: at(9, 0) }).key, 'status_unknown_old_phone');

  // state unknown (or a word this reader does not know) is never movement: not "moving", not "still"
  for (const state of ['unknown', 'teleporting', '']) {
    const calm = run({ state, reason: 'none', declaredMs: 5 * M, nextNewsBy: at(9, 40) + 5 * M + slackFor(5 * M) }, { nowMs: at(9, 42) });
    assert.strictEqual(calm.kind, 'unknown', state); assert.strictEqual(calm.notCurrent, true);
    assert.ok(!/moving|still|walking|vehicle/i.test(say(calm)), 'no movement word: ' + say(calm));
    const late = run({ state, reason: 'none', declaredMs: 5 * M, nextNewsBy: at(9, 40) + 5 * M + slackFor(5 * M) }, { nowMs: at(12, 0) });
    assert.strictEqual(late.key, 'status_overdue'); assert.ok(/Last known: unknown\./.test(say(late)), say(late));
  }
  // an unknown value in other fields stays tolerated
  assert.strictEqual(run({ state: 'unknown', reason: 'no_gps_fix_v2' }).kind, 'unknown');
}

// ---- ST1: source of the fix (lastFixSrc), fresh vs late, badge
{
  const fresh = (extra) => evaluateStatus(status(extra), { nowMs: NOW, lastNewsMs: at(9, 0) });
  for (const [src, word] of [['gps', 'GPS'], ['network', 'network'], ['fused', 'fused']]) {
    const ev = fresh({ lastFixSrc: src });
    assert.strictEqual(ev.key, 'status_here_still'); assert.strictEqual(say(ev), `Here, still since 02:10 (status sent 09:40, last fix ${word}).`);
  }
  // absent, unknown, wrongly typed or differently cased: no source in the sentence
  for (const bad of [undefined, null, 'satellite', '', 'GPS', 7, {}, []]) {
    const ev = fresh(bad === undefined ? {} : { lastFixSrc: bad });
    assert.strictEqual(ev.key, 'status_here_still', String(bad)); assert.strictEqual(say(ev), 'Here, still since 02:10 (status sent 09:40).');
  }
  // night mode never shows the source
  assert.strictEqual(say(fresh({ reason: 'night_quiet', mode: 'night', lastFixSrc: 'gps' })), 'Here, still since 02:10 (night mode, status sent 09:40, last fix GPS).');
  // the badge: every problem reason, and late; nothing for a normal status
  for (const reason of ['no_network', 'no_gps_fix', 'upload_failing', 'location_off', 'permission_missing', 'recording_disabled', 'battery_saver']) {
    const ev = fresh({ reason, reasonSince: at(8, 0), state: reason === 'no_gps_fix' ? 'unknown' : 'still' });
    assert.strictEqual(ev.badge, true, reason);
  }
  for (const gasp of ['battery_low', 'shutdown']) assert.strictEqual(fresh({ reason: 'last_gasp', gasp }).badge, true, 'last_gasp ' + gasp);
  assert.strictEqual(fresh({}).badge, false, 'normal still');
  assert.strictEqual(fresh({ reason: 'none', state: 'walking', declaredMs: 5 * M, nextNewsBy: at(9, 58) + 5 * M + slackFor(5 * M), at: at(9, 58) }).badge, false, 'normal moving');
  assert.strictEqual(fresh({ reason: 'something_new' }).badge, false, 'unknown reason code, not late: no badge');
  assert.strictEqual(evaluateStatus(null, { nowMs: NOW, lastNewsMs: at(9, 0) }).badge, false, 'old phone');
  // late = past the announced next-news time: the badge appears, the position is dimmed
  const edge = status();
  assert.strictEqual(evaluateStatus(edge, { nowMs: edge.nextNewsBy, lastNewsMs: at(9, 0) }).badge, false);
  assert.strictEqual(evaluateStatus(edge, { nowMs: edge.nextNewsBy + 2 * M, lastNewsMs: at(9, 0) }).badge, true);
  assert.strictEqual(t('status_warning', { text: 'x' }), 'Warning: x');
}

// ---- V-I4: honest last seen / last check (STATUS-REPORT.md sections 2 and 11: lastCheckTs, lastCheckSrc gps|coarse|none; snake_case read too)
{
  const run = (extra, o = {}) => evaluateStatus(status(extra), { nowMs: NOW, lastNewsMs: at(9, 0), ...o });
  const seen = at(9, 12);
  const gps = run({ lastCheckTs: at(9, 40), lastCheckSrc: 'gps' }, { lastSeenMs: seen });
  assert.strictEqual(gps.key, 'status_here_still'); assert.strictEqual(gps.badge, false);
  assert.strictEqual(say(gps), 'Here, still since 02:10 (last seen 09:12, last check 09:40, GPS).');
  const coarse = run({ lastCheckTs: at(9, 40), lastCheckSrc: 'coarse' }, { lastSeenMs: seen });
  assert.strictEqual(say(coarse), 'Here, still since 02:10 (last seen 09:12, last check 09:40, approximate, not GPS).');
  assert.ok(!/GPS\)/.test(say(coarse).replace('not GPS', '')), 'a coarse check is never called GPS');
  // none, an unknown source word and a missing source: the time only; no last seen when it is unknown
  assert.strictEqual(say(run({ lastCheckTs: at(9, 40), lastCheckSrc: 'none' })), 'Here, still since 02:10 (last check 09:40).');
  assert.strictEqual(say(run({ lastCheckTs: at(9, 40), lastCheckSrc: 'satellite' })), 'Here, still since 02:10 (last check 09:40).');
  assert.strictEqual(say(run({ lastCheckTs: at(9, 40) }, { lastSeenMs: seen })), 'Here, still since 02:10 (last seen 09:12, last check 09:40).');
  // the snake_case spelling, an ISO time, upper case
  assert.strictEqual(say(run({ last_check_ts: at(9, 40), last_check_src: 'GPS' })), 'Here, still since 02:10 (last check 09:40, GPS).');
  assert.strictEqual(say(run({ lastCheckTs: new Date(at(9, 40)).toISOString(), lastCheckSrc: 'coarse' })), 'Here, still since 02:10 (last check 09:40, approximate, not GPS).');
  // night mode
  assert.strictEqual(say(run({ reason: 'night_quiet', mode: 'night', lastCheckTs: at(9, 40), lastCheckSrc: 'coarse' })), 'Here, still since 02:10 (night mode, last check 09:40, approximate, not GPS).');
  // older phone: only the status time, never "checked" nor GPS; bad fields are the same as none
  assert.strictEqual(say(run({})), 'Here, still since 02:10 (status sent 09:40).');
  for (const bad of [{ lastCheckTs: 'x' }, { lastCheckTs: null }, { lastCheckSrc: 'gps' }]) assert.strictEqual(say(run(bad)), 'Here, still since 02:10 (status sent 09:40).');
  assert.strictEqual(lastCheckOf(null), null);
  // late: "Probably here" uses the real last check time when the phone sent it, and keeps the badge
  const late = run({ lastCheckTs: at(9, 30), lastCheckSrc: 'gps' }, { nowMs: at(11, 0) });
  assert.strictEqual(late.key, 'status_probably_still'); assert.strictEqual(late.badge, true); assert.strictEqual(say(late), 'Probably here, still since 02:10; last check 09:30.');
  // reported problems ignore the check fields
  assert.strictEqual(run({ reason: 'location_off', reasonSince: at(9, 0), lastCheckTs: at(9, 40), lastCheckSrc: 'gps' }).key, 'status_location_off');
}

console.log('status-report test OK');
