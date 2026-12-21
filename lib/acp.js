'use strict';
/* ACP over stdio, no SDK. */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const INIT = {
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
  clientInfo: { name: 'drafthouse', title: 'Drafthouse Studio', version: '2.3.0' },
};

function within(cwd, requested) {
  if (typeof requested !== 'string' || !path.isAbsolute(requested)) return null;
  const root = path.resolve(cwd);
  const target = path.resolve(requested);
  return target === root || target.startsWith(root + path.sep) ? target : null;
}

function fsReply(id, msg, cwd) {
  const params = msg.params || {};
  if (msg.method === 'fs/read_text_file') {
    const file = within(cwd, params.path);
    if (!file) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Path outside the run folder' } };
    let content = '';
    try { content = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (Number.isInteger(params.line) && params.line > 1) {
      const end = Number.isInteger(params.limit) && params.limit > 0 ? params.line - 1 + params.limit : undefined;
      content = content.split('\n').slice(params.line - 1, end).join('\n');
    }
    return { jsonrpc: '2.0', id, result: { content } };
  }
  if (msg.method === 'fs/write_text_file') {
    const file = within(cwd, params.path);
    if (!file) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Path outside the run folder' } };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(params.content || ''));
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (msg.method === 'session/request_permission') {
    return { jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } };
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `ACP client method ${msg.method} is not supported` } };
}

/* One ACP turn. Caller owns cwd. */
function runAcp(def, prompt, opts = {}) {
  const timeoutMs = opts.timeoutMs || 600000;
  const cwd = opts.cwd;
  const mcpServers = Array.isArray(opts.mcpServers) ? opts.mcpServers : [];
  const resumeSessionId = typeof opts.resumeSessionId === 'string' ? opts.resumeSessionId : '';
  if (opts.signal && opts.signal.aborted) return Promise.reject(new Error('Cancelled'));

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(def.bin, def.acpArgs || ['acp'], {
        cwd,
        env: opts.env || process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      return reject(new Error(`${def.name} failed to launch: ${e.message}`));
    }

    let settled = false;
    let buffer = '';
    let nextId = 1;
    let stderr = '';
    let text = '';
    let sessionId = '';
    let timer = null;
    const pending = new Map();

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      try { child.stdin.end(); } catch { /* pipe gone */ }
      if (!child.killed) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
      fn(value);
    };
    const fail = (err) => finish(reject, err instanceof Error ? err : new Error(String(err)));
    const succeed = (value) => finish(resolve, value);

    function send(method, params) {
      const id = nextId++;
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', (err) => {
          if (err) {
            pending.delete(id);
            rej(err);
          }
        });
      });
    }

    function onAbort() {
      if (sessionId && !child.killed) {
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'session/cancel', params: { sessionId } }) + '\n');
        } catch { /* pipe gone */ }
      }
      fail(new Error('Cancelled'));
    }

    // The agent can die while the client is still writing to it: it crashes,
    // it hits a timeout, it exits on its own. The broken pipe arrives as an
    // 'error' on stdin, and with no listener Node treats that as unhandled and
    // takes the whole server down with it. The write callback and the close
    // handler below already report the real failure, so this one is absorbed.
    child.stdin.on('error', () => {});
    child.stderr.on('data', (d) => { stderr = (stderr + String(d)).slice(-20000); });
    child.stdout.on('data', (chunk) => {
      buffer += String(chunk);
      let cut;
      while ((cut = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, cut);
        buffer = line.slice(-1) === '\r' ? buffer.slice(cut + 2) : buffer.slice(cut + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.method && msg.id !== undefined) {
          let reply;
          try { reply = fsReply(msg.id, msg, cwd); }
          catch (e) { reply = { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: e.message } }; }
          try { child.stdin.write(JSON.stringify(reply) + '\n'); } catch { /* pipe gone */ }
          continue;
        }
        if (msg.method === 'session/update') {
          const update = (msg.params || {}).update || {};
          const content = update.content || {};
          if (update.sessionUpdate === 'agent_message_chunk' && typeof content.text === 'string') {
            text += content.text;
            if (opts.onDelta) {
              try { opts.onDelta(content.text); } catch { /* UI callback must not kill the run */ }
            }
          }
          continue;
        }
        if (msg.id !== undefined && pending.has(msg.id)) {
          const job = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) job.rej(new Error(msg.error.message || `ACP error ${msg.error.code}`));
          else job.res(msg.result || {});
        }
      }
    });
    child.on('error', (e) => fail(new Error(`${def.name} failed to launch: ${e.message}`)));
    child.on('close', (code) => {
      if (!settled) {
        const detail = stderr.trim().split('\n').filter(Boolean).slice(-3).join(' | ');
        fail(new Error(`${def.name} ACP exited ${code} before finishing${detail ? `: ${detail}` : ''}`));
      }
    });

    if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => fail(new Error(`${def.name} timed out after ${timeoutMs / 1000}s`)), timeoutMs);

    (async () => {
      try {
        await send('initialize', INIT);
        let resumed = false;
        if (resumeSessionId) {
          try {
            // Hermes validates mcpServers on load as strictly as on new; without
            // it the call fails -32602 and the turn silently starts a fresh
            // session, which is how one canvas ended up with a trail of them.
            const loaded = await send('session/load', { sessionId: resumeSessionId, cwd, mcpServers });
            sessionId = String(loaded.sessionId || resumeSessionId);
            resumed = true;
          } catch (e) {
            if (!opts.reseedOnResumeFailure) throw e;
            sessionId = '';
          }
        }
        if (!sessionId) {
          const created = await send('session/new', { cwd, mcpServers });
          sessionId = String(created.sessionId || '');
        }
        if (!sessionId) throw new Error(`${def.name} ACP returned no sessionId`);
        const result = await send('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
        if (result && result.stopReason === 'cancelled') throw new Error('Cancelled');
        succeed({ stdout: text, stderr, code: 0, sessionId, resumed });
      } catch (e) { fail(e); }
    })();
  });
}

module.exports = { runAcp, INIT };
