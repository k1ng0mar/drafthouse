/* ACP is advertised as the default runtime in adapter detection. */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-acpdef-'));
process.env.DRAFTHOUSE_DATA = tmp;
const adapters = require('../lib/adapters');

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}

adapters.DEFS.__acp = { name: 'ACP Fake', bin: process.execPath, versionArgs: [], transport: 'acp', acpArgs: ['x'] };
adapters.DEFS.__cli = { name: 'CLI Fake', bin: process.execPath, versionArgs: [], buildArgs: () => ['x'] };

const acp = await adapters.detectAdapter('__acp');
const cli = await adapters.detectAdapter('__cli');
ok('detected adapters carry their transport', acp.transport === 'acp' && cli.transport === 'cli', { acp, cli });
ok('detected ACP adapter is flagged for setup ranking', acp.acp === true, acp);
ok('CLI adapter is not flagged as ACP', cli.acp === false, cli);
ok('Hermes definition uses ACP', adapters.DEFS.hermes.transport === 'acp', adapters.DEFS.hermes);
delete adapters.DEFS.__acp;
delete adapters.DEFS.__cli;

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
