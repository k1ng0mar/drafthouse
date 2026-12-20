#!/usr/bin/env node
/*
 * Rendered gate: open the artifact in headless Chromium and check what a real
 * browser shows — horizontal overflow, low-contrast text, clipped text, tiny type.
 *
 * Output: JSON { ok, findings, ground } on stdout. Exit 0 always when it ran.
 * playwright-core and Chrome are found by ./pw.mjs.
 */
import fs from 'node:fs';
import { findPlaywright, findChrome as findChromePath, launchArgs, lockDown } from './pw.mjs';
import { decodePng, pixels } from './png.mjs';

const file = process.argv[2];
// A social asset is meant to carry very little copy; everything else needs a page's worth.
const type = process.argv[3] || '';
const MIN_WORDS = type === 'social' ? 3 : 25;
// 'geometry' renders only for overflow and clipping (the stress pass).
const MODE = process.argv[4] === 'geometry' ? 'geometry' : 'full';
if (!file) { console.log(JSON.stringify({ ok: false, why: 'no file argument', findings: [] })); process.exit(0); }



/**
 * Checks after Impeccable's rendered rules: text covered by another layer,
 * text sitting on a picture, images buried under overlays, content that never
 * appears, broken images, and reading-quality measures. Runs in the page.
 */
async function collectExtra() {
  const out = { covered: [], overImage: [], imageHidden: [], hidden: [], broken: 0, hierarchy: null,
    tightLines: 0, capsBody: 0, wideTrack: 0, crushedHead: 0, longLines: 0, cramped: [], headingGaps: 0, nested: { count: 0, depth: 0 }, smallTargets: [] };
  const vh = window.innerHeight;
  const vw = document.documentElement.clientWidth;
  const parse = (s) => { const m = String(s).match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/); return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null; };
  const opaque = (el, min = 0.6) => { const c = parse(getComputedStyle(el).backgroundColor); return Boolean(c && c[3] >= min); };
  const isMedia = (el) => /^(img|svg|video|canvas|picture)$/i.test(el.tagName);
  const bgImage = (el) => /url\(/.test(getComputedStyle(el).backgroundImage);
  const words = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ');
  const sel = (el) => el.tagName.toLowerCase() + (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((c) => '.' + c).join('');
  const shown = (el) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width >= 4 && r.height >= 4; };
  const pinned = (el) => { for (let n = el; n && n !== document.body; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
  const floating = (el) => { for (let n = el; n && n !== document.body; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'absolute' || p === 'fixed') return true; } return false; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const inScroller = (el) => {
    for (let n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 2) return true;
    }
    return false;
  };

  const texts = [];
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && texts.length < 500) {
    const el = walker.currentNode.parentElement;
    if (!el || seen.has(el) || !walker.currentNode.textContent.trim() || el instanceof SVGElement) continue;
    if (/^(script|style|noscript|template)$/i.test(el.tagName)) continue;
    seen.add(el);
    texts.push(el);
  }

  // Walk the page one screen at a time, so every text is checked where it sits.
  const docH = document.documentElement.scrollHeight;
  const done = new Set();
  let probeId = 0;
  for (let y = 0; y < Math.min(docH, vh * 14); y += Math.max(200, vh - 120)) {
    window.scrollTo(0, y);
    await sleep(30);
    for (const el of texts) {
      if (done.has(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.top < 0 || r.bottom > vh || !shown(el)) continue;
      done.add(el);
      const cs = getComputedStyle(el);
      if (Number(cs.opacity) < 0.05 || el.closest('[data-dh-ignore~="render-covered"]')) continue;
      const cx = r.left + Math.min(r.width / 2, 40);
      const cy = r.top + Math.min(r.height / 2, 14);
      const stack = document.elementsFromPoint(cx, cy);
      const top = stack[0];
      if (!top) continue;
      if (top !== el && !el.contains(top) && !top.contains(el)) {
        // Something unrelated is on top. It covers the text only if it paints,
        // and not when the text scrolls under a bar laid over a scrolling
        // region (an app's tab bar over its list is normal).
        let covering = false;
        for (let n = top; n && !n.contains(el); n = n.parentElement) {
          if (pinned(n)) { covering = false; break; }
          if (opaque(n) || isMedia(n)) covering = true;
        }
        if (covering && floating(top) && inScroller(el)) covering = false;
        if (covering && out.covered.length < 8) out.covered.push({ text: words(el).slice(0, 60), by: sel(top) });
        continue;
      }
      if (opaque(el)) continue;
      // Is the first thing painted under this text a picture rather than a fill?
      const below = stack.slice(stack.indexOf(el) + 1);
      let onImage = false;
      for (const n of below) {
        if (isMedia(n) || bgImage(n)) { onImage = true; break; }
        if (opaque(n)) break;
      }
      if (onImage && out.overImage.length < 8) {
        el.setAttribute('data-dh-probe', String(probeId));
        out.overImage.push({ id: probeId++, text: words(el).slice(0, 60), sel: sel(el), fg: cs.color, size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight) || 400 });
      }
    }
  }

  // Images under near-opaque overlays.
  for (const img of [...document.querySelectorAll('img, video')].slice(0, 24)) {
    const r0 = img.getBoundingClientRect();
    if (r0.width < 120 || r0.height < 120 || !shown(img)) continue;
    img.scrollIntoView({ block: 'center' });
    const r = img.getBoundingClientRect();
    const stack = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    for (const n of stack) {
      if (n === img) break;
      if (img.contains(n) || pinned(n)) continue;
      const nr = n.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(nr.right, r.right) - Math.max(nr.left, r.left)) * Math.max(0, Math.min(nr.bottom, r.bottom) - Math.max(nr.top, r.top));
      if (opaque(n, 0.85) && overlap >= 0.8 * r.width * r.height) { out.imageHidden.push(sel(img)); break; }
    }
  }

  // Content that never appears: after scrolling the whole page (so scroll
  // reveals had their chance), text that is still fully transparent.
  window.scrollTo(0, docH);
  await sleep(350);
  window.scrollTo(0, 0);
  await sleep(120);
  for (const el of texts) {
    const t = words(el);
    if (t.length < 20) continue;
    if (el.closest('[hidden],[aria-hidden="true"],details:not([open]),dialog:not([open])')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    let op = 1;
    let gone = false;
    for (let n = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden') { gone = true; break; }
      op *= Number(cs.opacity);
    }
    if (!gone && op < 0.05 && !floating(el)) out.hidden.push(t.slice(0, 50));
  }

  // Images that failed to load from inside the document (remote ones are
  // offline here, so only inline and relative sources are judged).
  for (const img of document.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (!src || /^https?:/i.test(src)) continue;
    if (img.complete && img.naturalWidth === 0) out.broken++;
  }

  // Reading measures.
  const reading = [...document.querySelectorAll('p, li')].filter((el) => shown(el) && words(el).length >= 40);
  const sizes = reading.map((el) => parseFloat(getComputedStyle(el).fontSize)).sort((a, b) => a - b);
  const bodySize = sizes.length ? sizes[Math.floor(sizes.length / 2)] : null;
  const firstOf = (q) => [...document.querySelectorAll(q)].find(shown);
  const h1 = firstOf('h1');
  const h2 = firstOf('h2');
  out.hierarchy = bodySize ? { body: bodySize, h1: h1 ? parseFloat(getComputedStyle(h1).fontSize) : null, h2: h2 ? parseFloat(getComputedStyle(h2).fontSize) : null } : null;
  for (const el of reading) {
    const cs = getComputedStyle(el);
    const fs = parseFloat(cs.fontSize);
    const len = words(el).length;
    const lh = cs.lineHeight === 'normal' ? 1.2 : parseFloat(cs.lineHeight) / fs;
    if (len >= 120 && lh < 1.3) out.tightLines++;
    if (len >= 80 && cs.textTransform === 'uppercase') out.capsBody++;
    const ls = cs.letterSpacing === 'normal' ? 0 : parseFloat(cs.letterSpacing) / fs;
    if (len >= 80 && ls > 0.05) out.wideTrack++;
    if (len >= 200 && el.getBoundingClientRect().width / fs > 42) out.longLines++;
  }
  for (const h of document.querySelectorAll('h1, h2, h3')) {
    if (!shown(h)) continue;
    const cs = getComputedStyle(h);
    const ls = cs.letterSpacing === 'normal' ? 0 : parseFloat(cs.letterSpacing) / parseFloat(cs.fontSize);
    if (ls < -0.05) out.crushedHead++;
  }
  // Controls whose label touches their edge.
  for (const b of document.querySelectorAll('button, a, [role=button], input[type=submit]')) {
    if (!shown(b) || !words(b) && b.tagName !== 'INPUT') continue;
    const cs = getComputedStyle(b);
    const framed = opaque(b, 0.5) || (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none');
    if (!framed) continue;
    const fs = parseFloat(cs.fontSize);
    const h = b.getBoundingClientRect().height;
    if (parseFloat(cs.paddingLeft) < 8 || parseFloat(cs.paddingRight) < 8 || (parseFloat(cs.paddingTop) < 4 && h < fs * 1.9)) {
      if (out.cramped.length < 6) out.cramped.push(words(b).slice(0, 30) || sel(b));
    }
  }
  // Pointer targets too small to hit reliably. An inline link inside a
  // sentence is exempt (the WCAG 2.5.8 exception — the words around it are
  // the target); a control that stands on its own is not.
  for (const b of document.querySelectorAll('button, a, [role=button], select, textarea, input')) {
    if (!shown(b)) continue;
    if (b.tagName === 'INPUT' && /^(?:checkbox|radio|hidden|range|file|image)$/i.test(b.type || '')) continue;
    if (b.tagName === 'A' && getComputedStyle(b).display === 'inline') continue;
    const r = b.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) {
      if (out.smallTargets.length < 6) out.smallTargets.push(`“${(words(b).slice(0, 30) || sel(b))}” ${Math.round(r.width)}×${Math.round(r.height)}px`);
    }
  }
  // Headings that sit nearer the block above than their own content.
  for (const h of document.querySelectorAll('h2, h3')) {
    const prev = h.previousElementSibling;
    const next = h.nextElementSibling;
    if (!prev || !next || !shown(h) || !shown(prev) || !shown(next)) continue;
    const r = h.getBoundingClientRect();
    const above = r.top - prev.getBoundingClientRect().bottom;
    const below = next.getBoundingClientRect().top - r.bottom;
    if (above >= 0 && below >= 8 && above + 2 < below) out.headingGaps++;
  }
  // Cards inside cards: framed boxes (radius, padding, and a border, shadow
  // or fill of their own) nested in other framed boxes.
  const fillOf = (el) => { for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c[3] > 0.5) return c.slice(0, 3).join(','); } return '255,255,255'; };
  const boxed = (el) => {
    if (/^(button|input|select|textarea|img|a|label|svg|video|canvas|picture|span|strong|em)$/i.test(el.tagName)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 120 || r.height < 60 || r.width > vw * 0.9) return false;
    const cs = getComputedStyle(el);
    if (parseFloat(cs.borderTopLeftRadius) < 4) return false;
    if (parseFloat(cs.paddingTop) < 8 && parseFloat(cs.paddingLeft) < 8) return false;
    const bc = parse(cs.borderTopColor);
    const border = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' && bc && bc[3] > 0.1;
    const shadow = cs.boxShadow && cs.boxShadow !== 'none';
    const fill = opaque(el, 0.5) && el.parentElement && fillOf(el) !== fillOf(el.parentElement);
    return Boolean(border || shadow || fill);
  };
  const boxes = new Set([...document.body.querySelectorAll('*')].slice(0, 4000).filter((el) => shown(el) && boxed(el)));
  for (const el of boxes) {
    let depth = 1;
    for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) if (boxes.has(n)) depth++;
    if (depth >= 2) out.nested.count++;
    out.nested.depth = Math.max(out.nested.depth, depth);
  }
  window.scrollTo(0, 0);
  return out;
}

/** Contrast of the text against the pixels behind it (text made transparent for the shot). */
function lumOf([r, g, b]) {
  const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function ratioOf(a, b) {
  const x = lumOf(a), y = lumOf(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
async function measureOverImage(page, candidates) {
  const out = [];
  for (const c of (candidates || []).slice(0, 6)) {
    const handle = await page.$(`[data-dh-probe="${c.id}"]`);
    if (!handle) continue;
    try {
      await handle.evaluate((el) => {
        el.dataset.dhPrevStyle = el.getAttribute('style') || '';
        for (const p of ['color', '-webkit-text-fill-color']) el.style.setProperty(p, 'transparent', 'important');
        el.style.setProperty('text-shadow', 'none', 'important');
      });
      const shot = await handle.screenshot({ type: 'png', timeout: 5000 });
      await handle.evaluate((el) => { el.setAttribute('style', el.dataset.dhPrevStyle); delete el.dataset.dhPrevStyle; });
      const px = pixels(decodePng(shot), 2);
      const m = String(c.fg).match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/);
      if (!px.length || !m) continue;
      const fg = [+m[1], +m[2], +m[3]];
      px.sort((a, b) => lumOf(a) - lumOf(b));
      // Text must read across most of what is behind it, not just on average.
      const dark = px[Math.floor(px.length * 0.2)];
      const light = px[Math.floor(px.length * 0.8)];
      const worst = Math.min(ratioOf(fg, dark), ratioOf(fg, light));
      const large = c.size >= 24 || (c.size >= 18.66 && c.weight >= 600);
      const need = large ? 3 : 4.5;
      if (worst < need) out.push({ ...c, ratio: +worst.toFixed(2), need });
    } catch { /* element moved or detached; skip it */ }
  }
  return out;
}

const findings = [];
const add = (severity, rule, message) => findings.push({ severity, rule, message });

let browser = null;
try {
  const pw = findPlaywright();
  if (!pw) {
    console.log(JSON.stringify({ ok: false, why: 'playwright-core not found — rendered checks skipped', findings: [] }));
    process.exit(0);
  }
  const html = fs.readFileSync(file, 'utf8');
  browser = await pw.chromium.launch({ headless: true, executablePath: findChromePath(), args: launchArgs() });

  // One page per width. A shared page resized by parallel probes measured
  // every width at whichever size was set last.
  const probe = async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e && e.message || e).split('\n')[0].slice(0, 140)));
    await lockDown(page);
    await page.setContent(html, { waitUntil: 'load', timeout: 15000 });
    await page.waitForTimeout(400); // fonts and layout settle
    const r = await page.evaluate(() => {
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
    // A transparent body shows the browser's white canvas, not black.
    const bodyBg = parseRgb(getComputedStyle(document.body).backgroundColor);
    const fallback = bodyBg && (bodyBg.length < 4 || bodyBg[3] > 0) ? bodyBg : [255, 255, 255];
    return { ...out, panels, words: (document.body.innerText || '').trim().split(/\s+/).filter(Boolean).length, ground: toHex(dominant || fallback) };
  });
    if (MODE === 'full') {
      r.extra = await page.evaluate(collectExtra);
      r.errors = errors;
      // Text over a picture: measure the pixels actually behind it.
      r.overImage = width === 1280 ? await measureOverImage(page, r.extra.overImage) : [];
    }
    await page.close();
    return r;
  };

  // Two widths: design requirements say 360–1600. Desktop alone misses the
  // narrow layouts where gutters and stacking actually break.
  // Three widths in parallel: they share one browser, and serialising them made
  // the whole gate outrun its own timeout on slower machines.
  const [result, narrow, mobile] = await Promise.all([probe(1280), probe(900), probe(390)]);

  await browser.close();
  browser = null;

  const emptyAt = [];
  const emit = (r, width, kinds = { contrast: true }) => {
    const at = width === 1280 ? '' : ` (at ${width}px)`;
    if (r.words != null && r.words < MIN_WORDS) { emptyAt.push([width, r.words]); return; }
    if (r.overflowX) add('P0', 'render-overflow-x', `Page scrolls sideways${at}. Something is wider than the viewport.`);
    // Text on a picture is measured against its pixels (render-image-contrast);
    // the colour walk only sees the page fill behind the picture.
    const onPicture = new Set(((r.extra && r.extra.overImage) || []).map((c) => c.text));
    const flat = (kinds.contrast ? r.lowContrast : []).filter((c) => !onPicture.has(c.text));
    for (const c of flat.slice(0, width === 1280 ? 6 : 3)) {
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

    // Checks after Impeccable's rendered rules (full mode only).
    const x = r.extra;
    if (x) {
      for (const c of x.covered.slice(0, width === 1280 ? 3 : 2)) {
        // An app screen mock often lays a tab bar over its list on purpose.
        add(type === 'mobile-app' ? 'P2' : 'P1', 'render-covered', `Text covered by another element${at}: “${c.text}” sits under ${c.by}. Move the layer or give the text room.`);
      }
      if (x.hidden.length) {
        add(x.hidden.length >= 2 ? 'P1' : 'P2', 'render-hidden-content', `${x.hidden.length} block(s) of text still invisible after scrolling the page${at} (first: “${x.hidden[0]}”). Content must be visible by default; an entrance animation that fails leaves it hidden.`);
      }
      if (width === 1280) {
        if (x.broken) add('P1', 'broken-image', `${x.broken} image(s) failed to load. Fix the source or remove the image.`);
        for (const s of x.imageHidden.slice(0, 2)) add('P2', 'render-image-hidden', `An image (${s}) is almost entirely covered by an opaque layer. Lighten the overlay or drop the image.`);
        const hi = x.hierarchy;
        if (hi && hi.h1 && hi.h1 / hi.body < 1.6) add('P2', 'type-flat-hierarchy', `The main heading (${hi.h1}px) is barely larger than body text (${hi.body}px). Give headings a clear step up in size or weight.`);
        else if (hi && hi.h2 && hi.h2 / hi.body < 1.15) add('P2', 'type-flat-hierarchy', `Section headings (${hi.h2}px) are close to body size (${hi.body}px). Make the step obvious.`);
        if (x.tightLines >= 2) add('P2', 'type-line-height', `${x.tightLines} paragraphs with line height under 1.3. Body text reads best around 1.5.`);
        if (x.capsBody) add('P2', 'type-all-caps', `${x.capsBody} long passage(s) set in capitals. Keep uppercase for short labels.`);
        if (x.wideTrack) add('P2', 'type-tracking', `${x.wideTrack} paragraph(s) with wide letter spacing. Keep body text at the font's own spacing.`);
        if (x.crushedHead) add('P2', 'type-tracking', `${x.crushedHead} heading(s) with letter spacing tighter than -0.05em. Letters start to touch; loosen it.`);
        if (x.longLines) add('P2', 'render-line-length', `${x.longLines} paragraph(s) wider than about 85 characters a line. Cap text columns near 65–75 characters (max-width: 65ch).`);
        if (x.cramped.length) add('P2', 'render-cramped', `${x.cramped.length} button(s) or framed link(s) with their label against the edge (“${x.cramped[0]}”). Give controls at least 8px of side padding.`);
        if (x.smallTargets && x.smallTargets.length) add('P1', 'render-tap-target', `${x.smallTargets.length} control(s) under 24×24px${at} (${x.smallTargets[0]}). Pointer targets want to be 44×44px; 24px is the floor.`);
        if (x.headingGaps >= 2) add('P2', 'render-heading-spacing', `${x.headingGaps} heading(s) sit closer to the block above than to their own content. More space above a heading than below it.`);
        if (x.nested.depth >= 3) add('P1', 'tell-nested-cards', `Cards nested ${x.nested.depth} deep. Flatten: use spacing, type and rules instead of boxes inside boxes.`);
        else if (x.nested.count) add('P2', 'tell-nested-cards', `${x.nested.count} framed box(es) inside other framed boxes. One container level is usually enough.`);
      }
    }
    for (const c of (r.overImage || [])) {
      add(c.ratio < c.need - 1 ? 'P0' : 'P1', 'render-image-contrast',
        `Text over an image reads at ${c.ratio}:1 across part of its area (needs ${c.need}): “${c.text}”. Element: ${c.sel}. Put a solid panel or a scrim behind it, or move it off the picture.`);
    }
    if (width === 1280 && r.errors && r.errors.length) {
      add('P1', 'render-js-error', `The page threw ${r.errors.length} script error(s) on load (${r.errors[0]}). Broken scripts can hide content or controls.`);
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

  // One finding for an empty render, naming every width where it happened.
  if (emptyAt.length) {
    const where = emptyAt.length === 3 ? 'at every width' : 'at ' + emptyAt.map(([w]) => w + 'px').join(', ');
    add('P0', 'render-empty', `Only ${Math.min(...emptyAt.map(([, n]) => n))} words of visible text render ${where}. Check for an unclosed <style>/<script>, content hidden at that width, or content that never made it into the document.`);
  }
  console.log(JSON.stringify({ ok: true, findings, ground: result.ground }));
} catch (e) {
  if (browser) await browser.close().catch(() => {});
  console.log(JSON.stringify({ ok: false, why: String(e.message).slice(0, 200), findings: [] }));
}
