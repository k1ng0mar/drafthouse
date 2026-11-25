#!/usr/bin/env node
/*
 * Export renderer: headless Chromium turns a design into a PDF, or into the
 * pieces of a PPTX (one background image per slide plus the text boxes that
 * sit on it).
 *
 *   node scripts/export-render.mjs <job.json>
 *
 * job: { html, mode: 'pdf' | 'slides', type, out }
 *   pdf    → writes <out>/design.pdf
 *   slides → writes <out>/slide-N.jpg and prints { slides: [{ file, boxes }] }
 * Prints one JSON line: { ok, ... } or { ok: false, why }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { findPlaywright, launchGuarded } from './pw.mjs';

const SLIDE_W = 1920;
const SLIDE_H = 1080;

const out = (o) => { console.log(JSON.stringify(o)); process.exit(0); };

const jobFile = process.argv[2];
if (!jobFile) out({ ok: false, why: 'no job file' });
const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
const pw = findPlaywright();
if (!pw) out({ ok: false, why: 'playwright-core is not installed. Run npm install in the studio folder.' });

let render = null;
try {
  // Remote https images load as they do on the canvas; the guard proxy keeps
  // every request off this machine and the local network.
  render = await launchGuarded(pw);
  const { browser } = render;
  const isSlides = job.mode === 'slides' || job.type === 'slides';
  const width = isSlides ? SLIDE_W : job.type === 'mobile-app' ? 430 : 1280;
  const page = await browser.newPage({ viewport: { width, height: isSlides ? SLIDE_H : 900 }, deviceScaleFactor: 1 });
  await render.lock(page);
  // A slow remote image must not sink the export: render what has arrived.
  await page.setContent(job.html, { waitUntil: 'load', timeout: 30000 }).catch((e) => { if (!/timeout/i.test(e.message)) throw e; });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(300);
  // Scroll-triggered reveals would export as blank: show everything.
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important}[data-reveal],.reveal,.fade-in{opacity:1!important;transform:none!important}' });

  // Mark slide frames: [data-slide] if the model tagged them, else 16:9 blocks
  // that span the viewport.
  const slideCount = await page.evaluate(({ W }) => {
    let slides = [...document.querySelectorAll('[data-slide]')];
    if (!slides.length) {
      const all = [...document.body.querySelectorAll('section, div, article, main > *')];
      slides = all.filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < W * 0.85 || r.height < 300) return false;
        const ratio = r.width / r.height;
        if (ratio < 1.6 || ratio > 1.95) return false;
        // Outermost match only: a slide's inner wrapper is not a second slide.
        let p = el.parentElement;
        while (p && p !== document.body) {
          const pr = p.getBoundingClientRect();
          const pratio = pr.width / Math.max(1, pr.height);
          if (pr.width >= W * 0.85 && pratio >= 1.6 && pratio <= 1.95) return false;
          p = p.parentElement;
        }
        return true;
      });
    }
    slides.forEach((el, i) => el.setAttribute('data-dh-slide', String(i)));
    return slides.length;
  }, { W: SLIDE_W });

  // Fit every slide frame to exactly 1920×1080. The wrappers around the slides
  // keep their styling but lose padding, margins and gaps, which would
  // otherwise push slides across page boundaries or skew the PPTX geometry.
  async function normalizeSlides(pg) {
    await pg.evaluate(({ W, H }) => {
      const slides = [...document.querySelectorAll('[data-dh-slide]')];
      const keep = new Set();
      for (const s of slides) for (let n = s; n && n !== document.documentElement; n = n.parentElement) keep.add(n);
      for (const n of keep) {
        if (n.hasAttribute('data-dh-slide')) continue;
        for (const k of n.children) if (!keep.has(k) && !/^(SCRIPT|STYLE|LINK)$/.test(k.tagName)) k.style.setProperty('display', 'none', 'important');
        for (const [prop, v] of [['padding', '0'], ['margin', '0'], ['gap', '0'], ['display', 'block'], ['min-height', '0'], ['max-width', 'none'], ['width', 'auto'], ['height', 'auto'], ['overflow', 'visible'], ['transform', 'none']]) n.style.setProperty(prop, v, 'important');
      }
      slides.forEach((s, i) => {
        for (const [prop, v] of [['width', W + 'px'], ['max-width', 'none'], ['height', H + 'px'], ['min-height', '0'], ['margin', '0'], ['overflow', 'hidden'], ['box-sizing', 'border-box'], ['break-inside', 'avoid'], ['break-before', 'auto'], ['break-after', i < slides.length - 1 ? 'page' : 'auto']]) s.style.setProperty(prop, v, 'important');
      });
    }, { W: SLIDE_W, H: SLIDE_H });
    await pg.waitForTimeout(150);
  }

  if (job.mode === 'pdf') {
    const file = path.join(job.out, 'design.pdf');
    if (slideCount) {
      await normalizeSlides(page);
      await page.addStyleTag({ content: `@page{size:${SLIDE_W}px ${SLIDE_H}px;margin:0}` });
      await page.emulateMedia({ media: 'screen' });
      await page.pdf({ path: file, printBackground: true, preferCSSPageSize: true });
    } else if (job.type === 'one-pager') {
      // Printable documents keep their own print rules and page size.
      await page.pdf({ path: file, printBackground: true, preferCSSPageSize: true, format: 'A4', margin: { top: '0', bottom: '0', left: '0', right: '0' } });
    } else {
      // Screens: one tall page that looks exactly like the canvas.
      await page.emulateMedia({ media: 'screen' });
      const h = await page.evaluate(() => Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)));
      await page.pdf({ path: file, printBackground: true, width: width + 'px', height: Math.min(h, 19000) + 'px', margin: { top: '0', bottom: '0', left: '0', right: '0' } });
    }
    await render.close();
    out({ ok: true, file, pages: slideCount || 1 });
  }

  // ---- slides: background image + text boxes per slide ----
  if (slideCount) await normalizeSlides(page);
  const frames = slideCount ? slideCount : 1;
  const slides = [];
  for (let i = 0; i < frames; i++) {
    const info = await page.evaluate(({ i, has, W, H }) => {
      const el = has ? document.querySelector(`[data-dh-slide="${i}"]`) : document.body;
      el.scrollIntoView({ block: 'start' });
      const frame = has ? el.getBoundingClientRect() : { left: 0, top: 0, width: W, height: H };
      const sx = W / frame.width;
      const sy = H / frame.height;
      // Leaf text blocks: elements that hold text directly and have no block children.
      const boxes = [];
      const hidden = [];
      const blockish = (cs) => !/^inline/.test(cs.display) || cs.display === 'inline-block' || cs.display === 'inline-flex';
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
      const seen = new Set();
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (seen.has(node) || /^(SCRIPT|STYLE|SVG|svg|NOSCRIPT|TEMPLATE)$/.test(node.tagName)) continue;
        const cs = getComputedStyle(node);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        if (!blockish(cs)) continue;
        const kids = [...node.children];
        const hasBlockChild = kids.some((k) => { const kc = getComputedStyle(k); return blockish(kc) && kc.display !== 'none' && (k.textContent || '').trim(); });
        const text = (node.innerText || '').trim();
        if (!text || hasBlockChild) continue;
        if (node.closest('svg')) continue;
        const r = node.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        if (r.bottom < frame.top || r.top > frame.top + frame.height) continue;
        // Runs: each text node with its parent's style, so bold words stay bold.
        const runs = [];
        // Elements too, so a <br> becomes a line break in the text box.
        const tw = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
        while (tw.nextNode()) {
          const t = tw.currentNode;
          if (t.nodeType === 1) {
            if (t.tagName === 'BR' && runs.length) runs[runs.length - 1].text += '\n';
            continue;
          }
          const p = t.parentElement;
          if (!p || !t.textContent.trim() && !/\s/.test(t.textContent)) continue;
          const ps = getComputedStyle(p);
          if (ps.display === 'none' || ps.visibility === 'hidden' || Number(ps.opacity) === 0) continue;
          let s = t.textContent.replace(/\s+/g, ' ');
          if (ps.textTransform === 'uppercase') s = s.toUpperCase();
          else if (ps.textTransform === 'lowercase') s = s.toLowerCase();
          const size = parseFloat(ps.fontSize) * sy;
          runs.push({
            text: s, size,
            color: ps.color,
            font: ps.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
            bold: Number(ps.fontWeight) >= 600,
            italic: ps.fontStyle === 'italic',
            underline: /underline/.test(ps.textDecorationLine),
            letterSpacing: ps.letterSpacing === 'normal' ? 0 : parseFloat(ps.letterSpacing) * sy,
          });
        }
        if (!runs.length) continue;
        runs[0].text = runs[0].text.replace(/^\s+/, '');
        runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, '');
        const lh = cs.lineHeight === 'normal' ? null : parseFloat(cs.lineHeight) * sy;
        boxes.push({
          x: (r.left - frame.left) * sx, y: (r.top - frame.top) * sy,
          w: r.width * sx, h: r.height * sy,
          align: cs.textAlign, lineHeight: lh,
          bullet: cs.display === 'list-item' && cs.listStyleType !== 'none' ? (cs.listStyleType === 'decimal' ? null : '•') : null,
          runs,
        });
        node.querySelectorAll('*').forEach((k) => seen.add(k));
        hidden.push(node);
      }
      // Hide the text for the background: transparent fill keeps layout identical.
      for (const n of hidden) {
        n.dataset.dhPrevStyle = n.getAttribute('style') || '';
        n.style.setProperty('color', 'transparent', 'important');
        n.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
        n.style.setProperty('text-shadow', 'none', 'important');
        n.querySelectorAll('*').forEach((k) => {
          k.dataset.dhPrevStyle = k.getAttribute('style') || '';
          k.style.setProperty('color', 'transparent', 'important');
          k.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
        });
      }
      const fr = el.getBoundingClientRect();
      return { boxes, clip: has ? { x: fr.left + window.scrollX, y: fr.top + window.scrollY, width: fr.width, height: fr.height } : null };
    }, { i, has: slideCount > 0, W: SLIDE_W, H: SLIDE_H });

    const file = path.join(job.out, `slide-${i + 1}.jpg`);
    if (info.clip) await page.screenshot({ path: file, type: 'jpeg', quality: 88, clip: info.clip, fullPage: true });
    else await page.screenshot({ path: file, type: 'jpeg', quality: 88 });
    // Restore the text before the next slide's walk.
    await page.evaluate(() => {
      document.querySelectorAll('[data-dh-prev-style]').forEach((n) => {
        const prev = n.dataset.dhPrevStyle;
        if (prev) n.setAttribute('style', prev); else n.removeAttribute('style');
        delete n.dataset.dhPrevStyle;
      });
    });
    slides.push({ file, boxes: info.boxes });
  }
  await render.close();
  out({ ok: true, slides, detected: slideCount });
} catch (e) {
  try { if (render) await render.close(); } catch {}
  out({ ok: false, why: String(e && e.message || e).slice(0, 300) });
}
