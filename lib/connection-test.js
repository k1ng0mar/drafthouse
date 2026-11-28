'use strict';
/* Connection test = one real, tiny model turn. A binary that launches and a
 * version probe that prints are not evidence that the harness can work. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const adapters = require('./adapters');

const SMOKE_PROMPT = 'Reply with only: ok';

function isSmokeOkReply(text) {
  return /^ok\b/i.test(String(text || '').trim().replace(/^```(?:text)?\s*/i, '').replace(/```$/, '').trim());
}

function classify(message) {
  const m = String(message || '');
  if (/not logged in|unauthori[sz]ed|authentication|auth required|api key|token|401|403/i.test(m)) return 'auth_required';
  if (/quota|rate limit|usage limit|429|billing|credit/i.test(m)) return 'quota_exceeded';
  if (/model.*not found|unknown model|invalid model|404/i.test(m)) return 'not_found_model';
  if (/timed? ?out|timeout|aborted/i.test(m)) return 'timeout';
  if (/failed to launch|exited|spawn/i.test(m)) return 'spawn_failed';
  return 'unknown_error';
}

function tail(value, n = 1200) {
  return String(value || '').trim().slice(-n);
}

async function testRuntime(runtimeId, opts = {}) {
  const start = Date.now();
  const def = adapters.DEFS[runtimeId];
  const latency = () => Date.now() - start;
  if (!def) return {
    ok: false, kind: 'agent_not_installed', latencyMs: latency(), model: null,
    runtimeName: String(runtimeId), detail: `Unknown runtime id: ${runtimeId}`,
    phase: 'binary_resolution', diagnostics: {}, sessionId: null,
  };
  const detected = await adapters.detectAdapter(runtimeId);
  if (!detected || !detected.available) return {
    ok: false, kind: 'agent_not_installed', latencyMs: latency(), model: null,
    runtimeName: def.name, detail: `${def.name} is not installed or its version probe failed.`,
    phase: 'binary_resolution', diagnostics: { binaryPath: detected && detected.bin ? detected.bin : null }, sessionId: null,
  };

  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-conn-'));
  try {
    const result = await adapters.runAdapter(runtimeId, SMOKE_PROMPT, {
      cwd, timeoutMs: opts.timeoutMs || 60000, signal: opts.signal,
    });
    const fileText = (result.files || []).map((f) => f.content || '').join('\n');
    const reply = result.stdout || fileText;
    if (!isSmokeOkReply(reply)) return {
      ok: false, kind: 'unknown_error', latencyMs: latency(), model: null,
      runtimeName: def.name, detail: `Expected smoke reply \"ok\"; got \"${tail(reply, 160) || '(no output)'}\"`,
      phase: 'output_parse', diagnostics: { stdoutTail: tail(result.stdout), stderrTail: tail(result.stderr) },
      sessionId: result.sessionId || null,
    };
    return {
      ok: true, kind: 'ok', latencyMs: latency(), model: null, runtimeName: def.name,
      detail: `${def.name} answered the smoke turn in ${latency()} ms.`,
      phase: 'done', diagnostics: { stdoutTail: tail(result.stdout), stderrTail: tail(result.stderr) },
      sessionId: result.sessionId || null,
    };
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    return {
      ok: false, kind: classify(message), latencyMs: latency(), model: null, runtimeName: def.name,
      detail: message, phase: /launch|exited|spawn/i.test(message) ? 'spawn' : 'connection_smoke_test',
      diagnostics: { errorTail: tail(message) }, sessionId: null,
    };
  } finally {
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

module.exports = { testRuntime, SMOKE_PROMPT, isSmokeOkReply, classify };
