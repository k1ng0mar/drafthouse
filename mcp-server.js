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
];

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
