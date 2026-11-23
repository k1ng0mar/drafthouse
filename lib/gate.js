'use strict';
/*
 * The Drafthouse gate: check an artifact BEFORE it reaches the canvas.
 *
 * Stitch's stated recipe, made enforceable:
 *   1. System before screens   → token contrast pairs verified (WCAG)
 *   2. Active restraint        → gradients / heavy shadows / badge noise flagged
 *   3. Domain-specific content → placeholder content is a P0, not a style note
 *   4. Check the render        → scripts/gate-render.mjs (headless Chrome), optional
 *
 * Zero dependencies in the static pass. Rendered pass needs playwright-core +
 * a Chromium browser; when missing, the gate degrades to static-only and says so.
 */

function parseHex(c) {
  const m = /^#([0-9a-f]{3,8})$/i.exec((c || '').trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  if (h.length !== 6) return null;
  const v = parseInt(h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg, bg) {
  const f = parseHex(fg), b = parseHex(bg);
  if (!f || !b) return null;
  const l1 = luminance(f), l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const PLACEHOLDER_RE = /lorem ipsum|acme corp|acme,? inc|john doe|jane doe|sarah johnson|northwind|placehold\.(co|it)|picsum\.photos|pravatar|source\.unsplash|via\.placeholder|example\.com/i;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2700}-\u{27BF}]/u;

function visibleText(html) {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ');
}

/**
 * Static gate. Returns { pass, findings, checked }.
 * findings: [{severity: 'P0'|'P1', rule, message}]
 */
function checkStatic(html, system) {
  const findings = [];
  const add = (severity, rule, message) => findings.push({ severity, rule, message });
  const t = (system && system.tokens) || {};
  const c = t.colors || {};

  // 1. System before screens: verify the declared token pairs actually pass AA.
  const pairs = [
    ['body text / background', c.text, c.background],
    ['muted text / background', c.muted, c.background],
    ['body text / surface', c.text, c.surface],
    ['accent label / accent', c.accentText, c.accent],
  ];
  for (const [label, fg, bg] of pairs) {
    if (!fg || !bg) continue;
    const ratio = contrast(fg, bg);
    if (ratio != null && ratio < 4.5) {
      add('P0', 'token-contrast',
        `Design system pair ${label} (${fg} on ${bg}) is ${ratio.toFixed(2)}:1 — below WCAG AA 4.5:1. Fix the system or the usage.`);
    }
  }

  // 2. Active restraint.
  const gradients = (html.match(/(linear|radial|conic)-gradient\(/gi) || []).length;
  if (gradients > 0) {
    add(gradients > 3 ? 'P0' : 'P1', 'restraint-gradients',
      `${gradients} gradient(s) found. Flat colour from the system instead; gradients only where they belong to a scene.`);
  }
  const shadows = html.match(/box-shadow\s*:[^;}]*/gi) || [];
  const heavy = shadows.filter((s) => {
    const nums = (s.match(/-?\d+(\.\d+)?px/g) || []).map(Number);
    const blur = nums[2] || 0;
    return blur >= 40 || (s.match(/,/g) || []).length >= 2 && blur >= 24;
  });
  if (heavy.length) {
    add('P1', 'restraint-shadows', `${heavy.length} heavy drop shadow(s) (blur ≥ 40px). Shadows only on things that float.`);
  }

  // 3. Domain-specific content: placeholders are a hard fail.
  const text = visibleText(html);
  const ph = text.match(new RegExp(PLACEHOLDER_RE.source, 'gi'));
  if (ph) add('P0', 'placeholder-content', `Placeholder content in output (${[...new Set(ph.map((p) => p.toLowerCase()))].join(', ')}). Write real copy for the brief.`);
  const phAssets = html.match(/picsum|placehold|pravatar|source\.unsplash/gi);
  if (phAssets) add('P0', 'placeholder-assets', `Placeholder image service referenced (${phAssets.length}×). Use real assets or a designed field.`);

  const emoji = text.match(new RegExp(EMOJI_RE.source, 'gu')) || [];
  if (emoji.length > 2) add('P1', 'restraint-emoji', `${emoji.length} emoji in interface copy. Use words or one icon set.`);

  // 4. Baseline document hygiene.
  if (!/<meta\s+name=["']viewport["']/i.test(html)) add('P1', 'meta-viewport', 'No viewport meta tag — mobile rendering will break.');
  if (!/<html[^>]*\slang=/i.test(html)) add('P1', 'html-lang', 'No lang attribute on <html>.');
  if (!/<title>[^<]{3,}<\/title>/i.test(html)) add('P1', 'doc-title', 'Missing or empty <title>.');
  const cdn = html.match(/<script[^>]+src=["'][^"]*(unpkg|cdn\.jsdelivr|cdn\.tailwindcss)[^"']*/gi) || [];
  if (cdn.length) add('P1', 'framework-cdn', `Framework loaded from a CDN (${cdn.length} script tag(s)). Artifact should be self-contained.`);

  return { pass: !findings.some((f) => f.severity === 'P0'), findings, checked: ['static'] };
}

/**
 * Run the rendered gate via scripts/gate-render.mjs (headless Chrome).
 * Returns { findings, ok:boolean, why? } — null findings if unavailable.
 */
function checkRendered(html, opts = {}) {
  const { spawn } = require('child_process');
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  return new Promise((resolve) => {
    const tmp = path.join(os.tmpdir(), 'dh-gate-' + Date.now() + '.html');
    fs.writeFileSync(tmp, html);
    const script = path.join(__dirname, '..', 'scripts', 'gate-render.mjs');
    const child = spawn(process.execPath, [script, tmp], {
      timeout: opts.timeout || 25000,
      env: process.env,
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => { fs.unlinkSync(tmp); resolve({ ok: false, why: 'render gate could not start', findings: [] }); });
    child.on('close', (code) => {
      fs.unlinkSync(tmp);
      if (code !== 0) return resolve({ ok: false, why: 'render gate exited ' + code, findings: [] });
      try { resolve(JSON.parse(out)); }
      catch { resolve({ ok: false, why: 'render gate returned no JSON', findings: [] }); }
    });
  });
}

/** Full gate: static always, rendered when the environment allows. */
async function run(html, system) {
  const stat = checkStatic(html, system);
  let rendered = null;
  try { rendered = await checkRendered(html); } catch { rendered = { ok: false, why: 'error', findings: [] }; }
  const findings = stat.findings.slice();
  if (rendered && rendered.ok) {
    findings.push(...rendered.findings);
  }
  const pass = !findings.some((f) => f.severity === 'P0');
  return {
    pass,
    findings,
    modes: rendered && rendered.ok ? ['static', 'rendered'] : ['static'],
    ...(rendered && !rendered.ok && rendered.why ? { renderedNote: rendered.why } : {}),
  };
}

/** One-line human summary of a gate report. */
function summarize(report) {
  if (!report) return '';
  const p0 = report.findings.filter((f) => f.severity === 'P0').length;
  const p1 = report.findings.length - p0;
  if (report.pass && report.findings.length === 0) return `Gate clean (${report.modes.join('+')})`;
  if (report.pass) return `Gate pass — ${p1} note${p1 === 1 ? '' : 's'} (${report.modes.join('+')})`;
  return `Gate: ${p0} must-fix, ${p1} note${p1 === 1 ? '' : 's'}`;
}

module.exports = { run, checkStatic, checkRendered, summarize, contrast };
