/**
 * Full-run walkthrough: drives the studio like a person, screenshots every stage.
 *
 *   node scripts/e2e-generate.mjs [--brief="…"]
 *
 * Screenshots + HANDOFF.md + summary.json land in shots/runs/<timestamp>/.
 * Generation is slow (model round-trips plus fix rounds), so this prints a
 * heartbeat every 15 s and only screenshots when the stage actually changes.
 */
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = require(path.join(ROOT, 'node_modules/playwright-core'));
const CHROME = '/home/ubuntu/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome';

const BRIEF = (process.argv.find((a) => a.startsWith('--brief=')) || '').slice(8)
  || 'landing page for a night-shift bakery in Rotterdam that delivers fresh bread to hospital staff, just build it';

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const DIR = path.join(ROOT, 'shots', 'runs', stamp);
fs.mkdirSync(DIR, { recursive: true });

const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
let n = 0;
async function shot(page, name, opts = {}) {
  const file = path.join(DIR, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, ...opts });
  log(`shot ${path.basename(file)}`);
}

const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 160)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });

let generateRequests = 0;
page.on('request', (r) => { if (r.url().includes('/api/generate')) generateRequests++; });

log('opening studio');
await page.goto('http://localhost:7749/', { waitUntil: 'networkidle' });
await page.waitForTimeout(1000);
await shot(page, 'boot');

await page.click('#composer-input');
await page.fill('#composer-input', BRIEF);
await shot(page, 'brief-typed');

log('waiting for Send to become enabled');
await page.waitForFunction(() => document.querySelector('#btn-send') && !document.querySelector('#btn-send').disabled, null, { timeout: 30000 });
await page.click('#btn-send');
log('clicked Send');
await page.waitForTimeout(2500);
log('generate requests seen: ' + generateRequests);
await shot(page, 'sent');

const readState = () => page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const gate = q('#gate-status');
  const iframe = q('#canvas');
  const doc = iframe ? (iframe.getAttribute('srcdoc') || '') : '';
  const steps = [...document.querySelectorAll('#chat-log .checklist li, #chat-log .step')].map((s) => s.textContent.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const progress = q('#chat-log') ? q('#chat-log').innerText.replace(/\s+/g, ' ').trim() : '';
  return {
    gate: gate ? gate.textContent.trim() : '',
    gateClass: gate ? gate.className : '',
    steps,
    progressTail: progress.slice(-160),
    bytes: doc.length,
    projectId: (() => { try { return JSON.parse(sessionStorage.getItem('dh-project') || '{}').id || null; } catch { return null; } })(),
    sending: q('#btn-send') ? q('#btn-send').disabled : null,
  };
});

let lastKey = '';
let projectId = null;
let landedAt = 0;
const deadline = Date.now() + 20 * 60 * 1000;
let tick = 0;

while (Date.now() < deadline) {
  await page.waitForTimeout(3000);
  tick++;
  const s = await readState();
  if (s.projectId) projectId = s.projectId;
  const key = s.gate + '|' + s.steps.slice(-1)[0];
  if (key !== lastKey && (s.gate || s.steps.length)) {
    lastKey = key;
    log(`stage: gate="${s.gate}" steps=${s.steps.length} bytes=${s.bytes}`);
    await shot(page, 'stage-' + (s.gate || 'progress').replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 36));
  }
  if (tick % 5 === 0) log(`heartbeat gate="${s.gate}" bytes=${s.bytes} sending=${s.sending} ${s.progressTail.slice(-90)}`);
  if (s.bytes > 2000 && !s.sending) {
    landedAt = Date.now();
    log('artifact landed');
    await page.waitForTimeout(2000);
    await shot(page, 'landed');
    break;
  }
}

// If the UI never produced a document, fall back to the last project on disk so
// the run still yields evidence instead of a blank report.
if (!landedAt && projectId) {
  log('UI produced no document; reloading project ' + projectId);
  await page.evaluate((id) => sessionStorage.setItem('dh-project', JSON.stringify({ id })), projectId);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await shot(page, 'reloaded');
}

// ── device previews ─────────────────────────────────────────────────────────
if (await page.locator('#device-mobile').count()) {
  await page.click('#device-mobile');
  await page.waitForTimeout(1000);
  await shot(page, 'mobile-390');
  await page.click('#device-desktop');
  await page.waitForTimeout(800);
}

// ── props ───────────────────────────────────────────────────────────────────
let propRows = 0;
if (await page.locator('#btn-props').count()) {
  await page.click('#btn-props');
  await page.waitForTimeout(1000);
  propRows = await page.$$eval('#props-fields .prop-row', (r) => r.length).catch(() => 0);
  await shot(page, 'props-panel');
  log(`props fields: ${propRows}`);
  if (propRows) {
    const first = page.locator('#props-fields .prop-row textarea, #props-fields .prop-row input[type="text"]').first();
    await first.fill('Bread out of the oven at 02:00');
    await page.waitForTimeout(900);
    await shot(page, 'props-edited');
    await page.click('#btn-props');
    await page.waitForTimeout(500);
  }
}

// ── report ──────────────────────────────────────────────────────────────────
let gate = null;
if (projectId) {
  gate = await page.evaluate(async (id) => {
    const r = await fetch('/api/projects/' + id);
    const d = await r.json();
    const p = d.project || d;
    const ab = (p.artboards || []).find((a) => a.id === p.activeArtboard) || (p.artboards || [])[0];
    const g = (ab && ab.gate) || p.gate || null;
    return g && { pass: g.pass, modes: g.modes, rounds: g.rounds, findings: (g.findings || []).map((f) => f.severity + ':' + f.rule), props: p.props, type: p.type };
  }, projectId).catch(() => null);
  log('gate: ' + JSON.stringify(gate));
}

// ── handoff, rendered readable ──────────────────────────────────────────────
if (projectId) {
  const md = await page.evaluate(async (id) => (await fetch('/api/projects/' + id + '/handoff')).text(), projectId).catch(() => '');
  if (md) {
    fs.writeFileSync(path.join(DIR, 'HANDOFF.md'), md);
    const esc = md.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    await page.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>HANDOFF.md</title>
<style>body{margin:0;background:#fff;color:#111;font:12.5px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}pre{white-space:pre-wrap;padding:26px 30px;max-width:1040px;margin:0 auto}</style>
</head><body><pre>${esc}</pre></body></html>`);
    await shot(page, 'handoff', { fullPage: true });
  }
}

const summary = {
  brief: BRIEF, projectId, gate, propsFields: propRows,
  generateRequests, errors: [...new Set(errors)].slice(0, 8),
  shots: fs.readdirSync(DIR).filter((f) => f.endsWith('.png')).sort(),
};
fs.writeFileSync(path.join(DIR, 'summary.json'), JSON.stringify(summary, null, 1));
log('done — ' + DIR);
await browser.close();
