'use strict';
/**
 * Built-in design direction library.
 *
 * Modeled on OpenDesign's directions.ts idea (studied, not copied): when the
 * user has no brand and no design system, the model must NOT improvise a
 * palette. It offers these named directions in its interview; one radio click
 * binds a deterministic token set + type stack + posture rules to the build.
 *
 * Tokens use hex (our gate verifies WCAG AA on hex pairs). Values were picked
 * OKLch-first, then serialized to hex. Every fg/bg pair passes AA 4.5:1.
 *
 * Adding a direction: append to DIRECTIONS. Keep them visually DISTINCT —
 * two near-identical directions defeat the purpose.
 */

const DIRECTIONS = [
  {
    id: 'editorial-print',
    typography: 'gambetta-general-sans',
    label: 'Editorial print',
    mood: 'Print-magazine feel: generous whitespace, large serif headlines, ink on paper with one restrained red. For editorial, publishing, and long-form briefs — not for dashboards or commerce.',
    tags: ['editorial','publishing','long-form','serif','print'],
    references: ['Monocle', 'FT Weekend', 'NYT Magazine'],
    tokens: {
      colors: { background: '#FBF9F4', surface: '#FFFFFF', text: '#1C1A17', muted: '#6B655C', accent: '#B33A2B', accentText: '#FFFFFF', border: '#E5E0D5' },
      fonts: { heading: "'Iowan Old Style', 'Charter', Georgia, serif", body: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
      radius: '2px',
    },
    posture: [
      'serif display, sans body; mono only for metadata like dates or issue numbers',
      'no shadows, no rounded cards — hairline borders and whitespace do the work',
      'one decisive image, cropped at the bottom edge only',
      'accent red appears at most twice per screen',
    ],
  },
  {
    id: 'brutalist-mono',
    typography: 'panchang-switzer',
    label: 'Brutalist mono',
    mood: 'Raw structure: hard 1px borders, zero radius, monospace headlines, one electric blue. For tools, manifestos, and technical brands that want edge.',
    tags: ['technical','brutalist','mono','edge','developer'],
    references: ['Bloomberg terminal aesthetics', 'Swiss punk zines', 'linear.app dark docs'],
    tokens: {
      colors: { background: '#F4F4F4', surface: '#FFFFFF', text: '#111111', muted: '#555555', accent: '#2244FF', accentText: '#FFFFFF', border: '#111111' },
      fonts: { heading: "'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, monospace", body: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
      radius: '0px',
    },
    posture: [
      'visible grid: 1px solid borders on every container, no border-radius anywhere',
      'mono section labels set in sentence case, as part of the heading line, never as a kicker above it',
      'hover = invert (background swaps with foreground in the same rule)',
      'no gradients, no shadows, no rounded pills',
    ],
  },
  {
    id: 'soft-product',
    typography: 'satoshi-cabinet',
    label: 'Soft product',
    mood: 'Modern SaaS calm: cool gray-white, slate text, one indigo accent, soft elevation. For product UIs, dashboards, and developer tools.',
    tags: ['saas','product','calm','modern','b2b'],
    references: ['Stripe', 'Linear', 'Notion'],
    tokens: {
      colors: { background: '#F7F8FA', surface: '#FFFFFF', text: '#1A2233', muted: '#5A6472', accent: '#4F46E5', accentText: '#FFFFFF', border: '#E2E6EC' },
      fonts: { heading: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif", body: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
      radius: '10px',
    },
    posture: [
      'one family, weight contrast carries hierarchy (600 display / 400 body)',
      'soft 1px borders + very subtle shadows on raised surfaces only',
      'accent indigo for primary actions and focus rings, nothing else',
      'data-dense tables and code blocks get mono at 13px',
    ],
  },
  {
    id: 'dark-console',
    typography: 'satoshi-cabinet',
    label: 'Dark console',
    mood: 'Terminal-adjacent dark UI: near-black green-tinted surfaces, light text, phosphor green accent, mono headings. For dev tools, infrastructure, and data products.',
    tags: ['dark','developer','infrastructure','terminal','data'],
    references: ['Warp', 'Grafana', 'Railway'],
    tokens: {
      colors: { background: '#101410', surface: '#171D17', text: '#E8EFE6', muted: '#9AA79A', accent: '#7FD68A', accentText: '#0C120C', border: '#2A332A' },
      fonts: { heading: "'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, monospace", body: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
      radius: '6px',
    },
    posture: [
      'tonal layering: surface steps lighter than background, never pure black cards',
      'mono for headings, labels, and numbers; sans for prose',
      'accent green for status, focus, and one primary action — never for body text',
      'borders slightly lighter than surfaces; avoid glow and neon',
    ],
  },
  {
    id: 'warm-grocer',
    typography: 'cabinet-switzer',
    label: 'Warm community',
    mood: 'Warm larder: deep cocoa ground, cream type, tomato accent, generous rounding. Evening-market warmth instead of beige. For cafés, gyms, studios, community and local commerce.',
    tags: ['friendly','local','community','warm','commerce'],
    references: ['late-evening bakery signage', 'Gusto', 'chalkboard price lists'],
    tokens: {
      colors: { background: '#221B14', surface: '#2E251B', text: '#F6EDDF', muted: '#C6B49C', accent: '#E0783C', accentText: '#221B14', border: '#453828' },
      fonts: { heading: "Georgia, 'Times New Roman', serif", body: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
      radius: '14px',
    },
    posture: [
      'deep cocoa ground with cream type — never invert to beige-on-white',
      'rounded cards (14px+) with warm borders; shadows only where something floats over the ground',
      'serif display with normal weight — warmth over grandeur',
      'tomato accent on primary buttons and one highlight per section; accent text is dark, not white',
      'hand-tuned rhythm: generous line-height in body copy, tight leading in display',
    ],
  },
  {
    id: 'alpine-minimal',
    typography: 'cabinet-switzer',
    label: 'Swiss minimal',
    mood: 'International typographic style: pure white, near-black, Swiss red used like a stamp. Strict grid, uppercase labels, no decoration. For agencies, portfolios, and cultural institutions.',
    tags: ['minimal','swiss','agency','portfolio','cultural'],
    references: ['Josef Müller-Brockmann posters', 'Vitsœ', 'Kosmische'],
    tokens: {
      colors: { background: '#FFFFFF', surface: '#F5F5F5', text: '#0A0A0A', muted: '#5C5C5C', accent: '#E11900', accentText: '#FFFFFF', border: '#D9D9D9' },
      fonts: { heading: "'Helvetica Neue', Helvetica, Arial, sans-serif", body: "'Helvetica Neue', Helvetica, Arial, sans-serif" },
      radius: '0px',
    },
    posture: [
      'rigid column grid; align everything to it, including images',
      'labels in the body face at a small size, sentence case; huge tight-tracked display headlines',
      'red only as a stamp: one mark, one line, or one number per screen',
      'no shadows, no radius, no gradients — typography is the design',
    ],
  },
  {
    id: 'botanic-calm',
    typography: 'zodiak-switzer',
    label: 'Botanic calm',
    mood: 'Wellness stillness: sage-tinted paper, deep forest text and accent, soft rounding, airy spacing. For health, sustainability, and mindful products.',
    tags: ['wellness','health','sustainable','calm','natural'],
    references: ['Aesop', 'Kew Gardens', 'Calm'],
    tokens: {
      colors: { background: '#F4F6F0', surface: '#FFFFFF', text: '#22301F', muted: '#64755E', accent: '#3E6B3A', accentText: '#FFFFFF', border: '#DCE3D4' },
      fonts: { heading: "'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif", body: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
      radius: '12px',
    },
    posture: [
      'airy: spacing unit larger than feels necessary; never crowd a section',
      'deep green for headings and primary actions; accent appears sparingly',
      'photography of real plants/people over illustration; rounded corners',
      'no pure black anywhere — the darkest value is forest ink',
    ],
  },
];

/** Resolve a user-chosen option label (or id) back to a library entry. */
function resolve(value) {
  if (!value) return null;
  const v = String(value).trim().toLowerCase();
  return (
    DIRECTIONS.find((d) => d.id === v) ||
    DIRECTIONS.find((d) => d.label.toLowerCase() === v) ||
    DIRECTIONS.find((d) => v.includes(d.id) || d.label.toLowerCase().includes(v)) ||
    null
  );
}

const byId = (id) => DIRECTIONS.find((d) => d.id === id) || null;

/** Fallback when the user doesn't choose a direction: score the brief against
    each direction's tags and pick the best keyword match; ties → earlier entry. */
function inferFromBrief(brief) {
  if (!brief) return null;
  const v = String(brief).toLowerCase();
  let best = null, bestScore = 0;
  for (const d of DIRECTIONS) {
    const score = (d.tags || []).reduce((n, t) => n + (v.includes(t.toLowerCase()) ? 1 : 0), 0);
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

/**
 * Directions for a brief that names none. A keyword match returns that one
 * direction (among equal matches, the one used least recently). With no
 * match, three are dealt from those the recent projects did not use, and a
 * short model call picks the best fit (pipeline.pickDirection): consecutive
 * builds no longer converge on one look.
 * recent: direction ids, newest first. rand: injectable for tests.
 */
function deal(brief, recent = [], rand = Math.random) {
  const v = String(brief || '').toLowerCase();
  const scored = DIRECTIONS.map((d) => ({ d, score: (d.tags || []).reduce((n, t) => n + (v.includes(t.toLowerCase()) ? 1 : 0), 0) }));
  const top = Math.max(...scored.map((x) => x.score));
  const age = (id) => { const i = recent.indexOf(id); return i < 0 ? Infinity : i; };
  if (top > 0) {
    const tied = scored.filter((x) => x.score === top).map((x) => x.d);
    return [tied.slice().sort((a, b) => age(b.id) - age(a.id))[0]];
  }
  const fresh = DIRECTIONS.filter((d) => age(d.id) >= 3);
  const pool = (fresh.length >= 3 ? fresh : DIRECTIONS).slice();
  const out = [];
  while (out.length < 3 && pool.length) out.push(pool.splice(Math.floor(rand() * pool.length) % pool.length, 1)[0]);
  return out;
}

/** Compact index for the generate prompt: the model must offer these labels. */
function toPromptIndex() {
  return DIRECTIONS.map((d) => `- ${d.label} — ${d.mood.split(':')[0].toLowerCase()} (fits: ${(d.tags || []).join(', ')})`).join('\n');
}

/** Full build-time spec: tokens + posture, injected when a direction is chosen. */
/**
 * The direction as prompt text. When the user chose a palette or a type
 * pairing, those replace the direction's own colours or fonts (the CSS token
 * block carries them), so they are left out here rather than contradicted.
 */
function toPromptText(dir, { omitColours = false, omitFonts = false } = {}) {
  if (!dir) return '';
  const c = dir.tokens.colors;
  return [
    `ACTIVE VISUAL DIRECTION: ${dir.label} (from the studio direction library — follow it exactly)`,
    `Mood: ${dir.mood}`,
    ...(omitColours ? ['Colours: use the CSS TOKENS block below (the chosen palette replaces the direction colours).'] : [
      `Background: ${c.background}; surface: ${c.surface}`,
      `Text: ${c.text}; muted text: ${c.muted}`,
      `Accent: ${c.accent} (text on accent: ${c.accentText}); border: ${c.border}`,
    ]),
    ...(omitFonts ? ['Fonts: use the TYPOGRAPHY block below (the chosen pairing replaces the direction fonts).'] : [
      `Heading font: ${dir.tokens.fonts.heading}`,
      `Body font: ${dir.tokens.fonts.body}`,
    ]),
    `Corner radius: ${dir.tokens.radius}`,
    `Posture rules:`,
    ...dir.posture.map((p) => `- ${p}`),
    `References for feel (do not copy): ${dir.references.join(', ')}`,
  ].join('\n');
}

/** Option labels + swatch hexes for the interview form (frontend renders dots). */
function toFormOptions() {
  return DIRECTIONS.map((d) => ({
    label: d.label,
    swatch: [d.tokens.colors.background, d.tokens.colors.accent, d.tokens.colors.text],
  }));
}

/** Enrich a <dh-form> direction question with library labels + swatches + help.
    Host-owned: if the question is about visual direction, the library IS the
    option set (plus an escape hatch). No intersection heuristics. */
function enrichFormQuestions(questions) {
  const labels = toFormOptions().map((o) => o.label);
  for (const q of questions || []) {
    const isDirection = /direction|visual|aesthetic|look|feel/i.test(q.id || '') || /direction|aesthetic|look|feel|visual style/i.test(q.label || '');
    if (!isDirection) continue;
    const extras = (q.options || []).filter((o) => !labels.some((l) => String(o).toLowerCase().includes(l.toLowerCase().split(' ')[0]))).slice(0, 1);
    q.options = [...labels, ...extras];
    q.swatches = Object.fromEntries(toFormOptions().map((o) => [o.label, o.swatch]));
    q.optionHelp = Object.fromEntries(DIRECTIONS.map((d) => [d.label, d.mood.split('. ')[0].replace(/\.$/, '') + '. Fits: ' + (d.tags || []).slice(0, 3).join(', ') + '.']));
    q.help = q.help || 'Sets the palette, type pairing, and layout posture for the whole design. One click binds a fixed token set — no improvising.';
    const def = String(q.defaultValue || '');
    q.defaultValue = labels.find((l) => l.toLowerCase() === def.toLowerCase()) || labels[0];
  }
  return questions;
}

module.exports = { DIRECTIONS, resolve, byId, inferFromBrief, deal, toPromptIndex, toPromptText, toFormOptions, enrichFormQuestions };
