#!/usr/bin/env node
/*
 * Rendered gate: open the artifact in headless Chromium and check what a real
 * browser shows — horizontal overflow, low-contrast text, clipped text, tiny type.
 *
 * Output: JSON { ok, findings } on stdout. Exit 0 always when it ran.
 *
 * playwright-core resolution order:
 *   1. studio's own node_modules
 *   2. $DRAFTHOUSE_PW_PATH (a directory containing playwright-core)
 *   3. the web-designer skill folder, if present (doctor.mjs --fix installed it)
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const file = process.argv[2];
if (!file) { console.log(JSON.stringify({ ok: false, why: 'no file argument', findings: [] })); process.exit(0); }

function findPlaywright() {
  const bases = [
    path.resolve(process.cwd(), 'node_modules'),
    process.env.DRAFTHOUSE_PW_PATH,
    path.join(os.homedir(), '.agents', 'skills', 'web-designer', 'node_modules'),
    '/tmp/dh-skill/Web Designer/web-designer/node_modules',
  ].filter(Boolean);
  for (const base of bases) {
    try { return createRequire(path.join(base, 'package.json'))('playwright-core'); } catch {}
  }
  return null;
}

function findChrome(pw) {
  // Same discovery order as a real design tool: installed Chrome/Edge first.
  for (const channel of ['chrome', 'msedge']) {
    try { execFileSync(pw.execPath('chromium'), ['--version'], { stdio: 'ignore' }); } catch {}
  }
  const linuxPaths = ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  for (const p of linuxPaths) if (fs.existsSync(p)) return p;
  return undefined; // let playwright use its own bundled chromium
}

const findings = [];
const add = (severity, rule, message) => findings.push({ severity, rule, message });

try {
  const pw = findPlaywright();
  if (!pw) {
    console.log(JSON.stringify({ ok: false, why: 'playwright-core not found — rendered checks skipped', findings: [] }));
    process.exit(0);
  }
  const html = fs.readFileSync(file, 'utf8');
  const browser = await pw.chromium.launch({ headless: true, executablePath: findChrome(pw) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent(html, { waitUntil: 'load', timeout: 15000 });
  await page.waitForTimeout(400); // fonts / layout settle

  const result = await page.evaluate(() => {
    const out = { overflowX: false, lowContrast: [], clipped: [], tiny: [] };
    const doc = document.scrollingElement || document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 2) out.overflowX = true;

    function effectiveBg(el) {
      let node = el;
      while (node && node !== document.documentElement) {
        const bg = getComputedStyle(node).backgroundColor;
        if (bg && !bg.includes('rgba(0, 0, 0, 0)') && bg !== 'transparent') return bg;
        node = node.parentElement;
      }
      return 'rgb(255, 255, 255)';
    }
    function parseRgb(s) {
      const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      return m ? [+m[1], +m[2], +m[3]] : null;
    }
    function lum([r, g, b]) {
      const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    }
    function ratio(fg, bg) {
      const a = lum(fg), b = lum(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    let sampled = 0;
    while (walker.nextNode() && sampled < 400) {
      const node = walker.currentNode;
      const el = node.parentElement;
      if (!el || !node.textContent.trim() || seen.has(el)) continue;
      seen.add(el);
      sampled++;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const text = node.textContent.trim();
      const where = text.slice(0, 60);

      const fg = parseRgb(cs.color);
      const bg = parseRgb(effectiveBg(el));
      if (fg && bg) {
        const cr = ratio(fg, bg);
        const size = parseFloat(cs.fontSize);
        const bold = Number(cs.fontWeight) >= 600;
        const large = size >= 24 || (size >= 18.66 && bold);
        const need = large ? 3 : 4.5;
        if (cr < need) out.lowContrast.push({ text: where, ratio: +cr.toFixed(2), need, size: +size.toFixed(1) });
      }
      if (el.scrollWidth > el.clientWidth + 3 && cs.overflowX !== 'visible' && r.width < document.documentElement.clientWidth) {
        out.clipped.push({ text: where, by: el.scrollWidth - el.clientWidth });
      }
      const fs = parseFloat(cs.fontSize);
      if (fs < 11 && fs > 0) out.tiny.push({ text: where, size: +fs.toFixed(1) });
    }
    return out;
  });

  await browser.close();

  if (result.overflowX) add('P0', 'render-overflow-x', 'Page scrolls sideways at 1280px. Something is wider than the viewport.');
  for (const c of result.lowContrast.slice(0, 6)) {
    add(c.ratio < c.need - 1 ? 'P0' : 'P1', 'render-contrast',
      `Low contrast ${c.ratio}:1 (needs ${c.need}) at ${c.size}px: “${c.text}”`);
  }
  for (const c of result.clipped.slice(0, 6)) {
    add('P1', 'render-clipped', `Text clipped by ${c.by}px: “${c.text}”`);
  }
  if (result.tiny.length > 2) {
    add('P1', 'render-tiny', `${result.tiny.length} text runs under 11px (smallest: “${result.tiny[0].text}” at ${result.tiny[0].size}px). 12px is the floor.`);
  }

  console.log(JSON.stringify({ ok: true, findings }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, why: String(e.message).slice(0, 200), findings: [] }));
}
