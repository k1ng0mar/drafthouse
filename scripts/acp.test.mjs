/* ACP session lifecycle tests. */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { runAcp } = require('../lib/acp');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}
const fake = path.join(process.cwd(), 'scripts', 'fake-acp-agent.js');
const def = { name: 'Fake ACP', bin: process.execPath, acpArgs: [fake] };

const cwd1 = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-acp1-'));
let delta = '';
const first = await runAcp(def, 'BRIEF ONE', { cwd: cwd1, mcpServers: [{ name: 'drafthouse', command: 'node', args: ['x'] }] });
const seen1 = JSON.parse(fs.readFileSync(path.join(cwd1, 'acp-calls.json'), 'utf8'));
ok('ACP returns a usable session handle', first.sessionId === 'test-session', first.sessionId);
ok('ACP streams text', /BRIEF ONE/.test(delta || first.stdout), first.stdout);
ok('session/new includes the project cwd', seen1.new[0].cwd === cwd1, seen1.new);
ok('session/new includes MCP servers', Array.isArray(seen1.new[0].mcpServers) && seen1.new[0].mcpServers.length === 1, seen1.new);
ok('client does not use session/load on a fresh run', !seen1.load.length, seen1.load);

const cwd2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-acp2-'));
const second = await runAcp(def, 'BRIEF TWO', { cwd: cwd2, resumeSessionId: 'test-session' });
const seen2 = JSON.parse(fs.readFileSync(path.join(cwd2, 'acp-calls.json'), 'utf8'));
ok('resume returns the same session handle', second.sessionId === 'test-session', second.sessionId);
ok('resume reports resumed', second.resumed === true, second);
ok('resume calls session/load with the handle and cwd', seen2.load.length === 1 && seen2.load[0].sessionId === 'test-session' && seen2.load[0].cwd === cwd2, seen2.load);
ok('resume sends mcpServers to session/load (Hermes requires it)', Array.isArray(seen2.load[0].mcpServers), seen2.load[0]);
ok('resume does not call session/new', !seen2.new.length, seen2.new);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
