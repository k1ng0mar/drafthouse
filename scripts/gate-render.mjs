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

  const probe = async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(300);
    return await page.evaluate(() => {
    const out = { overflowX: false, lowContrast: [], clipped: [], tiny: [], lefts: [] };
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
      const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
      return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null;
    }
    // Composite a possibly translucent colour over an opaque background —
    // rgba(255,255,255,.5) on black is mid-grey, not white.
    function over(fg, bg) {
      const a = fg.length > 3 ? fg[3] : 1;
      return [0, 1, 2].map((i) => Math.round(fg[i] * a + bg[i] * (1 - a)));
    }
    function toHex(rgb) {
      return '#' + rgb.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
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
        const solid = over(fg, bg);
        const cr = ratio(solid, bg);
        const size = parseFloat(cs.fontSize);
        const bold = Number(cs.fontWeight) >= 600;
        const large = size >= 24 || (size >= 18.66 && bold);
        const need = large ? 3 : 4.5;
        const cls = String(el.className || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => '.' + c).join('');
        const sel = el.tagName.toLowerCase() + cls;
        if (cr < need) out.lowContrast.push({ text: where, sel, ratio: +cr.toFixed(2), need, size: +size.toFixed(1), fg: toHex(solid), bg: toHex(bg) });
      }
      if (el.scrollWidth > el.clientWidth + 3 && cs.overflowX !== 'visible' && r.width < document.documentElement.clientWidth) {
        out.clipped.push({ text: where, by: el.scrollWidth - el.clientWidth });
      }
      const fs = parseFloat(cs.fontSize);
      if (fs < 11 && fs > 0) out.tiny.push({ text: where, size: +fs.toFixed(1) });
      out.lefts.push(Math.round(r.left));
    }
    // Blurry gradient panels standing in for artwork: a large gradient area
    // with no real content. This is the "designed field" that reads as a
    // placeholder — it survives the static gate (one gradient is allowed).
    const panels = [];
    for (const el of document.querySelectorAll('div, section, figure, header')) {
      const cs = getComputedStyle(el);
      if (!/gradient/.test(cs.backgroundImage)) continue;
      const r = el.getBoundingClientRect();
      if (r.height < 200 || r.width < 320) continue;
      if (el.querySelector('img, svg, video, canvas')) continue;
      const words = (el.textContent || '').trim();
      if (words.length > 48) continue;
      const blurry = /blur\(/.test(el.innerHTML) || /filter:\s*blur/.test(el.innerHTML);
      panels.push({ h: Math.round(r.height), w: Math.round(r.width), text: words.slice(0, 40), blurry });
    }
    // The colour a viewer actually sees: the largest-area opaque paint in the
    // document, not just <body>. A cream wrapper over a dark body is the same
    // mistake as a cream body.
    const areas = new Map();
    const docH = Math.max(1, document.documentElement.scrollHeight);
    const docW = Math.max(1, document.documentElement.scrollWidth);
    for (const el of [document.documentElement, document.body, ...document.querySelectorAll('body *')]) {
      const cs = getComputedStyle(el);
      const rgb = parseRgb(cs.backgroundColor);
      if (!rgb || (cs.backgroundColor || '').includes('rgba') && /rgba\([^)]*,\s*0(\.0+)?\s*\)/.test(cs.backgroundColor)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < docW * 0.5 || r.height < 40) continue;
      const key = rgb.join(',');
      areas.set(key, Math.max(areas.get(key) || 0, r.width * Math.min(r.height, docH)));
    }
    let dominant = null, best = 0;
    for (const [key, area] of areas) if (area > best) { best = area; dominant = key.split(',').map(Number); }
    return { ...out, lowContrast: out.lowContrast, clipped: out.clipped, tiny: out.tiny, panels, lefts: out.lefts, words: (document.body.innerText || '').trim().split(/\s+/).filter(Boolean).length, ground: toHex(dominant || parseRgb(getComputedStyle(document.body).backgroundColor) || [255, 255, 255]) };
  });
  };

  // Two widths: design requirements say 360–1600. Desktop alone misses the
  // narrow layouts where gutters and stacking actually break.
  // Three widths in parallel: they share one browser, and serialising them made
  // the whole gate outrun its own timeout on slower machines.
  const [result, narrow, mobile] = await Promise.all([probe(1280), probe(900), probe(390)]);

  await browser.close();

  const emit = (r, width, kinds = { contrast: true }) => {
    const at = width === 1280 ? '' : ` (at ${width}px)`;
    if (r.words != null && r.words < 25) {
      add('P0', 'render-empty', `Only ${r.words} words of visible text render. The page is empty — check for an unclosed <style>/<script> or content that never made it into the document.`);
      return;
    }
    if (r.overflowX) add('P0', 'render-overflow-x', `Page scrolls sideways${at}. Something is wider than the viewport.`);
    for (const c of (kinds.contrast ? r.lowContrast : []).slice(0, width === 1280 ? 6 : 3)) {
      const fix = c.fg && c.bg ? ` Colour pair: text ${c.fg} on ${c.bg}.` : '';
      const where = c.sel ? ` Element: ${c.sel}.` : '';
      add(c.ratio < c.need - 1 ? 'P0' : 'P1', 'render-contrast',
        `Low contrast ${c.ratio}:1 (needs ${c.need}) at ${c.size}px${at}: “${c.text}”.${fix}${where}`);
    }
    for (const c of r.clipped.slice(0, width === 1280 ? 6 : 3)) {
      add('P1', 'render-clipped', `Text clipped by ${c.by}px${at}: “${c.text}”`);
    }
    for (const p of (r.panels || []).slice(0, width === 1280 ? 3 : 1)) {
      add('P1', 'render-placeholder-field',
        `A ${p.w}×${p.h} gradient panel with no content stands in for artwork${p.blurry ? ' (blurred)' : ''}. Replace it with a designed field: large type, hard-edged geometric composition, or a real image — not a soft gradient wash.`);
    }
    if (r.tiny.length > 2) {
      add('P1', 'render-tiny', `${r.tiny.length} text runs under 11px${at} (smallest: “${r.tiny[0].text}” at ${r.tiny[0].size}px). 12px is the floor.`);
    }
    const lefts = (r.lefts || []).slice().sort((a, b) => a - b);
    if (lefts.length >= 8) {
      const median = lefts[Math.floor(lefts.length / 2)];
      const flush = lefts.filter((x) => x < 6).length;
      if (flush >= 2 && median >= 28) {
        add('P1', 'render-gutter', `${flush} text block(s) start flush against the left edge${at} while the rest of the page keeps a ~${median}px gutter. Apply the page gutter to every section.`);
      }
    }
  };

  emit(result, 1280);
  emit(narrow, 900);
  // Mobile is where clipping and sideways scroll actually bite. Contrast is
  // unchanged from desktop, so this pass only looks at geometry.
  emit(mobile, 390, { contrast: false });

  console.log(JSON.stringify({ ok: true, findings, ground: result.ground }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, why: String(e.message).slice(0, 200), findings: [] }));
}
