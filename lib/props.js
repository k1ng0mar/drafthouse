'use strict';
/**
 * Editable props.
 *
 * A generated page is a snapshot: to change the phone number you have to ask the
 * model again, which costs a round and risks the whole design. Claude Design's
 * exports avoid that by shipping a props schema next to the markup
 * (`data-props="{whatsappNumber:{editor:'text',default:'…'}}"`), so the artifact
 * is a template with fields.
 *
 * We do the same with no runtime: the document carries
 *
 *   <script type="application/json" id="dh-props">
 *     {"props":[{"key":"headline","label":"Headline","type":"text","default":"…"}]}
 *   </script>
 *
 * and binds values in three ways:
 *   data-prop="key"        → replaces the element's text
 *   data-prop-href="key"   → sets the element's href
 *   data-prop-if="key"     → hides the element when a boolean is false
 *
 * Types: text | url | boolean | choice (with options[]).
 */

const SCHEMA_RE = /<script[^>]*id=["']dh-props["'][^>]*>([\s\S]*?)<\/script>/i;
const TYPES = new Set(['text', 'url', 'boolean', 'choice']);

/** Parse the schema. Returns null when there is none, throws when it is broken. */
function readSchema(html) {
  const m = String(html || '').match(SCHEMA_RE);
  if (!m) return null;
  const parsed = JSON.parse(m[1]);
  const props = Array.isArray(parsed) ? parsed : parsed.props;
  if (!Array.isArray(props)) throw new Error('props schema has no "props" array');
  return props.map((p, i) => ({
    key: String(p.key || '').trim() || 'prop' + i,
    label: String(p.label || p.key || 'Field ' + (i + 1)),
    type: TYPES.has(p.type) ? p.type : 'text',
    default: p.default !== undefined ? p.default : '',
    section: p.section || 'Content',
    ...(Array.isArray(p.options) ? { options: p.options.map(String) } : {}),
  }));
}

/** Schema or empty list, never throws — for UI paths. */
function readSchemaSafe(html) {
  try { return readSchema(html) || []; } catch { return []; }
}

/** Defaults merged with stored values, coerced by declared type. */
function valuesFor(schema, stored = {}) {
  const out = {};
  for (const p of schema || []) {
    const raw = stored[p.key] !== undefined ? stored[p.key] : p.default;
    if (p.type === 'boolean') out[p.key] = raw === true || raw === 'true' || raw === 1 || raw === '1';
    else out[p.key] = raw == null ? '' : String(raw);
  }
  return out;
}

/** Keys the markup actually binds, so a typo in either direction is visible. */
function referencedKeys(html) {
  const keys = new Set();
  for (const m of String(html || '').matchAll(/data-prop(?:-href|-if)?=["']([\w-]+)["']/gi)) keys.add(m[1]);
  return [...keys];
}

/** Gate findings: a schema that cannot be used is worse than none. */
function audit(html) {
  const out = [];
  const add = (severity, rule, message) => out.push({ severity, rule, message });
  const src = String(html || '');
  const refs = referencedKeys(src);

  let schema = null;
  let broken = null;
  try { schema = readSchema(src); } catch (e) { broken = e.message; }

  if (broken) {
    add('P1', 'props-schema', `The props block is not valid JSON (${broken}). Fix it or remove it — a broken template cannot be edited.`);
    return out;
  }
  if (!schema) {
    if (refs.length) add('P1', 'props-schema', `${refs.length} data-prop reference(s) but no <script id="dh-props"> schema. The bindings cannot be resolved.`);
    return out;
  }

  const keys = schema.map((p) => p.key);
  const dupes = keys.filter((k, i) => keys.indexOf(k) !== i);
  if (dupes.length) add('P1', 'props-schema', `Duplicate prop key(s): ${[...new Set(dupes)].join(', ')}.`);

  const unknown = refs.filter((k) => !keys.includes(k));
  if (unknown.length) {
    add('P1', 'props-refs', `Markup binds ${unknown.join(', ')} but the schema does not declare ${unknown.length === 1 ? 'it' : 'them'}. Every data-prop needs a matching prop.`);
  }
  const unused = keys.filter((k) => !refs.includes(k));
  if (unused.length) {
    add('P2', 'props-refs', `Declared but never bound: ${unused.join(', ')}. A field that changes nothing confuses whoever edits it.`);
  }
  // A link field bound as text prints the address itself on the page
  // ("mailto:order@shop.nl" as a button label).
  const textBound = new Set([...src.matchAll(/data-prop=["']([\w-]+)["']/gi)].map((m) => m[1]));
  const urlAsText = schema.filter((p) => (p.type === 'url' || /^(?:mailto|tel|https?):/i.test(String(p.default || ''))) && textBound.has(p.key));
  if (urlAsText.length) {
    add('P1', 'props-refs', `Link field(s) ${urlAsText.map((p) => p.key).join(', ')} bound with data-prop, which prints the address as text. Bind links with data-prop-href and give the element its own label.`);
  }
  for (const p of schema) {
    if ((p.type === 'url' || p.type === 'text') && p.default && typeof p.default !== 'string') {
      add('P2', 'props-schema', `Prop "${p.key}" has a non-text default for a ${p.type} field.`);
    }
  }
  return out;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const KEY_RE = /^[\w-]+$/;
/** Links a field may hold. Anything else (javascript:, data:, vbscript:) is dropped. */
const SAFE_URL = /^(?:https?:|mailto:|tel:|#|\/|\.{0,2}\/|[^:]*$)/i;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Attributes of an opening tag's attribute string, raw text preserved. */
function parseAttrs(str) {
  const out = [];
  const re = /\s*([^\s"'>\/=]+)(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`]+))?/g;
  let m;
  while ((m = re.exec(str)) && m[0]) {
    const raw = m[2] ? m[2].replace(/^\s*=\s*/, '') : null;
    const value = raw == null ? '' : raw.replace(/^["']|["']$/g, '');
    out.push({ name: m[1].toLowerCase(), raw: m[0].trim(), value });
  }
  return out;
}

/** Rebuild an opening tag from its name and attribute list. */
function buildTag(name, attrs, selfClose) {
  return '<' + name + attrs.map((a) => ' ' + a.raw).join('') + (selfClose ? ' />' : '>');
}

/** Every opening tag carrying attribute `attr` = key, as { start, end, name, attrs, selfClose }. */
function findTags(html, attr, key) {
  const found = [];
  const re = /<([a-z][\w-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>`]+))?)*)\s*(\/?)>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = parseAttrs(m[2]);
    if (attrs.some((x) => x.name === attr && x.value === key)) {
      found.push({ start: m.index, end: m.index + m[0].length, name: m[1].toLowerCase(), attrs, selfClose: m[3] === '/' });
    }
  }
  return found;
}

/** Index of the </name> that closes the element opened before `from`, counting nesting. */
function matchingClose(html, name, from) {
  const re = new RegExp('<(/?)' + name + '\\b[^>]*>', 'gi');
  re.lastIndex = from;
  let depth = 1;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) { if (--depth === 0) return { start: m.index, end: m.index + m[0].length }; }
    else if (!/\/>$/.test(m[0])) depth++;
  }
  return null;
}

/**
 * Apply values to the markup. Work back to front so earlier offsets stay valid.
 * - text: replaces the element's whole content (nested markup included).
 * - url: replaces href; unsafe schemes are refused and the old link kept.
 * - boolean: toggles the element's own `hidden` attribute, nothing else.
 */
function apply(html, values = {}) {
  let out = String(html || '');
  const schema = readSchemaSafe(out);
  for (const p of schema) {
    if (!KEY_RE.test(p.key)) continue;
    const v = values[p.key] !== undefined ? values[p.key] : p.default;
    if (p.type === 'boolean') {
      const on = v === true || v === 'true' || v === 1 || v === '1';
      for (const t of findTags(out, 'data-prop-if', p.key).reverse()) {
        const attrs = t.attrs.filter((x) => x.name !== 'hidden');
        if (!on) attrs.push({ name: 'hidden', raw: 'hidden', value: '' });
        out = out.slice(0, t.start) + buildTag(t.name, attrs, t.selfClose) + out.slice(t.end);
      }
    } else if (p.type === 'url') {
      const url = String(v == null ? '' : v).trim();
      if (!SAFE_URL.test(url)) continue;
      for (const t of findTags(out, 'data-prop-href', p.key).reverse()) {
        const attrs = t.attrs.filter((x) => x.name !== 'href');
        attrs.push({ name: 'href', raw: 'href="' + escapeHtml(url) + '"', value: url });
        out = out.slice(0, t.start) + buildTag(t.name, attrs, t.selfClose) + out.slice(t.end);
      }
    } else {
      for (const t of findTags(out, 'data-prop', p.key).reverse()) {
        if (t.selfClose || VOID.has(t.name)) continue;
        const close = matchingClose(out, t.name, t.end);
        if (!close) continue;
        out = out.slice(0, t.end) + escapeHtml(v == null ? '' : v) + out.slice(close.start);
      }
    }
  }
  return out;
}

module.exports = { readSchema, readSchemaSafe, valuesFor, referencedKeys, audit, apply };
