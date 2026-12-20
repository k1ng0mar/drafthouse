'use strict';
/* Setup and settings routes: axes, ACP harness detection and preferences. */

const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const { URL } = require('url');
const store = require('../store');
const adapters = require('../adapters');
const typography = require('../typography');
const palettes = require('../palettes');
const { send, httpError, readBody } = require('../http');
const connectionTest = require('../connection-test');

const whichSync = (bin) => adapters.which(bin);

/* Config directories only enrich detection evidence (an MCP marker or config
 * folder can prove a harness is installed even when its binary is off PATH).
 * The catalog itself comes from adapters.DEFS, so a wizard entry can never be
 * a harness the studio cannot run. Hermes is the only entry in that catalog. */
const CONFIG_DIRS = { hermes: '.hermes' };
const HARNESS_DEFS = Object.fromEntries(Object.entries(adapters.DEFS).map(([id, d]) => [id, {
  name: d.name, bin: d.bin, dir: CONFIG_DIRS[id] || null, note: d.note || '', warning: d.warning || null,
}]));

let adapterCache = null;
let adapterCacheAt = 0;
let setupCache = null;
let setupCacheAt = 0;
/** An explicit rescan after installing a harness must not wait out the cache. */
const wantsRefresh = (req) => {
  try { return new URL(req.url, 'http://localhost').searchParams.get('refresh') === '1'; } catch { return false; }
};

/** Detect harnesses in the background so the first setup screen is fast. */
function warmAdapters() {
  adapters.detectAdapters().then((r) => { adapterCache = { adapters: r }; adapterCacheAt = Date.now(); })
    .catch(() => {});
}

const routes = [
  ['GET /api/palettes/:id/preview', async (req, res, params) => {
    const palette = palettes.byId(params.id);
    if (!palette) return send(res, 404, { error: 'unknown palette' });
    const q = new URL(req.url, 'http://x').searchParams;
    const oklch = require('../oklch');
    const tokens = oklch.retintNeutrals(palette.tokens, {
      dh: Number(q.get('hue')) || 0,
      dc: Number(q.get('chroma')) || 0,
    });
    send(res, 200, { id: palette.id, tokens });
  }],
  ['GET /api/axes', async (req, res) => send(res, 200, {
    palettes: palettes.list(),
    typography: typography.list(),
    license: { source: typography.SOURCE, id: typography.LICENSE, url: typography.LICENSE_URL },
  })],
  ['GET /api/config', async (req, res) => send(res, 200, store.maskConfig(store.loadConfig()))],
  ['POST /api/runtime/test', async (req, res) => {
    const body = await readBody(req);
    if (!body.runtimeId || typeof body.runtimeId !== 'string') return send(res, 400, { error: 'runtimeId is required' });
    const result = await connectionTest.testRuntime(body.runtimeId, {
      timeoutMs: Number(body.timeoutMs) || 60000,
    });
    send(res, 200, result);
  }],

  /* Setup wizard: detect installed agent harnesses (binaries + config dirs).
     A harness is both the model source and the driver: it runs its own login
     and, in canvas mode, drives the editor through the studio's MCP server. */
  ['GET /api/adapters', async (req, res) => {
    // Detection probes slow CLIs (hermes --version alone takes ~26s). Cache
    // in-process and warm at startup — like OpenDesign's detection warm-up.
    const now = Date.now();
    if (wantsRefresh(req) || !adapterCache || now - adapterCacheAt > 120000) {
      adapterCache = { adapters: await adapters.detectAdapters() };
      adapterCacheAt = now;
    }
    send(res, 200, adapterCache);
  }],

  ['GET /api/setup/detect', async (req, res) => {
    // The config-dir sweep touches the user's home. Cache it briefly so a
    // wizard that re-scans on every open does not block the event loop or walk
    // the same directories again.
    const now = Date.now();
    if (!wantsRefresh(req) && setupCache && now - setupCacheAt < 60000) return send(res, 200, setupCache);
    const home = os.homedir();
    const mcpPath = path.join(__dirname, '..', '..', 'mcp-server.js');

    // --- agent harnesses: the runnable catalog, not a second one ---
    // adapters.DEFS is the single source of truth: a harness that is listed
    // here but has no adapter can be detected, chosen in the wizard and then
    // never run.
    const wireSnippets = {
      hermes: `hermes mcp add drafthouse --command node --args ${mcpPath}`,
    };

    // (1) config-dir sweep: MCP-shaped config anywhere in home or ~/.config/*
    async function findMcpMarker(dir) {
      try {
        for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
          const f = e.name;
          if (!e.isFile()) continue;
          const fp = path.join(dir, f);
          let st; try { st = await fsp.stat(fp); } catch { continue; }
          // name-based match: only real config files, no locks/logs/caches
          if (/mcp/i.test(f) && /\.(json|toml|ya?ml)$/i.test(f) && !/\.(lock|log|pid|bak|tmp)$/i.test(f)) return f;
          if (st.size < 262144 && /\.(json|toml)$/.test(f) && !/\.(lock|log|pid|bak|tmp)$/i.test(f)) {
            try {
              const txt = await fsp.readFile(fp, 'utf8');
              if (/\[?"?mcp[_-]?servers"?\]?/i.test(txt) || /"mcp"\s*:/i.test(txt)) return f;
            } catch {}
          }
        }
      } catch {}
      return null;
    }
    // assemble known defs only
    const found = new Map();
    for (const [id, h] of Object.entries(HARNESS_DEFS)) {
      const bin = whichSync(h.bin);
      const cfgDir = h.dir ? path.join(home, h.dir) : null;
      const hasDir = cfgDir ? await fsp.stat(cfgDir).then((st) => st.isDirectory()).catch(() => false) : false;
      if (!bin && !hasDir) continue;
      const marker = hasDir ? await findMcpMarker(cfgDir) : null;
      found.set(id, {
        id, name: h.name, bin: bin || null, configDir: hasDir ? cfgDir : null,
        driver: true, known: true, marker: marker || null,
        evidence: marker ? `MCP config in ${h.dir}` : 'known harness',
        note: h.note, wire: wireSnippets[id] || `Register as an MCP stdio server: node ${mcpPath}`,
        warning: h.warning || null,
      });
    }
    const harnesses = [...found.values()];

    setupCache = { harnesses, mcpPath };
    setupCacheAt = now;
    send(res, 200, setupCache);
  }],

  ['POST /api/config', async (req, res) => {
    const body = await readBody(req);
    const cfg = store.loadConfig();
    if (body.photos !== undefined) cfg.photos = body.photos !== false;
    if (body.driver !== undefined) {
      if (body.driver && !adapters.DEFS[body.driver]) throw httpError(400, `Unknown harness: ${String(body.driver).slice(0, 40)}`);
      cfg.driver = body.driver || null;
    }
    store.saveConfig(cfg);
    send(res, 200, store.maskConfig(cfg));
  }],
];

module.exports = { routes, warmAdapters, HARNESS_DEFS };
