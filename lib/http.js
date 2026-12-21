'use strict';
/* HTTP plumbing for the studio server: responses, bodies, SSE, static files
 * and the checks every request passes before routing. */

const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const store = require('./store');

const BODY_LIMIT = 8 * 1024 * 1024;
/* Uploads arrive as base64 JSON: 4/3 of the file plus envelope. */
const UPLOAD_LIMIT = 48 * 1024 * 1024;

/**
 * Host names the server answers to. A rebinding attack needs a name the
 * attacker controls, so the name is what matters; the port may differ (an SSH
 * forward, a proxy on the same machine).
 */
const ALLOWED_HOSTNAMES = new Set([
  '127.0.0.1', 'localhost', '[::1]',
  ...String(process.env.DRAFTHOUSE_ALLOWED_HOSTS || '')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
]);

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

function send(res, status, body, type = 'application/json') {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(data), 'Cache-Control': 'no-store' });
  res.end(data);
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/** JSON request body. An empty body is {}; oversize is 413, bad JSON is 400. */
function readBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(httpError(413, `Request body is over the ${Math.round(limit / 1048576)} MB limit`)); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        const v = JSON.parse(text);
        resolve(v && typeof v === 'object' ? v : {});
      } catch { reject(httpError(400, 'Request body is not valid JSON')); }
    });
    req.on('error', reject);
  });
}

/** Load a project or fail with a 404 the dispatcher turns into a response. */
function mustLoad(id) {
  const project = store.loadProject(id);
  if (!project) throw httpError(404, 'Project not found');
  return project;
}

function sseStart(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(':ok\n\n');
}
function sse(res, evt) {
  if (res.writableEnded || res.destroyed) return; // browser left; nothing to tell
  res.write(`data: ${JSON.stringify(evt)}\n\n`);
}


/**
 * A generated design is model-authored, untrusted HTML. Served from the
 * studio origin it could call the studio API with the user's cookies-free but
 * same-origin access, so it is always served sandboxed (scripts run, but in
 * an opaque origin with no access to the studio).
 */
function sendDesign(res, html) {
  const data = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': data.length,
    'Content-Security-Policy': 'sandbox allow-scripts allow-popups allow-forms',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function sendFile(res, buf, type, filename) {
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': buf.length,
    'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]+/g, '_')}"`,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}

/* HTML-escape for server-rendered fragments (export index). */
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function serveStatic(req, res, pathname, PUBLIC_DIR) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.join(PUBLIC_DIR, rel);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      // Asset names carry no hash, so a browser that caches them keeps an old
      // UI after an update. Revalidate every time; the files are local and tiny.
      'Cache-Control': 'no-cache',
      // The studio is never meant to be framed by another site.
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
    });
    res.end(data);
  });
}

/**
 * Requests the studio refuses before routing. The server is unauthenticated and
 * listens on loopback only, so the threats are other websites in the user's
 * browser:
 *  - DNS rebinding: a hostile name resolving to 127.0.0.1 → Host is checked.
 *  - CSRF: a page posting to localhost → Origin must match for writes.
 *  - Cross-site GETs with side effects (harness probes, renders) → Sec-Fetch-Site.
 * Origin-less clients (curl, harnesses, the MCP server) are allowed.
 * Attachments are exempt from the Sec-Fetch-Site rule: designs render in an
 * opaque-origin sandbox and load their images from there.
 */
function rejectRequest(req, pathname, PORT) {
  const host = String(req.headers.host || '').toLowerCase();
  const hostname = host.replace(/:\d+$/, '');
  if (!ALLOWED_HOSTNAMES.has(hostname)) return 'Unknown Host header. Open the studio at http://127.0.0.1:' + PORT;
  if (!pathname.startsWith('/api/')) return null;
  const site = req.headers['sec-fetch-site'];
  const isAttachment = req.method === 'GET' && /^\/api\/projects\/[\w-]+\/attachments\/at_[0-9a-f]+$/.test(pathname);
  if (site && site !== 'same-origin' && site !== 'none' && !isAttachment) return 'Cross-site request rejected';
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin) {
    let oh = null;
    try { oh = new URL(req.headers.origin).host.toLowerCase(); } catch { /* "null" and junk */ }
    if (oh !== host) return 'Cross-origin request rejected';
  }
  return null;
}

/**
 * Find the route for a request. Rules are 'METHOD /path/:param'; a :param
 * matches one segment and arrives URL-decoded. Returns { handler, params }.
 */
function matchRoute(routes, method, pathname) {
  const pathParts = pathname.split('/');
  for (const [rule, handler] of routes) {
    const [m, pattern] = rule.split(' ');
    if (method !== m) continue;
    const patternParts = pattern.split('/');
    if (patternParts.length !== pathParts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < patternParts.length; i++) {
      if (patternParts[i].startsWith(':')) {
        try { params[patternParts[i].slice(1)] = decodeURIComponent(pathParts[i]); } catch { throw httpError(400, 'Bad URL encoding'); }
      } else if (patternParts[i] !== pathParts[i]) { ok = false; break; }
    }
    if (ok) return { handler, params };
  }
  return null;
}

module.exports = { BODY_LIMIT, UPLOAD_LIMIT, ALLOWED_HOSTNAMES, send, httpError, readBody, mustLoad, sseStart, sse, sendDesign, sendFile, esc, serveStatic, rejectRequest, matchRoute };
