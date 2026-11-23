'use strict';
/* Drafthouse Studio server — zero-dependency Node. */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const store = require('./lib/store');
const gateway = require('./lib/gateway');
const designsystem = require('./lib/designsystem');
const prompt = require('./lib/prompt');

const PORT = Number(process.env.PORT || 7749);
const PUBLIC_DIR = path.join(__dirname, 'public');
const BODY_LIMIT = 8 * 1024 * 1024;

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

designsystem.ensureDefault();

function send(res, status, body, type = 'application/json') {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_LIMIT) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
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
  res.write(`data: ${JSON.stringify(evt)}\n\n`);
}

function modelCfg() {
  const cfg = store.loadConfig();
  const provider = store.activeProvider(cfg);
  if (!provider) throw new Error('No model provider configured. Open Settings in the studio.');
  return provider;
}

/* Delta event helper: accumulate the full text server-side, send snapshots. */
function deltaHandler(res) {
  let acc = '';
  return {
    onDelta: (piece) => {
      acc += piece;
      sse(res, { type: 'delta', text: acc });
    },
    text: () => acc,
  };
}

/* ---------------- routes ---------------- */

const routes = [
  ['GET /api/config', async (req, res) => send(res, 200, store.maskConfig(store.loadConfig()))],

  ['POST /api/config', async (req, res) => {
    const body = await readBody(req);
    const cfg = store.loadConfig();
    if (body.active) cfg.active = body.active;
    if (Array.isArray(body.providers)) {
      cfg.providers = body.providers.map((p, i) => {
        const prev = cfg.providers.find((x) => x.id === p.id);
        return {
          id: p.id || 'p' + i,
          name: p.name || 'Provider',
          baseUrl: gateway.normalizeBaseUrl(p.baseUrl),
          // masked key ("abcd…ef") means "keep existing"
          apiKey: (!p.apiKey || p.apiKey.includes('…')) ? (prev ? prev.apiKey : '') : p.apiKey,
          model: p.model || 'default',
        };
      });
      if (!cfg.providers.find((p) => p.id === cfg.active)) cfg.active = cfg.providers[0] && cfg.providers[0].id;
    }
    store.saveConfig(cfg);
    send(res, 200, store.maskConfig(cfg));
  }],

  ['POST /api/config/test', async (req, res) => {
    const body = await readBody(req);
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

  ['GET /api/projects/:id', async (req, res, params) => {
    try { send(res, 200, store.loadProject(params.id)); }
    catch { send(res, 404, { error: 'Project not found' }); }
  }],

  ['DELETE /api/projects/:id', async (req, res, params) => {
    store.deleteProject(params.id);
    send(res, 200, { ok: true });
  }],

  /* Save name / design system / slider overrides without a model call. */
  ['POST /api/projects/:id', async (req, res, params) => {
    try {
      const project = store.loadProject(params.id);
      const body = await readBody(req);
      if (body.name) project.name = body.name;
      if (body.designSystemId !== undefined) project.designSystemId = body.designSystemId;
      if (body.artifact && body.artifact.html) project.artifact = { html: body.artifact.html, overrides: body.artifact.overrides || (project.artifact && project.artifact.overrides) || { vars: {}, texts: {} } };
      else if (body.overrides) project.artifact = Object.assign(project.artifact || { html: '' }, { overrides: body.overrides });
      store.saveProject(project);
      send(res, 200, { ok: true });
    } catch { send(res, 404, { error: 'Project not found' }); }
  }],

  /* Export: artifact HTML with slider overrides baked in. */
  ['GET /api/projects/:id/export', async (req, res, params) => {
    try {
      const project = store.loadProject(params.id);
      if (!project.artifact || !project.artifact.html) return send(res, 400, { error: 'No artifact yet' });
      const html = applyOverrides(project.artifact.html, project.artifact.overrides || {});
      send(res, 200, html, 'text/html');
    } catch { send(res, 404, { error: 'Project not found' }); }
  }],

  ['GET /api/design-systems', async (req, res) => send(res, 200, { systems: store.listSystems() })],

  ['POST /api/design-systems', async (req, res) => {
    const body = await readBody(req);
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
    send(res, 400, { error: 'Pass css, description, or a full system object' });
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
      const html = gateway.extractHtml(raw);
      if (!html) return send(res, 502, { error: 'Model returned no HTML document' });
      const project = store.createProject(body.name || body.brief.slice(0, 60), body.designSystemId);
      project.chat.push({ role: 'user', content: body.brief });
      project.artifact = { html, overrides: { vars: {}, texts: {} } };
      store.saveProject(project);
      send(res, 200, { projectId: project.id, html });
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
  const project = store.loadProject(body.projectId);
  if (!project.artifact || !project.artifact.html) return send(res, 400, { error: 'Project has no artifact yet' });

  project.chat.push({ role: 'user', content: body.comment || body.text || body.instruction || 'refine' });
  const messages = prompt.refineMessages(
    project.chat, project.artifact.html, body, project.designSystemId
  );
  const acc = deltaHandler(res);
  sseStart(res);
  try {
    const provider = modelCfg();
    const full = await gateway.chatStream(provider, messages, {
      onDelta: acc.onDelta,
      temperature: 0.4,
    });
    const html = gateway.extractHtml(full);
    if (!html) {
      project.chat.push({ role: 'assistant', content: full });
      store.saveProject(project);
      sse(res, { type: 'chat', text: full, projectId: project.id });
    } else {
      project.artifact = {
        html,
        overrides: mergeOverrides(project.artifact.overrides, body.overrides),
      };
      project.chat.push({ role: 'assistant', content: 'Updated the design.' });
      store.saveProject(project);
      sse(res, { type: 'done', html, projectId: project.id });
    }
  } catch (e) {
    sse(res, { type: 'error', message: e.message });
  }
  res.end();
}

function applyOverrides(html, overrides) {
  const style = buildOverrideStyle(overrides);
  if (!style) return html;
  return html.replace(/<\/head>/i, `  <style>${style}</style>\n</head>`);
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
  };
}

/* Streaming generate: SSE to the browser. */
async function handleGenerate(req, res) {
  const body = await readBody(req);
  if (!body.brief) return send(res, 400, { error: 'brief is required' });
  const project = body.projectId
    ? store.loadProject(body.projectId)
    : store.createProject((body.brief || 'Untitled').slice(0, 60), body.designSystemId);
  project.chat.push({ role: 'user', content: body.brief });
  store.saveProject(project);

  const messages = prompt.generateMessages(body.brief, body.designSystemId || project.designSystemId);
  const acc = deltaHandler(res);
  sseStart(res);
  try {
    const provider = modelCfg();
    const full = await gateway.chatStream(provider, messages, { onDelta: acc.onDelta, temperature: 0.7 });
    const html = gateway.extractHtml(full);
    if (!html) {
      // Conversational reply (greeting, question, clarification) — not a design.
      project.chat.push({ role: 'assistant', content: full });
      store.saveProject(project);
      sse(res, { type: 'chat', text: full, projectId: project.id });
    } else {
      project.artifact = { html, overrides: { vars: {}, texts: {} } };
      project.chat.push({ role: 'assistant', content: 'Generated the first version.' });
      store.saveProject(project);
      sse(res, { type: 'done', html, projectId: project.id });
    }
  } catch (e) {
    sse(res, { type: 'error', message: e.message });
  }
  res.end();
}

/* ---------------- static + dispatch ---------------- */

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  try {
    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/generate' && req.method === 'POST') return await handleGenerate(req, res);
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
          if (patternParts[i].startsWith(':')) params[patternParts[i].slice(1)] = decodeURIComponent(pathParts[i]);
          else if (patternParts[i] !== pathParts[i]) { ok = false; break; }
        }
        if (ok) return await handler(req, res, params);
      }
      return send(res, 404, { error: 'No such API route' });
    }
    if (req.method === 'GET') return serveStatic(req, res, pathname);
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Drafthouse Studio → http://localhost:${PORT}`);
    console.log(`Data dir: ${store.DATA_DIR}`);
  });
}

module.exports = { server, PORT };
