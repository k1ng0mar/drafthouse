'use strict';
/*
 * A stand-in for the `hermes` binary, used by the HTTP tests. It speaks just
 * enough ACP to hold a session, then forwards every prompt to the fake model
 * endpoint the test runs and streams the answer back as agent message chunks.
 *
 * That keeps the whole generation path — the direction pick, the gate's
 * rewrites and the design review — on the one harness the studio has, instead
 * of a direct model call the studio no longer makes.
 *
 * Installed as `hermes` on PATH by scripts/server.test.mjs.
 */

const fs = require('fs');

// Detection probes `hermes --version` at startup; answer it and get out.
if (process.argv.includes('--version')) {
  process.stdout.write('hermes 9.9.9\n');
  process.exit(0);
}

const MODEL = process.env.FAKE_MODEL_URL || '';
const LOG = process.env.FAKE_HERMES_LOG || '';
let buffer = '';
let sessionId = 'fake-session';

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
const logPrompt = (text) => {
  if (!LOG) return;
  try { fs.appendFileSync(LOG, JSON.stringify(text) + '\n'); } catch { /* the test reads it best-effort */ }
};

/** Stream one chat completion back as agent_message_chunk notifications. */
async function forward(text) {
  const res = await fetch(`${MODEL}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: text }], stream: true }),
  });
  if (!res.ok || !res.body) throw new Error(`model endpoint ${res.status}`);
  let buf = '';
  for await (const chunk of res.body) {
    buf += Buffer.from(chunk).toString('utf8');
    let cut;
    while ((cut = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, cut).trim();
      buf = buf.slice(cut + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') return;
      let json;
      try { json = JSON.parse(payload); } catch { continue; }
      const piece = json.choices && json.choices[0] && json.choices[0].delta && json.choices[0].delta.content;
      if (piece) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: piece } } } });
      }
    }
  }
}

process.stdin.on('data', (chunk) => {
  buffer += String(chunk);
  let cut;
  while ((cut = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, cut);
    buffer = buffer.slice(cut + 1);
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fake-hermes', version: '9.9.9' }, agentCapabilities: {} } });
    } else if (msg.method === 'session/new' || msg.method === 'session/load') {
      sessionId = String((msg.params && msg.params.sessionId) || 'fake-session');
      send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } });
    } else if (msg.method === 'session/prompt') {
      const text = (msg.params.prompt || []).map((p) => p && p.text).filter(Boolean).join('\n');
      logPrompt(text);
      forward(text).then(
        () => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }),
        (e) => send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: String((e && e.message) || e) } }),
      );
    }
  }
});
