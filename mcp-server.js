#!/usr/bin/env node
'use strict';
/*
 * Drafthouse Studio MCP server (stdio).
 * Lets ANY harness — Hermes, pi, Claude Code, anything MCP-aware — drive the
 * studio: generate designs, refine them, list/export projects.
 *
 * Requires the studio server running (default http://127.0.0.1:7749).
 * Configure with: DRAFTHOUSE_URL=http://127.0.0.1:7749
 */

const http = require('http');
const { URL } = require('url');

const BASE = process.env.DRAFTHOUSE_URL || 'http://127.0.0.1:7749';

function call(path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(url, {
      method: body ? 'POST' : 'GET',
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      let out = '';
      res.on('data', (c) => (out += c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(out) }); }
        catch { resolve({ status: res.statusCode, json: { raw: out.slice(0, 2000) } }); }
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const TOOLS = [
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

const SKILL_TEXT = `DRAFTHOUSE STUDIO — DESIGN WORKFLOW

You are driving a design studio that produces finished, single-file HTML design
artifacts (websites, mobile screens, dashboards, decks) and gates them through
mechanical + taste checks before delivery.

HOW TO GENERATE
1. Call drafthouse_generate with a SPECIFIC brief: artifact type, subject,
   audience, tone. "A booking site for a small climbing gym in Sheffield" —
   not "a website".
2. The response is EITHER a finished HTML artifact OR an interview: a set of
   clarifying questions with options. If you get questions, answer them from
   the user's intent (never invent facts the user did not give) and re-generate
   with the answers appended to the brief.
3. Every delivered artifact has passed a mechanical gate (contrast, overflow,
   placeholder checks) and a taste critic. Trust the gate report; surface
   remaining critic notes to the user as advisory.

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
- Placeholder images are designed fields (typographic/gradient compositions),
  never hotlinked stock photos.
- Avoid the generic AI kit: serif display + off-white + warm orange accent +
  card edge bars. Pick a direction that fits the domain.

ARTIFACT TYPES
website, web-app, mobile-app (phone frames, 44px targets), dashboard (filled
with meaningful data), slides (1920x1080, no page scroll), one-pager,
social/marketing. State the type in the brief when it matters.

EXPORT
drafthouse_export returns final standalone HTML with user overrides baked in.
Projects persist server-side; reuse projectId across calls.
`;

let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (line) handle(JSON.parse(line));
  }
});

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function handle(msg) {
  if (msg.method === 'initialize') {
    return send({
      jsonrpc: '2.0', id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'drafthouse-studio', version: '2.0.0' },
      },
    });
  }
  if (msg.method === 'tools/list') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
  }
  if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params || {};
    try {
      let out;
      if (name === 'drafthouse_generate') {
        const r = await call('/api/harness/generate', args);
        out = r.status === 200
          ? `Project ${r.json.projectId} created. HTML (${r.json.html.length} chars):\n\n${r.json.html.slice(0, 4000)}${r.json.html.length > 4000 ? '\n…(truncated — open the studio to view)' : ''}`
          : 'Error: ' + (r.json.error || r.status);
      } else if (name === 'drafthouse_refine') {
        const proj = await call('/api/projects/' + args.projectId);
        if (proj.status !== 200) out = 'Error: project not found';
        else {
          const r = await call('/api/harness/refine', {
            html: proj.json.artifact.html,
            instruction: args.instruction,
            comment: args.comment,
            selector: args.selector,
            designSystemId: proj.json.designSystemId,
          });
          if (r.status !== 200) out = 'Error: ' + (r.json.error || r.status);
          else {
            const project = proj.json;
            project.artifact = { html: r.json.html, overrides: (project.artifact && project.artifact.overrides) || { vars: {}, texts: {} } };
            const save = await call('/api/projects/' + args.projectId, { artifact: project.artifact });
            out = save.status === 200 ? 'Design updated.' : 'Updated but save failed: ' + (save.json.error || '');
          }
        }
      } else if (name === 'drafthouse_projects') {
        const r = await call('/api/projects');
        out = r.json.projects.map((p) => `${p.id}  ${p.name}${p.hasArtifact ? '  [has artifact]' : ''}`).join('\n') || '(no projects)';
      } else if (name === 'drafthouse_export') {
        const r = await call('/api/projects/' + args.projectId + '/export');
        out = r.status === 200 ? r.json.raw || '(html)' : 'Error: ' + (r.json.error || r.status);
      } else if (name === 'drafthouse_skill') {
        out = SKILL_TEXT;
      } else {
        out = 'Unknown tool: ' + name;
      }
      return send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(out) }] } });
    } catch (e) {
      return send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true } });
    }
  }
  if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
}
