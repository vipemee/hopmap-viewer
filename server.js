/**
 * HopMap Viewer — local server.
 *
 * Serves the static UI (public/) and a WebDAV proxy API to the REAL Murena
 * workspace (the local mirror folder is no longer used as a data source):
 *
 *   POST /api/webdav/login   {server, login, password} — probe the account base
 *   GET  /api/webdav/scan?path=...   PROPFIND tree of the remote folder
 *   GET  /api/webdav/file?path=...   raw remote file content
 *   PUT/DELETE /api/webdav/file?path=...  write/delete (pairing response cleanup)
 *   GET  /api/webdav/logout
 * A WebDAV 404 is answered 404 (the pairing polls rely on it); other WebDAV errors are 502.
 *
 * The server decrypts nothing: all decryption happens in the browser.
 * It only talks to the WebDAV server the user logged in to (the browser also loads OSM tiles).
 *
 * Usage:  node server.js            (HOPMAP_PORT=8080 to change the port)
 *
 * The Electron shell (electron/main.cjs) embeds this server in-process
 * via startServer() instead of spawning `node server.js`.
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { URL } = require('url');

const DEFAULT_PORT = parseInt(process.env.HOPMAP_PORT || process.env.FINDME_PORT || '8787', 10);
const PUBLIC = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/* Content-Security-Policy for the UI: scripts only from this origin (no inline
 * scripts), map tiles from OpenStreetMap, nothing else. Leaflet and the code
 * set inline styles at runtime, hence 'unsafe-inline' for styles only. */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://tile.openstreetmap.org https://*.tile.openstreetmap.org",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/* Local API guard against DNS rebinding, cross-site requests and other local users:
 *  - the Host header must name the loopback interface (a rebinding attacker's
 *    domain is rejected);
 *  - an Origin header, when sent, must also be loopback;
 *  - /api/* calls must carry X-HopMap-Client, a non-simple header that a
 *    cross-site page cannot add without a CORS preflight (which we never allow);
 *  - and X-HopMap-Token, a random per-launch secret that is NEVER in the served HTML. The Electron
 *    shell hands it to its window over IPC. The web version (npm start) prints a link with the token
 *    in the URL fragment (#k=...): the browser never sends a fragment to the server, and only the user
 *    who started the server sees the link. Another OS user of the computer can reach the port but
 *    cannot call the API (CR-S1). */
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
function tokenOk(req, token) {
  const got = Buffer.from(String(req.headers['x-hopmap-token'] || ''));
  const want = Buffer.from(token);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function apiRequestAllowed(req, token) {
  if (!LOOPBACK_HOST.test(req.headers.host || '')) return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (!LOOPBACK_HOST.test(new URL(origin).host)) return false;
    } catch (e) { return false; }
  }
  return req.headers['x-hopmap-client'] === '1' && tokenOk(req, token);
}

function sendJson(res, code, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...(extra || {}) });
  res.end(body);
}

const MAX_PUT_BYTES = 1024 * 1024; // pairing files are a few KB; refuse anything large

/* ---------- WebDAV proxy to the real Murena workspace ----------
 * Credentials live in memory only (module-level `davSession`), never persisted,
 * and the server binds to 127.0.0.1 — the WebDAV password never leaves the machine
 * except to Murena itself over TLS. Endpoints:
 *   POST /api/webdav/login  {server, login, password}  -> probes the account base
 *   GET  /api/webdav/scan?path=...   PROPFIND Depth:1 tree (same shape as /api/scan)
 *   GET  /api/webdav/file?path=...   raw file content
 */

let davSession = null; // { base, dav } — memory only

const USER_AGENT = 'hopmap-viewer';
const pond = () => import('pond-desktop/dav'); // the shared client: an ES module

/** One request: { status, headers, data }. The library has the same, but its errors do not hold the reason
 *  (unknown host, bad certificate, time-out...), which the page shows to the user. */
function davRequest(method, urlStr, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    // TLS only, except a WebDAV server on this machine (self-hosted / tests): plain http to a
    // loopback address never leaves the computer.
    const plain = u.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname);
    if (u.protocol !== 'https:' && !plain) { reject(new Error('WebDAV server must use https://')); return; }
    const req = (plain ? http : https).request({
      method,
      hostname: u.hostname,
      port: u.port || (plain ? 80 : 443),
      path: u.pathname + u.search,
      headers: { ...headers, ...(body ? { 'Content-Length': body.length } : {}) },
      timeout: 20000,
    }, (res) => {
      const chunks = [];
      let complete = false;
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { complete = true; resolve({ status: res.statusCode, headers: res.headers, data: Buffer.concat(chunks) }); });
      // CR-B2: an answer cut in the middle emits 'aborted' / 'close' (no 'end', no 'error' without a listener):
      // without these the promise never settles and the local request hangs forever.
      const cut = () => { if (!complete) reject(new Error('WebDAV answer cut off before its end')); };
      res.on('aborted', cut);
      res.on('error', (e) => { if (!complete) reject(e); });
      res.on('close', cut);
    });
    req.on('timeout', () => req.destroy(new Error('WebDAV request timed out')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** The library's client for the account at [base]: it asks davPolicy before anything is sent. */
async function davClient(base, login, password) {
  const { Dav } = await pond();
  const at = new URL(base);
  at.username = at.password = ''; // never used, and refused by the library
  const dav = new Dav({ base: at.href, login, password, userAgent: USER_AGENT, policy: davPolicy });
  dav.send = (method, url, _what, { headers, body } = {}) => davRequest(method, url, { ...dav.headers, ...headers }, body);
  return dav;
}

const PROPFIND_BODY = Buffer.from('<?xml version="1.0" encoding="utf-8"?>' +
  '<propfind xmlns="DAV:"><prop><getcontentlength/><getlastmodified/><resourcetype/></prop></propfind>');
const propfind = (depth) => ({ headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' }, body: PROPFIND_BODY });

/* ---------- path policy (CR-S1) ----------
 * The proxy only ever touches the HopMap/ subtree of the account, whatever the page asks:
 *  - read (scan, GET): HopMap or anything under it;
 *  - write: PUT/DELETE of HopMap/solo/<device>/watch.req (position request), DELETE of
 *    HopMap/pairing/<id>.resp.json (pairing response clean-up), and the folders of watch.req when they
 *    are missing. Nothing else.
 * Checked twice: davPath on what the page asks, davPolicy by the client before each request.
 * Each segment must be a plain name: no '.' / '..' (nor dots and spaces only), no empty segment, no
 * leading or trailing space, no backslash, no '%' (no second level of percent-encoding), no control
 * character. The page's path was percent-decoded once by URLSearchParams; the client re-encodes each segment. */
const DAV_ROOT = 'HopMap';
const WATCH_REQ = /^HopMap\/solo\/[^/]+\/watch\.req$/;
const RULES = {
  read: [/^HopMap(\/|$)/],
  put: [WATCH_REQ],
  delete: [WATCH_REQ, /^HopMap\/pairing\/[^/]+\.resp\.json$/],
  mkdir: [/^HopMap(\/solo(\/[^/]+)?)?$/],
};
const davPolicy = (op, rel) => (RULES[op] || []).some((re) => re.test(rel));
/** Returns the normalized relative path when `op` ('read' | 'PUT' | 'DELETE') is allowed on it, else throws. */
function davPath(rel, op) {
  const raw = String(rel == null ? '' : rel);
  if (/[\u0000-\u001f\u007f\\%]/.test(raw)) throw new Error('invalid WebDAV path');
  const segs = raw.replace(/^\/+/, '').split('/');
  for (const sg of segs) {
    if (!sg || /^[.\s]*$/.test(sg) || sg !== sg.trim()) throw new Error('invalid WebDAV path');
  }
  if (segs[0] !== DAV_ROOT) throw new Error('path outside ' + DAV_ROOT + '/');
  const clean = segs.join('/');
  if (!davPolicy(op.toLowerCase(), clean)) throw new Error(op + ' not allowed on this path');
  return clean;
}

/** WebDAV status → status of the local API: 404 stays 404, credentials 401, the rest 502. */
function apiStatus(code) {
  if (code === 404) return 404;
  if (code === 401 || code === 403) return 401;
  return 502;
}

/** Minimal multistatus parser -> [{ href, size, mtime, collection }]. The library's own refuses a whole listing
 *  that is not as expected; the viewer shows what there is. */
function parsePropfind(xml) {
  const out = [];
  const re = /<(?:[a-zA-Z0-9]+:)?response>([\s\S]*?)<\/(?:[a-zA-Z0-9]+:)?response>/g;
  let m;
  while ((m = re.exec(xml))) {
    const b = m[1];
    const tag = (name) => (b.match(new RegExp('<(?:[a-zA-Z0-9]+:)?' + name + '>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?' + name + '>')) || [])[1];
    const rt = tag('resourcetype') || '';
    out.push({
      href: decodeURIComponent(tag('href') || '').replace(/\/+$/, ''),
      size: parseInt(tag('getcontentlength') || '0', 10) || 0,
      mtime: tag('getlastmodified') || '',
      collection: /<(?:[a-zA-Z0-9]+:)?collection/.test(rt),
    });
  }
  return out;
}

/** CR-I1: the folders whose content the viewer reads, so the only ones listed at each refresh: HopMap/,
 *  HopMap/solo/, each device folder, and its viewer-delta/ and days/. Any other folder (hist/ with up to
 *  30 day folders of 288 files, pos/, pairing/, ...) is shown in the tree but not opened ("unlisted"). */
const SCAN_INTO = [/^HopMap$/, /^HopMap\/solo$/, /^HopMap\/solo\/[^/]+$/, /^HopMap\/solo\/[^/]+\/(viewer-delta|days)$/];
const scanInto = (rel) => SCAN_INTO.some((re) => re.test(rel));

/** PROPFIND Depth:1 listing -> folder tree for the UI, going down only into the folders the viewer reads
 *  (scanInto). Sub-folders are listed in parallel. File contents are never downloaded here. */
async function davScan(dav, relDir, depth = 0) {
  if (depth > 6) return { name: relDir.split('/').pop(), path: relDir, type: 'dir', children: [] };
  const url = dav.url('read', relDir);
  const res = await dav.send('PROPFIND', url, 'list', propfind(1));
  if (res.status < 200 || res.status >= 300) {
    const err = new Error(res.status === 401 || res.status === 403 ? 'HTTP ' + res.status + ': WebDAV credentials rejected' : 'PROPFIND HTTP ' + res.status);
    err.status = apiStatus(res.status);
    throw err;
  }
  const entries = parsePropfind(res.data.toString('utf8'));
  const selfHref = decodeURIComponent(new URL(url).pathname).replace(/\/+$/, '');
  const node = { name: relDir.split('/').pop(), path: relDir, type: 'dir', children: [] };
  const subdirs = [];
  for (const e of entries) {
    if (e.href === selfHref) continue; // the folder itself
    const name = e.href.split('/').pop();
    const rel = relDir + '/' + name;
    if (e.collection && scanInto(rel)) subdirs.push(davScan(dav, rel, depth + 1));
    else if (e.collection) node.children.push({ name, path: rel, type: 'dir', children: [], unlisted: true });
    else node.children.push({ name, path: rel, type: 'file', size: e.size, mtime: e.mtime ? new Date(e.mtime).toISOString() : '' });
  }
  node.children.push(...(await Promise.all(subdirs)));
  node.children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  return node;
}

/**
 * Creates the HTTP server: static UI from public/ + the WebDAV proxy API.
 * opts.token: the per-launch API token; the caller delivers it to its page itself (Electron: IPC, web
 * version: the link printed at start). The served HTML never contains it. Without it a random token is
 * generated that nobody knows (the API then answers 403 to everyone).
 */
function createServer(opts = {}) {
  const token = opts.token || crypto.randomBytes(24).toString('hex');
  return http.createServer((req, res) => {
    let u;
    try { u = new URL(req.url, 'http://localhost'); } catch (e) { res.writeHead(400); res.end('bad request'); return; }

    if (u.pathname.startsWith('/api/') && !apiRequestAllowed(req, token)) {
      sendJson(res, 403, { error: 'forbidden: the local API needs the key of this launch (desktop app, or the link printed by npm start) on a loopback host' });
      return;
    }

    if (u.pathname === '/api/webdav/login' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1e5) req.destroy(); });
      req.on('end', async () => {
        try {
          const creds = JSON.parse(body || '{}');
          const server = String(creds.server || 'https://murena.io').replace(/\/+$/, '');
          const login = String(creds.login || '');
          const password = String(creds.password || '');
          if (!login || !password) { sendJson(res, 400, { error: 'login and password required' }); return; }
          const { basic } = await pond();
          const probe = propfind(0);
          const headers = { Authorization: basic(login, password), 'User-Agent': USER_AGENT, ...probe.headers };
          const bases = [server + '/remote.php/webdav/', server + '/remote.php/dav/files/' + encodeURIComponent(login) + '/'];
          let lastErr = null;
          for (const base of bases) {
            try {
              const r = await davRequest('PROPFIND', base, headers, probe.body);
              if (r.status === 200 || r.status === 207) {
                davSession = { base, dav: await davClient(base, login, password) }; // memory only, never persisted
                sendJson(res, 200, { ok: true, base });
                return;
              }
              if (r.status === 401 || r.status === 403) {
                sendJson(res, 401, { error: 'HTTP ' + r.status + ': app password rejected (invalid or revoked?)' });
                return;
              }
              lastErr = 'HTTP ' + r.status;
            } catch (e) { lastErr = String(e.message || e); }
          }
          sendJson(res, 502, { error: 'WebDAV unreachable: ' + lastErr });
        } catch (e) {
          sendJson(res, 500, { error: String(e.message || e) });
        }
      });
      return;
    }

    if (u.pathname === '/api/webdav/logout') {
      davSession = null;
      sendJson(res, 200, { ok: true });
      return;
    }

    if (u.pathname === '/api/webdav/scan') {
      if (!davSession) { sendJson(res, 401, { error: 'not connected — POST /api/webdav/login first' }); return; }
      let rel;
      try { rel = davPath(u.searchParams.get('path'), 'read'); } catch (e) { sendJson(res, 403, { error: String(e.message || e) }); return; }
      const sess = davSession; // a logout during the scan must not break it
      davScan(sess.dav, rel)
        .then((tree) => sendJson(res, 200, { root: sess.base + rel, tree }))
        .catch((e) => sendJson(res, e.status || 502, { error: String(e.message || e) }));
      return;
    }

    if (u.pathname === '/api/webdav/file' && (req.method === 'PUT' || req.method === 'DELETE')) {
      // Write/delete on the user's own WebDAV account (pairing: the viewer deletes the phone's
      // response file after reading it; the position request watch.req). Only those paths (davPath).
      if (!davSession) { sendJson(res, 401, { error: 'not connected — POST /api/webdav/login first' }); return; }
      const { dav } = davSession; // captured: a logout while the body uploads must not crash
      let rel;
      try { rel = davPath(u.searchParams.get('path'), req.method); } catch (e) { sendJson(res, 403, { error: String(e.message || e) }); return; }
      if (req.method === 'DELETE') {
        // Not dav.delete(): a 404 must stay a 404 for the page.
        dav.send('DELETE', dav.url('delete', rel), 'delete')
          .then((r) => {
            if (r.status >= 200 && r.status < 300) sendJson(res, 200, { ok: true });
            else sendJson(res, apiStatus(r.status), { error: 'DELETE HTTP ' + r.status });
          })
          .catch((e) => sendJson(res, 502, { error: String(e.message || e) }));
        return;
      }
      const chunks = [];
      let size = 0;
      let tooBig = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_PUT_BYTES) { tooBig = true; req.destroy(); return; }
        chunks.push(c);
      });
      req.on('error', () => {}); // aborted upload: nothing to answer
      req.on('end', async () => {
        if (tooBig) { sendJson(res, 413, { error: 'body too large' }); return; }
        try {
          const body = Buffer.concat(chunks);
          const put = () => dav.put(rel, body, { replaces: 'any' });
          // PUT into a missing folder returns 409: make the parent folders, then retry once.
          await put().catch(async (e) => {
            if (e.status !== 409) throw e;
            const segs = rel.split('/');
            for (let i = 1; i < segs.length; i++) await dav.mkdir(segs.slice(0, i).join('/')).catch(() => {});
            await put();
          });
          sendJson(res, 200, { ok: true });
        } catch (e) {
          if (e.status) sendJson(res, apiStatus(e.status), { error: 'PUT HTTP ' + e.status });
          else sendJson(res, 502, { error: String(e.message || e) });
        }
      });
      return;
    }

    if (u.pathname === '/api/webdav/file') {
      if (!davSession) { sendJson(res, 401, { error: 'not connected — POST /api/webdav/login first' }); return; }
      const { dav } = davSession;
      let url;
      try { url = dav.url('read', davPath(u.searchParams.get('path'), 'read')); } catch (e) { sendJson(res, 403, { error: String(e.message || e) }); return; }
      // Conditional GET (status.sealed polling): If-None-Match goes to the server, the ETag and a 304 come back.
      // Not dav.get(): it rewrites the tags.
      const inm = String(req.headers['if-none-match'] || '');
      const headers = inm && inm.length < 200 && !/[\r\n]/.test(inm) ? { 'If-None-Match': inm } : {};
      dav.send('GET', url, 'get', { headers })
        .then((r) => {
          const { etag, date } = r.headers;
          if (r.status === 304) {
            res.writeHead(304, { 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...(etag ? { 'ETag': etag } : {}) });
            res.end();
          } else if (r.status === 200) {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(etag ? { 'ETag': etag } : {}), ...(date ? { 'X-Dav-Date': date } : {}) });
            res.end(r.data);
          } else {
            sendJson(res, apiStatus(r.status), { error: 'GET HTTP ' + r.status }, date ? { 'X-Dav-Date': date } : undefined);
          }
        })
        .catch((e) => sendJson(res, 502, { error: String(e.message || e) }));
      return;
    }

    // Static files from public/
    let p;
    try { p = decodeURIComponent(u.pathname); } catch (e) { res.writeHead(400); res.end('bad request'); return; }
    if (p === '/') p = '/index.html';
    const abs = path.join(PUBLIC, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!abs.startsWith(PUBLIC)) {
      res.writeHead(403); res.end(); return;
    }
    fs.readFile(abs, (err, data) => {
      if (err) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream',
        'Cache-Control': 'no-cache', // always serve the latest bundle.js after `npm run build`
        ...SECURITY_HEADERS,
      });
      res.end(data);
    });
  });
}

/**
 * Starts the server; the promise resolves with the http.Server once listening.
 * port 0 picks a random free port (used by the Electron shell so it never
 * clashes with a concurrently running `npm start`).
 */
function startServer({ port, host, token } = {}) {
  const server = createServer({ token });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port != null ? port : DEFAULT_PORT, host || '127.0.0.1', () => resolve(server));
  });
}

if (require.main === module) {
  // Web version: the token travels only in the fragment of the link printed here (never sent to the
  // server, never in the HTML), so another OS user who reaches the port cannot use the API.
  const token = crypto.randomBytes(24).toString('hex');
  startServer({ token }).then((server) => {
    console.log('HopMap Viewer — open this link (it holds the private key of this launch, do not share it):');
    console.log(`  http://127.0.0.1:${server.address().port}/#k=${token}`);
    console.log('Data source: remote Murena workspace via WebDAV (connect in the UI)');
  });
}

module.exports = { createServer, startServer, davPath, davPolicy, scanInto, PORT: DEFAULT_PORT };
