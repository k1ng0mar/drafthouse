#!/usr/bin/env node
/*
 * Brief battery: the same briefs through a running studio, every time, so a
 * change to prompts, gate or pipeline can be judged by numbers instead of one
 * screenshot. Real model, real gate. Records per brief: time to the first
 * token, time to the model's first draft, total time, fix rounds, findings by
 * severity, whether the critic shipped it, direction and photos.
 *
 *   DH_BASE=http://127.0.0.1:7762 node scripts/battery.mjs [--only=bike] [--concurrency=2] [--label=kit] [--compare=shots/battery/<file>.json]
 *
 * Point DH_BASE at a studio on its own data folder: every brief creates a
 * project. Port 7749 is refused unless DH_ALLOW_LIVE=1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.env.DH_BASE || '').replace(/\/$/, '');
const arg = (name, fallback = null) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : fallback; };
if (!BASE) { console.error('Set DH_BASE to a studio started on its own data folder, e.g. DRAFTHOUSE_DATA=/tmp/dh-battery PORT=7762 node server.js'); process.exit(2); }
if (/:7749\b/.test(BASE) && process.env.DH_ALLOW_LIVE !== '1') { console.error('Refusing to run against 7749 (your live projects). Set DH_ALLOW_LIVE=1 to override.'); process.exit(2); }

const SKIP = ' Skip questions and just build it.';
const BRIEFS = [
  { id: 'bakery', type: 'website', brief: 'Landing page for Nachtbrood, a night-shift bakery in Rotterdam that delivers fresh bread to hospital staff.' },
  { id: 'bike', type: 'website', brief: 'One-page website for Spaakwerk, a small bicycle repair workshop in Utrecht that also rents cargo bikes.' },
  { id: 'clinic', type: 'website', brief: 'Website home page for a two-dentist family practice in Leeds that takes NHS patients and has evening hours on Thursdays.' },
  { id: 'dashboard', type: 'dashboard', brief: 'Operations dashboard for a regional bus company: on-time rate by route, vehicles out of service, driver shift gaps for today.' },
  { id: 'app', type: 'mobile-app', brief: 'Mobile app home screen for a library card app: books on loan with due dates, holds ready for pickup, and a search bar.' },
  { id: 'deck', type: 'slides', brief: 'Four-slide pitch deck for a community solar co-op in Galway asking members to vote on a second rooftop array.' },
];

const only = arg('only');
const list = only ? BRIEFS.filter((b) => only.split(',').includes(b.id)) : BRIEFS;
const concurrency = Math.max(1, Number(arg('concurrency', '2')) || 1);
const label = arg('label', 'run');

async function api(p, body) {
  const r = await fetch(BASE + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  if (!r.ok) throw new Error(`${p} → ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

/** POST a streaming route and collect its events with arrival times (ms since t0). */
async function stream(p, body, t0, events) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${p} → ${r.status} ${(await r.text()).slice(0, 200)}`);
  let buf = '';
  const dec = new TextDecoder();
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = block.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      try { events.push({ at: Date.now() - t0, ...JSON.parse(line.slice(6)) }); } catch { /* keep-alive */ }
    }
  }
}

async function runOne(b) {
  const t0 = Date.now();
  const events = [];
  try {
    await stream('/api/generate', { brief: b.brief + SKIP, type: b.type, designSystemId: 'default' }, t0, events);
    const form = events.find((e) => e.type === 'form');
    let answered = false;
    if (form) {
      // The model asked anyway: answer "decide for me", as a hurried user would.
      answered = true;
      await stream(`/api/projects/${form.projectId}/answers`, { answers: {} }, t0, events);
    }
    const done = [...events].reverse().find((e) => e.type === 'done' && !e.form);
    const error = events.find((e) => e.type === 'error');
    if (!done) return { id: b.id, ok: false, why: error ? error.message : 'no result', ms: Date.now() - t0, answered };
    const project = await api('/api/projects/' + done.projectId);
    const findings = (done.gate && done.gate.findings) || [];
    const count = (sev) => findings.filter((f) => f.severity === sev).length;
    const firstDelta = events.find((e) => e.type === 'delta');
    const firstCheck = events.find((e) => e.type === 'gate' && e.status === 'checked');
    const criticAt = events.find((e) => e.type === 'gate' && e.status === 'critic');
    return {
      id: b.id,
      ok: true,
      answered,
      ms: Date.now() - t0,
      firstTokenMs: firstDelta ? firstDelta.at : null,
      firstCheckMs: firstCheck ? firstCheck.at : null,
      criticStartMs: criticAt ? criticAt.at : null,
      rounds: (done.gate && done.gate.rounds) || 1,
      pass: Boolean(done.gate && done.gate.pass),
      p0: count('P0'),
      p1: count('P1'),
      p2: count('P2'),
      tells: findings.filter((f) => /^tell-/.test(f.rule)).length,
      rules: findings.map((f) => `${f.severity}:${f.rule}`),
      critic: done.critic ? (done.critic.verdict === 'ship' ? 'ship' : done.critic.applied ? 'polished' : done.critic.verdict || 'skip') : 'none',
      criticIssues: done.critic && Array.isArray(done.critic.issues) ? done.critic.issues.length : null,
      criticSummary: done.critic && done.critic.summary ? String(done.critic.summary).slice(0, 240) : '',
      direction: project.direction || null,
      photos: (project.attachments || []).filter((a) => a.photo).length,
      bytes: (done.html || '').length,
      projectId: done.projectId,
    };
  } catch (e) {
    return { id: b.id, ok: false, why: e.message, ms: Date.now() - t0 };
  }
}

const results = [];
const queue = list.slice();
const started = Date.now();
await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
  while (queue.length) {
    const b = queue.shift();
    console.log(`… ${b.id}`);
    const r = await runOne(b);
    results.push(r);
    console.log(r.ok ? `✓ ${b.id} ${(r.ms / 1000).toFixed(0)}s, ${r.rounds} round(s), P0 ${r.p0} P1 ${r.p1} P2 ${r.p2}, critic ${r.critic}` : `✗ ${b.id}: ${r.why}`);
  }
}));
results.sort((a, b) => list.findIndex((x) => x.id === a.id) - list.findIndex((x) => x.id === b.id));

const ok = results.filter((r) => r.ok);
const mean = (k) => (ok.length ? ok.reduce((n, r) => n + (r[k] || 0), 0) / ok.length : 0);
const summary = {
  label, base: BASE, at: new Date().toISOString(), wallMs: Date.now() - started, briefs: results.length, completed: ok.length,
  passed: ok.filter((r) => r.pass).length, shipped: ok.filter((r) => r.critic === 'ship').length,
  meanMs: Math.round(mean('ms')), meanFirstCheckMs: Math.round(mean('firstCheckMs')), meanRounds: +mean('rounds').toFixed(2),
  meanP0: +mean('p0').toFixed(2), meanP1: +mean('p1').toFixed(2), meanP2: +mean('p2').toFixed(2), meanTells: +mean('tells').toFixed(2),
};

const dir = path.join(ROOT, 'shots', 'battery');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `${summary.at.replace(/[:.]/g, '-').slice(0, 19)}-${label.replace(/[^\w-]/g, '')}.json`);
fs.writeFileSync(file, JSON.stringify({ summary, results }, null, 2));

const row = (r) => r.ok
  ? `${r.id.padEnd(10)} ${String(Math.round(r.ms / 1000)).padStart(4)}s ${String(Math.round((r.firstCheckMs || 0) / 1000)).padStart(4)}s  ${String(r.rounds).padStart(2)}  ${r.pass ? 'pass' : 'FAIL'}  ${String(r.p0).padStart(2)} ${String(r.p1).padStart(2)} ${String(r.p2).padStart(2)}  ${r.critic.padEnd(8)} ${(r.direction || '-').padEnd(15)} ${r.photos}`
  : `${r.id.padEnd(10)} failed: ${r.why}`;
console.log('\nbrief       total draft rnd gate  P0 P1 P2  critic   direction       photos');
for (const r of results) console.log(row(r));
console.log(`\n${summary.completed}/${summary.briefs} completed · ${summary.passed} passed the gate · ${summary.shipped} shipped by the critic · mean ${(summary.meanMs / 1000).toFixed(0)}s (first draft checked at ${(summary.meanFirstCheckMs / 1000).toFixed(0)}s) · ${summary.meanRounds} rounds · P0 ${summary.meanP0} P1 ${summary.meanP1} P2 ${summary.meanP2}`);

const compare = arg('compare');
if (compare) {
  const prev = JSON.parse(fs.readFileSync(path.resolve(compare), 'utf8')).summary;
  const d = (k, unit = '', scale = 1) => `${k} ${(prev[k] / scale).toFixed(scale > 1 ? 0 : 2)}${unit} → ${(summary[k] / scale).toFixed(scale > 1 ? 0 : 2)}${unit}`;
  console.log(`\nvs ${prev.label} (${prev.at.slice(0, 16)}): ${d('meanMs', 's', 1000)} · ${d('meanRounds')} · ${d('meanP0')} · ${d('meanP1')} · ${d('meanP2')} · passed ${prev.passed}/${prev.completed} → ${summary.passed}/${summary.completed} · shipped ${prev.shipped} → ${summary.shipped}`);
}
console.log(`\n${path.relative(ROOT, file)}`);
