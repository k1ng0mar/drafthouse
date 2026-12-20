#!/usr/bin/env node
'use strict';
/*
 * Drafthouse Studio MCP server (stdio).
 * Lets ANY MCP-aware agent — Hermes itself, or another agent that already
 * runs Drafthouse — drive the studio: generate designs, refine them,
 * list/export projects.
 *
 * Requires the studio server running (default http://127.0.0.1:7750, the port
 * drafthouse-studio.service uses). Configure with: DRAFTHOUSE_URL=http://127.0.0.1:7750
 */

const http = require('http');
const https = require('https');
const { URL } = require('url');

const BASE = process.env.DRAFTHOUSE_URL || 'http://127.0.0.1:7750';
const MODE = process.env.DRAFTHOUSE_MCP_MODE || 'studio';
const PROJECT_ID = process.env.DRAFTHOUSE_PROJECT_ID || '';
/** Generation runs the gate and critic, which can take minutes. */
const CALL_TIMEOUT_MS = Number(process.env.DRAFTHOUSE_MCP_TIMEOUT_MS) || 15 * 60 * 1000;
const VERSION = require('./package.json').version;

/** Path segment for a project id: ids are hex, anything else is refused. */
function pid(id) {
  if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error('projectId must be a project id from drafthouse_projects');
  return encodeURIComponent(id);
}

/** Call the studio API. Resolves { status, json } or { status, text } for non-JSON bodies. */
function call(path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const lib = url.protocol === 'https:' ? https : http;
    const data = body ? JSON.stringify(body) : null;
    const req = lib.request(url, {
      method: body ? 'POST' : 'GET',
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
      timeout: CALL_TIMEOUT_MS,
    }, (res) => {
      let out = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (out += c));
      res.on('end', () => {
        if (/json/.test(res.headers['content-type'] || '')) {
          try { return resolve({ status: res.statusCode, json: JSON.parse(out) }); } catch { /* fall through */ }
        }
        resolve({ status: res.statusCode, json: {}, text: out });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`Studio did not answer within ${Math.round(CALL_TIMEOUT_MS / 1000)}s`)));
    req.on('error', (e) => reject(e.code === 'ECONNREFUSED' ? new Error(`The studio is not running at ${BASE}. Start it with: node server.js`) : e));
    if (data) req.write(data);
    req.end();
  });
}

const STUDIO_TOOLS = [
  {
    name: 'drafthouse_generate',
    description: 'Generate a finished design artifact (HTML) from a brief, using the active design system. Returns the HTML and a projectId.',
    inputSchema: {
      type: 'object',
      properties: {
        brief: { type: 'string', description: 'What to design. Be specific: type of artifact, content, tone.' },
        name: { type: 'string', description: 'Project name' },
        designSystemId: { type: 'string', description: 'Optional design system id' },
      },
      required: ['brief'],
    },
  },
  {
    name: 'drafthouse_refine',
    description: 'Refine an existing project artifact with an instruction, or an inline element comment (selector + comment).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        instruction: { type: 'string', description: 'Change to apply' },
        comment: { type: 'string', description: 'Inline comment on a specific element' },
        selector: { type: 'string', description: 'CSS selector of the commented element' },
      },
      required: ['projectId'],
    },
  },
  {
    name: 'drafthouse_projects',
    description: 'List design projects in the studio.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'drafthouse_export',
    description: 'Export a project artifact as final standalone HTML (overrides baked in).',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
    },
  },
  {
    // read_skill pattern (pen.dev): serve the workflow manual on demand so a
    // connecting agent learns how to drive the studio before it calls tools.
    name: 'drafthouse_skill',
    description: 'Read the Drafthouse design workflow guide: how to brief, interview handling, artifact types, refine discipline. Call this before your first drafthouse_generate if unsure how to proceed.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const CANVAS_TOOLS = [
  {
    name: 'drafthouse_project_get',
    description: 'Read the current Drafthouse project and its active screen HTML.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' } } },
  },
  {
    name: 'drafthouse_screen_write',
    description: 'Write a finished self-contained HTML document to a screen. The studio gates and reviews it before saving a version.',
    inputSchema: {
      type: 'object',
      properties: {
        html: { type: 'string' },
        projectId: { type: 'string' },
        artboardId: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['html'],
    },
  },
  {
    name: 'drafthouse_gate_check',
    description: 'Run the studio static gate on a screen. Returns findings; it does not change the design.',
    inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, artboardId: { type: 'string' } } },
  },
  { name: 'drafthouse_skill', description: 'Read the Drafthouse design workflow guide.', inputSchema: { type: 'object', properties: {} } },
];

const TOOLS = MODE === 'canvas' ? CANVAS_TOOLS : STUDIO_TOOLS;

const SKILL_TEXT = `DRAFTHOUSE STUDIO — DESIGN WORKFLOW

You are driving a design studio that produces finished, single-file HTML design
artifacts (websites, app screens, dashboards, diagrams, decks) and gates them
through mechanical + taste checks before delivery.

HOW TO GENERATE
1. Call drafthouse_generate with a SPECIFIC brief: artifact type, subject,
   audience, tone. "A booking site for a small climbing gym in Sheffield" —
   not "a website".
2. The response is EITHER a finished HTML artifact OR an interview: a set of
   clarifying questions with options. If you get questions, answer them from
   the user's intent (never invent facts the user did not give) and re-generate
   with the answers appended to the brief.
3. Every delivered artifact has passed a mechanical gate (contrast, overflow,
   placeholder checks, the craft floor) and a taste critic. Trust the gate
   report; surface remaining critic notes to the user as advisory.
4. A 409 means a run is already in flight for that project. Wait, do not retry.

REFINE DISCIPLINE
- One named change per refine: "make the hero headline larger" — not a list of
  ten unrelated edits.
- Use selector+comment for surgical element changes; instruction for layout or
  copy changes.
- Tokens bind every turn: do not introduce colors or fonts outside the design
  system / direction already in use.

TASTE RULES THE STUDIO ENFORCES
- No invented metrics, testimonials, or statistics — placeholder facts must be
  visibly structural, not fake-credible.
- Photos: mark <img data-dh-photo="search terms" alt="what it shows"> with no
  src and the studio fetches an openly licensed photo and credits it. When the
  model builds the page itself, a designed field stands in instead.
- Hard bans that block export: no visible focus ring removed, every motion has
  a prefers-reduced-motion fallback, no external asset URLs, alt text on every
  image, accessible names on every svg, no trademark marks on wordmarks.
- Avoid the generic AI kit: serif display + off-white + warm orange accent +
  card edge bars. Pick a direction that fits the domain.

ARTIFACT TYPES
website, web-app, mobile-app (phone frames, 44px targets), dashboard (filled
with meaningful data), diagram (9 nodes, 12 labelled connections, one reading
path), slides (1920x1080, no page scroll), one-pager, design-system, wireframe,
social/marketing. State the type in the brief when it matters.

EXPORT
drafthouse_export returns final standalone HTML with user overrides baked in.
Projects persist server-side; reuse projectId across calls. A screen with
standing P0 gate findings refuses export; if the user says ship anyway, pass
force=1 explicitly.
`;

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    handle(msg).catch((e) => {
      if (msg && msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e && e.message || e) } });
    });
  }
});

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

const errText = (r) => 'Error: ' + ((r.json && r.json.error) || r.status);

async function runTool(name, args = {}) {
  if (MODE === 'canvas') {
    const id = pid(args.projectId || PROJECT_ID);
    if (name === 'drafthouse_project_get') {
      const r = await call('/api/projects/' + id);
      if (r.status !== 200) return errText(r);
      const html = (r.json.artifact && r.json.artifact.html) || '';
      return `Project ${id}. Active screen HTML (${html.length} chars):\n\n${html.slice(0, 4000)}${html.length > 4000 ? '\n…(truncated)' : ''}`;
    }
    if (name === 'drafthouse_screen_write') {
      if (typeof args.html !== 'string' || !/^\s*(?:<!doctype html>|<html[\s>])/i.test(args.html)) throw new Error('html must be a complete document');
      const saved = await call('/api/projects/' + id + '/gated-save', {
        html: args.html,
        artboardId: args.artboardId || undefined,
        note: args.note || 'Written by harness',
      });
      if (saved.status !== 200) return errText(saved);
      const findings = (((saved.json || {}).report || {}).findings || []).length;
      const version = (saved.json || {}).version;
      return `Saved screen on project ${id} as v${version}. Gate: ${findings} finding(s).`;
    }
    if (name === 'drafthouse_gate_check') {
      const r = await call('/api/projects/' + id + '/check', { artboardId: args.artboardId || undefined });
      if (r.status !== 200) return errText(r);
      return JSON.stringify(r.json.report || {}, null, 2).slice(0, 12000);
    }
    if (name === 'drafthouse_skill') return SKILL_TEXT;
    return null;
  }
  if (name === 'drafthouse_generate') {
    if (!args.brief) throw new Error('brief is required');
    const r = await call('/api/harness/generate', args);
    if (r.status !== 200) return errText(r);
    const html = r.json.html || '';
    return `Project ${r.json.projectId} created. HTML (${html.length} chars):\n\n${html.slice(0, 4000)}${html.length > 4000 ? '\n…(truncated: call drafthouse_export for the full document)' : ''}`;
  }
  if (name === 'drafthouse_refine') {
    if (!args.instruction && !args.comment) throw new Error('instruction or comment is required');
    const id = pid(args.projectId);
    const proj = await call('/api/projects/' + id);
    if (proj.status !== 200) return errText(proj);
    if (!proj.json.artifact || !proj.json.artifact.html) return 'Error: the project has no design yet';
    const r = await call('/api/harness/refine', {
      html: proj.json.artifact.html,
      instruction: args.instruction,
      comment: args.comment,
      selector: args.selector,
      designSystemId: proj.json.designSystemId,
    });
    if (r.status !== 200) return errText(r);
    const overrides = proj.json.artifact.overrides || { vars: {}, texts: {} };
    const note = 'Refined over MCP: ' + String(args.instruction || args.comment).slice(0, 60);
    const save = await call('/api/projects/' + id, { artifact: { html: r.json.html, overrides }, note });
    return save.status === 200 ? 'Design updated (saved as a new version).' : 'Updated but save failed: ' + errText(save);
  }
  if (name === 'drafthouse_projects') {
    const r = await call('/api/projects');
    if (r.status !== 200) return errText(r);
    return (r.json.projects || []).map((p) => `${p.id}  ${p.name}${p.hasArtifact ? '  [has artifact]' : ''}`).join('\n') || '(no projects)';
  }
  if (name === 'drafthouse_export') {
    const r = await call('/api/projects/' + pid(args.projectId) + '/export');
    return r.status === 200 ? r.text : errText(r);
  }
  if (name === 'drafthouse_skill') return SKILL_TEXT;
  return null;
}

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  const isRequest = msg.id !== undefined && msg.id !== null;
  if (msg.method === 'initialize') {
    return send({
      jsonrpc: '2.0', id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'drafthouse-studio', version: VERSION },
      },
    });
  }
  if (msg.method === 'tools/list') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
  }
  if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params || {};
    try {
      const out = await runTool(name, args || {});
      if (out === null) return send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'Unknown tool: ' + name }], isError: true } });
      return send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(out) }], isError: /^Error:/.test(String(out)) } });
    } catch (e) {
      return send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true } });
    }
  }
  if (msg.method === 'ping' && isRequest) return send({ jsonrpc: '2.0', id: msg.id, result: {} });
  // Notifications (no id) need no answer; unknown requests get the JSON-RPC error.
  if (isRequest) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
}
