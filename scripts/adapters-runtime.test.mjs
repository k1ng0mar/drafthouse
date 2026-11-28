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

// A fresh run reaches session/new, so it carries the MCP descriptors and
// returns the agent's session handle without reporting a resume.
const result = await adapters.runAdapter('__rt', 'BRIEF', { cwd, persistent: true, mcpServers });
ok('persistent workspace still exists after the run', fs.existsSync(cwd));
ok('persistent run reports its cwd', result.cwd === cwd, result.cwd);
ok('session handle is returned', result.sessionId === 'test-session', result.sessionId);
const seen = JSON.parse(fs.readFileSync(path.join(cwd, 'acp-calls.json'), 'utf8'));
ok('MCP descriptor reaches session/new', seen.new[0] && JSON.stringify(seen.new[0].mcpServers) === JSON.stringify(mcpServers), seen.new);

// A resume run uses session/load and reports the flag through runAdapter.
const resumeCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-adp-resume-'));
const resumed = await adapters.runAdapter('__rt', 'BRIEF', { cwd: resumeCwd, persistent: true, resumeSessionId: 'old-session' });
ok('resume flag reaches the transport', resumed.resumed === true, resumed);
delete adapters.DEFS.__rt;

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
