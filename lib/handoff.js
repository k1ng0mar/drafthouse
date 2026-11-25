'use strict';
/**
 * Handoff manifest.
 *
 * Claude Design ships a `github.md` beside its HTML: repo, branch, last sync,
 * what changed, and a screen→file map. The point is traceability — an engineer
 * should be able to open one file and know what to build, from which values,
 * with which caveats.
 *
 * This builds the same thing from facts the studio already holds: the composed
 * tokens, the measured ratios, the pairing and its licence, the props schema and
 * the last gate report. Nothing here is invented at write time.
 */

const gate = require('./gate');
const palettes = require('./palettes');
const typography = require('./typography');
const directions = require('./directions');
const props = require('./props');
const { colorsFromPalette } = require('./compose');

const TOKEN_ORDER = [
  ['background', 'page ground'],
  ['surface', 'raised panel'],
  ['surfaceRaised', 'card on panel'],
  ['surfaceSunken', 'well / inset'],
  ['text', 'body copy'],
  ['muted', 'secondary copy'],
  ['border', 'hairline'],
  ['borderStrong', 'divider'],
  ['accent', 'primary action'],
  ['accentHover', 'action, hover'],
  ['accentText', 'text on action'],
  ['signal', 'status / attention'],
  ['signalText', 'text on status'],
  ['focusRing', 'focus ring'],
];

function fmtRatio(n) {
  return Number.isFinite(n) ? n.toFixed(2) + ':1' : '—';
}

function ratio(fg, bg) {
  if (!fg || !bg) return NaN;
  const r = gate.contrast(fg, bg);
  return Number.isFinite(r) ? r : NaN;
}

function mdEscape(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

function tokensSection(project) {
  const pal = project.palette ? palettes.byId(project.palette) : null;
  // Prefer the composed system; fall back to mapping the palette's canonical
  // schema into gate token names, so the table never shows a half-empty set.
  const c = (project.system && project.system.tokens && project.system.tokens.colors)
    || (pal ? colorsFromPalette(pal) : {})
    || {};
  const bg = c.background;
  const surface = c.surface || bg;
  const rows = TOKEN_ORDER.filter(([k]) => c[k]);
  if (!rows.length) return 'No palette recorded on this project.\n';

  const pairs = rows
    .filter(([k]) => k === 'text' || k === 'muted')
    .flatMap(([k]) => [ratio(c[k], bg), ratio(c[k], surface)])
    .filter(Number.isFinite);
  const worst = pairs.length ? Math.min(...pairs) : NaN;
  const verdict = Number.isFinite(worst) ? `Text pairs on the page ground and panels: worst ${fmtRatio(worst)} (AA needs 4.5:1).` : '';
  const lines = [];
  if (verdict) lines.push(verdict, '');
  lines.push(
    '| token | role | value | on page ground | on panel |',
    '| --- | --- | --- | --- | --- |'
  );
  for (const [key, role] of rows) {
    const v = c[key];
    // Text on the accent is only ever read on the accent: measure it there.
    const onBg = key === 'background' ? '—' : key === 'accentText' ? fmtRatio(ratio(v, c.accent)) + ' on accent' : fmtRatio(ratio(v, bg));
    const onSurface = key === 'background' || key === 'surface' || key === 'accentText' ? '—' : fmtRatio(ratio(v, surface));
    lines.push(`| \`--${key}\` | ${role} | \`${v}\` | ${onBg} | ${onSurface} |`);
  }
  return lines.join('\n') + '\n';
}

function typeSection(project) {
  // byId returns the raw preset (family ids), which is what resolve() needs;
  // list() returns the display shape.
  const preset = project.typography ? typography.byId(project.typography) : null;
  if (!preset) return 'No type pairing recorded on this project.\n';
  const r = typography.resolve(preset);
  const steps = (r.scale && typeof r.scale === 'object' ? Object.entries(r.scale) : []).filter(([, v]) => typeof v === 'string' || typeof v === 'number');
  const lines = [
    `**${preset.name}** — ${preset.personality || ''}`.trim(),
    '',
    `- Heading: ${r.headingFamily} (${(r.headingWeights || []).join(', ')})`,
    `- Body: ${r.bodyFamily} (${(r.bodyWeights || []).join(', ')})`,
    `- Source: ${r.license && r.license.source} · licence ${r.license && r.license.id}`,
    `- Delivery: loaded from \`${r.cssHref ? 'api.fontshare.com' : 'the stylesheet in the artifact'}\` — the studio does not bundle or redistribute font files (${r.license && r.license.redistribution ? 'redistribution allowed' : 'redistribution not allowed'}).`,
    '',
  ];
  if (steps.length) {
    lines.push('| step | size |', '| --- | --- |');
    for (const [k, v] of steps) lines.push(`| \`--step-${k}\` | ${v}${typeof v === 'number' ? 'px' : ''} |`);
    lines.push('');
  }
  return lines.join('\n');
}

function propsSection(html) {
  const schema = props.readSchemaSafe(html);
  if (!schema.length) return 'This page has no editable fields. Add a `dh-props` schema to make copy editable without regeneration.\n';
  const lines = ['| key | label | type | default |', '| --- | --- | --- | --- |'];
  for (const p of schema) {
    const d = p.type === 'boolean' ? String(p.default) : '`' + mdEscape(String(p.default)).slice(0, 60) + '`';
    lines.push(`| \`${p.key}\` | ${mdEscape(p.label)} | ${p.type} | ${d} |`);
  }
  lines.push('', 'Edit these in the studio with **Props**, or set them programmatically with `props.apply(html, values)` before serving.');
  return lines.join('\n') + '\n';
}

function gateSection(project) {
  const ab = activeArtboard(project);
  const report = (ab && ab.gate) || project.gate;
  if (!report) return 'No gate report recorded for this project.\n';
  const findings = report.findings || [];
  const lines = [
    `- Result: **${report.pass ? 'pass' : 'blocked'}**`,
    `- Checks run: ${(report.modes || ['static']).join(' + ')}`,
    `- Fix rounds: ${report.rounds || 1}`,
    '- Recorded during the last generation; re-run the gate before trusting it on a changed artifact.',
    `- Open findings: ${findings.length}`,
    '',
  ];
  if (findings.length) {
    lines.push('| severity | rule | detail |', '| --- | --- | --- |');
    for (const f of findings) lines.push(`| ${f.severity} | \`${f.rule}\` | ${mdEscape(f.message)} |`);
    lines.push('');
  }
  return lines.join('\n');
}

function activeArtboard(project) {
  const abs = project.artboards || [];
  return abs.find((a) => a.id === project.activeArtboard) || abs[0] || null;
}

/** Build the manifest. Returns markdown. */
function build(project) {
  const now = new Date().toISOString().slice(0, 10);
  const type = project.type || 'website';
  const dir = project.direction ? directions.byId ? directions.byId(project.direction) : null : null;
  const abs = project.artboards && project.artboards.length ? project.artboards : [{ id: 'main', name: 'Main', html: (project.artifact || {}).html || '' }];
  const active = activeArtboard(project) || abs[0];
  const html = (active && active.html) || (project.artifact && project.artifact.html) || '';

  const out = [];
  const title = String(project.name || 'Untitled').trim();
  const shortTitle = title.length > 64 ? title.slice(0, 64).replace(/\s+\S*$/, '') + '…' : title;
  out.push(`# ${shortTitle} — handoff`, '');
  out.push(`- Artifact type: \`${type}\``);
  out.push(`- Screens: ${abs.length}`);
  out.push(`- Exported: ${now}`);
  out.push(`- Source: Drafthouse Studio project \`${project.id}\``);
  if (dir) out.push(`- Direction: ${dir.label || dir.id}${Array.isArray(dir.posture) && dir.posture.length ? ' — ' + dir.posture.join('; ') : dir.blurb ? ' — ' + dir.blurb : ''}`);
  out.push('');

  out.push('## What to build', '');
  out.push('Each screen is a self-contained HTML document with no external runtime. Tokens below are the source of truth; the HTML is the reference implementation.', '');
  out.push('| screen | id | gate | file |', '| --- | --- | --- | --- |');
  for (const a of abs) {
    const g = (a.gate || project.gate || {});
    const status = g.pass === undefined ? 'not run' : g.pass ? 'pass' : 'blocked';
    out.push(`| ${mdEscape(a.name || 'Screen')} | \`${a.id}\` | ${status} | \`${safeFile(project.name || 'design')}-${a.id}.html\` |`);
  }
  out.push('');

  out.push('## Colour tokens', '');
  out.push(tokensSection(project));

  out.push('## Typography', '');
  out.push(typeSection(project));

  out.push('## Layout', '');
  const radius = (project.system && project.system.tokens && project.system.tokens.radius) || null;
  out.push(`- Radius: ${radius ? '`' + radius + '`' : 'per component (see HTML)'}`);
  out.push('- Breakpoints checked: 1280, 900, 390.');
  out.push('');

  out.push('## Editable fields', '');
  out.push(propsSection(html));

  out.push('## Quality report', '');
  out.push(gateSection(project));

  const found = (project.attachments || []).filter((a) => a.photo);
  if (found.length) {
    out.push('## Photographs', '');
    out.push('Stand-ins found by subject under open licences. Replace them with the client\'s own photos before launch, or keep the credits on the page.', '');
    out.push('| file | subject | credit | licence | source |', '| --- | --- | --- | --- | --- |');
    for (const a of found) {
      const ph = a.photo;
      out.push(`| \`${mdEscape(a.name)}\` | ${mdEscape(ph.query)} | [${mdEscape(ph.title)}](${ph.landing}) by ${mdEscape(ph.creator)} | ${mdEscape(ph.licence)} | ${mdEscape(ph.source)} |`);
    }
    out.push('');
  }

  out.push('## Notes', '');
  out.push('- Fonts are served by the font source under its own licence; do not re-host the font files.');
  out.push('- Colour values are hex in sRGB; the studio derives tints in OKLCH but ships hex.');
  out.push('- Re-run `node scripts/gate-tells.test.mjs` and `node scripts/audit-tokens.js` after changing tokens.');
  out.push('');
  return out.join('\n');
}

function safeFile(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'design';
}

module.exports = { build, tokensSection, typeSection, propsSection, gateSection };
