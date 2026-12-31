/**
 * End-to-end test of the HTTP server and its WebDAV proxy. Starts its own server on a random port
 * (with a known per-launch token) and a fake WebDAV server on 127.0.0.1, then stops both.
 *   node test/http.test.js
 */
'use strict';
const assert = require('assert');
const http = require('http');
const { startServer, davPath, davPolicy, scanInto } = require('../server.js');
const { fakeCloud } = require('pond-desktop/testing');

const TOKEN = 'a1'.repeat(24);
let PORT = 0;

/** Request to the viewer server; the local API needs X-HopMap-Client + the token, sent by default. */
function request(method, path, { headers = null, body = null } = {}) {
  if (headers === null) headers = { 'X-HopMap-Client': '1', 'X-HopMap-Token': TOKEN };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const get = (path, headers = null) => request('GET', path, { headers });

/* ---------- fake WebDAV server: records every path it is asked for ---------- */
const davSeen = [];
// Folder -> entries ('name/' = folder). A phone with history layout 2 (hist/<day>/...), old pos/, pairing/.
const DAV_TREE = {
  'HopMap': ['solo/', 'pairing/'],
  'HopMap/pairing': ['ab.resp.json'],
  'HopMap/solo': ['dev1/'],
  'HopMap/solo/dev1': ['keystore.sealed.viewer', 'status.sealed', 'hist/', 'pos/', 'viewer-delta/', 'days/'],
  'HopMap/solo/dev1/hist': ['2026-12-16/', '2026-12-17/'],
  'HopMap/solo/dev1/hist/2026-12-17': ['0000-1.bin', '0005-2.bin'],
  'HopMap/solo/dev1/pos': ['x.bin'],
  'HopMap/solo/dev1/viewer-delta': ['1-000000.sealed'],
  'HopMap/solo/dev1/days': ['2026-12.sealed'],
};
let davMode = 'ok'; // 'ok' | 'cut' (answers half a body, then drops the socket)
const fakeDav = http.createServer((req, res) => {
  davSeen.push(req.method + ' ' + req.url);
  req.resume();
  req.on('end', () => {
    if (req.method === 'PROPFIND') {
      const self = decodeURIComponent(req.url.split('?')[0]).replace(/\/+$/, '');
      const rel = self.replace(/^\/remote\.php\/webdav\/?/, '');
      const resp = (href, dir) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${dir ? '<d:resourcetype><d:collection/></d:resourcetype>' : '<d:resourcetype/><d:getcontentlength>10</d:getcontentlength>'}</d:prop></d:propstat></d:response>`;
      const kids = (DAV_TREE[rel] || []).map((n) => resp(self + '/' + n.replace(/\/$/, ''), n.endsWith('/'))).join('');
      res.writeHead(207, { 'Content-Type': 'application/xml' });
      res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${resp(self, true)}${kids}</d:multistatus>`);
      return;
    }
    if (req.method === 'GET' && davMode === 'cut') {
      res.writeHead(200, { 'Content-Length': '100000' });
      res.write(Buffer.alloc(1000));
      setTimeout(() => res.socket.destroy(), 50);
      return;
    }
    res.writeHead(req.method === 'GET' ? 200 : 201);
    res.end(req.method === 'GET' ? 'data' : '');
  });
});

function davPathTests() {
  const ok = (p, op, want) => assert.strictEqual(davPath(p, op), want, `${op} ${p}`);
  const bad = (p, op) => assert.throws(() => davPath(p, op), undefined, `${op} ${JSON.stringify(p)} must be refused`);
  ok('HopMap', 'read', 'HopMap');
  ok('/HopMap/solo/dev1/keystore.sealed.viewer', 'read', 'HopMap/solo/dev1/keystore.sealed.viewer');
  ok('HopMap/solo/dev1/days/2026-12.sealed', 'read', 'HopMap/solo/dev1/days/2026-12.sealed');
  ok('HopMap/solo/dev1/watch.req', 'PUT', 'HopMap/solo/dev1/watch.req');
  ok('HopMap/solo/dev1/watch.req', 'DELETE', 'HopMap/solo/dev1/watch.req');
  ok('HopMap/pairing/0a1b.resp.json', 'DELETE', 'HopMap/pairing/0a1b.resp.json');
  for (const p of ['', '/', 'Documents', 'Documents/x', 'hopmap/solo', 'HopMapX/a', 'FindMe/solo',
    'HopMap/..', 'HopMap/../Documents', 'HopMap/./solo', 'HopMap//solo', 'HopMap/solo/', 'HopMap/ ../x',
    'HopMap/.. ', 'HopMap/...', 'HopMap/%2e%2e/x', 'HopMap/%2e%2e%2fDocuments', 'HopMap\\..\\Documents',
    'HopMap/solo\\..\\..\\x', 'HopMap/a\u0000b', 'HopMap/a\nb', 'HopMap/ a', '../HopMap', 'HopMap/%252e']) bad(p, 'read');
  // Writes: only watch.req (PUT, DELETE) and a pairing response (DELETE).
  bad('HopMap/solo/dev1/keystore.sealed.viewer', 'PUT');
  bad('HopMap/solo/dev1/keystore.sealed.viewer', 'DELETE');
  bad('HopMap/pairing/0a1b.resp.json', 'PUT');
  bad('HopMap/solo/dev1/sub/watch.req', 'PUT');
  bad('HopMap/solo/watch.req', 'PUT');
  bad('Documents/watch.req', 'PUT');
  bad('HopMap/solo/dev1/watch.req', 'MKCOL');
  // What the client may do by itself: also the folders of watch.req, nothing else.
  for (const p of ['HopMap', 'HopMap/solo', 'HopMap/solo/dev1']) assert.strictEqual(davPolicy('mkdir', p), true, p);
  for (const [op, p] of [['mkdir', 'Documents'], ['mkdir', 'HopMap/pairing'], ['mkdir', 'HopMap/solo/dev1/x'], ['read', 'HopMapX'], ['read', 'Documents'],
    ['put', 'HopMap/pairing/a.resp.json'], ['delete', 'HopMap/solo/dev1'], ['move', 'HopMap/solo/dev1/watch.req'], ['owner', 'HopMap']]) assert.strictEqual(davPolicy(op, p), false, op + ' ' + p);
  console.log('davPath: HopMap/ only, traversal and encoded tricks refused, writes limited to watch.req and pairing responses: OK');
}

/** What the page relies on: 404 stays 404, 401, 502, 304 with its ETag, the server's clock, missing folders made. */
async function statusTests() {
  const cloud = await fakeCloud();
  const { login, password } = cloud.account;
  const api = { 'X-HopMap-Client': '1', 'X-HopMap-Token': TOKEN };
  const file = (p) => '/api/webdav/file?path=' + encodeURIComponent(p);
  const signIn = (pw) => request('POST', '/api/webdav/login', { body: JSON.stringify({ server: cloud.url, login, password: pw }) });
  try {
    assert.strictEqual((await signIn('wrong')).status, 401);
    assert.strictEqual((await signIn(password)).status, 200);
    assert.strictEqual((await get('/api/webdav/scan?path=HopMap')).status, 404, 'no HopMap folder yet');

    // PUT into missing folders: made, one after the other, then written again.
    const watch = 'HopMap/solo/dev 1#/watch.req';
    cloud.requests.length = 0;
    assert.strictEqual((await request('PUT', file(watch), { body: 'first' })).status, 200);
    assert.deepStrictEqual(cloud.requests.map((r) => `${r.method} ${r.path} ${r.status}`), [`PUT ${watch} 409`, 'MKCOL HopMap 201', 'MKCOL HopMap/solo 201', 'MKCOL HopMap/solo/dev 1# 201', `PUT ${watch} 201`]);
    assert.strictEqual((await request('PUT', file(watch), { body: 'second' })).status, 200, 'written over, whatever is there');
    assert.strictEqual(cloud.read(watch).toString(), 'second');
    assert.strictEqual((await request('PUT', file(watch), { body: Buffer.alloc(1024 * 1024 + 1) }).catch(() => ({ status: 'cut' }))).status, 'cut', 'too large');
    assert.strictEqual(cloud.read(watch).toString(), 'second');
    console.log('PUT: missing folders made after a 409, always written over, 1 MB at most: OK');

    const whole = await get(file(watch));
    assert.strictEqual(whole.status, 200);
    assert.strictEqual(whole.headers.etag, `"${cloud.tag(watch)}"`);
    assert.ok(Date.parse(whole.headers['x-dav-date']) > 0);
    const same = await get(file(watch), { ...api, 'If-None-Match': whole.headers.etag });
    assert.deepStrictEqual([same.status, same.headers.etag, same.body.length], [304, whole.headers.etag, 0]);
    const none = await get(file('HopMap/pairing/ab.resp.json'));
    assert.strictEqual(none.status, 404);
    assert.ok(Date.parse(none.headers['x-dav-date']) > 0, 'the clock also with a 404: the pairing needs it');
    assert.strictEqual((await request('DELETE', file(watch))).status, 200);
    assert.strictEqual((await request('DELETE', file(watch))).status, 404);
    console.log('GET / DELETE: ETag, 304, X-Dav-Date, 404: OK');

    for (const [status, want] of [[401, 401], [403, 401], [404, 404], [409, 502], [423, 502], [429, 502], [500, 502], [503, 502]]) {
      cloud.before = () => ({ status });
      const got = [await get('/api/webdav/scan?path=HopMap'), await get(file(watch)), await request('PUT', file(watch), { body: 'x' }), await request('DELETE', file(watch))];
      assert.deepStrictEqual(got.map((r) => r.status), [want, want, want, want], 'WebDAV ' + status);
    }
    cloud.before = () => 'offline';
    assert.strictEqual((await get(file(watch))).status, 502);
    console.log('WebDAV errors: 404 stays 404, 401 and 403 are 401, the others 502: OK');
    cloud.before = null;
    await listingTests(cloud);
  } finally {
    await cloud.close();
  }
  // The reason of a network error is told to the user.
  assert.match(JSON.parse((await signIn(password)).body.toString('utf8')).error, /ECONNREFUSED/);
  console.log('server that does not answer: the reason is in the message: OK');
}

/** PD-9: a folder listing is whole or an error. */
async function listingTests(cloud) {
  const scan = async () => { const r = await get('/api/webdav/scan?path=HopMap'); return { status: r.status, ...JSON.parse(r.body.toString('utf8')) }; };
  const names = (n) => [n.name, ...(n.children || []).flatMap(names)];
  cloud.put('HopMap/solo/dev1/keystore.sealed.viewer', 'x');
  cloud.put('HopMap/solo/dev1/days/2026-12.sealed', 'x');
  cloud.put('HopMap/solo/dev2/viewer-delta/1-000001.sealed', 'x');
  const good = await scan();
  assert.strictEqual(good.status, 200);

  // Any one of the listings cut on the way.
  for (const at of ['HopMap', 'HopMap/solo', 'HopMap/solo/dev2', 'HopMap/solo/dev1/days']) {
    cloud.before = ({ method, path }) => (method === 'PROPFIND' && path === at ? 'cut' : undefined);
    const got = await scan();
    assert.deepStrictEqual([got.status, got.tree], [502, undefined], 'cut: ' + at);
  }
  // Deleted between the listing of its parent and its own: gone, and the others stay.
  cloud.before = ({ method, path }) => (method === 'PROPFIND' && path === 'HopMap/solo/dev2' ? { status: 404 } : undefined);
  const less = await scan();
  assert.strictEqual(less.status, 200);
  assert.deepStrictEqual(names(good.tree).filter((n) => !names(less.tree).includes(n)), ['dev2', 'viewer-delta', '1-000001.sealed']);
  cloud.before = null;

  // As Nextcloud writes it: other namespaces, what a folder does not have in a second propstat, &quot;, escapes, no size.
  let answer = '';
  const nextcloud = http.createServer((req, res) => { req.resume(); res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' }); res.end(req.headers.depth === '0' ? whole([entry('')]) : req.url.endsWith('/HopMap') ? answer : whole([entry('HopMap/')])); });
  const entry = (rel, file) => `<d:response><d:href>/remote.php/webdav/${rel}</d:href><d:propstat><d:prop><d:getetag>&quot;65f0c0ffee&quot;</d:getetag>${file ? '<d:getcontentlength>12</d:getcontentlength>' : ''}<d:getlastmodified>Thu, 31 Dec 2026 08:00:00 GMT</d:getlastmodified><d:resourcetype>${file ? '' : '<d:collection/>'}</d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>${file ? '' : '<d:propstat><d:prop><d:getcontentlength/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>'}</d:response>`;
  const whole = (entries) => `<?xml version="1.0"?>\n<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">${entries.join('')}</d:multistatus>\n`;
  await new Promise((r) => nextcloud.listen(0, '127.0.0.1', r));
  try {
    assert.strictEqual((await request('POST', '/api/webdav/login', { body: JSON.stringify({ server: `http://127.0.0.1:${nextcloud.address().port}`, login: 'u', password: 'p' }) })).status, 200);
    answer = whole([entry('HopMap/'), entry('HopMap/My%20caf%c3%a9%20%26%20%5cco/'), entry('HopMap/100%25%20(1).txt', true)]);
    const { status, tree } = await scan();
    assert.strictEqual(status, 200);
    assert.deepStrictEqual(tree.children.map((c) => [c.name, c.type, c.size, c.mtime]), [['My café & \\co', 'dir', undefined, undefined], ['100% (1).txt', 'file', 12, '2026-12-31T08:00:00.000Z']]);
    const damaged = {
      'an empty answer': '', 'a page of another server': '<html><body>Sign in</body></html>', 'no end': answer.slice(0, -30), 'half of it': answer.slice(0, answer.length / 2),
      'without the folder itself': whole([entry('HopMap/a', true)]), 'another folder': whole([entry('Other/a/b/', false)]), 'a name that cannot be read': whole([entry('HopMap/'), entry('HopMap/%E0%A4%A')]), 'a file': whole([entry('HopMap', true)]),
    };
    for (const [what, xml] of Object.entries(damaged)) {
      answer = xml;
      const got = await scan();
      assert.deepStrictEqual([got.status, got.code, got.tree], [502, 'badAnswer', undefined], what);
    }
  } finally { nextcloud.close(); nextcloud.closeAllConnections(); }
  console.log('folder listing: as Nextcloud writes it; damaged or cut anywhere = an error, a folder deleted meanwhile = gone: OK');
}

(async () => {
  davPathTests();

  await new Promise((r) => fakeDav.listen(0, '127.0.0.1', r));
  const davPort = fakeDav.address().port;
  const server = await startServer({ port: 0, token: TOKEN });
  PORT = server.address().port;
  try {
    const home = await get('/', {});
    assert.strictEqual(home.status, 200);
    const html = home.body.toString('utf8');
    assert.ok(!html.includes(TOKEN) && !html.includes('hopmap-token'), 'the served page never carries the API token (CR-S1)');
    console.log('GET / does not carry the API token: OK');

    // Local-mirror endpoints are gone: only the WebDAV proxy remains.
    assert.strictEqual((await get('/api/scan')).status, 404, 'local /api/scan removed');
    assert.strictEqual((await get('/api/file?path=solo/pos.bin')).status, 404, 'local /api/file removed');
    console.log('GET /api/scan, /api/file → 404 (local mirror removed): OK');

    assert.strictEqual((await get('/api/webdav/scan?path=HopMap')).status, 401, 'webdav requires login');
    console.log('GET /api/webdav/scan without login → 401: OK');

    // Local API guard: no client header, no / wrong token, or a foreign Host / Origin, is refused.
    assert.strictEqual((await get('/api/webdav/scan?path=HopMap', { 'X-HopMap-Token': TOKEN })).status, 403, 'API needs the client header');
    assert.strictEqual((await get('/api/webdav/scan?path=HopMap', { 'X-HopMap-Client': '1' })).status, 403, 'API needs the token');
    assert.strictEqual((await get('/api/webdav/scan?path=HopMap', { 'X-HopMap-Client': '1', 'X-HopMap-Token': '0'.repeat(TOKEN.length) })).status, 403, 'wrong token refused');
    assert.strictEqual((await get('/api/webdav/scan?path=HopMap', { 'X-HopMap-Client': '1', 'X-HopMap-Token': 'abc' })).status, 403, 'short token refused');
    assert.strictEqual((await get('/api/webdav/scan?path=HopMap', { 'X-HopMap-Client': '1', 'X-HopMap-Token': TOKEN, Host: 'evil.example' })).status, 403, 'DNS-rebinding Host refused');
    assert.strictEqual((await get('/api/webdav/scan?path=HopMap', { 'X-HopMap-Client': '1', 'X-HopMap-Token': TOKEN, Origin: 'https://evil.example' })).status, 403, 'cross-origin request refused');
    console.log('GET /api/... without header, without / with a wrong token, foreign Host or Origin → 403: OK');

    // A server started without a token: nobody knows its token, the API is closed.
    const closed = await startServer({ port: 0 });
    try {
      const r = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: closed.address().port, path: '/api/webdav/scan?path=HopMap', headers: { 'X-HopMap-Client': '1', 'X-HopMap-Token': TOKEN } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
      assert.strictEqual(r, 403);
    } finally { closed.close(); }
    console.log('server without a token given: API closed (403): OK');

    // Log in to the fake WebDAV, then check the path policy end to end.
    const login = await request('POST', '/api/webdav/login', { headers: { 'X-HopMap-Client': '1', 'X-HopMap-Token': TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ server: `http://127.0.0.1:${davPort}`, login: 'u', password: 'p' }) });
    assert.strictEqual(login.status, 200, 'login to the fake WebDAV');
    davSeen.length = 0;
    const enc = encodeURIComponent;
    assert.strictEqual((await get('/api/webdav/scan?path=HopMap')).status, 200, 'scan of HopMap allowed');
    assert.strictEqual((await get('/api/webdav/file?path=' + enc('HopMap/solo/d/keystore.sealed.viewer'))).status, 200, 'read under HopMap allowed');
    for (const p of ['', 'Documents', 'HopMap/../Documents', 'HopMap/%2e%2e/Documents', 'HopMap\\..\\x']) {
      assert.strictEqual((await get('/api/webdav/scan?path=' + enc(p))).status, 403, 'scan ' + p);
      assert.strictEqual((await get('/api/webdav/file?path=' + enc(p))).status, 403, 'get ' + p);
    }
    assert.strictEqual((await get('/api/webdav/scan')).status, 403, 'scan without a path = account root: refused');
    assert.strictEqual((await request('PUT', '/api/webdav/file?path=' + enc('HopMap/solo/d/watch.req'), { body: 'x' })).status, 200, 'PUT watch.req allowed');
    assert.strictEqual((await request('DELETE', '/api/webdav/file?path=' + enc('HopMap/solo/d/watch.req'))).status, 200, 'DELETE watch.req allowed');
    assert.strictEqual((await request('DELETE', '/api/webdav/file?path=' + enc('HopMap/pairing/ab.resp.json'))).status, 200, 'DELETE pairing response allowed');
    assert.strictEqual((await request('PUT', '/api/webdav/file?path=' + enc('HopMap/solo/d/keystore.sealed.viewer'), { body: 'x' })).status, 403, 'PUT sealed copy refused');
    assert.strictEqual((await request('DELETE', '/api/webdav/file?path=' + enc('HopMap/solo/d/keystore.sealed.viewer'))).status, 403, 'DELETE sealed copy refused');
    assert.strictEqual((await request('DELETE', '/api/webdav/file?path=' + enc('Documents/taxes.pdf'))).status, 403, 'DELETE outside HopMap refused');
    assert.strictEqual((await request('PUT', '/api/webdav/file?path=' + enc('Documents/x'), { body: 'x' })).status, 403, 'PUT outside HopMap refused');
    const seenBefore = davSeen.slice();
    // CR-I1: the scan goes down only into the folders the viewer reads; hist/, pos/, pairing/ are shown unlisted.
    davSeen.length = 0;
    const tree = JSON.parse((await get('/api/webdav/scan?path=HopMap')).body.toString('utf8')).tree;
    const props = davSeen.filter((l) => l.startsWith('PROPFIND')).map((l) => l.replace(/^PROPFIND \/remote\.php\/webdav\//, '')).sort();
    assert.deepStrictEqual(props, ['HopMap', 'HopMap/solo', 'HopMap/solo/dev1', 'HopMap/solo/dev1/days', 'HopMap/solo/dev1/viewer-delta'], 'listed folders: ' + props.join(', '));
    const find = (n, p) => (n.path === p ? n : (n.children || []).map((c) => find(c, p)).find(Boolean));
    for (const p of ['HopMap/pairing', 'HopMap/solo/dev1/hist', 'HopMap/solo/dev1/pos']) {
      const n = find(tree, p);
      assert.ok(n && n.type === 'dir' && n.unlisted && n.children.length === 0, p + ' shown, not listed');
    }
    assert.strictEqual(find(tree, 'HopMap/solo/dev1/viewer-delta/1-000000.sealed').type, 'file');
    assert.strictEqual(find(tree, 'HopMap/solo/dev1/days/2026-12.sealed').type, 'file');
    assert.strictEqual(find(tree, 'HopMap/solo/dev1/keystore.sealed.viewer').type, 'file');
    davSeen.length = 0;
    await get('/api/webdav/scan?path=' + enc('HopMap/solo'));
    assert.strictEqual(davSeen.filter((l) => l.includes('/hist')).length, 0, 'the pairing scan of HopMap/solo skips hist/ too');
    assert.ok(scanInto('HopMap/solo/x/days') && !scanInto('HopMap/solo/x/hist') && !scanInto('HopMap/solo/x/hist/2026-12-17') && !scanInto('HopMap/pairing'));
    console.log('scan: only HopMap, solo, device folders, viewer-delta/ and days/ are listed (hist/, pos/, pairing/ not): OK');

    const outside = [...seenBefore, ...davSeen].filter((l) => !/ \/remote\.php\/webdav\/HopMap(\/|$|\?)/.test(l));
    assert.deepStrictEqual(outside, [], 'the WebDAV server never saw a path outside HopMap/');
    console.log('proxy: reads only under HopMap/, writes only watch.req / pairing responses, the WebDAV server saw nothing else: OK');

    // CR-B2: a WebDAV answer cut in the middle must end the request (502), not hang it.
    davMode = 'cut';
    const t0 = Date.now();
    const cut = await get('/api/webdav/file?path=' + enc('HopMap/solo/d/keystore.sealed.viewer'));
    assert.strictEqual(cut.status, 502, 'cut answer → 502');
    assert.ok(Date.now() - t0 < 10000, 'cut answer ends quickly');
    davMode = 'ok';
    console.log('WebDAV answer cut mid-transfer → 502 at once (no hang): OK');

    await statusTests();

    // Static UI: page + CSP header; a malformed percent-encoding must not crash the server.
    const idx = await get('/', {});
    assert.ok(idx.body.toString('utf8').includes('HopMap Viewer'));
    assert.ok(/default-src 'self'/.test(idx.headers['content-security-policy'] || ''), 'CSP header present');
    console.log('GET /: OK (with CSP)');

    assert.strictEqual((await get('/%E0%A4%A', {})).status, 400, 'malformed URL → 400');
    assert.strictEqual((await get('/', {})).status, 200, 'server still alive after malformed URL');
    console.log('GET /%E0%A4%A → 400, server still up: OK');

    const bundle = await get('/bundle.js', {});
    assert.strictEqual(bundle.status, 200);
    console.log('GET /bundle.js: OK (', bundle.body.length, 'bytes )');
    console.log('http test OK');
  } finally {
    server.close();
    fakeDav.close();
  }
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
