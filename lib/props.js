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
  for (const p of schema) {
    if ((p.type === 'url' || p.type === 'text') && p.default && typeof p.default !== 'string') {
      add('P2', 'props-schema', `Prop "${p.key}" has a non-text default for a ${p.type} field.`);
    }
  }
  return out;
}

/**
 * Deterministic application, used by export. Text and href go in as escaped
 * values; conditional sections are hidden with the `hidden` attribute rather
 * than removed, so the same document can be re-enabled without regenerating.
 */
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function apply(html, values = {}) {
  let out = String(html || '');
  const schema = readSchemaSafe(out);

  for (const p of schema) {
    const v = values[p.key] !== undefined ? values[p.key] : p.default;

    if (p.type === 'boolean') {
      const on = v === true || v === 'true' || v === 1 || v === '1';
      out = out.replace(new RegExp('<([a-z][\\w-]*)([^>]*)\\sdata-prop-if=["\']' + p.key + '["\']([^>]*)>', 'gi'),
        (m0, tag, pre, post) => {
          const clean = (pre + post).replace(/\s*hidden(?:=["'][^"']*["'])?/gi, '');
          return '<' + tag + clean + (on ? '' : ' hidden') + '>';
        });
    } else if (p.type === 'url') {
      out = out.replace(new RegExp('(<[a-z][\\w-]*[^>]*)\\sdata-prop-href=["\']' + p.key + '["\']([^>]*)>', 'gi'),
        (m0, pre, post) => pre + ' href="' + escapeHtml(v) + '"' + post + '>');
    } else {
      // Text: replace the element's own content, leaving children intact when
      // the model put nested markup inside the bound element.
      out = out.replace(new RegExp('(<([a-z][\\w-]*)[^>]*\\sdata-prop=["\']' + p.key + '["\'][^>]*>)([\\s\\S]*?)(</\\2>)', 'gi'),
        (m0, open, tag, inner, close) => open + escapeHtml(v) + close);
    }
  }
  return out;
}

module.exports = { readSchema, readSchemaSafe, valuesFor, referencedKeys, audit, apply };
