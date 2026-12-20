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

// Colour maths has one owner, lib/oklch.js. parseHex accepts #rgb, #rrggbb and
// the alpha forms #rgba / #rrggbbaa (alpha ignored), so tokens written with
// alpha are still checked instead of silently skipped.
const oklch = require('./oklch');
function parseHex(c) {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(c || '').trim());
  if (!m) return null;
  let h = m[1];
  if (h.length <= 4) h = h.slice(0, 3).split('').map((x) => x + x).join('');
  return oklch.hexToRgb(h.slice(0, 6));
}
const toHex = (rgb) => oklch.rgbToHex(rgb);
function contrast(fg, bg) {
  const f = parseHex(fg), b = parseHex(bg);
  return f && b ? oklch.contrast(toHex(f), toHex(b)) : null;
}

/**
 * Every CSS rule block in the document's <style> elements, whitespace-trimmed.
 * Matching only inside <style> keeps this linear: running the rule regex over
 * the whole page backtracks across the body text (15 s on a 100 KB page).
 */
let lastCss = { html: null, blocks: [] };
function cssBlocksOf(html) {
  if (lastCss.html === html) return lastCss.blocks;
  const blocks = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)(?:<\/style\s*>|$)/gi;
  let m;
  while ((m = styleRe.exec(html))) {
    const ruleRe = /([^{}]*)\{([^{}]*)\}/g;
    let r;
    while ((r = ruleRe.exec(m[1]))) blocks.push(`${r[1].trim()}{${r[2]}}`);
  }
  lastCss = { html, blocks };
  return blocks;
}

/** Is this a "milk" ground: pale, warm, low-chroma — the AI-default cream. */
function isCream(hex) {
  const rgb = parseHex(hex || '');
  if (!rgb) return false;
  // Near-white with a trace of warmth is white, not cream: HSL saturation
  // explodes near white, so require real chroma in OKLCH first.
  const lch = oklch.hexToOklch(toHex(rgb));
  if (!lch || lch.c < 0.012) return false;
  const [r, g, bl] = rgb.map((v) => v / 255);
  const max = Math.max(r, g, bl), min = Math.min(r, g, bl);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max !== min) {
    const d = max - min;
    h = (max === r ? ((g - bl) / d) % 6 : max === g ? (bl - r) / d + 2 : (r - g) / d + 4) * 60;
    h = (h + 360) % 360;
  }
  return l > 0.85 && s > 0.10 && h >= 25 && h <= 70;
}

const PLACEHOLDER_RE = /lorem ipsum|acme corp|acme,? inc|john doe|jane doe|sarah johnson|northwind|placehold\.(co|it)|picsum\.photos|pravatar|source\.unsplash|via\.placeholder|example\.com/i;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}]/u;
const typography = require('./typography');
const profile = require('./profile');
const props = require('./props');
const knobs = require('./knobs');
const floor = require('./floor');

/** Types where a residual tell is a defect rather than a note. */
const PROPS_EXPECTED = new Set(['website', 'web-app', 'dashboard', 'one-pager']);

const BINDING_TELLS = new Set(['website', 'one-pager', 'social', 'slides', 'dashboard', 'mobile-app', 'web-app']);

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
/**
 * Tells bind where a person will actually look at the result. A leftover
 * eyebrow, status dot or pill is not a note on a marketing page — it is the
 * defect the studio exists to prevent, so it blocks the ship.
 */
function applyBinding(findings, type) {
  if (!BINDING_TELLS.has(type)) return findings;
  for (const f of findings) {
    if (f.severity === 'P1' && f.rule.startsWith('tell-')) {
      f.severity = 'P0';
      f.binding = true;
      f.message += ' (Blocks ship on this artifact type.)';
    }
  }
  return findings;
}

/**
 * The layers of a box-shadow value, each with its blur in px. The colour may
 * come first or last, as a name, hex or function; offsets may be a unitless 0.
 */
function shadowLayers(value) {
  const layers = [];
  let depth = 0;
  let cur = '';
  for (const ch of String(value).replace(/!important/i, '')) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { layers.push(cur); cur = ''; } else cur += ch;
  }
  layers.push(cur);
  return layers.map((layer) => {
    // Drop colour functions and var() (nested parens included), then hex colours.
    let t = layer;
    for (let k = 0; k < 4 && /\w+\([^()]*\)/.test(t); k++) t = t.replace(/[\w-]+\([^()]*\)/g, ' ');
    t = t.replace(/#[0-9a-f]{3,8}\b/gi, ' ');
    const lens = t.trim().split(/\s+/)
      .map((tok) => tok.match(/^(-?\d*\.?\d+)(px|rem|em)?$/i))
      .filter(Boolean)
      .map((m) => parseFloat(m[1]) * (m[2] && /r?em/i.test(m[2]) ? 16 : 1));
    return {
      x: lens[0] || 0,
      y: lens[1] || 0,
      blur: lens.length >= 3 ? lens[2] : 0,
      inset: /\binset\b/i.test(layer),
    };
  });
}

/* ---- colours outside the design system ----
 * The ground check (palette-drift) only sees the page background. These see
 * every hex colour the page's CSS writes. A colour within a small OKLab
 * distance of a token is a near miss and is snapped onto the token with no
 * model call; anything further is reported. SVG artwork may use its own
 * colours, and pure black and white are always allowed.
 */
const NEAR_MISS = 3.5; // OKLab distance x100; ~ the smallest step people notice side by side
const HEX_RE = /(?<!url\(\s*)#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z_-])/gi;

function systemPalette(system) {
  const out = new Set();
  const add = (v) => { const rgb = parseHex(v); if (rgb) out.add(toHex(rgb).toLowerCase()); };
  for (const v of Object.values(((system || {}).tokens || {}).colors || {})) add(v);
  for (const v of Object.values(((system || {}).palette || {}).tokens || {})) add(v);
  return [...out];
}

/** Apply fn to the CSS a page writes outside SVG artwork: <style> blocks and style attributes. */
function mapPageCss(html, fn) {
  return String(html || '').split(/(<svg\b[\s\S]*?<\/svg\s*>)/i).map((part, i) => {
    if (i % 2) return part; // inside an <svg>
    return part
      .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>|$)/gi, (_, a, css, b) => a + fn(css) + b)
      .replace(/(\sstyle\s*=\s*")([^"]*)(")/gi, (_, a, css, b) => a + fn(css) + b);
  }).join('');
}

/** Every off-system colour in the page CSS: { hex, nearest, d } (d = OKLab distance x100). */
function offSystemColours(html, system) {
  const palette = systemPalette(system);
  if (palette.length < 3) return [];
  const seen = new Map();
  mapPageCss(html, (css) => {
    for (const m of css.matchAll(HEX_RE)) {
      const hex = toHex(parseHex('#' + m[1])).toLowerCase();
      if (seen.has(hex) || palette.includes(hex) || hex === '#ffffff' || hex === '#000000') continue;
      let nearest = null;
      let d = Infinity;
      for (const p of palette) { const e = oklch.deltaE(hex, p); if (e < d) { d = e; nearest = p; } }
      seen.set(hex, { hex, nearest, d });
    }
    return css;
  });
  return [...seen.values()];
}

/** Snap near-miss colours onto their tokens. Returns { html, changed, changes:[{from,to}] }. */
function autoFixTokens(html, system) {
  const near = new Map(offSystemColours(html, system).filter((c) => c.d < NEAR_MISS).map((c) => [c.hex, c.nearest]));
  if (!near.size) return { html, changed: false, changes: [] };
  const swap = (css) => css.replace(HEX_RE, (m, h) => near.get(toHex(parseHex('#' + h)).toLowerCase()) || m);
  // Knob defaults name the same colours: keep the slider's reset value in step.
  const out = mapPageCss(html, swap)
    .replace(/(<script\b[^>]*id=["']dh-knobs["'][^>]*>)([\s\S]*?)(<\/script>)/i, (_, a, json, b) => a + swap(json) + b);
  return { html: out, changed: out !== html, changes: [...near].map(([from, to]) => ({ from, to })) };
}

/** Rules a design may mark as deliberate (see ignoredRules). Taste, not access or honesty. */
const IGNORABLE = (rule) => (floor.BANS.has(rule) ? false
  : /^floor-/.test(rule)
  || (/^(?:tell-|type-|motion-)/.test(rule) && !['tell-invented-stat'].includes(rule))
  || ['restraint-gradients', 'restraint-shadows', 'copy-em-dash', 'copy-theater', 'copy-forced-contrast',
    'render-line-length', 'render-heading-spacing', 'render-cramped', 'render-image-hidden'].includes(rule));

/**
 * Rules this design does on purpose. Any element may carry
 * data-dh-ignore="rule-a rule-b"; the gate then skips those rules for the
 * whole document (most rules count page-wide, so per-element scoping would
 * promise more than it can keep). Only taste rules can be skipped: contrast,
 * overflow, placeholders, structure and invented numbers always apply.
 */
function ignoredRules(html, extra = []) {
  const out = new Set();
  for (const m of String(html || '').matchAll(/\bdata-dh-ignore\s*=\s*["']([^"']*)["']/gi)) {
    for (const r of m[1].split(/[\s,]+/)) if (r && IGNORABLE(r)) out.add(r);
  }
  // Rules the studio recorded for this project survive a rewrite that drops
  // the attribute, and cannot be granted by a generated document alone.
  for (const r of extra || []) if (r && IGNORABLE(r)) out.add(r);
  return out;
}

/** Remove deliberate-rule attributes the studio did not authorise. */
function sanitizeIgnored(html, allowed) {
  const allow = new Set((allowed || []).filter((r) => r && IGNORABLE(r)));
  return String(html || '').replace(/(\sdata-dh-ignore\s*=\s*)(["'])([^"']*)\2/gi, (m, lead, q, val) => {
    const kept = val.split(/[\s,]+/).filter((r) => r && allow.has(r));
    return kept.length ? `${lead}${q}${kept.join(' ')}${q}` : '';
  });
}

/** Add a rule to the document's data-dh-ignore list (on <body>). */
function markIgnored(html, rule) {
  const m = String(html || '').match(/<body\b([^>]*)>/i);
  if (!m || !IGNORABLE(rule)) return html;
  const cur = m[1].match(/\sdata-dh-ignore\s*=\s*(["'])([^"']*)\1/i);
  let attrs;
  if (cur) {
    const set = new Set(cur[2].split(/[\s,]+/).filter(Boolean));
    set.add(rule);
    attrs = m[1].replace(cur[0], ` data-dh-ignore="${[...set].join(' ')}"`);
  } else attrs = `${m[1]} data-dh-ignore="${rule}"`;
  return html.replace(m[0], () => `<body${attrs}>`);
}

/** Drop findings the document marked as deliberate; returns { kept, ignored }. */
function dropIgnored(findings, html, extra = []) {
  const skip = ignoredRules(html, extra);
  if (!skip.size) return { kept: findings, ignored: [] };
  const ignored = new Set();
  const kept = findings.filter((f) => (skip.has(f.rule) ? (ignored.add(f.rule), false) : true));
  return { kept, ignored: [...ignored] };
}

function checkStatic(html, system, opts = {}) {
  const type = opts.type || null;
  const findings = [];
  const add = (severity, rule, message) => findings.push({ severity, rule, message });
  const t = (system && system.tokens) || {};
  const c = t.colors || {};
  const textOnly = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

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
      const alt = compliantColor(fg, bg, 4.5);
      add('P0', 'token-contrast',
        `Design system pair ${label} (${fg} on ${bg}) is ${ratio.toFixed(2)}:1 — below WCAG AA 4.5:1. ${alt ? `Use ${alt} instead of ${fg} for that role (keeps the hue, reaches AA).` : 'Fix the system or the usage.'}`);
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
    const layers = shadowLayers(s.slice(s.indexOf(':') + 1));
    const blur = Math.max(0, ...layers.map((l) => l.blur));
    return blur >= 40 || (layers.length >= 3 && blur >= 24);
  });
  if (heavy.length) {
    add('P1', 'restraint-shadows', `${heavy.length} heavy drop shadow(s) (blur ≥ 40px). Shadows only on things that float.`);
  }

  // 3. Domain-specific content: placeholders are a hard fail.
  const text = visibleText(html);
  const ph = text.match(new RegExp(PLACEHOLDER_RE.source, 'gi'));
  if (ph) add('P0', 'placeholder-content', `Placeholder content in output (${[...new Set(ph.map((p) => p.toLowerCase()))].join(', ')}). Write real copy for the brief.`);
  // Host-anchored: the bare word "placeholder" (form attributes, class names,
  // copy) is not an image service and must never block a design.
  const phAssets = html.match(/picsum\.photos|placehold\.(?:co|it)|via\.placeholder\.com|\bplaceholder\.com|pravatar\.cc|source\.unsplash\.com/gi);
  if (phAssets) add('P0', 'placeholder-assets', `Placeholder image service referenced (${phAssets.length}×: ${[...new Set(phAssets.map((p) => p.toLowerCase()))].join(', ')}). Use real assets or a designed field.`);

  const emoji = text.match(new RegExp(EMOJI_RE.source, 'gu')) || [];
  if (emoji.length > 2) add('P1', 'restraint-emoji', `${emoji.length} emoji in interface copy. Use words or one icon set.`);

  // 3.5 AI tells — patterns that read as machine-made at a glance.
  // P0 = unambiguous tells; P1 = overuse / strong habit markers; P2 = style note.
  const cssBlocks = cssBlocksOf(html);
  const headings = html.match(/<h[1-3][^>]*>[\s\S]*?<\/h[1-3]>/gi) || [];
  const headingText = headings.map((h) => h.replace(/<[^>]+>/g, ' ')).join(' ');

  const sparkle = (text.match(/[\u2726\u2727\u2728\u2733\u2734\u274B]/gu) || []).length
    + (html.match(/class="[^"]*sparkle[^"]*"/gi) || []).length;
  if (sparkle) add('P0', 'tell-sparkle', `${sparkle} sparkle icon(s). Sparkles read as AI decoration — none.`);

  const dotSep = headingText.match(/[\w)]\s*[·•‧⋅]\s*[\w(]/g) || [];
  if (dotSep.length) add('P0', 'tell-dots', `${dotSep.length} separator dot(s) inside headings ("A · B"). Headlines don't need interpuncts.`);

  const grain = (html.match(/feTurbulence|fractalNoise/gi) || []).length
    + (html.match(/class="[^"]*(?:grain|noise)[^"]*"/i) || []).length;
  if (grain) add('P0', 'tell-grain', 'Grain/noise texture overlay detected. Film grain is a stock AI tell — flat colour instead.');

  const pulseBlocks = cssBlocks.filter((b) => /animation[^;]*\bpulse/i.test(b) && /border-radius\s*:\s*50%/.test(b));
  if (pulseBlocks.length) add('P1', 'tell-pulse-dot', `${pulseBlocks.length} pulsing dot(s). The breathing status dot is an AI habit — status can be static.`);

  // The status dot itself is the tell, animated or not: a small green circle
  // stuck in front of the word "Live". Decide the severity by artifact type —
  // on a dashboard it is a control, on a landing page it is decoration.
  const dotGlyph = /●|◉/.test(html);
  const liveWord = /\b(live|online|active now|available now|open now|currently open)\b/i.test(textOnly);
  const dotClassPair = /class="[^"]*(?:live|status|online)[^"]*"[\s\S]{0,260}class="[^"]*\bdot\b/i.test(html)
    || /class="[^"]*\bdot\b[^"]*"[\s\S]{0,260}class="[^"]*(?:live|status|online)[^"]*"/i.test(html);
  const cssText = cssBlocks.join('\n');
  const greenDot = /(?:#22c55e|#16a34a|#10b981|#34d399|#4ade80|#15803d|#86efac)/i.test(cssText)
    && /width\s*:\s*[4-9]px[^}]*border-radius\s*:\s*50%/i.test(cssText);
  const statusDot = (dotGlyph && liveWord) || dotClassPair || (greenDot && liveWord);
  if (statusDot) {
    const marketingUI = !type || ['website', 'one-pager', 'slides', 'social'].includes(type);
    add(marketingUI ? 'P1' : 'P2', 'tell-status-dot',
      marketingUI
        ? 'A live/status dot (small green circle + "Live") is a SaaS-template tell on a marketing page. Say the status in words, or drop it.'
        : 'Status dot present. Legitimate in an app UI, but keep it static — no pulse — and never on marketing copy.');
  }

  const glowBlobs = (html.match(/filter\s*:\s*blur\((?:[6-9]\d|\d{3,})px\)/gi) || []).length;
  if (glowBlobs) add('P1', 'tell-glow', `${glowBlobs} soft glow blob(s) (blur ≥ 60px). The blurred colour blob behind the hero is an AI tell.`);

  const fadeScroll = (html.match(/IntersectionObserver/g) || []).length
    + (html.match(/class="[^"]*(?:fade-in|reveal|scroll-anim|animate-on-scroll)[^"]*"/gi) || []).length;
  if (fadeScroll) add('P1', 'tell-fade-scroll', 'Scroll-triggered fade-ins detected. Content should be visible without choreographed entrances.');

  const italicHead = headings.filter((h) => /<(em|i)[\s>]/i.test(h) || /font-style\s*:\s*italic/i.test(h)).length;
  if (italicHead) add('P1', 'tell-italic-headline', `${italicHead} heading(s) with a slanted word. The one-italic-word headline is an AI habit — set the whole headline in one voice.`);

  // Eyebrows: one is enough to be the tell. A class literally named "eyebrow"
  // is the author admitting it; short uppercase letter-spaced labels count too.
  const namedEyebrow = (html.match(/class="[^"]*(?:eyebrow|overline|kicker|preheading)[^"]*"/gi) || []).length;
  const inlineUpp = (html.match(/style="[^"]*"/gi) || [])
    .filter((s) => /text-transform\s*:\s*uppercase/i.test(s) && /font-size\s*:\s*(?:[0-9]|1[0-3])(?:\.\d+)?px/i.test(s)).length;
  const smallCapsClasses = new Set();
  for (const block of cssBlocks) {
    const m = block.match(/^\.([\w-]+)[^{]*\{([^}]*)\}/);
    if (!m) continue;
    if (/text-transform\s*:\s*uppercase/i.test(m[2]) && /font-size\s*:\s*(?:[0-9]|1[0-3])(?:\.\d+)?px/i.test(m[2]) && /letter-spacing/i.test(m[2])) {
      smallCapsClasses.add(m[1]);
    }
  }
  let smallCapsUses = 0;
  for (const cls of smallCapsClasses) {
    smallCapsUses += (html.match(new RegExp('class="[^"]*\\b' + cls + '\\b', 'gi')) || []).length;
  }
  const eyebrows = Math.max(namedEyebrow, smallCapsUses + inlineUpp);
  if (namedEyebrow >= 1) {
    add('P1', 'tell-eyebrow', `${namedEyebrow} element(s) classed as an "eyebrow" label. A tiny uppercase kicker above the heading is a signature AI tell — let the heading carry the section.`);
  } else if (eyebrows >= 2) {
    add('P1', 'tell-eyebrow', `${eyebrows} small uppercase letter-spaced labels. The kicker row over every section is an AI habit — the heading can do that work.`);
  } else if (eyebrows === 1) {
    add('P2', 'tell-eyebrow', 'One small uppercase kicker label. Harmless alone, but this is the pattern that becomes the tell when repeated.');
  }

  const btnLinks = html.match(/<(?:button|a)\b[^>]*>[\s\S]*?<\/(?:button|a)>/gi) || [];
  const arrowBtns = btnLinks.filter((b) => /[→↗⟶⇢]/u.test(b) || /(?:M5\s+12h14|arrow-right|arrow-up-right)/i.test(b)).length;
  if (arrowBtns >= 4) add('P1', 'tell-arrows', `${arrowBtns} buttons/links carry arrow icons. Arrows on every CTA is an AI habit — most actions don't need one.`);

  // One row of three icon+heading groups is already the tell, and the row does
  // not have to be classed "grid" or sit inside a features section.
  const svgAt = [...html.matchAll(/<svg\b/gi)].map((m) => m.index);
  const grouped = new Set();
  let trioRows = 0;
  for (const at of svgAt) {
    if (grouped.has(at)) continue;
    const win = html.slice(at, at + 2600);
    const heads = (win.match(/<h[3-4]\b/gi) || []).length;
    const icons = (win.match(/<svg\b/gi) || []).length;
    if (heads >= 3 && icons >= 3) {
      trioRows++;
      for (const other of svgAt) if (other >= at && other < at + 2600) grouped.add(other);
    }
  }
  if (trioRows >= 1) add('P1', 'tell-icon-trio', `${trioRows} row(s) of three icon+blurb items. The 3-column icon grid is an AI default — vary the layout or drop the icons.`);

  const BUZZ = /\b(effortless(?:ly)?|seamless(?:ly)?|authentic|supercharge|elevat(?:e|ing)|unlock|game-chang\w+|delightful|whisper\w*|reimagin\w+|empower\w*|journey|quietly|intentional(?:ly)?|curated|bespoke|next-level|world-class|revolutioni[sz]\w+)\b/gi;
  const buzz = [...new Set((textOnly.match(BUZZ) || []).map((w) => w.toLowerCase()))];
  if (buzz.length >= 2) {
    add('P1', 'tell-buzzwords', `Marketing-slop vocabulary (${buzz.join(', ')}). Say the concrete thing instead.`);
  } else if (buzz.length === 1) {
    add('P2', 'tell-buzzwords', `The word "${buzz[0]}" is doing the work a fact should do.`);
  }

  // --- coloured side border on cards ---
  const sideBorder = cssBlocks.filter((b) => /border-(?:left|right)\s*:\s*(?:[3-9]|1\d)px\s+solid/i.test(b)).length;
  if (sideBorder) add('P1', 'tell-side-border', `${sideBorder} coloured side border(s) on cards or quotes. The accent bar down one edge is a template tell — use weight, spacing or a rule that spans the width.`);

  // --- pill / chip labels ---
  const pillClass = (html.match(/class="[^"]*\b(?:pill|chip|badge|tag-pill)\b[^"]*"/gi) || []).length;
  // Pill radii: any 3+ digit px value (999px, 9999px), 50%, or large em/rem.
  const pillCss = cssBlocks.filter((b) => /border-radius\s*:\s*(?:\d{3,}px|50%|(?:[4-9]|\d{2,})(?:\.\d+)?r?em)\b/i.test(b)
    && /(?:text-transform\s*:\s*uppercase|font-size\s*:\s*(?:[0-9]|1[0-2])(?:\.\d+)?px)/i.test(b)).length;
  const pills = Math.max(pillClass, pillCss);
  if (pills >= 2) {
    add('P1', 'tell-pill', `${pills} pill/chip labels. Rounded uppercase chips around every label is an AI habit — set labels as plain text with spacing.`);
  } else if (pills === 1) {
    add('P2', 'tell-pill', 'One pill/chip label. Fine as a single state marker; the pattern becomes a tell when repeated.');
  }

  // --- invented statistics: a claim the brief never made ---
  const statRe = /\b(\d{1,3}(?:\.\d+)?)\s?(%|percent|×|x\b)(?!\d)/gi;
  const claimed = [...textOnly.matchAll(statRe)]
    .map((m) => m[1] + (m[2] === '%' || m[2].toLowerCase() === 'percent' ? '%' : 'x'))
    .filter((v) => !/^(?:100|50|0)%$/.test(v));
  if (claimed.length && opts.brief) {
    const briefText = String(opts.brief);
    const unsupported = [...new Set(claimed)].filter((v) => {
      const num = v.replace(/[%x]$/, '');
      return !new RegExp('(^|[^\\d.])' + num.replace('.', '\\.') + '([^\\d]|$)').test(briefText);
    });
    if (unsupported.length) {
      add('P1', 'tell-invented-stat', `Statistic(s) the brief never supplied: ${unsupported.join(', ')}. Invented numbers are fabrications — state a fact you have or leave the number out.`);
    }
  }

  let cream = 0;
  for (const b of html.match(/background(?:-color)?\s*:\s*#[0-9a-fA-F]{3,6}/gi) || []) {
    if (isCream(b.split(':')[1].trim())) cream++;
  }
  // Grounds are often declared as custom properties, not literal backgrounds.
  for (const m of html.matchAll(/--[\w-]*(?:bg|background|surface|paper|base|canvas)[\w-]*\s*:\s*(#[0-9a-fA-F]{3,6})/gi)) {
    if (isCream(m[1])) cream++;
  }
  // Context matters: a warm paper ground is legitimate when the chosen
  // direction or design system IS a paper system. It's a tell when the model
  // reaches for milk on its own.
  const sysBg = (((system || {}).tokens || {}).colors || {}).background;
  if (cream >= 2 && !isCream(sysBg)) {
    add('P1', 'tell-cream', `${cream} pale cream background(s) though the active system's ground is ${sysBg || 'not cream'}. The warm off-white default is an AI tell — use the system's ground.`);
  }

  // "01", "02" as section numbers, not times ("09:00") or dates ("05/03").
  const numbered = (text.match(/(?<![\d:./-])0[1-9](?![\d:./-])/g) || []).length;
  if (numbered >= 2) add('P2', 'tell-numbered', `${numbered} "01"-style section numbers. Numbered sections are an AI scaffold — use when the sequence means something.`);

  const TREND_SERIFS = /(?:Instrument Serif|Playfair Display|Fraunces|DM Serif Display|Cormorant)/i;
  if (cssBlocks.filter((b) => /^(?:html|body|:root)(?:\s*,\s*(?:html|body|:root))*\s*\{/i.test(b) && /font-family/i.test(b)).some((b) => TREND_SERIFS.test(b))) {
    add('P2', 'tell-serif', 'A trendy serif (Instrument/Playfair/Fraunces/DM Serif) as the default body face. The stock serif swap is an AI tell — display only, or not at all.');
  }

  const cards = (html.match(/class="[^"]*\bcard\b[^"]*"/gi) || []).length;
  if (cards >= 8) add('P2', 'tell-cards', `${cards} card components. When everything is a card, nothing is — vary the containers.`);


  // --- rules after Impeccable's slop catalogue (impeccable.style/slop) ---

  // Gradient text: colour sweeping across a heading or a number, for decoration.
  const gradText = cssBlocks.filter((b) => /background-clip\s*:\s*text|-webkit-text-fill-color\s*:\s*transparent/i.test(b)).length
    + (html.match(/style="[^"]*(?:background-clip\s*:\s*text|-webkit-text-fill-color\s*:\s*transparent)[^"]*"/gi) || []).length;
  if (gradText) add('P1', 'tell-gradient-text', `${gradText} gradient-filled text style(s). Set the words in one solid colour and use size or weight for emphasis.`);

  // Decorative grid lines, stripes and dot fields painted with gradients.
  const patterned = cssBlocks.filter((b) => /repeating-(?:linear|radial)-gradient\(/i.test(b)
    || ((b.match(/linear-gradient\(/gi) || []).length >= 2 && /background-size\s*:\s*\d+(?:\.\d+)?px/i.test(b))
    || (/radial-gradient\(/i.test(b) && /background-size\s*:\s*(?:[1-3]?\d)px/i.test(b))).length;
  if (patterned) add('P1', 'tell-pattern-bg', `${patterned} decorative grid, stripe or dot background(s). They add lines without helping anyone read the page; use a plain surface.`);

  // Shadow habits beyond blur size: the neobrutalist hard offset, and a card
  // that has both a hairline border and a wide shadow defining the same edge.
  let hardShadows = 0;
  let edgeAndShadow = 0;
  for (const b of cssBlocks) {
    const m = b.match(/box-shadow\s*:([^;}]*)/i);
    if (!m) continue;
    const layers = shadowLayers(m[1]);
    if (layers.some((l) => !l.inset && l.blur === 0 && (Math.abs(l.x) >= 3 || Math.abs(l.y) >= 3))) hardShadows++;
    if (/border(?:-width)?\s*:\s*1px\b/i.test(b) && layers.some((l) => !l.inset && l.blur >= 24)) edgeAndShadow++;
  }
  if (hardShadows) add('P2', 'tell-hard-shadow', `${hardShadows} hard offset shadow(s) with no blur. The crisp 4px offset is a neobrutalist default; keep it only when that is the chosen style (mark it data-dh-ignore="tell-hard-shadow").`);
  if (edgeAndShadow) add('P2', 'tell-edge-and-shadow', `${edgeAndShadow} card(s) with both a 1px border and a wide shadow. Pick one to define the edge.`);

  // Motion that asks for attention: overshooting curves, marquees, blinking carets.
  // @keyframes names live outside the rule blocks, so read the raw style text.
  const styleText = (html.match(/<style\b[^>]*>[\s\S]*?(?:<\/style\s*>|$)/gi) || []).join('\n');
  const overshoot = [...cssText.matchAll(/cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/gi)]
    .filter((m) => [m[2], m[4]].some((v) => Number(v) > 1.05 || Number(v) < -0.05)).length;
  const bounceAnim = (styleText.match(/@keyframes\s+[\w-]*(?:bounce|wiggle|jiggle|shake|wobble|elastic)[\w-]*/gi) || []).length;
  if (overshoot + bounceAnim) add('P2', 'motion-bounce', `${overshoot + bounceAnim} bouncing or overshooting animation(s). Let things settle quickly; routine actions should not wobble.`);
  const marquee = /<marquee\b/i.test(html)
    || (/class=["']?[^"'>]*\b(?:marquee|ticker|logo-scroll|scroller)\b/i.test(html) && /animation[^;]*\binfinite\b/i.test(styleText) && /translateX\(\s*-\s*(?:50|100)%/i.test(styleText));
  if (marquee) add('P1', 'tell-marquee', 'An auto-scrolling marquee. It makes people read at the page\'s pace; show the items still, or give them controls.');
  const blinkCaret = /@keyframes\s+[\w-]*(?:blink|caret|cursor)/i.test(styleText) && /class=["']?[^"'>]*\b(?:cursor|caret|typing|typewriter)\b/i.test(html);
  if (blinkCaret) add('P2', 'tell-blink-cursor', 'A blinking cursor on static copy makes it look like a terminal or an input. Keep carets where people can type.');

  // Reading: justified paragraphs and skipped heading levels.
  const justified = cssBlocks.filter((b) => /text-align\s*:\s*justify/i.test(b)).length + (html.match(/style="[^"]*text-align\s*:\s*justify/gi) || []).length;
  if (justified) add('P2', 'type-justify', `${justified} justified text block(s). Justified web text leaves rivers between words; align to the start.`);
  const levels = [...html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '').matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));
  const skips = [];
  for (let i = 1; i < levels.length; i++) if (levels[i] > levels[i - 1] + 1) skips.push(`h${levels[i - 1]}→h${levels[i]}`);
  if (skips.length) add('P2', 'heading-skip', `Heading level skipped (${[...new Set(skips)].slice(0, 3).join(', ')}). Screen readers navigate by level: h2 under h1, h3 under h2.`);

  // Copy habits.
  const words = textOnly.split(/\s+/).filter(Boolean).length;
  const dashes = (textOnly.match(/—/g) || []).length;
  if (dashes >= 10 && dashes / Math.max(words, 1) > 1 / 40) {
    add('P1', 'copy-em-dash', `${dashes} em dashes in ${words} words. A dash in every sentence is a machine-writing habit; use full stops between separate thoughts.`);
  } else if (dashes >= 4 && dashes / Math.max(words, 1) > 1 / 80) {
    add('P2', 'copy-em-dash', `${dashes} em dashes in ${words} words. Several could be full stops or commas.`);
  }
  const FORCED = [
    /(?:^|[.!?]\s+)Not (?:a |an |the |just |another |only )?[^.!?]{1,40}\.\s+(?:A|An|The|It['’]s|Just|This is|We['’]re)\b/g,
    /\b(?:isn['’]t|is not|aren['’]t|are not)\s+(?:just |only |merely )?(?:a |an |about )?[^.!?;]{1,40}[.;—]\s*(?:It['’]s|it['’]s|They['’]re|It is)\s/g,
    /\bNo [^.!?]{1,30}\.\s+No [^.!?]{1,30}\.\s+(?:Just|Only)\b/g,
  ];
  const forced = FORCED.reduce((n, re) => n + (textOnly.match(re) || []).length, 0);
  if (forced >= 2) add('P1', 'copy-forced-contrast', `${forced} "Not X. Y." slogan lines. Say the useful thing directly instead of staging a contrast.`);
  else if (forced === 1) add('P2', 'copy-forced-contrast', 'One "Not X. Y." slogan line. Fine once; check it says something a plain sentence would not.');
  if (/\btheat(?:er|re)\b/i.test(textOnly) && !/\btheat(?:er|re)\b/i.test(String(opts.brief || ''))) {
    add('P2', 'copy-theater', 'Calling something "theater" dismisses it without explaining. Name what is ineffective and why.');
  }

  // A link or button whose label is the raw address: "mailto:hi@shop.nl".
  const rawLinks = [];
  for (const m of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const label = m[3].replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/gi, ' ').trim();
    const buttonish = m[1].toLowerCase() === 'button' || /class="[^"]*\b(?:btn|button|cta)/i.test(m[2]);
    if (/^(?:mailto|tel|sms|javascript):\S*$/i.test(label) || (buttonish && /^(?:https?:\/\/|www\.)\S+$/i.test(label))) rawLinks.push(label.slice(0, 50));
  }
  if (rawLinks.length) add('P1', 'copy-raw-link', `${rawLinks.length} link(s) labelled with a raw address (${rawLinks.slice(0, 2).join(', ')}). Label the action ("Email the bakery") and keep the address in href.`);

  // Images with nothing to show: no src, an empty one, or a photo slot never filled.
  const emptyImgs = [...html.matchAll(/<img\b([^>]*)>/gi)].filter((m) => !/\ssrc\s*=\s*["'](?!["'#])[^"']+["']/i.test(m[1])).length;
  if (emptyImgs) add('P1', 'broken-image', `${emptyImgs} image(s) with no source. Give each a real image or remove it; an empty frame reads as unfinished.`);

  // Colours the system does not have (near misses are snapped before checking).
  const stray = offSystemColours(html, system).filter((x) => x.d >= NEAR_MISS);
  if (stray.length) {
    add('P2', 'token-drift', `${stray.length} colour(s) outside the design system: ${stray.slice(0, 4).map((x) => `${x.hex} (nearest token ${x.nearest})`).join(', ')}. Use the system's tokens, or derive tints from them.`);
  }

  // 4. Baseline document hygiene.
  if (!/<meta\s+name=["']viewport["']/i.test(html)) add('P1', 'meta-viewport', 'No viewport meta tag — mobile rendering will break.');
  if (!/<html[^>]*\slang=/i.test(html)) add('P1', 'html-lang', 'No lang attribute on <html>.');
  // An unclosed <style>/<script> makes the browser swallow the rest of the
  // document: the page renders blank while every other check passes.
  for (const tag of ['style', 'script']) {
    const opens = (html.match(new RegExp('<' + tag + '\\b', 'gi')) || []).length;
    const closes = (html.match(new RegExp('</' + tag + '\\s*>', 'gi')) || []).length;
    if (opens > closes) add('P0', 'unclosed-' + tag, `${opens - closes} <${tag}> block(s) never closed. The document will not render — close every <${tag}> tag.`);
  }
  if (!/<title>[^<]{3,}<\/title>/i.test(html)) add('P1', 'doc-title', 'Missing or empty <title>.');
  const cdn = html.match(/<script[^>]+src=["'][^"]*(unpkg|cdn\.jsdelivr|cdn\.tailwindcss)[^"']*/gi) || [];
  if (cdn.length) add('P1', 'framework-cdn', `Framework loaded from a CDN (${cdn.length} script tag(s)). Artifact should be self-contained.`);

  // The profile decides which families of rule apply to this artifact type, so
  // checkStatic alone already answers "what applies here" — run() filters too,
  // for findings the render pass adds later.
  if (opts.type === 'wireframe') findings.push(...checkWireframe(html));
  if (opts.type === 'design-system') findings.push(...checkDesignSystem(html));
  findings.push(...props.audit(html));
  findings.push(...knobs.audit(html));
  // A page someone will keep and edit should be a template, not a snapshot.
  if (PROPS_EXPECTED.has(opts.type) && !props.readSchemaSafe(html).length) {
    findings.push({
      severity: 'P2',
      rule: 'props-missing',
      message: 'No editable props. Adding a small schema (headline, CTA label, contact link, one section toggle) lets this page be edited later without another generation.',
    });
  }
  // The craft floor: bans and finish checks shared with the prompt (lib/floor.js).
  findings.push(...floor.check(html, opts));
  const { kept, ignored } = dropIgnored(findings, html, opts.ignored);
  const scopedStatic = applyBinding(profile.filter(kept, opts.type), opts.type);
  for (const f of scopedStatic) if (IGNORABLE(f.rule)) f.ignorable = true;
  return {
    pass: !scopedStatic.some((f) => f.severity === 'P0'),
    findings: scopedStatic,
    checked: ['static', 'ai-tells'],
    ...(ignored.length ? { ignored } : {}),
  };
}

/**
 * Run the rendered gate via scripts/gate-render.mjs (headless Chrome).
 * Returns { findings, ok:boolean, why? } — null findings if unavailable.
 */
/** Budget for the headless render (three widths, fonts loading). */
const RENDER_TIMEOUT_MS = 120000;

function checkRendered(html, opts = {}) {
  const { spawn } = require('child_process');
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  return new Promise((resolve) => {
    let dir;
    try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-gate-')); } catch (e) { return resolve({ ok: false, why: 'no temp dir: ' + e.message, findings: [] }); }
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      fs.rmSync(dir, { recursive: true, force: true });
      resolve(v);
    };
    const tmp = path.join(dir, 'page.html');
    try { fs.writeFileSync(tmp, html); } catch (e) { return finish({ ok: false, why: 'could not write page: ' + e.message, findings: [] }); }
    const script = path.join(__dirname, '..', 'scripts', 'gate-render.mjs');
    const child = spawn(process.execPath, [script, tmp, opts.type || '', opts.mode || 'full'], { timeout: opts.timeout || RENDER_TIMEOUT_MS });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => finish({ ok: false, why: 'render gate could not start', findings: [] }));
    child.on('close', (code) => {
      if (code !== 0) return finish({ ok: false, why: 'render gate exited ' + code, findings: [] });
      try { finish(JSON.parse(out)); }
      catch { finish({ ok: false, why: 'render gate returned no JSON', findings: [] }); }
    });
  });
}

/**
 * The page with its editable text fields filled the way a client might fill
 * them: three times longer, plus one long unbroken word (a street or company
 * name). Null when the page has no text fields.
 */
function stressedCopy(html) {
  const schema = props.readSchemaSafe(html).filter((p) => p.type === 'text' && String(p.default || '').trim());
  if (!schema.length) return null;
  const values = {};
  for (const p of schema) {
    const d = String(p.default).trim();
    values[p.key] = `${d} ${d} ${d} Verkehrsinfrastrukturgesellschaft`.slice(0, 220);
  }
  return props.apply(html, values);
}

/** Full gate: static always, rendered when the environment allows. */
async function run(html, system, opts = {}) {
  const stat = checkStatic(html, system, opts);
  const toRender = (h) => (opts.renderHtml ? opts.renderHtml(h) : h);
  const stressed = opts.stress === false ? null : stressedCopy(html);
  let rendered = null;
  let stress = null;
  const renders = [
    checkRendered(toRender(html), opts).catch((e) => ({ ok: false, why: e.message, findings: [] })),
    stressed ? checkRendered(toRender(stressed), { ...opts, mode: 'geometry' }).catch(() => null) : Promise.resolve(null),
  ];
  [rendered, stress] = await Promise.all(renders);
  const findings = stat.findings.slice();
  // Break the layout the way real content will: findings the stressed copy
  // causes that the page as written does not have.
  if (stress && stress.ok && rendered && rendered.ok) {
    const base = new Set(rendered.findings.map((f) => f.rule + '|' + f.message));
    const widths = { 'render-overflow-x': new Set(), 'render-clipped': new Set() };
    let clippedText = '';
    for (const f of stress.findings) {
      if (!widths[f.rule] || base.has(f.rule + '|' + f.message)) continue;
      widths[f.rule].add((f.message.match(/\(at (\d+px)\)/) || [null, '1280px'])[1]);
      if (f.rule === 'render-clipped' && !clippedText) clippedText = (f.message.match(/“[^”]*”/) || [''])[0];
    }
    const fixHint = 'Let those elements wrap (overflow-wrap: anywhere; min-width: 0 on flex and grid children).';
    if (widths['render-overflow-x'].size) {
      findings.push({ severity: 'P1', rule: 'render-stress', message: `With longer text in the editable fields, as a client might type it, the page scrolls sideways at ${[...widths['render-overflow-x']].join(', ')}. ${fixHint}` });
    }
    if (widths['render-clipped'].size) {
      findings.push({ severity: 'P2', rule: 'render-stress', message: `With longer text in the editable fields, text is clipped at ${[...widths['render-clipped']].join(', ')}${clippedText ? ' (' + clippedText + ')' : ''}. ${fixHint}` });
    }
  }
  if (rendered && rendered.ok) {
    findings.push(...rendered.findings);
  } else {
    // A render that never completed is not a pass: layout evidence is missing,
    // and silence here is how a sideways-scrolling page ships as "clean".
    findings.push({
      severity: 'P1',
      rule: 'render-unverified',
      message: `The rendered pass did not complete${rendered && rendered.why ? ` (${rendered.why})` : ''}, so overflow, clipping and contrast at real widths are unverified. Treat this artifact as unrendered until it runs.`,
    });
  }
  // Palette adherence: a locked system names the ground. If the page renders on
  // a different one, the tokens were ignored — which is how "cream by default"
  // creeps back in even when the system says otherwise.
  const sysBg = (((system || {}).tokens || {}).colors || {}).background;
  const ground = rendered && rendered.ok ? rendered.ground : null;
  if (sysBg && ground) {
    const a = parseHex(sysBg), b = parseHex(ground);
    // Only a visible difference counts: a 1–3 step shift is the same ground.
    const far = a && b && Math.max(...a.map((v, i) => Math.abs(v - b[i]))) > 12;
    if (far) {
      findings.push({
        severity: 'P1',
        rule: 'palette-drift',
        message: `The page renders on ${ground} but the active system's ground is ${sysBg}. Use the system background for the page (sections may shift one step from it).`,
      });
    }
  }
  // Typography adherence: the pairing is a chosen fact, not a suggestion.
  if (system && system.typography) findings.push(...typography.audit(html, system.typography));
  const dropped = dropIgnored(findings, html, opts.ignored);
  const kept = dropped.kept;
  const ignored = [...new Set([...(stat.ignored || []), ...dropped.ignored])];
  const scoped = applyBinding(profile.filter(kept, opts.type), opts.type);
  for (const f of scoped) if (IGNORABLE(f.rule)) f.ignorable = true;
  const pass = !scoped.some((f) => f.severity === 'P0');
  return {
    pass,
    findings: scoped,
    ...(ignored.length ? { ignored } : {}),
    modes: rendered && rendered.ok ? ['static', 'rendered'] : ['static'],
    ...(rendered && !rendered.ok && rendered.why ? { renderedNote: rendered.why } : {}),
  };
}

/**
 * Design-system checks (profile: ds). A token sheet is judged on whether it can
 * be built from: states shown, values printed, and ratios that match the colours
 * actually on the page.
 */
function checkDesignSystem(html) {
  const out = [];
  const add = (severity, rule, message) => out.push({ severity, rule, message });
  // States: a component shown in one state is a picture, not a spec.
  const states = [
    ['hover', /:hover|data-state="hover"|is-hover|state-hover/i],
    ['focus', /:focus(-visible)?|is-focus|state-focus/i],
    ['disabled', /disabled|is-disabled|state-disabled|aria-disabled/i],
  ].filter(([, re]) => !re.test(html)).map(([name]) => name);
  if (states.length) {
    add('P1', 'ds-states', 'No ' + states.join(', ') + ' state shown. A component spec has to include default, hover, focus and disabled — otherwise it is a screenshot.');
  }

  // Values: the sheet must print the actual colour, not only name it.
  const hexes = new Set((html.match(/#[0-9a-f]{6}\b/gi) || []).map((h) => h.toLowerCase()));
  if (hexes.size < 6) {
    add('P1', 'ds-values', hexes.size + ' hex value(s) printed. A token sheet shows the value next to the role name (--surface: #14110E), not just a swatch.');
  }

  // Ratios: a printed "4.6:1" must correspond to a real pair on the page.
  const printed = [...new Set((html.match(/(\d{1,2}\.\d)\s*:\s*1/g) || []).map((m) => parseFloat(m)))];
  if (printed.length) {
    const palette = [...hexes];
    const ratios = [];
    for (let i = 0; i < palette.length; i++) {
      for (let j = i + 1; j < palette.length; j++) {
        const r = contrast(palette[i], palette[j]);
        if (r) ratios.push(r);
      }
    }
    const wrong = printed.filter((v) => !ratios.some((r) => Math.abs(r - v) <= 0.35));
    if (wrong.length) {
      add('P1', 'ds-contrast', 'Printed contrast ratio(s) ' + wrong.map((v) => v + ':1').join(', ') + ' match no colour pair on the page. Ratios must be measured from the actual tokens, not estimated.');
    }
  } else if (hexes.size) {
    add('P2', 'ds-contrast', 'No contrast ratios printed. Calling a value accessible without the measured ratio is a claim, not a spec.');
  }

  return out;
}

/**
 * Wireframe checks (profile: wire). A wireframe is judged on structure, not
 * taste: greyscale only, no imagery standing in for unresolved layout, and
 * every box labelled with what it will hold.
 */
function checkWireframe(html) {
  const out = [];
  const add = (severity, rule, message) => out.push({ severity, rule, message });
  const css = cssBlocksOf(html).join('\n');

  const hexes = [...new Set((css.match(/#[0-9a-f]{6}\b/gi) || []).map((h) => h.toLowerCase()))];
  const rgb = [...(css.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi))]
    .map((m) => '#' + [m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join(''));
  const coloured = [...hexes, ...rgb].filter((h) => {
    const n = parseInt(h.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return Math.max(r, g, b) - Math.min(r, g, b) > 18;
  });
  if (coloured.length >= 1) {
    add('P1', 'wire-colour', `${coloured.length} non-grey colours (${coloured.slice(0, 4).join(', ')}). A wireframe is greyscale — colour decisions come after the structure is agreed.`);
  }

  const imgs = (html.match(/<img\b/gi) || []).length;
  const bigSvg = [...html.matchAll(/<svg[^>]*viewBox="0 0 (\d+)/gi)].filter((m) => Number(m[1]) >= 200).length;
  if (imgs + bigSvg) {
    add('P1', 'wire-imagery', `${imgs + bigSvg} image/illustration(s). In a wireframe, imagery is a labelled box with its intended size — not artwork.`);
  }

  const boxes = [...html.matchAll(/<(div|section|article|figure|aside)\b[^>]*class="[^"]*(?:box|block|card|panel|slot|placeholder|module)[^"]*"[^>]*>([\s\S]*?)<\/\1>/gi)];
  // A checkbox or toggle is a control, not an unlabelled region.
  const isControl = (m) => /(?:check-?box|radio|toggle|switch|input)/i.test(m[0].slice(0, 120));
  const bare = boxes
    .filter((m) => !isControl(m))
    .filter((m) => m[2].replace(/<[^>]*>/g, ' ').trim().split(/\s+/).filter(Boolean).length < 2);
  if (bare.length) {
    add('P1', 'wire-unlabelled', `${bare.length} box(es) with no label. Every box names what it holds ("hero image 1440×600", "3 cards", "logo row").`);
  }

  return out;
}

/**
 * Deterministic contrast repair: when the render pass names the exact text and
 * background colours, compute the smallest movement toward black/white that
 * reaches the required ratio and rewrite only `color:` declarations using the
 * offending value. Verified downstream by re-running the gate.
 */
function mix(a, b, t) { return a.map((v, i) => Math.round(v + (b[i] - v) * t)); }

function compliantColor(fgHex, bgHex, need) {
  const fg = parseHex(fgHex), bg = parseHex(bgHex);
  if (!fg || !bg) return null;
  const target = oklch.luminanceOf(toHex(bg)) > 0.18 ? [0, 0, 0] : [255, 255, 255];
  for (let i = 1; i <= 20; i++) {
    const hex = toHex(mix(fg, target, i / 20));
    const cr = contrast(hex, bgHex);
    if (cr != null && cr >= need) return hex;
  }
  return null;
}

/** Returns { html, changed, changes:[{from,to,need}] }. Never throws. */
function autoFixContrast(html, findings) {
  const changes = [];
  let out = html;
  for (const f of findings || []) {
    if (f.rule !== 'render-contrast') continue;
    const m = /text (#[0-9a-f]{6}) on (#[0-9a-f]{6})/i.exec(f.message || '');
    const need = Number((/needs ([\d.]+)/.exec(f.message || '') || [])[1] || 4.5);
    if (!m) continue;
    const from = m[1].toLowerCase(), bg = m[2].toLowerCase();
    const to = compliantColor(from, bg, need);
    if (!to || to === from) continue;
    // If the same value is also used as a background or border, this colour is
    // doing two jobs: a global rewrite would regress the other pairs. Leave it
    // to the model round, which now gets the exact element in the finding.
    if (new RegExp('(?:background|border)[^;{}]*' + from, 'i').test(html)) {
      // Rewrite only the color: of the rules that style the failing element
      // (the finding names it, e.g. span.status.maint).
      const classes = ((/Element: [a-z0-9-]*((?:\.[\w-]+)+)\./i.exec(f.message) || [])[1] || '').split('.').filter(Boolean);
      if (!classes.length) continue;
      let scoped = 0;
      out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_, a, css, b) => a + css.replace(/([^{}]*)\{([^{}]*)\}/g, (rule, sel, body) => {
        if (!classes.some((c) => new RegExp('\\.' + c.replace(/[-]/g, '\\-') + '(?![\\w-])').test(sel))) return rule;
        const next = body.replace(new RegExp('((?:^|;)\\s*color\\s*:\\s*)' + from + '\\b', 'gi'), (__, pre) => { scoped++; return pre + to; });
        return `${sel}{${next}}`;
      }) + b);
      if (scoped) changes.push({ from, to, need, hits: scoped, scoped: true });
      continue;
    }
    let hits = 0;
    const lit = new RegExp('(?<![\\w-])(color\\s*:\\s*)' + from + '\\b', 'gi');
    out = out.replace(lit, (_, pre) => { hits++; return pre + to; });
    if (!hits) {
      // Token indirection: the model puts the value on a custom property and
      // uses color: var(--x). Repair the declaration, not the usage.
      const decl = new RegExp('(--[\\w-]+\\s*:\\s*)' + from + '\\b', 'gi');
      out = out.replace(decl, (_, pre) => { hits++; return pre + to; });
    }
    // No blind global replacement: the same value is often also a background
    // or border, and rewriting those regresses other pairs. If neither a
    // color: literal nor a token declaration matched, let the model round
    // handle it instead.
    if (hits) changes.push({ from, to, need, hits });
  }
  return { html: out, changed: changes.length > 0, changes };
}


/**
 * Deterministic structure repair. An unclosed <style> swallows the document
 * and renders a blank page; models repeat this mistake, so close it at the
 * head boundary instead of spending another round asking politely.
 */
function autoFixStructure(html) {
  const changes = [];
  // Close each <style> that has no </style> before the next <style>: at the
  // first markup tag after its CSS (an element tag, not a CSS selector), else
  // at the end of the document. Inserting at </head> regardless broke pages
  // whose unclosed <style> sat in the body.
  const re = /<style\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const from = m.index + m[0].length;
    const next = html.slice(from).search(/<\/style\s*>|<style\b/i);
    const segEnd = next < 0 ? html.length : from + next;
    if (next >= 0 && /^<\/style/i.test(html.slice(segEnd, segEnd + 7))) continue; // closed
    const seg = html.slice(from, segEnd);
    const tagAt = seg.search(/<\/?(?:head|body|html|div|main|header|section|nav|h[1-6]|p|a|img|ul|ol|footer|script|link|meta|title)\b/i);
    const at = tagAt < 0 ? segEnd : from + tagAt;
    html = html.slice(0, at) + '</style>\n' + html.slice(at);
    changes.push('closed unclosed <style>');
    re.lastIndex = at + 9;
  }
  return { html, changed: changes.length > 0, changes };
}

module.exports = {
  stressedCopy,
  checkWireframe,
  checkDesignSystem, run, checkStatic, checkRendered, contrast, autoFixContrast, autoFixStructure, compliantColor, isCream, ignoredRules, IGNORABLE, markIgnored, sanitizeIgnored, autoFixTokens, offSystemColours };
