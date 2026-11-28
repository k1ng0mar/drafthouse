/* Canvas MCP mode test: no generate/refine recursion, screen write works. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'net';
import { spawn } from 'node:child_process';

let pass = 0;
let fail = 0;
function ok(label, cond, detail) {
  if (cond) { pass++; console.log('ok   ', label); }
  else { fail++; console.log('FAIL ', label, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300)); }
}
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const calls = [];
const port = await freePort();
const studio = http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  calls.push({ url: req.url, method: req.method, body: body ? JSON.parse(body) : null });
  res.writeHead(200, { 'content-type': 'application/json' });
  if (req.url === '/api/projects/p1/check') return res.end(JSON.stringify({ ok: true, report: { findings: [] }, artboardId: 'ab_1' }));
  return res.end(JSON.stringify({ ok: true, id: 'p1', artifact: { html: '<html><body>p1</body></html>' } }));
});
await new Promise((r) => studio.listen(port, '127.0.0.1', r));

const child = spawn(process.execPath, [path.join(process.cwd(), 'mcp-server.js')], {
  env: { ...process.env, DRAFTHOUSE_URL: `http://127.0.0.1:${port}`, DRAFTHOUSE_MCP_MODE: 'canvas', DRAFTHOUSE_PROJECT_ID: 'p1' },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let out = '';
child.stdout.on('data', (d) => { out += d; });
const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');
const read = async (id) => {
  for (let i = 0; i < 100; i++) {
    const lines = out.split('\n').filter(Boolean);
    for (const line of lines) {
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id === id) return msg;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
};
send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
const listed = await read(1);
const names = (listed.result.tools || []).map((t) => t.name);
ok('canvas mode has no recursive generate tool', !names.includes('drafthouse_generate'), names);
ok('canvas mode has no recursive refine tool', !names.includes('drafthouse_refine'), names);
ok('canvas mode exposes screen write', names.includes('drafthouse_screen_write'), names);
ok('canvas mode exposes gate check', names.includes('drafthouse_gate_check'), names);
send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'drafthouse_screen_write', arguments: { html: '<html><body>new page</body></html>' } } });
const called = await read(2);
ok('screen write succeeds', called && called.result && called.result.isError !== true, called);
ok('screen write posts to the project', calls.some((c) => c.method === 'POST' && c.url === '/api/projects/p1'), calls.map((c) => c.url));
ok('screen write runs the static gate', calls.some((c) => c.url === '/api/projects/p1/check'), calls.map((c) => c.url));
child.kill();
studio.close();
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
