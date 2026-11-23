'use strict';
/* Design systems: tokens + guidance, created from a prompt or imported from CSS. */

const store = require('./store');

const DEFAULT_SYSTEM = {
  id: 'default',
  name: 'Default',
  source: 'builtin',
  tokens: {
    colors: {
      background: '#faf9f7',
      surface: '#ffffff',
      text: '#1a1a1a',
      muted: '#6b6b6b',
      accent: '#c2410c',
      accentText: '#ffffff',
      border: '#e5e2dc',
    },
    fonts: {
      heading: '"Georgia", "Times New Roman", serif',
      body: '"Helvetica Neue", Arial, sans-serif',
      mono: '"SF Mono", "Consolas", monospace',
    },
    spacing: { unit: '8px', scale: [4, 8, 12, 16, 24, 32, 48, 64, 96] },
    radius: '10px',
  },
  guidance:
    'Calm, editorial, generous whitespace. Strong typographic hierarchy. ' +
    'One accent color used sparingly. No gradients, no emoji, no decorative noise.',
};

function ensureDefault() {
  const existing = store.listSystems().some((s) => s.id === 'default');
  if (!existing) store.saveSystem(JSON.parse(JSON.stringify(DEFAULT_SYSTEM)));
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
  const colors = {};
  const colorRe = /#[0-9a-f]{3,8}\b|rgba?\([^)]+\)/gi;
  const matches = css.match(colorRe) || [];
  for (const m of matches) colors[m.toLowerCase()] = (colors[m.toLowerCase()] || 0) + 1;

  const fonts = {};
  const fontRe = /font-family\s*:\s*([^;}]+)/gi;
  let fm;
  while ((fm = fontRe.exec(css))) fonts[fm[1].trim()] = (fonts[fm[1].trim()] || 0) + 1;

  const sortedColors = Object.entries(colors).sort((a, b) => b[1] - a[1]);
  const sortedFonts = Object.entries(fonts).sort((a, b) => b[1] - a[1]);
  const radius = (css.match(/border-radius\s*:\s*([^;}]+)/i) || [])[1];

  const isNeutral = (hex) => {
    const m = hex.match(/^#([0-9a-f]{6})$/);
    if (!m) return false;
    const v = parseInt(m[1], 16);
    const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    return max - min < 24;
  };

  const chroma = sortedColors.filter(([c]) => !isNeutral(c));
  const neutrals = sortedColors.filter(([c]) => isNeutral(c));
  const pick = (list) => (list[0] ? list[0][0] : null);

  return {
    id: null,
    name: name || 'Imported system',
    source: 'css-import',
    tokens: {
      colors: {
        background: pick(neutrals.filter(([c]) => luminance(c) > 0.8)) || '#ffffff',
        surface: pick(neutrals) || '#ffffff',
        text: pick(neutrals.filter(([c]) => luminance(c) < 0.3)) || '#1a1a1a',
        muted: pick(neutrals.filter(([c]) => luminance(c) < 0.6)) || '#6b6b6b',
        accent: pick(chroma) || '#2563eb',
        accentText: '#ffffff',
        border: pick(neutrals.filter(([c]) => luminance(c) > 0.7 && luminance(c) < 0.95)) || '#e5e7eb',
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

function luminance(hexOrRgb) {
  const m = String(hexOrRgb).match(/^#([0-9a-f]{6})$/i);
  if (!m) return 0.5;
  const v = parseInt(m[1], 16);
  const r = ((v >> 16) & 255) / 255, g = ((v >> 8) & 255) / 255, b = (v & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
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
