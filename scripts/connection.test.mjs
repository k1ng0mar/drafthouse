/* Runtime connection test: a real smoke turn, classified by phase. */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const adapters = require('../lib/adapters');
const connection = require('../lib/connection-test');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}

const fake = path.join(process.cwd(), 'scripts', 'fake-acp-agent.js');
adapters.DEFS.__ok = { name: 'Smoke OK', bin: process.execPath, acpArgs: [fake], transport: 'acp', versionArgs: [] };
const good = await connection.testRuntime('__ok', { timeoutMs: 15000 });
ok('a healthy runtime answers ok', good.ok === true && good.kind === 'ok', good);
ok('connection test records a session id', Boolean(good.sessionId), good);
ok('connection test ends in the output phase', good.phase === 'done', good.phase);
delete adapters.DEFS.__ok;

// The agent reads the initialize request first, so the client's write always
// lands and the failure is always the exit — not a race between an EPIPE on
// the pipe and the close handler that carries the stderr.
adapters.DEFS.__auth = { name: 'Auth Fail', bin: 'sh', acpArgs: ['-c', 'read line; echo not logged in >&2; exit 1'], transport: 'acp', versionArgs: [] };
const bad = await connection.testRuntime('__auth', { timeoutMs: 15000 });
ok('auth failure is classified, not just failed', bad.ok === false && bad.kind === 'auth_required', bad);
ok('classified failure carries stderr evidence', /not logged in/.test(JSON.stringify(bad.diagnostics)), bad.diagnostics);
delete adapters.DEFS.__auth;

const missing = await connection.testRuntime('__missing', { timeoutMs: 15000 });
ok('unknown runtime is reported cleanly', missing.ok === false && missing.kind === 'agent_not_installed', missing);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
