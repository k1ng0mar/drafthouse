/* ACP is the only transport: Hermes is the harness, and it speaks ACP. */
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

const acp = await adapters.detectAdapter('__acp');
ok('detected adapters carry their transport', acp.transport === 'acp', acp);
ok('detected ACP adapter is flagged for setup ranking', acp.acp === true, acp);
ok('an unknown runtime id is not detected', (await adapters.detectAdapter('__nope')) === null);
ok('Hermes definition uses ACP', adapters.DEFS.hermes.transport === 'acp', adapters.DEFS.hermes);
ok('every harness declares the ACP transport',
  Object.values(adapters.DEFS).every((d) => d.transport === 'acp'),
  Object.fromEntries(Object.entries(adapters.DEFS).map(([k, d]) => [k, d.transport])));
delete adapters.DEFS.__acp;

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
