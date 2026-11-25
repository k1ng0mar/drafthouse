'use strict';
/* A project's documents: screens, versions, slider overrides, and the
 * standalone copies exports are built from. */

const { URL } = require('url');
const store = require('./store');
const props = require('./props');
const attachments = require('./attachments');
const knobs = require('./knobs');
const { esc } = require('./http');

function applyOverrides(html, overrides) {
  const style = buildOverrideStyle(overrides);
  if (!style) return html;
  return html.replace(/<\/head>/i, `  <style>${style}</style>\n</head>`);
}

/** The artboard ?artboard= names, else the active one. */
function pickArtboard(project, req) {
  const want = new URL(req.url, 'http://localhost').searchParams.get('artboard');
  return want ? project.artboards.find((a) => a.id === want) : store.activeArtboard(project);
}

/**
 * One artboard as a document that stands alone: props applied, slider and
 * knob values baked in, attachments inlined (or left as URLs for the ZIP,
 * which relinks them to files).
 */
function standaloneDoc(project, ab, opts = {}) {
  const withProps = props.apply(ab.html, props.valuesFor(props.readSchemaSafe(ab.html), project.props || ab.props || {}));
  let html = applyOverrides(withProps, ab.overrides || {});
  const knobCss = knobs.css(((ab.overrides || {}).knobs) || {});
  if (knobCss) html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `<style id="dh-knob-values">${knobCss}</style>\n</head>`) : `<style>${knobCss}</style>` + html;
  return opts.inline === false ? html : attachments.inline(html, project);
}

function exportIndex(project, abs) {
  const pages = abs.map((a) => ({
    name: a.name,
    doc: standaloneDoc(project, a).replace(/<\/?html[^>]*>|<\/?body[^>]*>/gi, ''),
  }));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(project.name)} — all screens</title>
<style>body{margin:0;font:14px/1.5 system-ui,sans-serif;background:#1c1c1c;color:#eee}
#tabs{display:flex;gap:6px;padding:10px 14px;border-bottom:1px solid #333;overflow-x:auto}
#tabs button{font:inherit;padding:6px 14px;border-radius:99px;border:1px solid #444;background:transparent;color:#ccc;cursor:pointer}
#tabs button.on{background:#eee;color:#111;border-color:#eee}
.stage{height:calc(100vh - 53px)}iframe{width:100%;height:100%;border:0;background:#fff;display:none}
iframe.on{display:block}</style></head><body>
<div id="tabs">${pages.map((p, i) => `<button data-ab="${i}" class="${i === 0 ? 'on' : ''}">${esc(p.name)}</button>`).join('')}</div>
<div class="stage">${pages.map((p, i) => `<iframe id="ab${i}"${i === 0 ? ' class="on"' : ''} srcdoc="${esc(p.doc).replace(/"/g, '&quot;')}" sandbox="allow-scripts"></iframe>`).join('')}</div>
<script>var tabs=document.getElementById('tabs');tabs.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;var i=b.dataset.ab;[].forEach.call(document.querySelectorAll('#tabs button'),function(x){x.classList.toggle('on',x===b)});[].forEach.call(document.querySelectorAll('iframe'),function(x,n){x.classList.toggle('on',String(n)===i)})});</script>
</body></html>`;
}

function buildOverrideStyle(overrides) {
  const vars = (overrides && overrides.vars) || {};
  const rules = [];
  if (vars.fontScale && vars.fontScale !== 1) rules.push(`html { font-size: ${Math.round(16 * vars.fontScale)}px; }`);
  if (vars.hue) rules.push(`body { filter: hue-rotate(${vars.hue}deg); }`);
  if (vars.radius != null && vars.radius !== '') rules.push(`* { border-radius: ${vars.radius}px !important; }`);
  if (vars.width) rules.push(`body > * { max-width: ${vars.width}ch !important; margin-left: auto !important; margin-right: auto !important; }`);
  return rules.join('\n');
}

function mergeOverrides(prev, next) {
  return {
    vars: Object.assign({}, (prev && prev.vars) || {}, (next && next.vars) || {}),
    texts: Object.assign({}, (prev && prev.texts) || {}, (next && next.texts) || {}),
    knobs: Object.assign({}, (prev && prev.knobs) || {}, (next && next.knobs) || {}),
  };
}

/* Version history: every model write snapshots the artifact. */

/** Snapshot a screen (the active one by default) as a new version. */
function pushVersion(project, note, artboard) {
  const ab = artboard || store.activeArtboard(project);
  const html = ab ? ab.html : project.artifact && project.artifact.html;
  if (!html) return null;
  project.versions = project.versions || [];
  // Numbers keep rising after old versions are dropped, so a v is never reused.
  const last = project.versions[project.versions.length - 1];
  const v = Math.max(project.versionSeq || 0, last ? last.v : 0) + 1;
  project.versionSeq = v;
  project.versions.push({
    v, note: String(note || '').slice(0, 90), ts: Date.now(), html,
    artboardId: ab ? ab.id : null, artboardName: ab ? ab.name : null,
  });
  if (ab) ab.shownVersion = null; // the screen now shows its newest version
  if (project.versions.length > store.MAX_VERSIONS) project.versions = project.versions.slice(-store.MAX_VERSIONS);
  return v;
}

/* Land a finished document into the ACTIVE artboard (and mirror to
   project.artifact for back-compat with harness consumers). */
function landArtifact(project, html, overrides, artboardId) {
  // A run names its screen: the user may have switched screens meanwhile.
  const ab = (artboardId && project.artboards.find((a) => a.id === artboardId)) || store.activeArtboard(project);
  ab.html = html;
  ab.overrides = overrides || ab.overrides || { vars: {}, texts: {} };
  ab.updated = store.now();
  if (ab.id === project.activeArtboard) project.artifact = { html, overrides: ab.overrides };
  return ab;
}

/* The model may append <!-- dh-suggestions: a || b || c --> — pull it out. */
function extractSuggestions(html) {
  const m = html.match(/<!--\s*dh-suggestions:\s*([\s\S]*?)-->/i);
  if (!m) return { html, suggestions: null };
  const suggestions = m[1].split('||').map((s) => s.trim()).filter(Boolean).slice(0, 3);
  return { html: html.replace(m[0], '').trim(), suggestions: suggestions.length ? suggestions : null };
}

function projectForClient(project) {
  const out = JSON.parse(JSON.stringify(project));
  if (out.versions) out.versions = out.versions.map(({ html, ...rest }) => rest);
  return out;
}

module.exports = { applyOverrides, buildOverrideStyle, mergeOverrides, pickArtboard, standaloneDoc, exportIndex, pushVersion, landArtifact, extractSuggestions, projectForClient };
