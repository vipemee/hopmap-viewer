/**
 * HopMap Viewer — local server (no dependencies, Node >= 14).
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

let davSession = null; // { server, base, auth } — memory only

function davRequest(method, urlStr, auth, depth, body, contentType, extraHeaders) {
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
      headers: {
        'Authorization': 'Basic ' + Buffer.from(auth).toString('base64'),
        'User-Agent': 'hopmap-viewer',
        ...(depth != null ? { 'Depth': String(depth) } : {}),
        ...(extraHeaders || {}),
        ...(body ? { 'Content-Type': contentType || 'application/xml; charset=utf-8', 'Content-Length': body.length } : {}),
      },
      timeout: 20000,
    }, (res) => {
      const chunks = [];
      let complete = false;
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { complete = true; resolve({ code: res.statusCode, body: Buffer.concat(chunks), date: res.headers.date || '', etag: res.headers.etag || '' }); });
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

const PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?>' +
  '<propfind xmlns="DAV:"><prop><getcontentlength/><getlastmodified/><resourcetype/></prop></propfind>';

/** Joins a base URL with a relative path: rejects traversal and empty segments, and
 *  percent-encodes each segment (so '#', '?', '%' or spaces in a name cannot change the URL). */
function davJoin(base, rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean) return base.replace(/\/+$/, '');
  const segs = clean.split('/');
  if (segs.some((s) => s === '..' || s === '.' || s === '')) throw new Error('invalid WebDAV path');
  return base.replace(/\/+$/, '') + '/' + segs.map(encodeURIComponent).join('/');
}

/* ---------- path policy (CR-S1) ----------
 * The proxy only ever touches the HopMap/ subtree of the account, whatever the page asks:
 *  - read (scan, GET): HopMap or anything under it;
 *  - write: PUT/DELETE of HopMap/solo/<device>/watch.req (position request), DELETE of
 *    HopMap/pairing/<id>.resp.json (pairing response clean-up). Nothing else.
 * Each segment must be a plain name: no '.' / '..' (nor dots and spaces only), no empty segment, no
 * leading or trailing space, no backslash, no '%' (no second level of percent-encoding), no control
 * character. The page's path was percent-decoded once by URLSearchParams; davJoin re-encodes each segment. */
const DAV_ROOT = 'HopMap';
const WRITE_RULES = {
  PUT: [/^HopMap\/solo\/[^/]+\/watch\.req$/],
  DELETE: [/^HopMap\/solo\/[^/]+\/watch\.req$/, /^HopMap\/pairing\/[^/]+\.resp\.json$/],
};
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
  if (op !== 'read' && !(WRITE_RULES[op] || []).some((re) => re.test(clean))) throw new Error(op + ' not allowed on this path');
  return clean;
}

/** WebDAV status → status of the local API: 404 stays 404, credentials 401, the rest 502. */
function apiStatus(code) {
  if (code === 404) return 404;
  if (code === 401 || code === 403) return 401;
  return 502;
}

/** Minimal multistatus parser -> [{ href, size, mtime, collection }] */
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
async function davScan(base, relDir, auth, depth = 0) {
  if (depth > 6) return { name: relDir.split('/').pop(), path: relDir, type: 'dir', children: [] };
  const url = davJoin(base, relDir);
  const res = await davRequest('PROPFIND', url, auth, 1, PROPFIND_BODY);
  if (res.code < 200 || res.code >= 300) {
    const err = new Error(res.code === 401 || res.code === 403 ? 'HTTP ' + res.code + ': WebDAV credentials rejected' : 'PROPFIND HTTP ' + res.code);
    err.status = apiStatus(res.code);
    throw err;
  }
  const entries = parsePropfind(res.body.toString('utf8'));
  const selfHref = decodeURIComponent(new URL(url).pathname).replace(/\/+$/, '');
  const node = { name: relDir.split('/').filter(Boolean).pop() || base, path: relDir || '.', type: 'dir', children: [] };
  const subdirs = [];
  for (const e of entries) {
    if (e.href === selfHref) continue; // the folder itself
    const name = e.href.split('/').pop();
    const rel = (relDir === '.' ? '' : relDir + '/') + name;
    if (e.collection && scanInto(rel)) subdirs.push(davScan(base, rel, auth, depth + 1));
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
          const auth = login + ':' + password;
          const bases = [server + '/remote.php/webdav/', server + '/remote.php/dav/files/' + encodeURIComponent(login) + '/'];
          let lastErr = null;
          for (const base of bases) {
            try {
              const r = await davRequest('PROPFIND', base, auth, 0, PROPFIND_BODY);
              if (r.code === 200 || r.code === 207) {
                davSession = { server, base, auth }; // memory only, never persisted
                sendJson(res, 200, { ok: true, base });
                return;
              }
              if (r.code === 401 || r.code === 403) {
                sendJson(res, 401, { error: 'HTTP ' + r.code + ': app password rejected (invalid or revoked?)' });
                return;
              }
              lastErr = 'HTTP ' + r.code;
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
      davScan(sess.base, rel, sess.auth)
        .then((tree) => sendJson(res, 200, { root: sess.base + rel, tree }))
        .catch((e) => sendJson(res, e.status || 502, { error: String(e.message || e) }));
      return;
    }

    if (u.pathname === '/api/webdav/file' && (req.method === 'PUT' || req.method === 'DELETE')) {
      // Write/delete on the user's own WebDAV account (pairing: the viewer deletes the phone's
      // response file after reading it; the position request watch.req). Only those paths (davPath).
      if (!davSession) { sendJson(res, 401, { error: 'not connected — POST /api/webdav/login first' }); return; }
      const sess = davSession; // captured: a logout while the body uploads must not crash
      let rel, url;
      try { rel = davPath(u.searchParams.get('path'), req.method); url = davJoin(sess.base, rel); } catch (e) { sendJson(res, 403, { error: String(e.message || e) }); return; }
      const send = (method, body, ctype) => davRequest(method, url, sess.auth, null, body, ctype)
        .then((r) => {
          if (r.code >= 200 && r.code < 300) sendJson(res, 200, { ok: true });
          else sendJson(res, apiStatus(r.code), { error: method + ' HTTP ' + r.code });
        })
        .catch((e) => sendJson(res, 502, { error: String(e.message || e) }));
      if (req.method === 'DELETE') { send('DELETE'); return; }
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
          // PUT into a missing folder returns 409: MKCOL the parent chain, then retry once.
          let r = await davRequest('PUT', url, sess.auth, null, body, 'application/octet-stream');
          if (r.code === 409) {
            const segs = rel.split('/').filter(Boolean);
            for (let i = 1; i < segs.length; i++) {
              const parent = davJoin(sess.base, segs.slice(0, i).join('/'));
              await davRequest('MKCOL', parent, sess.auth, null, null).catch(() => {}); // 405 = already exists
            }
            r = await davRequest('PUT', url, sess.auth, null, body, 'application/octet-stream');
          }
          if (r.code >= 200 && r.code < 300) sendJson(res, 200, { ok: true });
          else sendJson(res, apiStatus(r.code), { error: 'PUT HTTP ' + r.code });
        } catch (e) {
          sendJson(res, 502, { error: String(e.message || e) });
        }
      });
      return;
    }

    if (u.pathname === '/api/webdav/file') {
      if (!davSession) { sendJson(res, 401, { error: 'not connected — POST /api/webdav/login first' }); return; }
      let url;
      try { url = davJoin(davSession.base, davPath(u.searchParams.get('path'), 'read')); } catch (e) { sendJson(res, 403, { error: String(e.message || e) }); return; }
      // Conditional GET (status.sealed polling): If-None-Match goes to the server, the ETag and a 304 come back.
      const inm = String(req.headers['if-none-match'] || '');
      const condHeaders = inm && inm.length < 200 && !/[\r\n]/.test(inm) ? { 'If-None-Match': inm } : undefined;
      davRequest('GET', url, davSession.auth, null, null, null, condHeaders)
        .then((r) => {
          if (r.code === 304) {
            res.writeHead(304, { 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...(r.etag ? { 'ETag': r.etag } : {}) });
            res.end();
          } else if (r.code === 200) {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(r.etag ? { 'ETag': r.etag } : {}), ...(r.date ? { 'X-Dav-Date': r.date } : {}) });
            res.end(r.body);
          } else {
            sendJson(res, apiStatus(r.code), { error: 'GET HTTP ' + r.code }, r.date ? { 'X-Dav-Date': r.date } : undefined);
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

module.exports = { createServer, startServer, davPath, scanInto, PORT: DEFAULT_PORT };
