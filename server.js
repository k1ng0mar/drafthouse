'use strict';
/*
 * Drafthouse Studio server — zero-dependency Node.
 *
 * This file starts the server and dispatches requests. The work lives in lib/:
 *   http.js       responses, bodies, SSE, static files, request checks
 *   pipeline.js   generate, refine and interview runs, the gate loop
 *   artifacts.js  screens, versions, overrides, standalone documents
 *   routes/       the API table, one file per area
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { URL } = require('url');

const store = require('./lib/store');
const designsystem = require('./lib/designsystem');
const { send, serveStatic, rejectRequest, matchRoute } = require('./lib/http');
const { handleGenerate, handleRefine, handleAnswers } = require('./lib/pipeline');
const setupRoutes = require('./lib/routes/setup');

const PORT = Number(process.env.PORT || 7749);
const PUBLIC_DIR = path.join(__dirname, 'public');

const routes = [
  ['POST /api/generate', handleGenerate],
  ['POST /api/refine', handleRefine],
  ['POST /api/projects/:id/answers', handleAnswers],
  ...setupRoutes.routes,
  ...require('./lib/routes/projects').routes,
  ...require('./lib/routes/exports').routes,
  ...require('./lib/routes/systems').routes,
  ...require('./lib/routes/harness').routes,
];

designsystem.ensureDefault();

/* playwright-core loads from thousands of small files; on a network or synced
 * folder that takes minutes per render. Keep a local copy, refreshed when the
 * installed version changes. Runs in the background; renders fall back to the
 * project copy until it lands. */
(function warmPlaywrightCache() {
  try {
    const src = path.join(__dirname, 'node_modules', 'playwright-core', 'package.json');
    if (!fs.existsSync(src)) return;
    const cache = path.join(os.homedir(), '.cache', 'drafthouse', 'pw', 'node_modules', 'playwright-core', 'package.json');
    const want = JSON.parse(fs.readFileSync(src, 'utf8')).version;
    let have = null;
    try { have = JSON.parse(fs.readFileSync(cache, 'utf8')).version; } catch {}
    if (have === want) return;
    spawn(process.execPath, [path.join(__dirname, 'scripts', 'pw.mjs'), '--cache'], { stdio: 'ignore', detached: true }).unref();
  } catch { /* renders still work from node_modules */ }
})();

const server = http.createServer(async (req, res) => {
  let pathname;
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { return send(res, 400, { error: 'Bad request URL' }); }
  const refused = rejectRequest(req, pathname, PORT);
  if (refused) return send(res, 403, { error: refused });
  try {
    if (pathname.startsWith('/api/')) {
      const hit = matchRoute(routes, req.method, pathname);
      if (hit) return await hit.handler(req, res, hit.params);
      return send(res, 404, { error: 'No such API route' });
    }
    if (req.method === 'GET') return serveStatic(req, res, pathname, PUBLIC_DIR);
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(`[${req.method} ${pathname}]`, e);
    const body = { error: e.status ? e.message : 'Internal error (details are in the studio log)' };
    // A streaming route may fail after its headers went out: end it, don't throw.
    if (res.headersSent) { try { res.end(); } catch { /* socket gone */ } return; }
    send(res, e.status || 500, body);
  }
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Drafthouse Studio → http://localhost:${PORT}`);
    console.log(`Data dir: ${store.DATA_DIR}`);
    // Warm adapter detection in the background so the first UI load is fast.
    setupRoutes.warmAdapters();
  });
}

module.exports = { server, PORT };
