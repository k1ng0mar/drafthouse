'use strict';
/**
 * Artifact type taxonomy — what Claude Design's starter picker offers
 * (Prototype / Slide deck / templates), flattened into canonical types with
 * real prompt contracts. The interview's first question offers these exactly;
 * the chosen type shapes structure, platform framing, and gate sizing.
 */

const ARTIFACT_TYPES = [
  {
    id: 'website',
    label: 'Website / landing page',
    blurb: 'Marketing or content site: hero, sections, conversion focus.',
    contract: [
      'Marketing page: prioritize brand expression and conversion-focused design.',
      'One primary CTA; repeat it at most once at the end of a long page.',
      'Sections flow as a scroll narrative: hero → proof → detail → action.',
    ],
  },
  {
    id: 'web-app',
    label: 'Web app prototype',
    blurb: 'Clickable product UI: navigation, states, working interactions.',
    contract: [
      'App prototype: address BOTH interaction and visual design.',
      'Include the domain\'s real in-app modules and core states (empty, loaded, error) where relevant.',
      'Wire the primary flow so buttons and tabs actually switch views in-page.',
    ],
  },
  {
    id: 'mobile-app',
    label: 'Mobile app screens',
    blurb: 'Phone-frame screens with native patterns and 44px targets.',
    contract: [
      'Render screens inside a phone frame (~390px wide, rounded device chrome, status bar).',
      'Native patterns: iOS-style tab bar / large titles or Android Material nav; 44px minimum touch targets.',
      'Show 2-4 key screens side by side on one canvas; label each screen.',
    ],
  },
  {
    id: 'dashboard',
    label: 'Dashboard / tool',
    blurb: 'Data-dense UI: metrics, tables, charts, workflows.',
    contract: [
      'Dashboard: prioritize information architecture, metric presentation, data visualization, and operational workflows.',
      'Charts must use filled data encoding with real (labeled as sample) values — never outline-only charts.',
      'Dense but breathable: consistent 8px spacing grid, tabular numerals for figures.',
    ],
  },
  {
    id: 'diagram',
    label: 'Diagram / system map',
    blurb: 'Editorial diagram: nodes, labelled connections, one reading path.',
    contract: [
      'Diagram: the drawing carries the explanation. One title, no subtitle restating it, and no prose sentences inside the canvas — a 1 to 3 word label plus a caption outside it.',
      'Reading order is layout: nodes flow left to right or top to bottom along the main path, and a branch or store sits directly above or below the node that owns it. Neighbours in reading order are neighbours on the canvas.',
      'Label every connection with the action, protocol or payload it carries, and point the arrowhead at the receiver of the request. An unlabelled connector is a decorative line.',
      'Name what each node is in a short noun phrase, and signal its role by shape (start/end oval, step rect, decision diamond, store, external actor) rather than by fill alone.',
      'Nine nodes and twelve connections is the ceiling. Past that, split into an overview plus a detail instead of shrinking the type.',
      'One paper ground with ink text and two accent uses at most. 1px hairlines separate surfaces: no shadow, no gradient, no glow. Legend below the drawing, listing only marks that actually appear. All diagram text in one family at two sizes, names at 12px and connector labels at 9-10px.',
    ],
  },
  {
    id: 'wireframe',
    label: 'Wireframe / lo-fi layout',
    blurb: 'Greyscale structure: labelled boxes, hierarchy, no brand yet.',
    contract: [
      'Wireframe: agree the structure before any visual design. Greyscale only — no brand colour, no web fonts, no imagery.',
      'Every region is a labelled box saying what it will hold ("nav + logo", "hero h1 2 lines", "hero image 1440×600", "3 feature cards").',
      'Show hierarchy with size and weight only. Numbered section tags (01 HERO) are allowed here; they are scaffolding, not decoration.',
      'One screen per section of the page, drawn at a 1280px content width with 1px rules between regions.',
    ],
  },
  {
    id: 'design-system',
    label: 'Design system / tokens',
    blurb: 'Token sheet, type scale, components with states, usage rules.',
    contract: [
      'Design system page: a reference another person can build from. Tokens first, then type, then components, then rules.',
      'Every colour token shows its role name, its hex value, and its measured contrast against the surfaces it is used on. Use the ratios given in this brief verbatim — do not estimate.',
      'Every component shows its real states: default, hover, focus, disabled, and error where it accepts input. A component shown in one state is a picture, not a spec.',
      "Close with do/don't rules that name the failure they prevent (\"body text never sits on the accent surface\").",
      'This is a reference document, not a marketing page: no hero, no CTA, no conversion narrative. Density and scanning beat spectacle.',
    ],
  },
  {
    id: 'slides',
    label: 'Slide deck',
    blurb: 'Presentation: one slide per section, 1920×1080 framing.',
    contract: [
      'Deck: organize content slide by slide. Do NOT turn it into a long scrolling webpage.',
      'Each slide is a self-contained 16:9 frame stacked vertically with slide numbers. Mark every slide <section data-slide> so it exports to PDF and PPTX one frame per page.',
      'Frame CSS, exactly: section[data-slide] { width: 100%; aspect-ratio: 16 / 9; container-type: inline-size; overflow: hidden; box-sizing: border-box; }. Size all type, padding and gaps inside a slide in cqw (1cqw is 1% of the slide width, so on a 1920px slide 1cqw = 19.2px: a 96px title is 5cqw, 24px body is 1.25cqw). The slide then scales as one picture at any width and exports at exactly 1920×1080.',
      'Keep slide text as real HTML text (headings, paragraphs, lists), never baked into images or SVG, so it stays editable after export.',
      'Titles ≥ 36px and body ≥ 24px at 1920 wide (≥ 1.9cqw and ≥ 1.25cqw), one idea per slide, presenter notes not required.',
    ],
  },
  {
    id: 'one-pager',
    label: 'One-pager / document',
    blurb: 'A single polished page: proposal, summary, flyer.',
    contract: [
      'One-pager: a single cohesive page meant to be read top to bottom or printed.',
      'Typographic hierarchy carries it: strong headline, scannable sections, clear summary block.',
      'Print-friendly: no hover-dependent information, 12pt-equivalent minimum body size.',
    ],
  },
  {
    id: 'social',
    label: 'Marketing asset',
    blurb: 'Social graphic, email header, ad creative.',
    contract: [
      'Marketing asset: bold, self-contained visual with minimal copy.',
      'Fixed-canvas composition centered on the page; specify the intended dimensions in a caption.',
      'Brand-forward: the accent color and display type do the heavy lifting.',
    ],
  },
];

const byId = (id) => ARTIFACT_TYPES.find((t) => t.id === id) || null;

/** Fallback when the artifact type is unknown: score the brief against each
    type's blurb + contract keywords; ties → earlier entry. */
function inferFromBrief(brief) {
  if (!brief) return null;
  const v = String(brief).toLowerCase();
  const SIGNALS = {
    'website': ['landing', 'website', 'site', 'marketing', 'homepage', 'page for', 'startup'],
    'web-app': ['app', 'prototype', 'workflow', 'tool for', 'portal', 'platform'],
    'mobile-app': ['mobile', 'phone', 'ios', 'android', 'app screen'],
    'dashboard': ['dashboard', 'admin', 'metrics', 'analytics', 'monitor', 'tracker'],
    'diagram': ['diagram', 'flowchart', 'flow chart', 'architecture diagram', 'system diagram', 'sequence diagram', 'org chart', 'topology', 'schematic', 'wiring'],
    'design-system': ['design system', 'design tokens', 'token sheet', 'style guide', 'component library', 'brand guidelines', 'ui kit'],
    'wireframe': ['wireframe', 'wire frame', 'lo-fi', 'low fidelity', 'lofi', 'sketch', 'skeleton'],
    'slides': ['deck', 'slide', 'presentation', 'pitch'],
    'one-pager': ['one-pager', 'one pager', 'flyer', 'proposal', 'summary', 'fact sheet'],
    'social': ['social', 'ad creative', 'banner', 'email header', 'instagram', 'post'],
  };
  let best = null, bestScore = 0;
  for (const [tid, signals] of Object.entries(SIGNALS)) {
    const score = signals.reduce((n, s) => n + (v.includes(s) ? 1 : 0), 0);
    if (score > bestScore) { best = byId(tid); bestScore = score; }
  }
  return best;
}

/** Resolve a user-chosen option label back to a type. */
function resolve(value) {
  if (!value) return null;
  const v = String(value).trim().toLowerCase();
  return (
    ARTIFACT_TYPES.find((t) => t.id === v) ||
    ARTIFACT_TYPES.find((t) => t.label.toLowerCase() === v) ||
    ARTIFACT_TYPES.find((t) => {
      const words = t.label.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
      return words.some((w) => v.includes(w));
    }) ||
    null
  );
}

/** Canonical option labels for the interview's type question (+ escape hatch). */
function toFormOptions() {
  return ARTIFACT_TYPES.map((t) => t.label);
}

/** Rewrite a <dh-form> type question into the canonical taxonomy + assistance. */
function enrichFormQuestions(questions) {
  const labels = toFormOptions();
  for (const q of questions || []) {
    const isType = /^(output|type|artifact|kind)$/i.test(q.id || '') || /what should this be|artifact type|output type|type of/i.test(q.label || '');
    if (!isType) continue;
    const extras = (q.options || []).filter((o) => !labels.some((l) => l.toLowerCase() === String(o).toLowerCase())).slice(0, 1);
    q.options = [...labels, ...extras];
    q.optionHelp = Object.fromEntries(ARTIFACT_TYPES.map((t) => [t.label, t.blurb]));
    q.help = q.help || 'Determines the structure, platform framing, and sizing rules the build must follow (e.g. decks become 1920×1080 slides, mobile gets phone frames).';
    const def = String(q.defaultValue || '');
    q.defaultValue = labels.find((l) => l.toLowerCase() === def.toLowerCase()) || labels[0];
  }
  return questions;
}

/** Build-time contract block for the chosen type. */
function toPromptText(type) {
  if (!type) return '';
  return [
    `ARTIFACT TYPE: ${type.label}`,
    ...type.contract.map((c) => `- ${c}`),
  ].join('\n');
}

module.exports = { ARTIFACT_TYPES, byId, resolve, inferFromBrief, toFormOptions, enrichFormQuestions, toPromptText };
