'use strict';
/*
 * DESIGN.md export, in the open format Google Labs published for Stitch
 * (github.com/google-labs-code/design.md): design tokens as YAML front matter,
 * then the reasoning in fixed sections. A harness that builds the real product
 * (Claude Code, Codex, Hermes) can read it and keep the same look.
 */

const oklch = require('./oklch');

const ROLE_NOTES = {
  background: 'Page ground.',
  surface: 'Panels and cards that sit on the ground.',
  surfaceRaised: 'Surfaces above the panels (menus, popovers).',
  surfaceSunken: 'Wells and inputs set into a surface.',
  subtle: 'Quiet fills: selected rows, hover backgrounds.',
  text: 'Body text and headings.',
  muted: 'Secondary text: captions, metadata, help text.',
  accent: 'The one action colour: primary buttons, links, key highlights.',
  accentHover: 'Accent on hover and press.',
  accentText: 'Text and icons on the accent.',
  border: 'Hairlines and dividers.',
  borderStrong: 'Borders that must be seen: inputs, focused controls.',
  signal: 'Errors and alerts only.',
  signalText: 'Text on the signal colour.',
  focusRing: 'Keyboard focus outline.',
};

const q = (v) => JSON.stringify(String(v)); // YAML accepts JSON strings; '#' must be quoted
const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
const firstFamily = (stack) => (String(stack || '').split(',')[0] || '').replace(/["']/g, '').trim();

function ratio(a, b) {
  const r = a && b ? oklch.contrast(a, b) : null;
  return r ? r.toFixed(2) + ':1' : null;
}

/**
 * system: a stored or composed design system ({ name, tokens, guidance,
 * typography?, palette? }). dir: the direction it was composed with, if any.
 */
function build(system, { dir = null } = {}) {
  const t = (system && system.tokens) || {};
  const c = t.colors || {};
  const f = t.fonts || {};
  const ty = system && system.typography;
  const radius = t.radius || '8px';
  const spacing = (t.spacing && Array.isArray(t.spacing.scale) && t.spacing.scale.length ? t.spacing.scale : [4, 8, 12, 16, 24, 32, 48, 64, 96]);
  const steps = ['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl'];
  const heading = (ty && ty.headingFamily) || firstFamily(f.heading) || 'system-ui';
  const body = (ty && ty.bodyFamily) || firstFamily(f.body) || 'system-ui';
  const scale = (ty && ty.scale) || {};
  const sizeOf = (k, fallback) => String(scale[k] || fallback).split('/')[0];
  const lineOf = (k, fallback) => String(scale[k] || fallback).split('/')[1] || null;
  const name = String((system && system.name) || 'Design system').replace(/\s+/g, ' ').trim();
  const guidance = String((system && system.guidance) || '').trim();

  const y = ['---', 'version: alpha', `name: ${q(name)}`];
  const about = String((dir && dir.mood) || guidance).split(/(?<=\.)\s/)[0];
  if (about) y.push(`description: ${q(about.length > 200 ? about.slice(0, 200).replace(/\s+\S*$/, '') + '…' : about)}`);
  y.push('colors:');
  // Stitch reads "primary" as the key colour; here that is the accent.
  if (c.accent) y.push(`  primary: ${q(String(c.accent).toUpperCase())}`);
  for (const [k, v] of Object.entries(c)) if (/^#[0-9a-f]{3,8}$/i.test(String(v))) y.push(`  ${kebab(k)}: ${q(String(v).toUpperCase())}`);
  y.push('typography:');
  const typeRows = [
    ['display', heading, sizeOf('display', '3.25rem'), lineOf('display', '1.05'), (ty && ty.headingWeights && ty.headingWeights[ty.headingWeights.length - 1]) || 700],
    ['h1', heading, sizeOf('h1', '2.25rem'), lineOf('h1', '1.1'), (ty && ty.headingWeights && ty.headingWeights[0]) || 700],
    ['h2', heading, sizeOf('h2', '1.625rem'), lineOf('h2', '1.2'), (ty && ty.headingWeights && ty.headingWeights[0]) || 700],
    ['body-md', body, sizeOf('body', '1rem'), lineOf('body', '1.6'), (ty && ty.bodyWeights && ty.bodyWeights[0]) || 400],
    ['label', body, sizeOf('caption', '0.8125rem'), null, (ty && ty.bodyWeights && ty.bodyWeights[ty.bodyWeights.length - 1]) || 500],
  ];
  for (const [k, fam, size, lh, w] of typeRows) {
    y.push(`  ${k}:`, `    fontFamily: ${q(fam)}`, `    fontSize: ${size}`, `    fontWeight: ${w}`);
    if (lh) y.push(`    lineHeight: ${lh}`);
  }
  y.push('rounded:', `  sm: ${Math.max(2, Math.round(parseFloat(radius) / 2))}px`, `  md: ${radius}`, '  full: 9999px');
  y.push('spacing:');
  spacing.slice(0, steps.length).forEach((v, i) => y.push(`  ${steps[i]}: ${v}px`));
  // Component sub-tokens the spec accepts: backgroundColor, textColor,
  // typography, rounded, padding, size, height, width. Borders go in the prose.
  y.push('components:');
  if (c.accent) {
    y.push('  button-primary:', '    backgroundColor: "{colors.primary}"');
    if (c.accentText) y.push('    textColor: "{colors.accent-text}"');
    y.push('    typography: "{typography.label}"', '    rounded: "{rounded.md}"', '    padding: "12px 20px"');
  }
  if (c.surface) y.push('  card:', '    backgroundColor: "{colors.surface}"', '    textColor: "{colors.text}"', '    rounded: "{rounded.md}"', '    padding: "{spacing.xl}"');
  y.push('  input:', `    backgroundColor: ${c.surfaceSunken ? '"{colors.surface-sunken}"' : '"{colors.background}"'}`, '    textColor: "{colors.text}"', '    typography: "{typography.body-md}"', '    rounded: "{rounded.md}"');
  if (c.muted) y.push('  caption:', '    textColor: "{colors.muted}"', '    typography: "{typography.label}"');
  if (c.border) y.push('  divider:', '    backgroundColor: "{colors.border}"', '    height: 1px');
  y.push('---', '');

  const md = [];
  md.push('## Overview', '');
  if (dir) md.push(`${dir.label}: ${dir.mood}`, '');
  if (guidance) md.push(guidance, '');
  if (system && system.palette) md.push(`Palette: ${system.palette.name}${system.palette.character ? ` (${system.palette.character})` : ''}.`, '');

  md.push('## Colors', '');
  for (const [k, v] of Object.entries(c)) {
    if (!/^#[0-9a-f]{3,8}$/i.test(String(v))) continue;
    const on = k === 'accentText' ? c.accent : k === 'signalText' ? c.signal : /^(text|muted)$/.test(k) ? c.background : null;
    const r = on ? ratio(v, on) : null;
    md.push(`- **${kebab(k)} (${String(v).toUpperCase()}):** ${ROLE_NOTES[k] || 'Supporting colour.'}${r ? ` Contrast ${r} on ${k === 'accentText' ? 'accent' : k === 'signalText' ? 'signal' : 'background'}.` : ''}`);
  }
  md.push('', 'Text pairs meet WCAG AA (4.5:1). Derive tints and shades from these values; do not add new hues.', '');

  md.push('## Typography', '');
  md.push(`- Headings: ${heading}. Body and interface text: ${body}.`);
  if (ty && ty.note) md.push(`- ${ty.note}`);
  if (ty && ty.license) md.push(`- Licence: ${ty.license}.`);
  md.push('- Hierarchy comes from size and weight steps that are clearly apart; keep body text near 16px with a line height around 1.5 and lines under about 75 characters.', '');

  md.push('## Layout', '');
  md.push(`- Spacing steps: ${spacing.join(', ')} px. Related items sit close; separate groups get more space.`);
  md.push('- One shared content width and side gutter for every section, the footer included.', '');

  md.push('## Elevation & Depth', '');
  md.push('- Surfaces separate by tone first, then a hairline border. Shadows only on things that float (menus, dialogs), and never both a border and a wide shadow on one element.', '');

  md.push('## Shapes', '');
  md.push(`- Corner radius ${radius} on controls and cards; full rounding only for avatars and toggles.`, '');

  md.push('## Components', '');
  if (c.accent) md.push('- **button-primary:** the one main action per view, accent fill with the on-accent text colour.');
  if (c.surface) md.push(`- **card:** only for content that is a unit on its own; never a card inside a card.${c.border ? ' A 1px border in the border colour, or a tonal fill, not both with a wide shadow.' : ''}`);
  md.push(`- **input:** label above, ${c.borderStrong ? 'a 1px border in border-strong' : c.border ? 'a 1px border in the border colour' : 'a visible border'}, and a focus ring${c.focusRing ? ' in focus-ring' : ''}.`);
  if (c.muted) md.push('- **caption:** captions, metadata and help text in the muted colour.');
  md.push('');

  md.push("## Do's and Don'ts", '');
  for (const p of (dir && dir.posture) || []) md.push(`- Do: ${p}`);
  for (const d of [
    'Don\'t use gradient text, decorative grid or stripe backgrounds, or glow blobs.',
    'Don\'t put a small uppercase label above every heading, or a pulsing status dot in front of "Live".',
    'Don\'t repeat three-column icon cards across sections, or nest cards in cards.',
    'Don\'t lay text over a photo without a solid panel or scrim behind it.',
    'Don\'t label a link with its raw address ("mailto:…"); name the action.',
  ]) md.push(`- ${d}`);
  md.push('');
  return y.join('\n') + '\n' + md.join('\n');
}

/** The look a project was built with: its system, direction, palette, type pairing and tint, composed. */
function forProject(project) {
  const compose = require('./compose');
  const directions = require('./directions');
  const { system } = compose.composeSystem({
    designSystemId: project.designSystemId,
    directionId: project.direction,
    paletteId: project.palette,
    typographyId: project.typography,
    tint: project.tint || null,
  });
  const dir = project.direction && !(project.designSystemId && project.designSystemId !== 'default') ? directions.byId(project.direction) : null;
  return build({ ...system, name: system.name || project.name }, { dir });
}

module.exports = { build, forProject };
