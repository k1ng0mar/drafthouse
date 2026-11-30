'use strict';
/* Setup and settings routes: axes, ACP harness detection and preferences. */

const fs = require('fs');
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
      pantheon: { name: 'Pantheon', bin: 'pantheon', dir: '.pantheon', note: 'Detected harness. Its native tools are preferred for Pantheon work.' },
      opencode: { name: 'OpenCode', bin: 'opencode', dir: '.config/opencode', note: '' },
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

    send(res, 200, { harnesses, mcpPath });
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

module.exports = { routes, warmAdapters };
