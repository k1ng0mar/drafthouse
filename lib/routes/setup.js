'use strict';
/* Setup and settings routes: palettes and axes, harness detection, local
 * endpoint discovery, providers and models. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const store = require('../store');
const gateway = require('../gateway');
const adapters = require('../adapters');
const typography = require('../typography');
const palettes = require('../palettes');
const { send, httpError, readBody } = require('../http');
const { modelCfg } = require('../pipeline');
const connectionTest = require('../connection-test');

const whichSync = (bin) => adapters.which(bin);

let adapterCache = null;
let adapterCacheAt = 0;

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
    const mcpPath = path.join(__dirname, '..', '..', 'mcp-server.js');

    // --- agent harnesses: known harnesses only ---
    // Harnesses are DRIVERS (they can drive the editor via MCP). Detection
    // checks the known binaries and config dirs; unknown tools that merely
    // mention MCP in --help are not harnesses and are not offered here.
    const HARNESS_DEFS = {
      hermes: { name: 'Hermes', bin: 'hermes', dir: '.hermes', note: '' },
      cline: { name: 'Cline', bin: 'cline', dir: '.cline', note: '' },
      openclaw: { name: 'OpenClaw', bin: 'openclaw', dir: '.openclaw', note: '' },
      'kiro-cli': { name: 'Kiro CLI', bin: 'kiro-cli', dir: '.kiro', note: '' },
      grok: { name: 'Grok Build', bin: 'agent', dir: '.grok', note: '' },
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
      hermes: `hermes mcp add drafthouse --command node --args ${mcpPath}`,
      cline: `cline mcp add drafthouse node ${mcpPath}`,
      openclaw: `openclaw mcp add drafthouse --command node --arg ${mcpPath}`,
      'kiro-cli': `kiro-cli mcp add --name drafthouse --command node --args ${mcpPath} --force`,
      grok: `agent mcp add drafthouse node -- ${mcpPath}`,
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
    // assemble known defs only
    const found = new Map();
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
    if (body.photos !== undefined) cfg.photos = body.photos !== false;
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
];

module.exports = { routes, warmAdapters };
