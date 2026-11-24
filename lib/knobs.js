'use strict';
/*
 * Knobs: sliders made for one design.
 *
 * A design declares them in its head and reads each one as a CSS custom
 * property, so moving a knob changes the page without a model call:
 *
 *   <script type="application/json" id="dh-knobs">
 *   {"knobs":[{"var":"--hero-pad","label":"Hero spacing","type":"range","min":24,"max":160,"step":4,"unit":"px","default":96},
 *             {"var":"--accent","label":"Accent","type":"color","default":"#c2410c"},
 *             {"var":"--card-cols","label":"Columns","type":"select","options":["2","3","4"],"default":"3"}]}
 *   </script>
 *
 * Designs without a declaration get knobs derived from their :root custom
 * properties (colours, lengths), so every design has something to tune.
 */

const SCHEMA_RE = /<script[^>]*id=["']dh-knobs["'][^>]*>([\s\S]*?)<\/script>/i;
const VAR_RE = /^--[a-zA-Z][\w-]{0,48}$/;
const TYPES = new Set(['range', 'color', 'select']);
const MAX = 8;
const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

/** Validate one declared knob; returns a clean object or null. */
function clean(k) {
  if (!k || typeof k !== 'object') return null;
  const v = String(k.var || k.key || '');
  if (!VAR_RE.test(v)) return null;
  const type = TYPES.has(k.type) ? k.type : null;
  if (!type) return null;
  const label = String(k.label || v.slice(2).replace(/-/g, ' ')).slice(0, 40);
  if (type === 'color') {
    const d = String(k.default || '');
    if (!HEX_RE.test(d)) return null;
    return { var: v, label, type, default: d.toLowerCase() };
  }
  if (type === 'select') {
    const options = (Array.isArray(k.options) ? k.options : []).map((o) => String(o).slice(0, 40)).filter((o) => !/[;{}<>]/.test(o)).slice(0, 8);
    if (options.length < 2) return null;
    const d = options.includes(String(k.default)) ? String(k.default) : options[0];
    return { var: v, label, type, options, default: d };
  }
  const unit = /^(px|rem|em|%|vw|vh|ch|deg|cqw|)$/.test(String(k.unit || '')) ? String(k.unit || '') : '';
  let min = num(k.min, 0);
  let max = num(k.max, 100);
  if (max <= min) return null;
  const step = Math.max(0.001, num(k.step, (max - min) / 100));
  const d = Math.min(max, Math.max(min, num(k.default, min)));
  return { var: v, label, type, min, max, step, unit, default: d };
}

function declared(html) {
  const m = SCHEMA_RE.exec(html || '');
  if (!m) return null;
  let obj;
  try { obj = JSON.parse(m[1]); } catch { return { error: 'dh-knobs is not valid JSON', knobs: [] }; }
  const list = Array.isArray(obj) ? obj : Array.isArray(obj && obj.knobs) ? obj.knobs : [];
  const seen = new Set();
  const knobs = [];
  for (const k of list) {
    const c = clean(k);
    if (c && !seen.has(c.var)) { seen.add(c.var); knobs.push(c); }
    if (knobs.length >= MAX) break;
  }
  return { knobs };
}

/** CSS of the document, without the knob declaration itself. */
function cssOf(html) {
  const blocks = [];
  const re = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let m;
  while ((m = re.exec(html || ''))) blocks.push(m[1]);
  const inline = (html || '').match(/style="[^"]*"/gi) || [];
  return blocks.join('\n') + '\n' + inline.join('\n');
}

function used(css, v) {
  return new RegExp(`var\\(\\s*${v.replace(/[-]/g, '\\-')}\\s*[,)]`).test(css);
}

/* ---- derived knobs from :root ---- */

const LABELS = {
  bg: 'Page background', background: 'Page background', surface: 'Surface', text: 'Text', muted: 'Muted text',
  accent: 'Accent', primary: 'Primary', border: 'Borders', radius: 'Corner radius', gutter: 'Page gutter',
  gap: 'Gap', space: 'Spacing', 'max-width': 'Content width', container: 'Content width', measure: 'Line length',
};

function labelFor(v) {
  const name = v.slice(2);
  if (LABELS[name]) return LABELS[name];
  const s = name.replace(/^(color|clr|c|font|fs|size|sp|space)-/, '').replace(/-/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function derive(html) {
  const css = cssOf(html);
  const root = /:root\s*\{([^}]*)\}/.exec(css);
  if (!root) return [];
  const out = [];
  const decls = root[1].split(';');
  for (const d of decls) {
    const m = /^\s*(--[\w-]+)\s*:\s*([^;]+?)\s*$/.exec(d);
    if (!m) continue;
    const [, v, raw] = m;
    if (!VAR_RE.test(v) || !used(css, v)) continue;
    if (/font|family|shadow|ease|duration|z-|weight|line-height|leading|step/i.test(v)) continue;
    if (HEX_RE.test(raw)) {
      const hex = raw.length === 4 ? '#' + raw.slice(1).split('').map((c) => c + c).join('') : raw;
      out.push({ var: v, label: labelFor(v), type: 'color', default: hex.toLowerCase(), derived: true });
      continue;
    }
    const len = /^(-?[\d.]+)(px|rem)$/.exec(raw);
    if (len) {
      const n = Number(len[1]);
      const unit = len[2];
      if (!(n > 0)) continue;
      const max = unit === 'px' ? Math.max(Math.ceil(n * 2.5), n + 24) : Math.max(n * 2.5, n + 1.5);
      out.push({ var: v, label: labelFor(v), type: 'range', min: 0, max: +max.toFixed(2), step: unit === 'px' ? 1 : 0.05, unit, default: n, derived: true });
    }
  }
  // Colours first (they are what people reach for), then spacing; cap the panel.
  out.sort((a, b) => (a.type === b.type ? 0 : a.type === 'color' ? -1 : 1));
  return out.slice(0, MAX);
}

/** The knobs a design offers: declared ones if valid, else derived. */
function read(html) {
  const d = declared(html);
  if (d && d.knobs.length) {
    // A knob nothing reads would move without changing anything: leave it out
    // of the panel (the gate still reports it as knobs-unbound).
    const sheet = cssOf(String(html).replace(SCHEMA_RE, ''));
    const live = d.knobs.filter((k) => used(sheet, k.var));
    if (live.length) return { knobs: live, source: 'design', dropped: d.knobs.length - live.length };
  }
  const derived = derive(html);
  return { knobs: derived, source: derived.length ? 'derived' : 'none' };
}

/** Keep only values that belong to a knob and are safe to write as CSS. */
function sanitize(knobs, values = {}) {
  const out = {};
  for (const k of knobs) {
    if (!(k.var in values)) continue;
    let v = values[k.var];
    if (k.type === 'color') { if (HEX_RE.test(String(v))) out[k.var] = String(v).toLowerCase(); continue; }
    if (k.type === 'select') { if (k.options.includes(String(v))) out[k.var] = String(v); continue; }
    const n = Number(String(v).replace(/[a-z%]+$/i, ''));
    if (Number.isFinite(n)) out[k.var] = `${Math.min(k.max, Math.max(k.min, n))}${k.unit}`;
  }
  return out;
}

/** CSS that applies knob values; empty when nothing is set. */
function css(values) {
  const decl = Object.entries(values || {})
    // Values reach a stylesheet: no statement breaks, comments, quotes,
    // escapes or url() (sanitize() already limits real knob values).
    // Quotes are allowed in pairs (font stacks like "Inter", sans-serif).
    .filter(([k, v]) => {
      const s = String(v);
      return VAR_RE.test(k) && !/[;{}<>\\]|\/\*|\burl\s*\(|@import/i.test(s)
        && (s.split('"').length - 1) % 2 === 0 && (s.split("'").length - 1) % 2 === 0;
    })
    .map(([k, v]) => `${k}: ${v} !important;`);
  return decl.length ? `:root { ${decl.join(' ')} }` : '';
}

/** Gate findings for a declared schema. */
function audit(html) {
  const d = declared(html);
  if (!d) return [];
  if (d.error) return [{ severity: 'P1', rule: 'knobs-schema', message: `${d.error}. Fix the block so the design's sliders appear.` }];
  if (!d.knobs.length) return [{ severity: 'P1', rule: 'knobs-schema', message: 'dh-knobs declares no valid knobs. Each needs var (a --custom-property), label, type (range|color|select) and a default.' }];
  const sheet = cssOf(html.replace(SCHEMA_RE, ''));
  const unbound = d.knobs.filter((k) => !used(sheet, k.var)).map((k) => k.var);
  if (unbound.length) {
    return [{ severity: 'P1', rule: 'knobs-unbound', message: `Knob${unbound.length === 1 ? '' : 's'} ${unbound.join(', ')} ${unbound.length === 1 ? 'is' : 'are'} never read with var(). A knob must drive a property the design uses, or moving it does nothing.` }];
  }
  return [];
}

module.exports = { read, declared, derive, sanitize, css, audit, MAX };
