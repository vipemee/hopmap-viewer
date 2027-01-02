/**
 * VG2: the group that the paired phones send (hopmap docs/VIEWER-GROUP.md), in the real app against a WebDAV server in
 * memory. No phone writes group.sealed yet: the files are made here, with made-up people and places.
 *
 *   npx electron test/e2e-group.cjs        (E2E_SHOT_DIR=<folder>: pictures of the window)
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { safeStorage } = require('electron');
const { fakeCloud } = require('pond-desktop/testing');
const AUDIT = require('./contrast-audit.cjs');
const { inData, js, waitFor, sleep, openApp, shot, main, ok } = require('./e2e-app.cjs');

const MIN = 60000;
const PHONES = { a: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', b: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' };
const pass = (phone) => 'P-' + PHONES[phone];
const store = (phone) => 'HopMap/solo/' + PHONES[phone];
const COPY = 'keystore.sealed.viewer', GROUP = 'group.sealed', MARKER = 'viewer-unpaired.sealed';
const HOSTILE = '<img src=x onerror=pwned=1><a>Lou</a>';
const KEYS = { Sam: '0000000000000001', [HOSTILE]: '0000000000000002', Kim: '0000000000000003', Rui: '0000000000000004', Ghost: '0000000000000005', Past: '0000000000000006', Left: '0000000000000007', 'My phone A': 'aaaa000000000001', 'My phone B': 'bbbb000000000001' };
const SELF = { a: [KEYS['My phone A'], 'aaaa000000000002'], b: [KEYS['My phone B']] };

const click = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
const refresh = () => click('#refreshBtn');
const names = `[...document.querySelectorAll('.group-row b')].map((e) => e.textContent)`;
const pins = `[...document.querySelectorAll('#map .group-icon .group-name')].map((e) => e.textContent)`;
const note = `[...document.querySelectorAll('.group-note')].map((e) => e.textContent).join()`;
const same = (code, list) => `JSON.stringify(${code}.sort()) === ${JSON.stringify(JSON.stringify([...list].sort()))}`;
const row = (name) => `[...document.querySelectorAll('.group-row')].find((e) => e.querySelector('b').textContent === ${JSON.stringify(name)})`;
const pin = (name) => `[...document.querySelectorAll('#map .group-icon')].find((e) => e.querySelector(".group-name").textContent.startsWith(${JSON.stringify(name)}))`;
const nobody = `document.getElementById('groupSection').hidden && !document.querySelector('.group-row, .group-icon')`;

main('group', async () => {
  const { sealV1, sealV2 } = await import(pathToFileURL(path.join(__dirname, 'fixtures-seal.mjs')).href);
  const cloud = await fakeCloud();
  const asked = [];
  cloud.before = ({ method, path: p }) => { asked.push(method + ' ' + p); };
  let gen = Date.now();
  const put = (phone, name, content, { at = ++gen, v1 = false } = {}) => {
    const text = JSON.stringify(content);
    cloud.put(store(phone) + '/' + name, v1 ? sealV1(text, pass(phone)) : sealV2(text, { passphrase: pass(phone), deviceId: PHONES[phone], name, gen: at }).file);
  };
  const now = Date.now();
  const trace = (lat) => ({ v: 2, kind: 'hopmap-trace', exportedAt: new Date(now).toISOString(), ...Object.fromEntries(['filtered', 'raw'].map((k) => [k, [0, 1, 2, 3].map((i) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [10 + i / 200, lat + (i % 2) / 300] }, properties: { timestamp: new Date(now - (40 - i * 10) * MIN).toISOString(), accuracy_m: 8 } }))])) });
  const member = (name, minutes, lat, lon, style, more) => ({ key: KEYS[name], name, style, t: now - minutes * MIN, lat, lon, accM: 9, ...more });
  const still = { at: now - MIN, state: 'still', stillSince: now - 50 * MIN, declaredMs: 60 * MIN, nextNewsBy: now + 60 * MIN, reason: 'still' };
  const silent = { at: now - 95 * MIN, state: 'walking', declaredMs: 5 * MIN, nextNewsBy: now - 85 * MIN, reason: 'none' };
  const group = (members, o = {}) => ({ v: 1, kind: 'hopmap-group', exportedAt: now, group: { key: '5f0c2a9b7d3e4168', name: 'Family' }, members, _pad: ' ', ...o });
  const SAM_A = member('Sam', 12, 10.0052, 10.0021, 2, { status: still }), LOU = member(HOSTILE, 95, 10.00719, 10.0102, 5, { status: silent }), KIM = member('Kim', 4, 9.99753, 10.00719, 0);
  const rui = (minutes) => ({ ...member('Rui', minutes, 9.9992, 10.0174, 7), name: undefined });
  // Each phone lists the other one of the owner; B wrote before A, when Left still shared a position.
  const fromA = [SAM_A, LOU, KIM, rui(20), member('My phone B', 2, 10.003, 10.016, 4), { ...member('Ghost', 1, 0, 0, 1), lat: undefined }];
  const fromB = [member('Sam', 3, 10.00637, 10.0152, 2, { status: still }), rui(6), member('Left', 7, 10.001, 10.001, 3), member('My phone A', 2, 10, 10.016, 6)];
  const OF_B = ['Sam', 'Member', 'Left', 'My phone A'];
  /** What a phone sends: exportedAt minutes ago. */
  const putGroup = (phone, minutes, members) => put(phone, GROUP, group(members, { exportedAt: now - minutes * MIN, group: { key: '5f0c2a9b7d3e4168', name: 'Family', self: SELF[phone] } }));
  put('a', COPY, trace(10)); put('b', COPY, trace(10.003));
  putGroup('a', 0, fromA); putGroup('b', 5, fromB);

  const save = async () => {
    const pairings = Object.keys(PHONES).map((phone, style) => ({ passphrase: pass(phone), sealedPath: store(phone) + '/' + COPY, style }));
    fs.writeFileSync(inData('account.sealed'), await safeStorage.encryptStringAsync(JSON.stringify({ v: 3, pairings })));
    fs.writeFileSync(inData('webdav.sealed'), await safeStorage.encryptStringAsync(JSON.stringify({ server: cloud.url, login: cloud.account.login, password: cloud.account.password })));
  };
  await save();
  const win = await openApp();
  const reload = async () => {
    const loaded = new Promise((r) => { win.webContents.once('did-finish-load', r); });
    win.webContents.reload();
    await loaded;
  };
  const audit = async (what) => {
    // The final colours, not those of a popup that is fading in.
    await js(`(() => { const st = document.createElement('style'); st.textContent = '* { transition: none !important; animation: none !important; } .leaflet-popup { opacity: 1 !important; }'; document.head.append(st); })()`);
    await sleep(200);
    assert.deepStrictEqual(await js(AUDIT), [], 'contrast: ' + what);
  };

  const ALL = ['Sam', HOSTILE, 'Kim', 'Member'];
  await waitFor(same(names, ALL) + ' && ' + same(pins, ALL), 'four members, each once, in the list and on the map');
  await waitFor(`document.querySelectorAll('.frog-icon:not(.group-icon)').length === 2`, 'the two phones of the owner');
  assert.match(await js(`${row('Member')}.querySelector('small').textContent`), /^position from [67] min ago$/, 'listed by A, seen last by B');
  assert.strictEqual(await js(`document.querySelector('#groupSection h3').textContent`), 'Family');
  assert.ok(await js(`typeof pwned === 'undefined' && !document.querySelector('.group-row img, .group-row a, .group-icon img, .group-icon a')`), 'a hostile name is a text');
  assert.match(await js(`${row('Sam')}.querySelector('small').textContent`), /^position from [34] min ago$/, 'the newest of the two phones');
  assert.ok(await js(`${pin('<img')}.matches('.not-current') && !!${pin('<img')}.querySelector('.frog-badge') && !!${row(HOSTILE)}.querySelector('.group-warn')`), 'late: dimmed, with the badge');
  assert.ok(await js(`document.querySelectorAll('.group-icon.not-current').length === 1 && document.querySelectorAll('.group-warn').length === 1`), 'the others are not');
  ok('members of two phones of one group: those of the last file, each once, the newest position, without the paired phones; a late one is dimmed; a hostile name is a text');

  await js(`document.getElementById('followBtn').click()`);
  await js(`${row('Sam')}.querySelector('.group-pick').click()`);
  const popup = `document.querySelector('.leaflet-popup-content')?.textContent`;
  await waitFor(`/^SamMember of Familyposition from [34] min ago, ±9 mHere, still since /.test(${popup})`, 'the popup of Sam');
  const centred = `(() => { const m = document.getElementById('map').getBoundingClientRect(), p = ${pin('Sam')}.getBoundingClientRect(); return Math.abs(p.x + p.width / 2 - m.x - m.width / 2) < 40 && Math.abs(p.y + p.height / 2 - m.y - m.height / 2) < 150; })()`;
  await waitFor(centred, 'the map centred on Sam');
  assert.ok(await js(`!document.getElementById('followBtn').classList.contains('on')`), 'the map no longer follows the phone');
  await shot('group-1-en'); await audit('the group');
  await js(`${row(HOSTILE)}.querySelector('.group-pick').click()`);
  await waitFor(`/^<img src=x onerror=pwned=1><a>Lou<.a>Member of Familyposition from 1 h 3[5-7] agoNo news since /.test(${popup}.replace(', ±9 m', ''))`, 'the popup of a late member');
  await js(`${row('Kim')}.querySelector('.group-pick').click()`);
  await waitFor(`/^KimMember of Familyposition from [45] min ago, ±9 m$/.test(${popup})`, 'no status: the age only');
  await js(`document.querySelector('.leaflet-popup-close-button').click()`);
  ok('popup: name, group, age of the position, status; a click in the list centres the map');

  await js(`(() => { const b = ${row('Kim')}.querySelector('.group-eye'); b.focus(); b.click(); })()`);
  await waitFor(same(pins, ALL.filter((n) => n !== 'Kim')), 'Kim hidden');
  assert.ok(await js(`document.activeElement.matches('.group-eye[aria-pressed="false"]')`), 'the keyboard stays on the eye');
  putGroup('a', 0, fromA.map((m) => (m.name === 'Kim' ? { ...m, t: now - MIN } : m)));
  await refresh();
  await waitFor(`/from (\\d+ s|[12] min) ago/.test(${row('Kim')}.querySelector('small').textContent)`, 'the next file');
  assert.ok(await js(same(pins, ALL.filter((n) => n !== 'Kim'))), 'still hidden after a refresh');
  await shot('group-2-hidden-en'); await audit('a hidden member');
  await js(`${row('Kim')}.querySelector('.group-pick').click()`);
  await waitFor(same(pins, ALL), 'a click on a hidden member shows it');
  ok('the eye hides a member, also after a refresh');

  // What is exported: the trace only.
  const files = await js(`(async () => {
    const got = [], real = URL.createObjectURL;
    URL.createObjectURL = (b) => { got.push(b.text()); return 'blob:none'; };
    const a = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = () => {};
    document.getElementById('downloadGeojson').click(); document.getElementById('exportGpxRange').click();
    await new Promise((r) => setTimeout(r, 800));
    URL.createObjectURL = real; HTMLAnchorElement.prototype.click = a;
    return Promise.all(got);
  })()`);
  assert.strictEqual(files.length, 2);
  assert.ok(/FeatureCollection/.test(files[0]) && /<gpx/.test(files[1]));
  for (const f of files) assert.ok(!/Sam|Lou|Kim|Family|10\.00637|9\.99753|10\.00719/.test(f), 'no member in an export');
  ok('GeoJSON and GPX: nothing about the members');

  // What the server may send wrongly.
  put('a', GROUP, group([member('Past', 1, 10, 10, 1)]), { at: 5 });
  await refresh();
  await waitFor(`/^The server returned an older copy of the group/.test(${note}) && ${same(names, ALL)}`, 'an older copy refused, the last good one kept');
  await shot('group-3-older-en'); await audit('the note');
  put('a', GROUP, group([member('Past', 1, 10, 10, 1)]), { v1: true });
  await refresh();
  await sleep(1500);
  assert.ok(await js(`/older copy of the group/.test(${note}) && ${same(names, ALL)}`), 'seal version 1 refused');
  cloud.put(store('a') + '/' + GROUP, Buffer.from('not a sealed file'));
  await refresh();
  await waitFor(`/^The group sent by your phone cannot be opened/.test(${note}) && ${same(names, ALL)}`, 'a file that does not open');
  put('a', GROUP, { ...group([member('Past', 1, 10, 10, 1)]), v: 2 });
  await refresh();
  await waitFor(`!${note} && ${same(names, OF_B)}`, 'a later format is ignored, the other phone stays');
  putGroup('a', 50, [KIM]); putGroup('b', 60, fromB);
  await refresh();
  await waitFor(`/^Your phone has sent nothing about the group since [^:]*:\\d\\d: /.test(document.querySelector('#groupList .hint')?.textContent) && ${same(names, ['Kim'])}`, 'a phone that has been silent');
  await shot('group-4-silent-en'); await audit('the line about the phone');
  ok('older copy, version 1, broken file, later format, silent phone');

  putGroup('a', 0, fromA); putGroup('b', 5, fromB);
  await refresh();
  await waitFor(same(names, ALL), 'all again');
  await click('#tabImport');
  await waitFor(nobody.replace('.group-row, ', ''), 'an import shows nobody else');
  await click('#tabMurena');
  await waitFor(`${same(names, ALL)} && ${same(pins, ALL)} && !document.getElementById('groupSection').hidden`, 'back to live');

  // Phone B in the data mode "minimum": its group is still shown, and no text says that it shares its own position only.
  const { sealWatchFile, KIND_STATUS } = await import(pathToFileURL(path.join(__dirname, '../src/watch-request.mjs')).href);
  const mode = async (seq, more) => cloud.put(store('b') + '/status.sealed', await sealWatchFile(KIND_STATUS, { v: 1, kind: 'status', seq, at: now, state: 'walking', declaredMs: 300000, nextNewsBy: now + 525000, reason: 'none', lastFixAt: now, ...more }, pass('b'), PHONES.b));
  const said = (line, short) => `document.getElementById('davStatus').textContent.startsWith(${JSON.stringify(line)}) && document.querySelector('.dev-row.main').textContent.includes(${JSON.stringify(short)}) && !/(^| )err/.test(document.getElementById('davStatus').className)`;
  cloud.remove(store('b') + '/' + COPY); cloud.remove(store('a') + '/' + GROUP);
  await mode(1, { dataMode: 'minimum', fix: { t: now, lat: 10.0035, lon: 10.0157, accM: 9 } });
  await refresh();
  const BOTH = 'This phone shares only its last position and those of its group.', ONE = 'This phone shares only its last position.';
  await waitFor(`${said(BOTH, 'last position and group')} && ${same(names, OF_B)} && ${same(pins, OF_B)}`, 'the group of a phone that sends its last position only');
  for (const [tab, page] of [['viewDays', 'daysView'], ['viewStats', 'statsView']]) {
    await click('#' + tab);
    await waitFor(`document.querySelector('#${page} .card')?.textContent === ${JSON.stringify(BOTH)}`, page);
  }
  await click('#viewMap');
  await shot('group-6-minimum-en');
  cloud.remove(store('b') + '/' + GROUP);
  await refresh();
  await waitFor(`${said(ONE, 'last position only')} && ${nobody}`, 'without the group');
  put('b', COPY, trace(10.003)); putGroup('b', 5, fromB); putGroup('a', 0, fromA);
  await mode(2, {});
  await refresh();
  await waitFor(`/^Trace 4 pt/.test(document.getElementById('davStatus').textContent) && ${same(names, ALL)}`, 'the full mode again');
  ok('data mode "minimum": the group is shown, and said');

  // Nothing about other people on the disk, nor in what the page saves.
  const secret = ['Sam', 'Lou', 'Kim', 'Family', KEYS.Sam, '10.00637'];
  const saved = await js(`JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie])`);
  const sealed = (await safeStorage.decryptStringAsync(fs.readFileSync(inData('account.sealed')))).result;
  for (const s of secret) assert.ok(!saved.includes(s) && !sealed.includes(s), 'saved: ' + s);
  const look = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? look(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  let read = 0;
  for (const f of look(inData('.'))) {
    let bytes;
    try { bytes = fs.readFileSync(f); } catch (e) { continue; } // locked by Chromium
    read++;
    for (const s of [KEYS.Sam, '10.00637', 'onerror=pwned']) assert.ok(!bytes.includes(s) && !bytes.includes(Buffer.from(s, 'utf16le')), `${s} in ${f}`);
  }
  assert.ok(read > 5);
  ok('nothing about the members on the disk');

  // French.
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setUserAgentOverride', { userAgent: win.webContents.getUserAgent(), acceptLanguage: 'fr-FR' });
  putGroup('a', 50, fromA); putGroup('b', 60, fromB);
  await reload();
  await waitFor(same(names, ['Sam', HOSTILE, 'Kim', 'Membre']), 'French');
  await js(`${row('Sam')}.querySelector('.group-pick').click()`);
  await waitFor(`/^SamMembre de Familyposition d.il y a [3-5] min, ±9 mIci, /.test(${popup})`, 'the popup in French');
  await shot('group-5-fr'); await audit('French');
  await win.webContents.debugger.detach();
  ok('French');

  // Forgetting: Disconnect, the unpair marker, this phone, the account.
  await click('#davDisconnectBtn');
  await waitFor(nobody, 'nobody after Disconnect', 3000);
  await sleep(1000);
  assert.ok(await js(nobody), 'and nobody comes back');
  await save(); await reload();
  await waitFor(same(names, ALL), 'signed in again');
  put('a', MARKER, { v: 1, kind: 'hopmap-viewer-unpaired' });
  await refresh();
  await waitFor(`${same(names, OF_B)} && ${same(pins, OF_B)}`, 'phone A unpaired: only what B sends');
  await waitFor(`!document.getElementById('forgetDeviceBtn').hidden`, 'phone B selected');
  await click('#forgetDeviceBtn');
  await waitFor(nobody, 'nobody after "Forget this phone"');
  cloud.remove(store('a') + '/' + MARKER);
  await save(); await reload();
  await waitFor(same(names, ALL), 'both paired again');
  await click('#forgetSecretBtn');
  await waitFor(nobody, 'nobody after "Forget saved account"', 3000);
  await sleep(1000);
  assert.ok(await js(nobody) && !fs.existsSync(inData('account.sealed')));
  ok('Disconnect, unpair marker, "Forget this phone", "Forget saved account": dropped at once');

  const others = asked.filter((a) => !/^PROPFIND /.test(a) && !/^GET HopMap\/solo\//.test(a) && / HopMap/.test(a));
  assert.deepStrictEqual(others, [], 'read only');
  assert.ok(asked.some((a) => a.startsWith('GET ' + store('a') + '/' + GROUP)));
  assert.ok(!asked.some((a) => a.includes('5f0c2a9b7d3e4168')), 'never the folder of a group');
  ok('read only, in the folders of the phones');
  await cloud.close();
});
