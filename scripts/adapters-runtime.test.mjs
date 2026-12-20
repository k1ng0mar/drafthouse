/* Runtime adapter passthrough tests. */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const adapters = require('../lib/adapters');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}

const fake = path.join(process.cwd(), 'scripts', 'fake-acp-agent.js');
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-adp-'));
const mcpServers = [{ name: 'drafthouse', command: 'node', args: ['x'] }];
adapters.DEFS.__rt = {
  name: 'Runtime Fake', bin: process.execPath, acpArgs: [fake], transport: 'acp', versionArgs: [],
};

/* A fresh run carries mcpServers. A resume uses session/load. */
const result = await adapters.runAdapter('__rt', 'BRIEF', { cwd, persistent: true, mcpServers });
ok('persistent workspace still exists after the run', fs.existsSync(cwd));
ok('persistent run reports its cwd', result.cwd === cwd, result.cwd);
ok('session handle is returned', result.sessionId === 'test-session', result.sessionId);
const seen = JSON.parse(fs.readFileSync(path.join(cwd, 'acp-calls.json'), 'utf8'));
ok('MCP descriptor reaches session/new', seen.new[0] && JSON.stringify(seen.new[0].mcpServers) === JSON.stringify(mcpServers), seen.new);

const resumeCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-adp-resume-'));
const resumed = await adapters.runAdapter('__rt', 'BRIEF', { cwd: resumeCwd, persistent: true, resumeSessionId: 'old-session' });
ok('resume flag reaches the transport', resumed.resumed === true, resumed);

/* A run that fails must leave the workspace it was handed alone, and must not
 * take a persistent workspace with it — the project reuses it next turn. */
const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-adp-keep-'));
// The agent reads one line (the initialize request) and then dies, so the
// write always lands and the failure is always the exit — not a race between
// an EPIPE on the pipe and the close handler.
adapters.DEFS.__dead = { name: 'Dead ACP', bin: 'sh', acpArgs: ['-c', 'read line; exit 7'], transport: 'acp', versionArgs: [] };
let refused = null;
try { await adapters.runAdapter('__dead', 'x', { cwd: kept, persistent: true }); } catch (e) { refused = e.message; }
ok('a harness that cannot run reports why', /exited 7/.test(refused || ''), refused);
ok('a failed turn keeps a persistent workspace', fs.existsSync(kept));
fs.rmSync(kept, { recursive: true, force: true });

// With no workspace given the runner makes one. It must survive a failure
// when it is persistent, and the list diff proves the runner created it.
const pre = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('dh-harness-'));
try { await adapters.runAdapter('__dead', 'x', { persistent: true }); } catch { /* expected */ }
const made = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('dh-harness-') && !pre.includes(f));
ok('a failed run keeps the persistent workspace it created', made.length === 1, made);
for (const d of made) fs.rmSync(path.join(os.tmpdir(), d), { recursive: true, force: true });
delete adapters.DEFS.__dead;
delete adapters.DEFS.__rt;

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
