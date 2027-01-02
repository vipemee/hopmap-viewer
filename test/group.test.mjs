// VG2: the group on the viewer, without the page (src/group.mjs). Contract: hopmap docs/VIEWER-GROUP.md. Made-up people and places.
import assert from 'node:assert';
import test from 'node:test';
import { readGroupFile, mergeGroups, memberName, ageText, memberStatus, groupLateText } from '../src/group.mjs';
import { setLocale } from '../src/i18n/index.mjs';

const MIN = 60000, NOW = 1798700000000;
const G = '5f0c2a9b7d3e4168', SAM = '0a1b2c3d4e5f6071', LOU = '1122334455667788', KIM = '99aabbccddeeff00';
const member = (key, o = {}) => ({ key, name: 'Sam', style: 2, t: NOW - 12 * MIN, lat: 10, lon: 10.1, accM: 8, ...o });
const file = (members, o = {}) => ({ v: 1, kind: 'hopmap-group', exportedAt: NOW, group: { key: G, name: 'Family' }, members, _pad: '   ', ...o });
const read = (...args) => readGroupFile(file(...args));

test('the example of the contract is read', () => {
  const g = readGroupFile({
    v: 1, kind: 'hopmap-group', exportedAt: 1798700000000, group: { key: G, name: 'Family', self: ['77aa01c4e2b95d30', 'c3d2e1f00f1e2d3c'] },
    members: [{ key: SAM, name: 'Sam', style: 2, t: 1798699900000, lat: 0.0, lon: 0.0, accM: 8.0,
      status: { v: 1, at: 1798699950000, state: 'still', stillSince: 1798690000000, declaredMs: 300000, nextNewsBy: 1798700475000, reason: 'still' } }],
    _pad: '  ',
  });
  assert.deepEqual(g, { exportedAt: NOW, key: G, name: 'Family', self: ['77aa01c4e2b95d30', 'c3d2e1f00f1e2d3c'], members: [{ key: SAM, name: 'Sam', style: 2, t: 1798699900000, lat: 0, lon: 0, accM: 8,
    status: { v: 1, at: 1798699950000, state: 'still', stillSince: 1798690000000, declaredMs: 300000, nextNewsBy: 1798700475000, reason: 'still' } }] });
  const ev = memberStatus(g.members[0], NOW);
  assert.deepEqual([ev.key, ev.badge, ev.notCurrent], ['status_here_still', false, false]);
});

test('a file that this viewer does not know is ignored, unknown fields too', () => {
  assert.equal(read([member(SAM)], { v: 2 }), null);
  assert.equal(read([member(SAM)], { v: '1' }), null);
  assert.equal(read([member(SAM)], { kind: 'hopmap-days' }), null);
  assert.equal(read([member(SAM)], { group: { key: 'x' } }), null);
  for (const x of [null, [], 'text', 3, {}]) assert.equal(readGroupFile(x), null);
  const g = read([member(SAM, { battery: 41, past: [1, 2] })], { later: true });
  assert.deepEqual(Object.keys(g.members[0]).sort(), ['accM', 'key', 'lat', 'lon', 'name', 'status', 'style', 't']);
  assert.deepEqual(read(undefined).members, []);
});

test('a member without key, time or place is left out, the others are shown', () => {
  const bad = [
    member(SAM, { lat: undefined }), member(SAM, { lon: null }), member(SAM, { lat: '10' }), member(SAM, { lat: 91 }), member(SAM, { lon: 181 }),
    member(SAM, { t: undefined }), member(SAM, { t: 0 }), member('short'), member('"><img src=x>0000'), member(SAM.toUpperCase() + 'A'), null, 'text',
  ];
  assert.deepEqual(read([...bad, member(LOU, { name: 'Lou' })]).members.map((m) => m.name), ['Lou']);
});

test('names and looks: made safe, never trusted', () => {
  const one = (o) => read([member(SAM, o)]).members[0];
  assert.equal(one({ name: '<img src=x onerror=alert(1)>' }).name, '<img src=x onerror=alert(1)>', 'kept as text: the page escapes it');
  assert.equal(one({ name: 'A\u0000b\n\u202ec\u2066d' }).name, 'A b c d');
  assert.equal([...one({ name: '🐸'.repeat(60) }).name].length, 40);
  setLocale('en');
  for (const name of [undefined, '', ' \n ', 7]) assert.equal(memberName(one({ name })), 'Member');
  setLocale('fr');
  assert.equal(memberName(one({ name: undefined })), 'Membre');
  setLocale('en');
  for (const style of [8, -1, 1.5, '2', undefined]) assert.equal(one({ style }).style, 0);
  for (const accM of [-3, '8', undefined]) assert.equal(one({ accM }).accM, null);
});

test('only the allowed fields of a status are read', () => {
  const st = read([member(SAM, { status: { at: NOW, state: 'still', battery: { pct: 41 }, reason: 7, nextNewsBy: 'soon', extra: 1 } })]).members[0].status;
  assert.deepEqual(st, { v: 1, at: NOW, state: 'still' });
  const withV = (v) => read([member(SAM, { status: { v, at: NOW, state: 'still' } })]).members[0].status;
  assert.deepEqual(withV(1), { v: 1, at: NOW, state: 'still' });
  for (const v of [2, 1.5, '1', null, {}]) assert.equal(withV(v), null, 'status version ' + v);
  assert.equal(read([member(SAM, { status: { state: 'still' } })]).members[0].status, null);
});

test('two phones in one group: the members of the last file, each once with the newest position', () => {
  const a = read([member(SAM, { t: NOW - 20 * MIN, lat: 1 }), member(KIM, { name: 'Kim' })], { exportedAt: NOW });
  const b = read([member(SAM, { t: NOW - 2 * MIN, lat: 2, name: undefined }), member(LOU, { name: 'Lou', t: NOW })], { exportedAt: NOW - 40 * MIN, group: { key: G, name: 'Old name' } });
  for (const both of [[a, b], [b, a]]) {
    const [g, ...others] = mergeGroups(both);
    assert.equal(others.length, 0);
    assert.deepEqual([g.name, g.exportedAt], ['Family', NOW], 'the phone that wrote last names the group');
    assert.deepEqual(g.members.map((m) => [m.name, m.lat]), [['Kim', 10], ['Sam', 2]], 'Lou stopped sharing: only in the older file');
  }
  assert.equal(mergeGroups([read([member(SAM), member(SAM, { t: NOW, lat: 5 })])])[0].members[0].lat, 5, 'also twice in one file');
});

test('a paired phone is not one of the members', () => {
  const A = ['aa00000000000001', 'aa00000000000002'], B = ['bb00000000000001'];
  const withSelf = (members, self, o) => read(members, { group: { key: G, name: 'Family', self }, ...o });
  const a = withSelf([member(SAM), member(B[0], { name: 'Phone B' })], A), b = withSelf([member(SAM), member(A[1], { name: 'Phone A' })], B, { exportedAt: NOW - MIN });
  const shown = (...files) => mergeGroups(files)[0].members.map((m) => m.name);
  assert.deepEqual(shown(a, b), ['Sam'], 'also by the key of the older file');
  assert.deepEqual(shown(b), ['Sam', 'Phone A'].sort(), 'only one of them paired here: the other is a member');
  assert.deepEqual(shown(withSelf([member(SAM)], [SAM])), []);
  const elsewhere = read([], { group: { key: KIM, self: [SAM] } });
  assert.deepEqual(mergeGroups([a, elsewhere]).find((g) => g.key === G).members.length, 2, 'the key of another group says nothing');
  for (const [self, kept] of [[undefined, []], ['aa00000000000001', []], [[7, 'x', A[0]], [A[0]]], [{}, []]]) assert.deepEqual(withSelf([], self).self, kept);
});

test('two phones in different groups: both groups, the same person in each', () => {
  const other = read([member(SAM)], { group: { key: KIM, name: 'Club' } });
  const all = mergeGroups([read([member(SAM)]), other]);
  assert.deepEqual(all.map((g) => g.name), ['Club', 'Family']);
  assert.equal(new Set(all.flatMap((g) => g.members.map((m) => m.id))).size, 2);
  assert.deepEqual(mergeGroups([]), []);
});

test('the age is that of the position', () => {
  setLocale('en');
  assert.equal(ageText(NOW - 12 * MIN, NOW), 'position from 12 min ago');
  assert.equal(ageText(NOW + 30000, NOW), 'position from 0 s ago', 'clocks a little apart');
  assert.match(ageText(NOW + 2 * 3600000, NOW), /^position dated .*\d\d:\d\d$/, 'never "now" for a time ahead');
  assert.equal(ageText(NOW - 73 * 3600000, NOW), 'position from 3 days ago');
  setLocale('fr');
  assert.equal(ageText(NOW - 12 * MIN, NOW), 'position d\'il y a 12 min');
  setLocale('en');
});

test('status: same rules as for the phones of the owner', () => {
  const ev = (status, t = NOW - 12 * MIN) => memberStatus(read([member(SAM, { t, status })]).members[0], NOW);
  assert.equal(ev(undefined), null, 'no status: the age only');
  assert.equal(ev({ at: NOW - MIN }), null, 'a status that promises nothing: the age only');
  const late = ev({ at: NOW - 60 * MIN, state: 'walking', declaredMs: 300000, nextNewsBy: NOW - 50 * MIN, reason: 'none' }, NOW - 60 * MIN);
  assert.deepEqual([late.key, late.badge, late.notCurrent], ['status_overdue', true, true]);
  const off = ev({ at: NOW - MIN, state: 'still', reason: 'location_off', reasonSince: NOW - 5 * MIN });
  assert.deepEqual([off.key, off.badge, off.notCurrent], ['status_location_off', true, true]);
  const gasp = ev({ at: NOW - MIN, reason: 'last_gasp', gasp: 'battery_low', battery: { pct: 4 } });
  assert.equal(gasp.key, 'status_last_gasp_battery_low_nopct', 'no battery level of other people');
});

test('a line says when the phone last sent the group, after 45 minutes', () => {
  assert.equal(groupLateText({ exportedAt: NOW - 44 * MIN }, NOW), '');
  assert.match(groupLateText({ exportedAt: NOW - 46 * MIN }, NOW), /^Your phone has sent nothing about the group since /);
  assert.equal(groupLateText({ exportedAt: null }, NOW), '');
});
