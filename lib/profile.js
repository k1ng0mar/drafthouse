'use strict';
/**
 * Per-type gate profiles.
 *
 * Every artifact used to face the same twenty checks, which is wrong at the
 * edges: a wireframe has no palette to drift from and no type pairing to
 * respect, so brand- and ornament-level findings are noise there; an email is
 * judged on entirely different constraints than a landing page.
 *
 * A profile says which *families* of rule apply. Rules keep their own severity;
 * the profile only decides whether they run at all. Adding a type is then a
 * contract plus a profile entry, not a fork of the gate.
 */

const FAMILY = {
  // document integrity — always
  'doc-title': 'structure',
  'html-lang': 'structure',
  'meta-viewport': 'structure',
  'framework-cdn': 'structure',
  'unclosed-style': 'structure',
  'unclosed-script': 'structure',
  'render-empty': 'structure',
  'restraint-emoji': 'structure',
  'props-schema': 'structure',
  'props-refs': 'structure',
  'props-missing': 'structure',

  // brand colour — meaningless before visual design exists
  'token-contrast': 'colour',
  'palette-drift': 'colour',
  'token-drift': 'colour',
  'render-contrast': 'colour',
  'tell-cream': 'colour',
  'restraint-gradients': 'colour',
  'restraint-shadows': 'colour',

  // type choices
  'type-inter': 'type',
  'type-preset': 'type',
  'type-display-body': 'type',
  'tell-serif': 'type',

  // decorative habits — the slop tells
  'tell-arrows': 'ornament',
  'tell-cards': 'ornament',
  'tell-icon-trio': 'ornament',
  'tell-italic-headline': 'ornament',
  'tell-dots': 'ornament',
  'tell-sparkle': 'ornament',
  'tell-glow': 'ornament',
  'tell-grain': 'ornament',
  'tell-eyebrow': 'ornament',
  'tell-pulse-dot': 'ornament',
  'tell-status-dot': 'ornament',
  'tell-fade-scroll': 'ornament',
  'tell-numbered': 'ornament',
  'tell-side-border': 'ornament',
  'tell-pill': 'ornament',
  'tell-gradient-text': 'ornament',
  'tell-pattern-bg': 'ornament',
  'tell-hard-shadow': 'ornament',
  'tell-edge-and-shadow': 'ornament',
  'tell-marquee': 'ornament',
  'tell-blink-cursor': 'ornament',
  'tell-nested-cards': 'ornament',
  'motion-bounce': 'ornament',
  // The craft floor (lib/floor.js) supplies its own families; merging them here
  // keeps type-scoping in one place instead of two that can drift.
  ...require('./floor').FAMILY,

  // reading quality
  'type-justify': 'type',
  'type-flat-hierarchy': 'type',
  'type-line-height': 'type',
  'type-all-caps': 'type',
  'type-tracking': 'type',
  'render-line-length': 'type',
  'heading-skip': 'structure',
  'render-js-error': 'structure',
  'broken-image': 'content',

  // copy honesty — applies at every fidelity
  'placeholder-content': 'content',
  'placeholder-assets': 'content',
  'tell-buzzwords': 'content',
  'tell-invented-stat': 'content',
  'copy-em-dash': 'content',
  'copy-forced-contrast': 'content',
  'copy-theater': 'content',
  'copy-raw-link': 'content',

  // geometry at real widths — applies at every fidelity
  'render-overflow-x': 'layout',
  'render-clipped': 'layout',
  'render-tiny': 'layout',
  'render-gutter': 'layout',
  'render-placeholder-field': 'layout',
  'render-unverified': 'layout',
  'render-covered': 'layout',
  'render-hidden-content': 'layout',
  'render-cramped': 'layout',
  'render-heading-spacing': 'layout',
  'render-image-hidden': 'layout',
  'render-stress': 'layout',
  'render-tap-target': 'layout',
  'render-image-contrast': 'colour',

  // wireframe-only checks
  'wire-colour': 'wire',
  'wire-imagery': 'wire',
  'wire-unlabelled': 'wire',

  // design-system-only checks
  'ds-states': 'ds',
  'ds-values': 'ds',
  'ds-contrast': 'ds',
};

const ALL = ['structure', 'colour', 'type', 'ornament', 'content', 'layout'];

/** type → families that still apply. Absent types get the full gate. */
const PROFILES = {
  // A wireframe has no brand, so colour, type and ornament families would all be
  // measuring something that has not been decided yet.
  wireframe: ['structure', 'content', 'layout', 'wire'],
  // A design system is a brand artifact, but its specimens are legitimately
  // card-shaped and pill-shaped: those two tells would fire on the format itself.
  'design-system': [...ALL, 'ds'],
  // A diagram labels structure with small uppercase eyebrows on purpose, and
  // arrows are the content rather than a CTA habit.
  diagram: ALL,
};

/** Rules a given type cannot be judged on, even inside an allowed family. */
const EXEMPT = {
  // A design system documents component shapes and a kicker style on purpose:
  // showing a card, a pill or an eyebrow specimen is the content, not a habit.
  'design-system': ['tell-cards', 'tell-pill', 'tell-eyebrow', 'floor-tracked-caps'],
  // A diagram's small tracked labels and arrow icons are the format, not a habit.
  diagram: ['tell-eyebrow', 'tell-arrows'],
};

function profileFor(type) {
  const families = PROFILES[type] || ALL;
  return new Set(families);
}

/** Does this rule apply to this artifact type? */
function allows(type, rule) {
  const family = FAMILY[rule];
  if (!family) return true; // unknown rule: never silently drop a finding
  return profileFor(type).has(family);
}

/** Keep only findings that apply to the type. */
function filter(findings, type) {
  // Always a copy. Callers clear the array they passed in; returning it here
  // silently erased every finding for types without a custom profile.
  if (!type || !PROFILES[type]) return findings.slice();
  const exempt = EXEMPT[type] || [];
  return findings.filter((f) => allows(type, f.rule) && !exempt.includes(f.rule));
}

module.exports = { FAMILY, PROFILES, EXEMPT, ALL, profileFor, allows, filter };
