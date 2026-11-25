'use strict';
/* Design systems: tokens + guidance, created from a prompt or imported from CSS. */

const store = require('./store');
const oklch = require('./oklch');

const DEFAULT_SYSTEM = {
  id: 'default',
  name: 'Default',
  source: 'builtin',
  tokens: {
    colors: {
      background: '#ffffff',
      surface: '#f4f5f6',
      text: '#16181c',
      muted: '#5a616b',
      accent: '#0b6b58',
      accentText: '#ffffff',
      border: '#dcdfe3',
    },
    fonts: {
      heading: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
      body: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
      mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
    },
    spacing: { unit: '8px', scale: [4, 8, 12, 16, 24, 32, 48, 64, 96] },
    radius: '6px',
  },
  guidance:
    'Plain and exact: white ground, cool greys, one deep green accent kept for actions and key data. ' +
    'Hierarchy from size and weight in one sans family. No gradients, no emoji, no decorative noise.',
};

/**
 * The default shipped before 2.1: cream ground, Georgia headings, orange
 * accent. That is the stock AI kit the gate and prompts warn against, so an
 * untouched copy of it is upgraded. A default the user edited is left alone.
 */
const PREVIOUS_DEFAULT_COLORS = {
  background: '#faf9f7', surface: '#ffffff', text: '#1a1a1a', muted: '#6b6b6b',
  accent: '#c2410c', accentText: '#ffffff', border: '#e5e2dc',
};

function isUntouchedPreviousDefault(sys) {
  if (!sys || sys.source !== 'builtin') return false;
  const c = (sys.tokens || {}).colors || {};
  const f = (sys.tokens || {}).fonts || {};
  return Object.keys(PREVIOUS_DEFAULT_COLORS).every((k) => String(c[k]).toLowerCase() === PREVIOUS_DEFAULT_COLORS[k])
    && /^"Georgia"/.test(f.heading || '') && (sys.tokens || {}).radius === '10px';
}

function ensureDefault() {
  const existing = store.listSystems().find((s) => s.id === 'default');
  let stored = null;
  if (existing) { try { stored = store.loadSystem('default'); } catch {} }
  if (!existing || isUntouchedPreviousDefault(stored)) store.saveSystem(JSON.parse(JSON.stringify(DEFAULT_SYSTEM)));
}

function get(sid) {
  try {
    return store.loadSystem(sid || 'default');
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT_SYSTEM));
  }
}

/** Turn a design system into prompt text the model can follow. */
function toPromptText(system) {
  const t = system.tokens || {};
  const c = t.colors || {};
  const f = t.fonts || {};
  const lines = [
    `Design system: ${system.name}`,
    c.background && `Background: ${c.background}; surface: ${c.surface}`,
    c.text && `Text: ${c.text}; muted text: ${c.muted}`,
    c.accent && `Accent: ${c.accent} (accent text on it: ${c.accentText || '#fff'}); border: ${c.border || 'auto'}`,
    f.heading && `Heading font: ${f.heading}`,
    f.body && `Body font: ${f.body}`,
    t.radius && `Corner radius: ${t.radius}`,
    t.spacing && t.spacing.unit && `Spacing unit: ${t.spacing.unit}`,
    system.guidance && `Style guidance: ${system.guidance}`,
  ].filter(Boolean);
  return lines.join('\n');
}

/**
 * Heuristic CSS import: pull color/font/radius frequencies into a draft
 * token set. Never perfect — the UI labels it a draft for review.
 */
function fromCss(name, css) {
  // Count colours in one canonical form (#rrggbb), so #fff, #FFFFFF and
  // rgb(255,255,255) are one colour, and translucent ones are ignored.
  const colors = {};
  const colorRe = /#[0-9a-f]{3,8}\b|rgba?\([^)]+\)/gi;
  for (const m of css.match(colorRe) || []) {
    const hex = canonical(m);
    if (hex) colors[hex] = (colors[hex] || 0) + 1;
  }

  const fonts = {};
  const fontRe = /font-family\s*:\s*([^;}]+)/gi;
  let fm;
  while ((fm = fontRe.exec(css))) fonts[fm[1].trim()] = (fonts[fm[1].trim()] || 0) + 1;

  const sortedColors = Object.entries(colors).sort((a, b) => b[1] - a[1]);
  const sortedFonts = Object.entries(fonts).sort((a, b) => b[1] - a[1]);
  const radius = (css.match(/border-radius\s*:\s*([^;}]+)/i) || [])[1];

  const isNeutral = (hex) => {
    const rgb = oklch.hexToRgb(hex);
    return Boolean(rgb) && Math.max(...rgb) - Math.min(...rgb) < 24;
  };

  const chroma = sortedColors.filter(([c]) => !isNeutral(c));
  const neutrals = sortedColors.filter(([c]) => isNeutral(c));
  const pick = (list) => (list[0] ? list[0][0] : null);

  const bg = pick(neutrals.filter(([c]) => luminance(c) > 0.8)) || '#ffffff';
  const text = pick(neutrals.filter(([c]) => luminance(c) < 0.06)) || '#1a1a1a';
  return {
    id: null,
    name: name || 'Imported system',
    source: 'css-import',
    tokens: {
      colors: {
        // Thresholds are WCAG relative luminance (0 black … 1 white).
        background: bg,
        surface: pick(neutrals.filter(([c]) => luminance(c) > 0.7 && c !== bg)) || bg,
        text,
        muted: pick(neutrals.filter(([c]) => c !== text && luminance(c) > 0.06 && luminance(c) < 0.4)) || '#6b6b6b',
        accent: pick(chroma) || '#2563eb',
        accentText: '#ffffff',
        border: pick(neutrals.filter(([c]) => c !== bg && luminance(c) > 0.5 && luminance(c) < 0.93)) || '#e5e7eb',
      },
      fonts: {
        heading: sortedFonts[0] ? sortedFonts[0][0] : 'system-ui, sans-serif',
        body: sortedFonts[1] ? sortedFonts[1][0] : (sortedFonts[0] ? sortedFonts[0][0] : 'system-ui, sans-serif'),
      },
      radius: radius ? radius.trim() : '8px',
    },
    guidance: 'Imported from CSS. Review tokens and adjust guidance to match the brand.',
  };
}

/** WCAG relative luminance; unknown colours count as mid-grey. */
function luminance(hex) {
  const l = oklch.luminanceOf(hex);
  return l == null ? 0.5 : l;
}

/** #rgb, #rrggbb, #rrggbbaa, rgb(), rgba() → #rrggbb; translucent (alpha < 0.9) → null. */
function canonical(c) {
  const s = String(c).trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = h.split('').map((x) => x + x).join('');
    if (h.length === 8 && parseInt(h.slice(6), 16) < 230) return null;
    return '#' + h.slice(0, 6);
  }
  m = s.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+)(%?))?/);
  if (!m) return null;
  if (m[4] != null && (m[5] ? Number(m[4]) / 100 : Number(m[4])) < 0.9) return null;
  return oklch.rgbToHex([m[1], m[2], m[3]].map(Number));
}

/** Ask the model to author tokens from a text description. Returns a system. */
async function generateFromPrompt(gatewayCall, name, description) {
  const instruction =
    'You are a design-systems expert. Given a brand description, output ONLY a JSON object ' +
    '(no prose, no code fences) with this exact shape:\n' +
    '{"tokens":{"colors":{"background":"#...","surface":"#...","text":"#...","muted":"#...",' +
    '"accent":"#...","accentText":"#...","border":"#..."},"fonts":{"heading":"CSS font stack",' +
    '"body":"CSS font stack"},"radius":"e.g. 8px"},"guidance":"2-3 sentences of style rules"}\n' +
    'Colors must be real hex values that work together (WCAG AA contrast for text). ' +
    'Font stacks must be web-safe or Google Fonts. Guidance should be concrete and opinionated.';
  const raw = await gatewayCall([
    { role: 'system', content: instruction },
    { role: 'user', content: `Brand name: ${name}\nDescription: ${description}` },
  ]);
  const parsed = require('./gateway').extractJson(raw);
  if (!parsed || !parsed.tokens || !parsed.tokens.colors) {
    throw new Error('Model did not return a valid design system JSON. Try again or import CSS instead.');
  }
  return {
    id: null,
    name: name || 'Generated system',
    source: 'generated',
    tokens: {
      colors: parsed.tokens.colors,
      fonts: parsed.tokens.fonts || { heading: 'system-ui, sans-serif', body: 'system-ui, sans-serif' },
      radius: parsed.tokens.radius || '8px',
    },
    guidance: parsed.guidance || '',
  };
}

module.exports = { ensureDefault, get, toPromptText, fromCss, generateFromPrompt, DEFAULT_SYSTEM };
