'use strict';
/* Drafthouse Studio server — zero-dependency Node. */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { URL } = require('url');

const store = require('./lib/store');
const props = require('./lib/props');
const handoff = require('./lib/handoff');
const gateway = require('./lib/gateway');
const designsystem = require('./lib/designsystem');
const prompt = require('./lib/prompt');
const gate = require('./lib/gate');
const critic = require('./lib/critic');
const types = require('./lib/types');
const adapters = require('./lib/adapters');
const directions = require('./lib/directions');
const compose = require('./lib/compose');
const typography = require('./lib/typography');
const palettes = require('./lib/palettes');
const attachments = require('./lib/attachments');
const exporter = require('./lib/exporter');
const knobs = require('./lib/knobs');
const dsimport = require('./lib/dsimport');

const PORT = Number(process.env.PORT || 7749);
const PUBLIC_DIR = path.join(__dirname, 'public');
const BODY_LIMIT = 8 * 1024 * 1024;
/* Uploads arrive as base64 JSON: 4/3 of the file plus envelope. */
const UPLOAD_LIMIT = 48 * 1024 * 1024;
/** How long the vision-review screenshot may take before review falls back to HTML. */
const SHOT_TIMEOUT_MS = 45000;
/** Versions kept per project (each holds a full HTML snapshot). */
const MAX_VERSIONS = 20;
/**
 * Host names the server answers to. A rebinding attack needs a name the
 * attacker controls, so the name is what matters; the port may differ (an SSH
 * forward, a proxy on the same machine).
 */
const ALLOWED_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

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

function send(res, status, body, type = 'application/json') {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(data) });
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

function modelCfg() {
  const cfg = store.loadConfig();
  const provider = store.activeProvider(cfg);
  if (!provider) throw new Error('No model provider configured. Open Settings in the studio.');
  return provider;
}

/* Delta event helper. Events carry only the new text plus append:true: a long
 * generation used to resend the whole document on every token, which cost tens
 * of megabytes for one page. */
function deltaHandler(res) {
  return { onDelta: (piece) => sse(res, { type: 'delta', text: piece, append: true }) };
}

const whichSync = (bin) => adapters.which(bin);

/* ---------------- routes ---------------- */

let adapterCache = null;
let adapterCacheAt = 0;

const routes = [
  ['GET /api/palettes/:id/preview', async (req, res, params) => {
    const palette = palettes.byId(params.id);
    if (!palette) return send(res, 404, { error: 'unknown palette' });
    const q = new URL(req.url, 'http://x').searchParams;
    const oklch = require('./lib/oklch');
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

  /* Setup wizard: detect installed agent harnesses (binaries + config dirs)
     AND probe well-known local model endpoints. Two capability classes:
     - model source: an OpenAI-compatible endpoint the studio can call
     - driver: the harness can drive the editor via the studio's MCP server
     Provider-agnostic — every hit becomes a standard provider entry. */
  ['GET /api/adapters', async (req, res) => {
    // Detection probes slow CLIs (hermes --version alone takes ~26s). Cache
    // in-process and warm at startup — like OpenDesign's detection warm-up.
    const now = Date.now();
    if (!adapterCache || now - adapterCacheAt > 120000) {
      adapterCache = { adapters: await adapters.detectAdapters() };
      adapterCacheAt = now;
    }
    send(res, 200, adapterCache);
  }],

  ['GET /api/setup/detect', async (req, res) => {
    const home = os.homedir();
    const mcpPath = path.join(__dirname, 'mcp-server.js');

    // --- agent harnesses: CATCH-ALL detection ---
    // Harnesses are DRIVERS (they can drive the editor via MCP). We find them
    // by behavior, not by a hardcoded list:
    //   1. config-dir sweep: any home/config dir holding MCP-shaped config
    //   2. PATH binary sweep: probe --help for self-reported MCP support
    // The known list below is only a naming/notes overlay for friends we
    // recognize — anything else shows up as "discovered".
    const HARNESS_DEFS = {
      hermes: { name: 'Hermes', bin: 'hermes', dir: '.hermes', note: '' },
      pantheon: { name: 'Pantheon', bin: 'pantheon', dir: '.pantheon', note: 'Its gateway speaks OpenAI-compatible on :18789 — see model endpoints (needs its gateway key).' },
      opencode: { name: 'OpenCode', bin: 'opencode', dir: '.config/opencode', note: 'Its config may reference model endpoints — any found are listed separately below, on their own merits.' },
      codex: { name: 'Codex', bin: 'codex', dir: '.codex', note: 'ChatGPT OAuth — no direct API.' },
      copilot: { name: 'Copilot CLI', bin: 'copilot', dir: '.copilot', note: 'GitHub OAuth — no direct API.' },
      claude: { name: 'Claude Code', bin: 'claude', dir: '.claude', note: 'OAuth — no direct API.', warning: 'Consumer plans (Pro/Max) restrict automated use — an API key or Max API credits is the safe path.' },
      gemini: { name: 'Gemini CLI', bin: 'gemini', dir: '.gemini', note: 'OAuth — no direct API.' },
      goose: { name: 'Goose', bin: 'goose', dir: '.config/goose', note: '' },
      aider: { name: 'Aider', bin: 'aider', dir: '.aider', note: '' },
      crush: { name: 'Crush', bin: 'crush', dir: '.config/crush', note: '' },
      'cursor-agent': { name: 'Cursor Agent', bin: 'cursor-agent', dir: '.cursor', note: '' },
      amp: { name: 'Amp', bin: 'amp', dir: '.amp', note: '' },
      droid: { name: 'Factory Droid', bin: 'droid', dir: '.factory', note: '' },
      qwen: { name: 'Qwen Code', bin: 'qwen', dir: '.qwen', note: '' },
      kimi: { name: 'Kimi CLI', bin: 'kimi', dir: '.kimi', note: '' },
      zed: { name: 'Zed', bin: 'zed', dir: '.config/zed', note: '' },
      'free-pi': { name: 'free-pi', bin: 'free-pi-cli', dir: '.free-pi', note: 'Free ad-supported pi distribution — launched via npx; MCP client config lives in ~/.free-pi/agent.' },
      pi: { name: 'pi', bin: 'pi', dir: '.pi', note: '' },
    };
    const wireSnippets = {
      claude: `claude mcp add drafthouse -- node ${mcpPath}`,
      codex: `[mcp_servers.drafthouse]\ncommand = "node"\nargs = ["${mcpPath}"]  # in ~/.codex/config.toml`,
      opencode: `"mcp": { "drafthouse": { "type": "local", "command": ["node", "${mcpPath}"] } }  # in ~/.config/opencode/opencode.json`,
      copilot: `"drafthouse": { "command": "node", "args": ["${mcpPath}"] }  # in ~/.copilot/mcp-config.json`,
    };

    // (1) config-dir sweep: MCP-shaped config anywhere in home or ~/.config/*
    function findMcpMarker(dir) {
      try {
        for (const f of fs.readdirSync(dir)) {
          const fp = path.join(dir, f);
          let st; try { st = fs.statSync(fp); } catch { continue; }
          if (!st.isFile()) continue;
          // name-based match: only real config files, no locks/logs/caches
          if (/mcp/i.test(f) && /\.(json|toml|ya?ml)$/i.test(f) && !/\.(lock|log|pid|bak|tmp)$/i.test(f)) return f;
          if (st.size < 262144 && /\.(json|toml)$/.test(f) && !/\.(lock|log|pid|bak|tmp)$/i.test(f)) {
            try {
              const txt = fs.readFileSync(fp, 'utf8');
              if (/\[?"?mcp[_-]?servers"?\]?/i.test(txt) || /"mcp"\s*:/i.test(txt)) return f;
            } catch {}
          }
        }
      } catch {}
      return null;
    }
    const SKIP_DIRS = new Set(['.cache', '.npm', '.nvm', '.cargo', '.rustup', '.local', '.git', '.gnupg', '.ssh', '.pki', '.dbus', '.java', '.android', '.docker', '.kube', '.ms-playwright', '.bun', '.deno', '.config/systemd']);
    const dirCandidates = new Map(); // key: relative dir label → {dir, marker}
    const sweep = (base, prefix) => {
      let entries = []; try { entries = fs.readdirSync(base); } catch { return; }
      for (const e of entries) {
        if (prefix === '' && !e.startsWith('.')) continue; // home: dotdirs only
        const fp = path.join(base, e);
        let st; try { st = fs.statSync(fp); } catch { continue; }
        if (!st.isDirectory()) continue;
        const rel = prefix ? prefix + '/' + e : e;
        if (SKIP_DIRS.has(rel) || SKIP_DIRS.has(e)) continue;
        const marker = findMcpMarker(fp);
        if (marker) dirCandidates.set(rel, { dir: fp, marker, rel });
      }
    };
    sweep(home, '');
    sweep(path.join(home, '.config'), '.config');

    // (2) PATH binary sweep: user-writable dirs first, probe --help for MCP
    function pathBinaries() {
      const dirs = (process.env.PATH || '').split(':').filter(Boolean);
      const pri = dirs.filter((d) => d.startsWith(home) || d === '/usr/local/bin' || d.startsWith('/opt') || d === '/snap/bin');
      const rest = dirs.filter((d) => !pri.includes(d));
      const seen = new Set(); const out = [];
      for (const d of [...pri, ...rest]) {
        let entries = []; try { entries = fs.readdirSync(d); } catch { continue; }
        for (const e of entries) {
          if (seen.has(e)) continue; seen.add(e);
          const fp = path.join(d, e);
          try {
            const st = fs.statSync(fp);
            fs.accessSync(fp, fs.constants.X_OK);
            if (st.isFile()) out.push({ name: e, path: fp, dir: d });
          } catch {}
        }
      }
      return out;
    }
    const probeHelp = (binPath) => new Promise((resolve) => {
      const child = execFile(binPath, ['--help'], { timeout: 1500 }, (err, stdout, stderr) => {
        const txt = ((stdout || '') + (stderr || ''));
        resolve({ mentionsMcp: /mcp/i.test(txt), mentionsAgent: /\bagent\b/i.test(txt) });
      });
      child.on('error', () => resolve({ mentionsMcp: false, mentionsAgent: false }));
    });

    // assemble: known defs first, then discoveries
    const found = new Map();
    const knownDirs = new Set(Object.values(HARNESS_DEFS).map((h) => path.join(home, h.dir)));
    for (const [id, h] of Object.entries(HARNESS_DEFS)) {
      let bin = null;
      bin = whichSync(h.bin);
      const cfgDir = path.join(home, h.dir);
      const hasDir = fs.existsSync(cfgDir);
      if (!bin && !hasDir) continue;
      const marker = hasDir ? findMcpMarker(cfgDir) : null;
      found.set(id, {
        id, name: h.name, bin: bin || null, configDir: hasDir ? cfgDir : null,
        driver: true, known: true, marker: marker || null,
        evidence: marker ? `MCP config in ${h.dir}` : 'known harness',
        note: h.note, wire: wireSnippets[id] || `Register as an MCP stdio server: node ${mcpPath}`,
        warning: h.warning || null,
      });
    }
    for (const [, c] of dirCandidates) {
      if (knownDirs.has(c.dir)) continue; // already covered by a known def
      const guessId = path.basename(c.rel).replace(/^\./, '');
      if (found.has(guessId) || HARNESS_DEFS[guessId]) continue;
      found.set(guessId, {
        id: guessId, name: guessId, bin: null, configDir: c.dir,
        driver: true, known: false, marker: c.marker,
        evidence: `MCP config: ${c.marker}`,
        note: 'Found by config sweep — not in the known list. Can drive the editor via MCP if it speaks it.',
        wire: `Register as an MCP stdio server: node ${mcpPath}`,
      });
    }
    // binary sweep: unknown names only, capped, prioritized.
    // Skip MCP *servers* (they are tools, not drivers) and versioned duplicates.
    const knownBinNames = new Set([...Object.values(HARNESS_DEFS).map((h) => h.bin), ...[...found.values()].map((h) => h.id)]);
    const looksLikeServer = (n) => /(^|[-_.])mcp([-_.]?server)?$/i.test(n) || /mcp[-_.]?server/i.test(n);
    const baseName = (n) => n.replace(/\.pip-[\w.-]+$/i, '').replace(/\.\d+(\.\d+)+.*$/, '');
    const seenBases = new Set([...knownBinNames]);
    const bins = pathBinaries().filter((b) => {
      if (!b.dir.startsWith(home)) return false;
      const base = baseName(b.name);
      if (knownBinNames.has(b.name) || seenBases.has(base)) return false;
      if (looksLikeServer(b.name)) return false;
      return true;
    });
    const probes = bins.slice(0, 40);
    const probeResults = await Promise.all(probes.map(async (b) => ({ b, r: await probeHelp(b.path) })));
    for (const { b, r } of probeResults) {
      if (!r.mentionsMcp) continue;
      const base = baseName(b.name);
      seenBases.add(base);
      found.set(base, {
        id: base, name: base, bin: b.path, configDir: null,
        driver: true, known: false, marker: null,
        evidence: '--help mentions MCP',
        note: 'Found by binary sweep — its --help mentions MCP.',
        wire: `Register as an MCP stdio server: node ${mcpPath}`,
      });
    }
    const harnesses = [...found.values()];

    // --- model endpoints: ports + env keys + harness configs ---
    const candidates = [
      { id: 'pantheon-gateway', name: 'Pantheon gateway', baseUrl: 'http://127.0.0.1:18789/v1' },
      { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
      { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
      { id: 'vllm', name: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
      { id: 'jan', name: 'Jan', baseUrl: 'http://127.0.0.1:1337/v1' },
      { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', envKey: 'OPENAI_API_KEY' },
      { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', envKey: 'OPENROUTER_API_KEY' },
    ];
    // opencode's config may name a usable endpoint
    try {
      const oc = JSON.parse(fs.readFileSync(path.join(home, '.config/opencode/opencode.json'), 'utf8'));
      for (const [pid, p] of Object.entries(oc.provider || {})) {
        const bu = p.baseURL || (p.options && p.options.baseURL);
        if (bu) candidates.push({ id: 'opencode-' + pid, name: 'OpenCode · ' + pid, baseUrl: bu, via: 'opencode config' });
      }
    } catch {}
    const probe = (c) => (async () => {
      const key = c.envKey ? process.env[c.envKey] : '';
      const headers = key ? { Authorization: 'Bearer ' + key } : {};
      const ctl = AbortSignal.timeout(1500);
      try {
        const r = await fetch(c.baseUrl + '/models', { headers, signal: ctl });
        if (r.ok) {
          const j = await r.json().catch(() => ({}));
          const models = (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
          return { ...c, status: 'ok', models: models.slice(0, 40), needsKey: false, hasKey: !!key };
        }
        if (r.status === 401 || r.status === 403) return { ...c, status: 'needs-key', models: [], needsKey: true, hasKey: !!key };
        return { ...c, status: 'unreachable', models: [] };
      } catch { return { ...c, status: 'unreachable', models: [] }; }
    })();
    const results = await Promise.all(candidates.map(probe));
    // No cross-origin dedupe: an endpoint found via opencode's config is a
    // distinct fact from one found via env key, even at the same URL.
    const endpoints = results.filter((r) => r.status !== 'unreachable')
      .map((r) => ({ ...r, via: r.via || (r.hasKey ? 'env key' : 'port probe') }));
    send(res, 200, { harnesses, endpoints, mcpPath });
  }],

  /* Accept a detected endpoint as the active provider. Keys from env stay
     server-side; the browser never sees them. Also accepts a fully-specified
     provider (baseUrl/name/apiKey) for dynamically-discovered endpoints. */
  ['POST /api/setup/accept', async (req, res) => {
    const body = await readBody(req);
    if (body.baseUrl && !/^https?:\/\//i.test(String(body.baseUrl))) return send(res, 400, { error: 'Base URL must start with http:// or https://' });
    const candidates = {
      'pantheon-gateway': { name: 'Pantheon gateway', baseUrl: 'http://127.0.0.1:18789/v1' },
      ollama: { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
      lmstudio: { name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
      vllm: { name: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
      jan: { name: 'Jan', baseUrl: 'http://127.0.0.1:1337/v1' },
      openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', envKey: 'OPENAI_API_KEY' },
      openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', envKey: 'OPENROUTER_API_KEY' },
    };
    const c = candidates[body.id] || (body.baseUrl ? { name: body.name || 'Provider', baseUrl: body.baseUrl } : null);
    if (!c) return send(res, 400, { error: 'Unknown candidate' });
    const cfg = store.loadConfig();
    const existing = cfg.providers.find((p) => p.baseUrl === gateway.normalizeBaseUrl(c.baseUrl));
    const provider = {
      id: existing ? existing.id : body.id,
      name: c.name,
      baseUrl: c.baseUrl,
      apiKey: (c.envKey && process.env[c.envKey]) || (existing ? existing.apiKey : '') || (body.apiKey || ''),
      model: body.model || (existing ? existing.model : '') || 'default',
    };
    if (existing) Object.assign(existing, provider); else cfg.providers.push(provider);
    cfg.active = provider.id;
    if (body.reviewModel !== undefined) cfg.reviewModel = body.reviewModel || null;
    store.saveConfig(cfg);
    send(res, 200, store.maskConfig(cfg));
  }],

  ['POST /api/config', async (req, res) => {
    const body = await readBody(req);
    const cfg = store.loadConfig();
    if (body.active) cfg.active = body.active;
    const keysDropped = [];
    if (Array.isArray(body.providers)) {
      cfg.providers = body.providers.map((p, i) => {
        const prev = cfg.providers.find((x) => x.id === p.id);
        const baseUrl = gateway.normalizeBaseUrl(p.baseUrl);
        if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw httpError(400, `Provider base URL must start with http:// or https:// (${baseUrl.slice(0, 60)})`);
        // A masked key ("abcd…ef") means "keep the saved one", but only for the
        // same endpoint: a saved key is never sent to a different base URL.
        const keepSaved = !p.apiKey || String(p.apiKey).includes('…');
        const sameEndpoint = prev && gateway.normalizeBaseUrl(prev.baseUrl) === baseUrl;
        if (keepSaved && prev && prev.apiKey && !sameEndpoint) keysDropped.push(String(p.name || prev.name || p.id));
        return {
          id: p.id || 'p' + i,
          name: String(p.name || 'Provider').slice(0, 80),
          baseUrl,
          apiKey: keepSaved ? (sameEndpoint ? prev.apiKey : '') : String(p.apiKey),
          model: p.model || 'default',
          maxTokens: Number(p.maxTokens) || undefined,
          tokenParam: p.tokenParam || undefined,
        };
      });
      if (!cfg.providers.find((p) => p.id === cfg.active)) cfg.active = cfg.providers[0] && cfg.providers[0].id;
    }
    // Only touch what was sent: choosing a harness must not wipe the review model.
    if (body.reviewModel !== undefined) cfg.reviewModel = body.reviewModel || null;
    if (body.driver !== undefined) {
      if (body.driver && !adapters.DEFS[body.driver]) throw httpError(400, `Unknown harness: ${String(body.driver).slice(0, 40)}`);
      cfg.driver = body.driver || null;
    }
    store.saveConfig(cfg);
    send(res, 200, { ...store.maskConfig(cfg), keysDropped });
  }],

  ['POST /api/config/test', async (req, res) => {
    const body = await readBody(req);
    if (!/^https?:\/\//i.test(String(body.baseUrl || ''))) return send(res, 400, { ok: false, error: 'Base URL must start with http:// or https://' });
    try {
      const models = await gateway.listModels(body);
      send(res, 200, { ok: true, models: models.slice(0, 50) });
    } catch (e) {
      send(res, 200, { ok: false, error: e.message });
    }
  }],

  ['GET /api/models', async (req, res) => {
    try { send(res, 200, { models: await gateway.listModels(modelCfg()) }); }
    catch (e) { send(res, 502, { error: e.message }); }
  }],

  ['GET /api/projects', async (req, res) => send(res, 200, { projects: store.listProjects() })],

  ['POST /api/projects', async (req, res) => {
    const body = await readBody(req).catch(() => ({}));
    send(res, 200, store.createProject(body.name, body.designSystemId));
  }],

  ['PATCH /api/projects/:id', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    if (body.palette !== undefined) project.palette = body.palette || null;
    if (body.typography !== undefined) project.typography = body.typography || null;
    if (body.tint !== undefined) project.tint = body.tint && (body.tint.hue || body.tint.chroma) ? { hue: Number(body.tint.hue) || 0, chroma: Number(body.tint.chroma) || 0 } : null;
    store.saveProject(project);
    send(res, 200, { ok: true, palette: project.palette || null, typography: project.typography || null });
  }],
  ['GET /api/projects/:id', async (req, res, params) => {
    send(res, 200, projectForClient(mustLoad(params.id)));
  }],

  ['POST /api/projects/:id/restore', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    const version = (project.versions || []).find((x) => x.v === Number(body.v));
    if (!version) return send(res, 404, { error: 'Version not found' });
    // A version belongs to the screen it was taken on: restore it there.
    if (version.artboardId) {
      const home = project.artboards.find((a) => a.id === version.artboardId);
      if (!home) return send(res, 409, { error: `The screen “${version.artboardName || 'unknown'}” this version came from was deleted` });
      project.activeArtboard = home.id;
    }
    const current = store.activeArtboard(project);
    const ab = landArtifact(project, version.html, (current && current.overrides) || { vars: {}, texts: {} });
    ab.gate = null; ab.critic = null;
    // Undo/redo (step) move through history without adding to it; a restore
    // from History records itself as a new version.
    let v = null;
    if (body.step) ab.shownVersion = version.v;
    else v = pushVersion(project, `Restored v${version.v}: ${version.note}`, ab);
    store.saveProject(project);
    send(res, 200, { ok: true, html: version.html, restoredFrom: version.v, version: v, artboardId: project.activeArtboard });
  }],

  ['DELETE /api/projects/:id', async (req, res, params) => {
    mustLoad(params.id);
    store.deleteProject(params.id);
    send(res, 200, { ok: true });
  }],

  /* Save name, design system, slider/knob values, props, or a hand edit
     (text or arrange) without a model call. Edits name the screen they were
     made on (artboardId), so a save that lands after the user switched screens
     still goes to the right one; the active screen is left as it is. */
  ['POST /api/projects/:id', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    let ab = store.activeArtboard(project);
    if (body.artboardId) {
      ab = project.artboards.find((a) => a.id === body.artboardId);
      if (!ab) return send(res, 404, { error: 'Artboard not found' });
    }
    const isActive = ab && ab.id === project.activeArtboard;
    if (body.name) project.name = String(body.name).slice(0, 120);
    if (body.designSystemId !== undefined) project.designSystemId = body.designSystemId || null;
    if (body.artifact && body.artifact.html) {
      ab.html = String(body.artifact.html);
      if (body.artifact.overrides) ab.overrides = body.artifact.overrides;
      ab.updated = store.now();
      if (body.note) pushVersion(project, String(body.note), ab);
    } else if (body.overrides) {
      ab.overrides = {
        vars: body.overrides.vars || {},
        texts: body.overrides.texts || {},
        knobs: knobs.sanitize(knobs.read(ab.html || '').knobs, body.overrides.knobs || {}),
      };
      ab.updated = store.now();
    }
    if (body.props) {
      project.props = Object.assign({}, project.props || {}, body.props);
      ab.props = project.props;
      ab.updated = store.now();
    }
    // project.artifact mirrors the active screen for harness and MCP callers.
    if (isActive) project.artifact = { html: ab.html, overrides: ab.overrides, ...(project.props ? { props: project.props } : {}) };
    store.saveProject(project);
    send(res, 200, { ok: true });
  }],

  /* Attachments: images and documents for the model, images for the design. */
  ['POST /api/projects/:id/attachments', async (req, res, params) => {
    const body = await readBody(req, UPLOAD_LIMIT);
    // Load after the (slow) body read so a concurrent upload's save is not overwritten.
    const project = mustLoad(params.id);
    const files = Array.isArray(body.files) ? body.files : [];
    if (!files.length) return send(res, 400, { error: 'files: [{ name, data (base64) }] is required' });
    const added = [];
    const errors = [];
    for (const f of files) {
      try {
        const data = Buffer.from(String(f.data || '').replace(/^data:[^,]*,/, ''), 'base64');
        added.push(attachments.add(project, { name: f.name, data }));
      } catch (e) { errors.push({ name: f.name, error: e.message }); }
    }
    store.saveProject(project);
    send(res, added.length ? 200 : 400, { attachments: added, errors, error: added.length ? undefined : (errors[0] && errors[0].error) });
  }],
  ['GET /api/projects/:id/attachments', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    send(res, 200, { attachments: attachments.list(project) });
  }],
  ['GET /api/projects/:id/attachments/:aid', async (req, res, params) => {
    const project = store.loadProject(params.id);
    const a = project && attachments.get(project, params.aid);
    if (!a) return send(res, 404, { error: 'Attachment not found' });
    let data;
    try { data = attachments.readFile(project, a); } catch { return send(res, 404, { error: 'Attachment file missing' }); }
    // Uploaded SVG or HTML must never run as studio script: sandbox the response.
    res.writeHead(200, {
      'Content-Type': a.kind === 'image' ? a.mime : 'application/octet-stream',
      'Content-Length': data.length,
      'Content-Security-Policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
      ...(a.kind === 'image' ? {} : { 'Content-Disposition': `attachment; filename="${a.name.replace(/[^\w.-]+/g, '_')}"` }),
    });
    res.end(data);
  }],
  ['DELETE /api/projects/:id/attachments/:aid', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    if (!attachments.remove(project, params.aid)) return send(res, 404, { error: 'Attachment not found' });
    store.saveProject(project);
    send(res, 200, { ok: true, attachments: attachments.list(project) });
  }],

  /* Knobs: the design's own sliders, with current values. */
  ['GET /api/projects/:id/knobs', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const ab = pickArtboard(project, req);
    const { knobs: list, source } = knobs.read((ab && ab.html) || '');
    const values = knobs.sanitize(list, ((ab && ab.overrides) || {}).knobs || {});
    send(res, 200, { knobs: list, source, values });
  }],

  /* Editable props: the schema the artifact declares, with current values. */
  ['GET /api/projects/:id/props', async (req, res, params) => {
    const project = mustLoad(params.id);
    const ab = store.activeArtboard(project);
    const html = (ab && ab.html) || (project.artifact && project.artifact.html) || '';
    const schema = props.readSchemaSafe(html);
    const stored = (project.props || (ab && ab.props) || {});
    send(res, 200, { schema, values: props.valuesFor(schema, stored) });
  }],

  /* Handoff manifest: one file an engineer can build from. */
  ['GET /api/projects/:id/handoff', async (req, res, params) => {
    const md = handoff.build(mustLoad(params.id));
    res.writeHead(200, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': 'attachment; filename="HANDOFF.md"',
      'cache-control': 'no-store',
    });
    res.end(md);
  }],

  /* Export: artifact HTML with slider overrides baked in. */
  ['GET /api/projects/:id/export', async (req, res, params) => {
    const project = mustLoad(params.id);
    const want = new URL(req.url, 'http://localhost').searchParams.get('artboard');
    let ab = want ? project.artboards.find((a) => a.id === want) : store.activeArtboard(project);
    // The active screen may be a fresh empty one: show the first screen that has a design.
    if (!want && (!ab || !ab.html)) ab = project.artboards.find((a) => a.html) || ab;
    if (!ab || !ab.html) return send(res, 404, { error: 'Artboard not found or empty' });
    sendDesign(res, standaloneDoc(project, ab));
  }],

  /* Export every artboard as one standalone HTML file with tab switching. */
  ['GET /api/projects/:id/export/all', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const abs = (project.artboards || []).filter((a) => a.html);
    if (!abs.length) return send(res, 400, { error: 'No artifact yet' });
    sendDesign(res, exportIndex(project, abs));
  }],

  /* PDF of one artboard (the active one unless ?artboard= names another). */
  ['GET /api/projects/:id/export.pdf', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const ab = pickArtboard(project, req);
    if (!ab || !ab.html) return send(res, 400, { error: 'Nothing to export yet' });
    try {
      const buf = await exporter.pdf(standaloneDoc(project, ab), project.type);
      sendFile(res, buf, 'application/pdf', `${exporter.slug(project.name)}${project.artboards.length > 1 ? '-' + exporter.slug(ab.name) : ''}.pdf`);
    } catch (e) { send(res, 500, { error: e.message }); }
  }],

  /* PPTX: every artboard, slide decks split into their frames, text editable. */
  ['GET /api/projects/:id/export.pptx', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const abs = (project.artboards || []).filter((a) => a.html);
    if (!abs.length) return send(res, 400, { error: 'Nothing to export yet' });
    try {
      const docs = abs.map((ab) => ({ name: ab.name, type: project.type, html: standaloneDoc(project, ab) }));
      const { buffer, slides } = await exporter.deck(docs, project.name);
      res.setHeader('X-Slide-Count', String(slides));
      sendFile(res, buffer, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', `${exporter.slug(project.name)}.pptx`);
    } catch (e) { send(res, 500, { error: e.message }); }
  }],

  /* ZIP folder: one HTML file per screen, images as files, HANDOFF.md. */
  ['GET /api/projects/:id/export.zip', async (req, res, params) => {
    const project = store.loadProject(params.id);
    if (!project) return send(res, 404, { error: 'Project not found' });
    const abs = (project.artboards || []).filter((a) => a.html);
    if (!abs.length) return send(res, 400, { error: 'Nothing to export yet' });
    const docs = abs.map((ab) => ({ name: ab.name, html: standaloneDoc(project, ab, { inline: false }) }));
    const buf = exporter.folder(project, docs, exportIndex(project, abs));
    sendFile(res, buf, 'application/zip', `${exporter.slug(project.name)}.zip`);
  }],

  /* Artboard management: create, rename, delete. */
  ['POST /api/projects/:id/artboards', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    const ab = store.addArtboard(project, body.name);
    store.saveProject(project);
    send(res, 200, { ok: true, artboardId: ab.id, artboards: project.artboards.map(({ html, ...rest }) => rest) });
  }],
  ['POST /api/projects/:id/artboards/:ab', async (req, res, params) => {
    const body = await readBody(req);
    const project = mustLoad(params.id);
    const ab = project.artboards.find((a) => a.id === params.ab);
    if (!ab) return send(res, 404, { error: 'Artboard not found' });
    if (body.name) ab.name = String(body.name).slice(0, 40);
    if (body.activate) {
      project.activeArtboard = ab.id;
      project.artifact = { html: ab.html, overrides: ab.overrides };
    }
    ab.updated = store.now();
    store.saveProject(project);
    send(res, 200, { ok: true, artboards: project.artboards.map(({ html, ...rest }) => rest), activeArtboard: project.activeArtboard });
  }],
  ['DELETE /api/projects/:id/artboards/:ab', async (req, res, params) => {
    const project = mustLoad(params.id);
    if (project.artboards.length <= 1) return send(res, 400, { error: 'A project needs at least one artboard' });
    const i = project.artboards.findIndex((a) => a.id === params.ab);
    if (i < 0) return send(res, 404, { error: 'Artboard not found' });
    project.artboards.splice(i, 1);
    if (project.activeArtboard === params.ab) project.activeArtboard = project.artboards[0].id;
    const ab = store.activeArtboard(project);
    project.artifact = { html: ab.html, overrides: ab.overrides };
    store.saveProject(project);
    send(res, 200, { ok: true, artboards: project.artboards.map(({ html, ...rest }) => rest), activeArtboard: project.activeArtboard });
  }],

  ['GET /api/design-systems', async (req, res) => send(res, 200, { systems: store.listSystems() })],

  ['GET /api/design-systems/:id', async (req, res, params) => {
    let system;
    try { system = store.loadSystem(params.id); } catch (e) {
      if (e.status) throw e;
      if (e.code === 'ENOENT') return send(res, 404, { error: 'Design system not found' });
      throw e;
    }
    send(res, 200, system);
  }],

  ['POST /api/design-systems', async (req, res) => {
    const body = await readBody(req);
    if (body.url || body.repo) {
      // A configured model picks roles from what was found; without one the
      // name and measurement heuristics decide. Either way no value is invented.
      let chat = null;
      try { const cfg = modelCfg(); chat = (msgs) => gateway.chat(cfg, msgs, { temperature: 0.1 }); } catch { chat = null; }
      try {
        const draft = body.url
          ? await dsimport.fromUrl(String(body.url), { name: body.name, chat })
          : await dsimport.fromRepo(String(body.repo), { name: body.name, chat });
        return send(res, 200, store.saveSystem(draft));
      } catch (e) { return send(res, 422, { error: e.message }); }
    }
    if (body.css) {
      const draft = designsystem.fromCss(body.name, body.css);
      const saved = store.saveSystem(draft);
      return send(res, 200, saved);
    }
    if (body.description) {
      try {
        const draft = await designsystem.generateFromPrompt(
          (msgs) => gateway.chat(modelCfg(), msgs, { temperature: 0.4 }),
          body.name, body.description
        );
        return send(res, 200, store.saveSystem(draft));
      } catch (e) { return send(res, 502, { error: e.message }); }
    }
    send(res, 400, { error: 'Pass url, repo, css or description' });
  }],

  ['DELETE /api/design-systems/:id', async (req, res, params) => {
    if (params.id === 'default') return send(res, 400, { error: 'Cannot delete the default system' });
    store.deleteSystem(params.id);
    send(res, 200, { ok: true });
  }],

  /* --- headless harness API (any agent, any harness) --- */
  ['POST /api/harness/generate', async (req, res) => {
    const body = await readBody(req);
    if (!body.brief) return send(res, 400, { error: 'brief is required' });
    try {
      const messages = prompt.harnessGenerateMessages(body);
      const raw = await gateway.chat(modelCfg(), messages, { temperature: 0.7 });
      const html0 = gateway.extractHtml(raw);
      if (!html0) return send(res, 502, { error: 'Model returned no HTML document' });
      const { html: gated, report, critique: criticReport } = await gateLoop(html0, body.designSystemId, null, null, body.brief);
      const { html, suggestions } = extractSuggestions(gated);
      const project = store.createProject(body.name || body.brief.slice(0, 60), body.designSystemId);
      project.chat.push({ role: 'user', content: body.brief });
      project.artifact = { html, overrides: { vars: {}, texts: {} } };
      project.gate = report;
      project.critic = criticReport;
      project.suggestions = suggestions;
      pushVersion(project, body.brief);
      store.saveProject(project);
      send(res, 200, { projectId: project.id, html, gate: report, critic: criticReport, suggestions });
    } catch (e) { send(res, 502, { error: e.message }); }
  }],

  ['POST /api/harness/refine', async (req, res) => {
    const body = await readBody(req);
    if (!body.html || !(body.instruction || body.comment)) {
      return send(res, 400, { error: 'html and (instruction|comment) are required' });
    }
    try {
      const messages = prompt.refineMessages([], body.html, body, body.designSystemId);
      const raw = await gateway.chat(modelCfg(), messages, { temperature: 0.4 });
      const html = gateway.extractHtml(raw);
      if (!html) return send(res, 502, { error: 'Model returned no HTML document' });
      send(res, 200, { html });
    } catch (e) { send(res, 502, { error: e.message }); }
  }],
];

/* Refine route needs project state, defined separately to keep routes table tidy. */
async function handleRefine(req, res) {
  const body = await readBody(req);
  if (!body.projectId) return send(res, 400, { error: 'projectId is required' });
  const project = mustLoad(body.projectId);
  if (!project.artifact || !project.artifact.html) return send(res, 400, { error: 'Project has no artifact yet' });
  // Refine targets the active artboard unless another one is named.
  if (body.artboardId && body.artboardId !== project.activeArtboard) {
    const target = project.artboards.find((a) => a.id === body.artboardId);
    if (!target) return send(res, 404, { error: 'Artboard not found' });
    project.activeArtboard = target.id;
    project.artifact = { html: target.html, overrides: target.overrides };
  }
  // Claim before changing anything on disk: a refused request must leave no
  // trace. Everything after the claim sits in try/finally, so no failure,
  // however early, can leave the project locked.
  const release = claimProject(project.id);
  try {
  project.chat.push({ role: 'user', content: body.comment || body.text || body.instruction || 'refine' });
  // The user may be viewing a non-current variant take — refine what they see.
  const baseHtml = body.baseHtml || project.artifact.html;
  const messages = attachments.attach(prompt.refineMessages(
    project.chat, baseHtml, body, project.designSystemId, project.direction, project.type
  ), project, body.attachments);
  const acc = deltaHandler(res);
  sseStart(res);
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const adapter = body.adapter && adapters.DEFS[body.adapter] ? body.adapter : null;
    const full = await modelTurn(messages, {
      onDelta: adapter ? null : acc.onDelta, adapter, temperature: 0.4, timeoutMs: 900000, signal: abort.signal,
      attach: { project, ids: body.attachments },
      onImagesDropped: () => sse(res, { type: 'notice', text: 'This model could not read the attached images, so it only saw their file names.' }),
    });
    const html0 = gateway.extractHtml(full);
    if (!html0) {
      project.chat.push({ role: 'assistant', content: full });
      store.saveProject(project);
      sse(res, { type: 'chat', text: full, projectId: project.id });
    } else {
      const { html: gated, report, critique: criticReport } = await gateLoop(html0, project.designSystemId, (e) => sse(res, e), project.direction, body.comment || body.text || '', {
        project,
        signal: abort.signal,
        type: project.type || null,
        paletteId: body.palette || project.palette || null,
        typographyId: body.typography || project.typography || null,
        tint: project.tint || null,
      });
      const { html, suggestions } = extractSuggestions(gated);
      const merged = mergeOverrides(project.artifact.overrides, body.overrides);
      merged.knobs = knobs.sanitize(knobs.read(html).knobs, merged.knobs);
      const ab = landArtifact(project, html, merged);
      ab.gate = report; ab.critic = criticReport;
      project.gate = report;
      project.critic = criticReport;
      project.suggestions = suggestions;
      const v = pushVersion(project, body.comment || body.text || body.instruction || 'refinement');
      project.chat.push({ role: 'assistant', content: `Updated to v${v}.` });
      store.saveProject(project);
      sse(res, { type: 'done', html, projectId: project.id, gate: report, critic: criticReport, version: v, suggestions, artboardId: project.activeArtboard, artboards: project.artboards.map((a) => ({ id: a.id, name: a.name, hasHtml: !!a.html })) });
    }
  } catch (e) {
    sse(res, { type: 'error', message: abort.signal.aborted ? 'Cancelled' : e.message });
  }
  res.end();
  } finally { release(); }
}

function applyOverrides(html, overrides) {
  const style = buildOverrideStyle(overrides);
  if (!style) return html;
  return html.replace(/<\/head>/i, `  <style>${style}</style>\n</head>`);
}

/** The artboard ?artboard= names, else the active one. */
function pickArtboard(project, req) {
  const want = new URL(req.url, 'http://localhost').searchParams.get('artboard');
  return want ? project.artboards.find((a) => a.id === want) : store.activeArtboard(project);
}

/**
 * One artboard as a document that stands alone: props applied, slider and
 * knob values baked in, attachments inlined (or left as URLs for the ZIP,
 * which relinks them to files).
 */
function standaloneDoc(project, ab, opts = {}) {
  const withProps = props.apply(ab.html, props.valuesFor(props.readSchemaSafe(ab.html), project.props || ab.props || {}));
  let html = applyOverrides(withProps, ab.overrides || {});
  const knobCss = knobs.css(((ab.overrides || {}).knobs) || {});
  if (knobCss) html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `<style id="dh-knob-values">${knobCss}</style>\n</head>`) : `<style>${knobCss}</style>` + html;
  return opts.inline === false ? html : attachments.inline(html, project);
}

function exportIndex(project, abs) {
  const pages = abs.map((a) => ({
    name: a.name,
    doc: standaloneDoc(project, a).replace(/<\/?html[^>]*>|<\/?body[^>]*>/gi, ''),
  }));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(project.name)} — all screens</title>
<style>body{margin:0;font:14px/1.5 system-ui,sans-serif;background:#1c1c1c;color:#eee}
#tabs{display:flex;gap:6px;padding:10px 14px;border-bottom:1px solid #333;overflow-x:auto}
#tabs button{font:inherit;padding:6px 14px;border-radius:99px;border:1px solid #444;background:transparent;color:#ccc;cursor:pointer}
#tabs button.on{background:#eee;color:#111;border-color:#eee}
.stage{height:calc(100vh - 53px)}iframe{width:100%;height:100%;border:0;background:#fff;display:none}
iframe.on{display:block}</style></head><body>
<div id="tabs">${pages.map((p, i) => `<button data-ab="${i}" class="${i === 0 ? 'on' : ''}">${esc(p.name)}</button>`).join('')}</div>
<div class="stage">${pages.map((p, i) => `<iframe id="ab${i}"${i === 0 ? ' class="on"' : ''} srcdoc="${esc(p.doc).replace(/"/g, '&quot;')}" sandbox="allow-scripts"></iframe>`).join('')}</div>
<script>var tabs=document.getElementById('tabs');tabs.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;var i=b.dataset.ab;[].forEach.call(document.querySelectorAll('#tabs button'),function(x){x.classList.toggle('on',x===b)});[].forEach.call(document.querySelectorAll('iframe'),function(x,n){x.classList.toggle('on',String(n)===i)})});</script>
</body></html>`;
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

function buildOverrideStyle(overrides) {
  const vars = (overrides && overrides.vars) || {};
  const rules = [];
  if (vars.fontScale && vars.fontScale !== 1) rules.push(`html { font-size: ${Math.round(16 * vars.fontScale)}px; }`);
  if (vars.hue) rules.push(`body { filter: hue-rotate(${vars.hue}deg); }`);
  if (vars.radius != null && vars.radius !== '') rules.push(`* { border-radius: ${vars.radius}px !important; }`);
  if (vars.width) rules.push(`body > * { max-width: ${vars.width}ch !important; margin-left: auto !important; margin-right: auto !important; }`);
  return rules.join('\n');
}

function mergeOverrides(prev, next) {
  return {
    vars: Object.assign({}, (prev && prev.vars) || {}, (next && next.vars) || {}),
    texts: Object.assign({}, (prev && prev.texts) || {}, (next && next.texts) || {}),
    knobs: Object.assign({}, (prev && prev.knobs) || {}, (next && next.knobs) || {}),
  };
}

/* Version history: every model write snapshots the artifact. */
/**
 * Keep a mechanical repair? Yes if it removes must-fix findings, or keeps
 * their number and adds no notes (a token rewrite can fix one pair and quietly
 * break another).
 */
function noWorse(a, b) {
  const p0 = (r) => r.findings.filter((f) => f.severity === 'P0').length;
  return p0(b) < p0(a) || (p0(b) === p0(a) && b.findings.length <= a.findings.length);
}

/** Snapshot a screen (the active one by default) as a new version. */
function pushVersion(project, note, artboard) {
  const ab = artboard || store.activeArtboard(project);
  const html = ab ? ab.html : project.artifact && project.artifact.html;
  if (!html) return null;
  project.versions = project.versions || [];
  // Numbers keep rising after old versions are dropped, so a v is never reused.
  const last = project.versions[project.versions.length - 1];
  const v = Math.max(project.versionSeq || 0, last ? last.v : 0) + 1;
  project.versionSeq = v;
  project.versions.push({
    v, note: String(note || '').slice(0, 90), ts: Date.now(), html,
    artboardId: ab ? ab.id : null, artboardName: ab ? ab.name : null,
  });
  if (ab) ab.shownVersion = null; // the screen now shows its newest version
  if (project.versions.length > MAX_VERSIONS) project.versions = project.versions.slice(-MAX_VERSIONS);
  return v;
}

/* Land a finished document into the ACTIVE artboard (and mirror to
   project.artifact for back-compat with harness consumers). */
function landArtifact(project, html, overrides) {
  const ab = store.activeArtboard(project);
  ab.html = html;
  ab.overrides = overrides || ab.overrides || { vars: {}, texts: {} };
  ab.updated = Date.now();
  project.artifact = { html, overrides: ab.overrides };
  return ab;
}

/* The model may append <!-- dh-suggestions: a || b || c --> — pull it out. */
function extractSuggestions(html) {
  const m = html.match(/<!--\s*dh-suggestions:\s*([\s\S]*?)-->/i);
  if (!m) return { html, suggestions: null };
  const suggestions = m[1].split('||').map((s) => s.trim()).filter(Boolean).slice(0, 3);
  return { html: html.replace(m[0], '').trim(), suggestions: suggestions.length ? suggestions : null };
}

function projectForClient(project) {
  const out = JSON.parse(JSON.stringify(project));
  if (out.versions) out.versions = out.versions.map(({ html, ...rest }) => rest);
  return out;
}

/* HTML-escape for server-rendered fragments (export index). */
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Model turn that must produce a document. If the reply carries no HTML (a
 * stray comment, a truncated answer, a conversational dodge) ask once more,
 * firmly, before giving up on the round.
 */
async function turnForHtml(messages, opts) {
  const full = await modelTurn(messages, opts);
  const html = gateway.extractHtml(full);
  if (html) return { full, html };
  const nudge = [
    ...messages,
    { role: 'assistant', content: String(full).slice(0, 1200) || '(empty)' },
    { role: 'user', content: 'Output the complete self-contained HTML document now — <!DOCTYPE html> through </html>. No prose, no commentary, no code fences.' },
  ];
  try {
    const second = await modelTurn(nudge, { ...opts, onDelta: null });
    const html2 = gateway.extractHtml(second);
    if (html2) return { full: second, html: html2 };
  } catch { /* fall through to the original reply */ }
  return { full, html: null };
}

/**
 * The gate loop: after a model writes an artifact, check it (static and
 * rendered), repair what can be repaired mechanically, give the model up to
 * MAX_GATE_ROUNDS to fix blocking findings, then run the critic (self-review),
 * which may trigger one polish round that is re-checked and reverted if it
 * regresses the gate. The artifact the user sees has either passed or carries
 * an honest report.
 */
async function gateLoop(html, designSystemId, sseFn, directionId, brief, opts = {}) {
  // Colour, type and structure are separate axes; the gate must judge the same
  // composition the prompt was built from.
  const { system, dir } = compose.composeSystem({
    designSystemId,
    directionId,
    paletteId: opts.paletteId,
    typographyId: opts.typographyId,
    tint: opts.tint || null,
  });
  // Attachment URLs only resolve inside the studio; the headless gate and the
  // critic's screenshot need the images inlined to see the real layout.
  const standalone = (h) => (opts.project ? attachments.inline(h, opts.project) : h);
  const gateOpts = { type: opts.type || null, brief: opts.brief || brief || null, renderHtml: opts.project ? standalone : null };
  let report = await gate.run(html, system, gateOpts);
  let rounds = 1;
  if (sseFn) sseFn({ type: 'gate', status: 'checked', report: { ...report, rounds } });
  /* ---- judge loop: act on the verdict, don't just record it ----
     P0s are retried up to MAX_GATE_ROUNDS total rounds; P1-only failures
     get one fix round (they are habits, not blockers). If P0s still stand
     after the loop, the binding block below delivers the design flagged. */
  const MAX_GATE_ROUNDS = 3;
  // Mechanical first: structure and colour problems are repaired without a
  // model call, then re-checked before spending a round. No automatic repair
  // may increase the number of P0s.
  const structFix = gate.autoFixStructure(html);
  if (structFix.changed) {
    html = structFix.html;
    rounds++;
    report = await gate.run(html, system, gateOpts);
    if (sseFn) sseFn({ type: 'gate', status: 'auto-fixed', report: { ...report, rounds, changes: structFix.changes } });
  }
  const auto = gate.autoFixContrast(html, report.findings);
  if (auto.changed) {
    const before = report;
    const candidate = auto.html;
    const after = await gate.run(candidate, system, gateOpts);
    // Keep the repair only if it makes nothing worse: no new must-fix and no
    // more findings overall (a token rewrite can fix one pair and break another).
    if (noWorse(before, after)) {
      html = candidate;
      rounds++;
      report = after;
      if (sseFn) sseFn({ type: 'gate', status: 'auto-fixed', report: { ...report, rounds, changes: auto.changes } });
    }
  }
  while (rounds < MAX_GATE_ROUNDS) {
    const hasP0 = report.findings.some((f) => f.severity === 'P0');
    const hasP1 = report.findings.some((f) => f.severity === 'P1');
    if (!hasP0 && !hasP1) break;        // clean
    if (!hasP0 && rounds >= 2) break;   // P1-only: one fix round is enough
    try {
      const fixMessages = prompt.gateFixMessages(html, report.findings, designSystemId, directionId, opts);
      const fixed = await modelTurn(fixMessages, { temperature: 0.3, signal: opts.signal });
      const fixedHtml = gateway.extractHtml(fixed);
      if (!fixedHtml) break;
      html = fixedHtml;
      rounds++;
      report = await gate.run(html, system, gateOpts);
      if (sseFn) sseFn({ type: 'gate', status: 'fixed', report: { ...report, rounds } });
    } catch (e) {
      // No API provider configured (adapter-only mode) or fix failed — the
      // mechanical findings stay advisory; never block delivery on them.
      if (sseFn) sseFn({ type: 'gate', status: 'fix-skipped', report: { ...report, rounds, why: e.message } });
      break;
    }
  }

  /* ---- critic pass (self-review) ---- */
  let critique = null;
  try {
    if (sseFn) sseFn({ type: 'gate', status: 'critic' });
    // Optional vision pass: any provider may declare a reviewModel (a
    // multimodal model id). If set and a screenshot can be taken, the critic
    // sees the RENDERED design; any failure falls back to text-only review.
    let shotDataUrl = null;
    let reviewCfg = null;
    const cfg = store.loadConfig();
    if (cfg.reviewModel) {
      const provider = store.activeProvider(cfg);
      if (provider) reviewCfg = { ...provider, model: cfg.reviewModel };
      shotDataUrl = await screenshot(standalone(html));
    }
    const messages = critic.criticMessages(html, brief, report, shotDataUrl);
    let raw = null;
    if (reviewCfg && shotDataUrl) {
      try { raw = await gateway.chat(reviewCfg, messages, { temperature: 0.2, signal: opts.signal }); }
      catch { raw = null; } // vision model refused/failed — fall back to text
    }
    if (raw == null) raw = await gateway.chat(modelCfg(), messages, { temperature: 0.2, signal: opts.signal });
    critique = critic.parseCritic(raw);
    if (critique) {
      critique.rounds = 1;
      if (sseFn) sseFn({ type: 'critic', report: critique });
      const p0s = critique.issues.filter((i) => i.severity === 'P0');
      if (critique.verdict === 'fix' && p0s.length) {
        // The polish round gets the same tokens and type contract as every other edit.
        const systemBlockText = prompt.systemBlock(designSystemId, directionId, opts.type || null, opts);
        const fixMsgs = critic.criticFixMessages(html, critique, brief, systemBlockText);
        const fixed = await gateway.chatStream(modelCfg(), fixMsgs, { temperature: 0.3, signal: opts.signal });
        const fixedHtml = gateway.extractHtml(fixed);
        if (fixedHtml) {
          const preCriticHtml = html;
          html = fixedHtml;
          // Re-check mechanics so the polish pass can't regress the gate —
          // and SAY SO: the UI must see the final mechanical state.
          report = await gate.run(html, system, gateOpts);
          if (!report.pass && report.findings.some((f) => f.severity === 'P0')) {
            // Polish regressed mechanics: one specialized gate-fix round,
            // then revert to the pre-critic html if it still fails.
            const fixMsgs = prompt.gateFixMessages(html, report.findings, designSystemId, directionId, opts);
            const fixed2 = await gateway.chatStream(modelCfg(), fixMsgs, { temperature: 0.3, signal: opts.signal });
            const fixed2Html = gateway.extractHtml(fixed2);
            if (fixed2Html) {
              html = fixed2Html;
              report = await gate.run(html, system, gateOpts);
            }
            if (!report.pass && report.findings.some((f) => f.severity === 'P0')) {
              html = preCriticHtml;
              report = await gate.run(html, system, gateOpts);
              critique = { ...critique, reverted: true };
            }
          }
          if (sseFn) sseFn({ type: 'gate', status: 'post-critic', report: { ...report, rounds: 3 } });
          critique = { ...critique, rounds: 2, applied: true };
          if (sseFn) sseFn({ type: 'critic', report: critique });
        }
      }
    }
  } catch (e) {
    // Critic is best-effort: a failure here must never block delivery.
    critique = { verdict: 'skip', summary: `Critic unavailable: ${e.message}`, issues: [], rounds: 0 };
    if (sseFn) sseFn({ type: 'critic', report: critique });
  }
  // Final net: if a P0 still stands, try the deterministic repair once more
  // (earlier rounds may have introduced new colour pairs) before judging.
  if (report.findings.some((f) => f.severity === 'P0')) {
    const bis = report;
    const lastChance = gate.autoFixContrast(html, report.findings);
    if (lastChance.changed) {
      const candidate = lastChance.html;
      const after = await gate.run(candidate, system, gateOpts);
      if (noWorse(bis, after)) {
        html = candidate;
        report = after;
        if (sseFn) sseFn({ type: 'gate', status: 'auto-fixed', report: { ...report, rounds, changes: lastChance.changes } });
      }
    }
  }
  // Gate P0s are BINDING: the critic may flag new issues, but it cannot ship
  // while a mechanical P0 stands. Mark the ship as blocked so the UI shows it.
  if (report.findings.some((f) => f.severity === 'P0')) {
    critique = {
      ...critique,
      verdict: 'fix',
      gateBlocked: true,
      summary: (critique && critique.summary ? critique.summary + ' ' : '') +
        `Blocked: mechanical P0s remain (${report.findings.filter((f) => f.severity === 'P0').map((f) => f.rule).join(', ')}).`,
    };
    if (sseFn) sseFn({ type: 'critic', report: critique });
  }
  return { html, report: { ...report, rounds }, critique };
}

/**
 * Screenshot a document for the vision review. Runs in a child process with a
 * private temp dir, never blocks the event loop, and always cleans up.
 * Returns a PNG data URL, or null when the screenshot could not be taken.
 */
function screenshot(html, width = 1440, height = 900) {
  return new Promise((resolve) => {
    let dir;
    try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-shot-')); } catch { return resolve(null); }
    const done = (v) => { fs.rmSync(dir, { recursive: true, force: true }); resolve(v); };
    const htmlFile = path.join(dir, 'page.html');
    const png = path.join(dir, 'page.png');
    try { fs.writeFileSync(htmlFile, html); } catch { return done(null); }
    execFile(process.execPath, [path.join(__dirname, 'scripts', 'shot.mjs'), htmlFile, png, String(width), String(height)], { timeout: SHOT_TIMEOUT_MS }, (err) => {
      if (err) return done(null);
      try { done(`data:image/png;base64,${fs.readFileSync(png).toString('base64')}`); } catch { done(null); }
    });
  });
}

/* Run one model turn: through a detected harness CLI (adapter mode) when
   asked, otherwise through the configured OpenAI-compatible provider. */
function flattenMessages(messages) {
  return messages.map((m) => gateway.contentText(m.content)).join('\n\n');
}

async function modelTurn(messages, opts = {}) {
  if (opts.adapter) {
    // Dual-channel delivery: ask for stdout AND a file — agentic CLIs differ
    // in which they do, and narration sometimes replaces the printout.
    // Harness CLIs read files, not image parts: copy this turn's attachments
    // into the sandbox and point at them.
    let cwd;
    let filesNote = '';
    const ids = opts.attach && opts.attach.ids;
    if (ids && ids.length) {
      cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-harness-'));
      try {
        const copied = attachments.copyInto(opts.attach.project, ids, cwd);
        if (copied.length) filesNote = '\n\nATTACHED FILES (in the current directory): ' + copied.map((c) => `${c.rel} (${c.a.kind})`).join(', ') + '. Open the images to see them. In the HTML, reference an image by the studio src given above, not by this path.';
      } catch (e) {
        fs.rmSync(cwd, { recursive: true, force: true });
        throw e;
      }
    }
    const flat = flattenMessages(messages) + filesNote + '\n\nDELIVERY: Your final message must include the complete HTML document in one code block. Also save the exact same document as design.html in the current working directory.';
    const full = await adapters.runAdapter(opts.adapter, flat, {
      onDelta: opts.onDelta,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      cwd,
    });
    let text = full.stdout;
    if (!gateway.extractHtml(text) && full.files && full.files.length) {
      for (const f of full.files) {
        const fromFile = gateway.extractHtml(f.content);
        if (fromFile) { text = f.content; break; }
      }
    }
    return text;
  }
  return gateway.chatStream(modelCfg(), messages, { onDelta: opts.onDelta, temperature: opts.temperature, signal: opts.signal, onImagesDropped: opts.onImagesDropped });
}

/* Streaming generate: SSE to the browser. Supports N variants (A, B, C…). */
/* Per-project in-flight guard: two concurrent generate/refine runs on one
   project would interleave versions and chat history. Frontend already
   serializes; this protects harness/API callers. */
const busyProjects = new Set();
/**
 * Claim a project for one model run. Throws 409 when another run holds it.
 * Returns the release function, so only the holder can release: a rejected
 * second request must never free the first one's claim.
 */
function claimProject(id) {
  if (busyProjects.has(id)) throw httpError(409, 'A generation is already running for this project');
  busyProjects.add(id);
  let released = false;
  return () => { if (!released) { released = true; busyProjects.delete(id); } };
}

async function handleGenerate(req, res) {
  const body = await readBody(req);
  if (!body.brief) return send(res, 400, { error: 'brief is required' });
  const project = body.projectId ? mustLoad(body.projectId) : null;
  const proj = project || store.createProject((body.brief || 'Untitled').slice(0, 60), body.designSystemId);
  // Claim before changing anything: a refused request must leave no trace.
  const release = claimProject(proj.id);
  try {
  if (body.type && types.resolve(body.type)) proj.type = types.resolve(body.type).id;
  store.ensureArtboards(proj);
  // artboard routing: 'new' adds a screen; an id targets that screen.
  if (body.artboard === 'new') {
    store.addArtboard(proj, body.artboardName);
  } else if (body.artboard && body.artboard !== 'active') {
    const target = proj.artboards.find((a) => a.id === body.artboard);
    if (!target) return send(res, 404, { error: 'Artboard not found' });
    proj.activeArtboard = target.id;
  }
  proj.chat.push({ role: 'user', content: body.brief });
  store.saveProject(proj);
  const n = Math.max(1, Math.min(3, Number(body.variants) || 1));
    await runGenerate(res, proj, body.brief, body.designSystemId || proj.designSystemId, null, n, body.adapter, {
      paletteId: body.palette || body.paletteId || proj.palette || null,
      typographyId: body.typography || body.typographyId || proj.typography || null,
      tint: body.tint || proj.tint || null,
      attachments: attachments.pick(proj, body.attachments).map((a) => a.id),
    });
  } finally { release(); }
}

/* Shared generate pipeline: stream, interview-check, gate, version.
   variants > 1 → run the brief N times; each result lands as its own version
   ("Variant A/B/C") and its own `variant` SSE event, then a final done. */
async function runGenerate(res, project, brief, dsId, directionId, variantCount = 1, adapterId = null, axes = {}) {
  const acc = deltaHandler(res);
  sseStart(res);
  // Abort the model call when the browser hangs up — otherwise a closed tab
  // keeps burning tokens into a dead socket.
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const adapter = adapterId && adapters.DEFS[adapterId] ? adapterId : null;
    if (adapter) sse(res, { type: 'chat', text: `Driving ${adapters.DEFS[adapter].name}…` });
    const variants = [];
    let imagesNoted = false;
    for (let i = 0; i < variantCount; i++) {
      const letter = String.fromCharCode(65 + i);
      const note = variantCount > 1 ? `${brief}\n\n(VARIANT ${letter} of ${variantCount}: make this take visibly DIFFERENT from the others — different layout structure and emphasis, same brief and type.)` : brief;
      // Sensible defaults when the user doesn't choose: infer direction from
      // brief keywords (only when no design system locks the look) and infer
      // the artifact type from brief keywords when the interview didn't set one.
      const dsLocked = dsId || (designsystem.get(project.designSystemId) && project.designSystemId !== 'default');
      const dirId = directionId || project.direction || (dsLocked ? null : (directions.inferFromBrief(brief) || {}).id) || null;
      if (!project.type) project.type = (types.inferFromBrief(brief) || {}).id || null;
      const paletteId = axes.paletteId || project.palette || null;
      const typographyId = axes.typographyId || project.typography || null;
      const tint = axes.tint || project.tint || null;
      if (paletteId) project.palette = paletteId;
      if (typographyId) project.typography = typographyId;
      const attachIds = axes.attachments || [];
      const messages = attachments.attach(prompt.generateMessages(note, dsId, dirId || project.direction, project.type, { paletteId, typographyId, tint }), project, attachIds);
      const { full, html: html0 } = await turnForHtml(messages, {
        onDelta: adapter ? null : acc.onDelta, adapter, temperature: 0.7 + i * 0.15, timeoutMs: 900000, signal: abort.signal,
        attach: { project, ids: attachIds },
        onImagesDropped: () => { if (!imagesNoted) { imagesNoted = true; sse(res, { type: 'notice', text: 'This model could not read the attached images, so it only saw their file names. Set a vision model in Settings to use images.' }); } },
      });
      const form = extractForm(full);
      if (form) {
        if (i > 0) continue; // interview only on the first round
        // Interview turn: the model asked clarifying questions instead of generating.
        directions.enrichFormQuestions(form.questions);
        types.enrichFormQuestions(form.questions);
        project.pendingForm = { brief, questions: form.questions, artboardId: project.activeArtboard, attachments: axes.attachments || [] };
        project.chat.push({ role: 'assistant', content: full.replace(/<dh-form>[\s\S]*?<\/dh-form>/, '').trim() });
        store.saveProject(project);
        sse(res, { type: 'form', questions: form.questions, projectId: project.id });
        sse(res, { type: 'done', form: true, projectId: project.id });
        res.end();
        return;
      }
      if (!html0) {
        if (i > 0) continue;
        // Conversational reply (greeting, question, clarification) — not a design.
        project.chat.push({ role: 'assistant', content: full });
        store.saveProject(project);
        sse(res, { type: 'chat', text: full, projectId: project.id });
        res.end();
        return;
      }
      project.pendingForm = null;
      const dirUsed = directionId || project.direction;
      const { html: gated, report, critique: criticReport } = await gateLoop(html0, dsId, (e) => sse(res, e), dirUsed, brief, { paletteId, typographyId, tint, project, signal: abort.signal, type: project.type || null });
      const { html, suggestions } = extractSuggestions(gated);
      const isCurrent = i === variantCount - 1;
      // Land into the active artboard, then snapshot.
      const ab = landArtifact(project, html, { vars: {}, texts: {} });
      ab.gate = report; ab.critic = criticReport;
      const v = pushVersion(project, variantCount > 1 ? `Variant ${letter} — ${brief.slice(0, 60)}` : brief);
      if (isCurrent) {
        project.gate = report;
        project.critic = criticReport;
        project.suggestions = suggestions;
        project.chat.push({ role: 'assistant', content: variantCount > 1 ? `Generated ${variantCount} variants (v${v} is variant ${letter}).` : `Generated v${v}.` });
      }
      variants.push({ letter, version: v, html, gate: report, suggestions, critic: criticReport });
      store.saveProject(project);
      if (variantCount > 1) sse(res, { type: 'variant', letter, version: v, html, projectId: project.id });
    }
    const last = variants[variants.length - 1];
    if (!last) { sse(res, { type: 'error', message: 'No variants generated' }); res.end(); return; }
    sse(res, {
      type: 'done', html: last.html, projectId: project.id, gate: last.gate,
      critic: last.critic, version: last.version, suggestions: last.suggestions,
      artboardId: project.activeArtboard,
      artboards: project.artboards.map((a) => ({ id: a.id, name: a.name, hasHtml: !!a.html })),
      variants: variantCount > 1 ? variants.map((x) => ({ letter: x.letter, version: x.version })) : undefined,
    });
  } catch (e) {
    sse(res, { type: 'error', message: e.message });
  }
  res.end();
}

/* The model may emit <dh-form>{json}</dh-form> to interview the user.
   Tolerant: some models drop the wrapper tags and emit bare JSON — catch that too. */
function extractForm(text) {
  const parse = (raw) => {
    try { return JSON.parse(raw.trim()); }
    catch {
      try { return JSON.parse(raw.trim().replace(/,\s*([}\]])/g, '$1').replace(/'/g, '"')); }
      catch { return null; }
    }
  };
  const pick = (obj) => {
    const questions = (obj && obj.questions || []).filter((q) => q && q.id && q.label).slice(0, 5);
    return questions.length ? { questions } : null;
  };
  const m = text.match(/<dh-form>\s*([\s\S]*?)<\/dh-form>/i);
  if (m) { const obj = parse(m[1]); if (obj) return pick(obj); }
  // Bare-JSON fallback: only when the reply is not an HTML document.
  if (!/<html[\s>]|<!doctype/i.test(text)) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start && /"questions"/.test(text.slice(start, end + 1))) {
      const obj = parse(text.slice(start, end + 1));
      if (obj) return pick(obj);
    }
  }
  return null;
}

/* User answered the interview — resume generation with answers locked in. */
async function handleAnswers(req, res, params) {
  const body = await readBody(req);
  const project = mustLoad(params.id);
  if (!project.pendingForm) return send(res, 400, { error: 'No pending questions for this project' });
  // Claim before clearing the form: a refused request must not lose the interview.
  const release = claimProject(project.id);
  try {
  const { brief, questions } = project.pendingForm;
  const formArtboard = project.pendingForm.artboardId;
  const formAttachments = project.pendingForm.attachments || [];
  project.pendingForm = null;
  if (formArtboard && project.artboards.some((a) => a.id === formArtboard)) {
    project.activeArtboard = formArtboard;
    project.artifact = { html: project.artboards.find((a) => a.id === formArtboard).html, overrides: project.artboards.find((a) => a.id === formArtboard).overrides };
  }
  const lines = [];
  let directionId = null;
  for (const q of questions) {
    const a = body.answers && body.answers[q.id];
    const aVal = Array.isArray(a) ? a[0] : a;
    if (q.id === 'direction' || /direction|visual|style|look/i.test(q.id || '')) {
      const dir = directions.resolve(aVal);
      if (dir && !project.designSystemId) { directionId = dir.id; project.direction = dir.id; }
    }
    if (/^(output|type|artifact|kind)$/i.test(q.id || '') || /what should this be|artifact type|output type|type of/i.test(q.label || '')) {
      const t = types.resolve(aVal);
      if (t) project.type = t.id;
    }
    if (a != null && a !== '') lines.push(`- ${q.label}: ${Array.isArray(a) ? a.join(', ') : a}`);
  }
  const answersText = lines.length
    ? `${brief}\n\n[form answers]\n${lines.join('\n')}`
    : `${brief}\n\n[form answers]\n- The user chose "decide for me": use your recommended defaults and build.`;
  project.chat.push({ role: 'user', content: lines.length ? answersText : `${brief} (decide for me)` });
  store.saveProject(project);
    await runGenerate(res, project, answersText, project.designSystemId, directionId, 1, null, { attachments: formAttachments });
  } finally { release(); }
}

/* ---------------- static + dispatch ---------------- */

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.join(PUBLIC_DIR, rel);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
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
function rejectRequest(req, pathname) {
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

const server = http.createServer(async (req, res) => {
  let pathname;
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { return send(res, 400, { error: 'Bad request URL' }); }
  const refused = rejectRequest(req, pathname);
  if (refused) return send(res, 403, { error: refused });
  try {
    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/generate' && req.method === 'POST') return await handleGenerate(req, res);
      const ans = pathname.match(/^\/api\/projects\/([\w-]+)\/answers$/);
      if (ans && req.method === 'POST') return await handleAnswers(req, res, { id: ans[1] });
      if (pathname === '/api/refine' && req.method === 'POST') return await handleRefine(req, res);
      for (const [rule, handler] of routes) {
        const [method, pattern] = rule.split(' ');
        if (req.method !== method) continue;
        const patternParts = pattern.split('/');
        const pathParts = pathname.split('/');
        if (patternParts.length !== pathParts.length) continue;
        const params = {};
        let ok = true;
        for (let i = 0; i < patternParts.length; i++) {
          if (patternParts[i].startsWith(':')) {
            try { params[patternParts[i].slice(1)] = decodeURIComponent(pathParts[i]); } catch { throw httpError(400, 'Bad URL encoding'); }
          }
          else if (patternParts[i] !== pathParts[i]) { ok = false; break; }
        }
        if (ok) return await handler(req, res, params);
      }
      return send(res, 404, { error: 'No such API route' });
    }
    if (req.method === 'GET') return serveStatic(req, res, pathname);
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
    adapters.detectAdapters().then((r) => { adapterCache = { adapters: r }; adapterCacheAt = Date.now(); })
      .catch(() => {});
  });
}

module.exports = { server, PORT };
