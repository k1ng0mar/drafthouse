'use strict';
/* Tiny ACP agent used by the regression tests. Records what the client sent. */

const fs = require('fs');
const path = require('path');

let buffer = '';
let cwd = process.cwd();
let sessionId = '';
const calls = { load: [], new: [], prompt: [] };
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
const record = () => { try { fs.writeFileSync(path.join(cwd, 'acp-calls.json'), JSON.stringify(calls, null, 2)); } catch {} };

process.stdin.on('data', (chunk) => {
  buffer += String(chunk);
  let cut;
  while ((cut = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, cut);
    buffer = buffer.slice(cut + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fake', version: '1' }, agentCapabilities: {} } });
    } else if (msg.method === 'session/new') {
      cwd = msg.params.cwd || cwd;
      calls.new.push(msg.params);
      sessionId = 'test-session';
      record();
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } });
    } else if (msg.method === 'session/load') {
      // Hermes rejects a load without mcpServers (Invalid params), so the fake
      // does too: a load that only works here is not a load that works.
      if (!Array.isArray(msg.params.mcpServers)) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params: mcpServers is required' } });
        continue;
      }
      cwd = msg.params.cwd || cwd;
      calls.load.push(msg.params);
      sessionId = String(msg.params.sessionId || 'test-session');
      record();
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } });
    } else if (msg.method === 'session/prompt') {
      const text = msg.params.prompt[0].text;
      const isSmoke = text === 'Reply with only: ok';
      calls.prompt.push(text);
      record();
      const reply = isSmoke ? 'ok' : `<p>Hello ${text}</p>`;
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } });
      if (!isSmoke) {
        const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Fake ACP page</title></head><body><p>Hello ${text}. This page is long enough to be harvested as an artifact by the studio gate.</p></body></html>`;
        fs.writeFileSync(path.join(cwd, 'draft.html'), html);
        try {
          const index = JSON.parse(fs.readFileSync(path.join(cwd, 'screens', 'index.json'), 'utf8'));
          const first = Array.isArray(index) && index.find((e) => e && typeof e.file === 'string' && path.basename(e.file) === e.file);
          if (first) fs.writeFileSync(path.join(cwd, 'screens', first.file), html);
        } catch {}
      }
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  }
});
