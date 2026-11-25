/**
 * Typography presets — the second axis of a design system, independent of colour.
 *
 * A pairing is not a design system. A preset carries hierarchy, density, the
 * actual weights the family ships, a concrete type scale, and the licence the
 * files travel under, so a design can be rebuilt and shipped honestly.
 *
 * Source: Fontshare (Indian Type Foundry). Files are delivered from ITF's API
 * servers, referenced by <link> — Drafthouse never redistributes font files.
 * Licence: ITF Free Font License 2.0 for closed-source families, which allows
 * web embedding and self-hosting but forbids redistribution of the files.
 * https://fontshare.com/licenses/itf-ffl
 */

const SOURCE = 'fontshare';
const LICENSE = 'ITF-FFL-2.0';
const LICENSE_URL = 'https://fontshare.com/licenses/itf-ffl';

/** Families whose weight availability was verified against the live API. */
const FAMILIES = {
  'cabinet-grotesk': { name: 'Cabinet Grotesk', weights: [300, 400, 500, 700, 800, 900], kind: 'display-sans' },
  switzer: { name: 'Switzer', weights: [300, 400, 500, 600, 700, 800, 900], kind: 'sans' },
  gambetta: { name: 'Gambetta', weights: [300, 400, 500, 600, 700], kind: 'serif' },
  'general-sans': { name: 'General Sans', weights: [300, 400, 500, 600, 700, 900], kind: 'sans' },
  'clash-display': { name: 'Clash Display', weights: [300, 400, 500, 600, 700], kind: 'display-sans' },
  zodiak: { name: 'Zodiak', weights: [300, 400, 600, 700, 800, 900], kind: 'serif' },
  satoshi: { name: 'Satoshi', weights: [300, 400, 500, 700, 900], kind: 'sans' },
  panchang: { name: 'Panchang', weights: [300, 400, 500, 600, 700, 800], kind: 'display-sans' },
};

/** A concrete scale in rem, not adjectives. Body is the anchor at 1rem/16px. */
const SCALES = {
  editorial: { display: '4.5rem/0.98', h1: '3rem/1.05', h2: '2rem/1.15', h3: '1.375rem/1.3', body: '1.0625rem/1.7', caption: '0.8125rem/1.5' },
  product: { display: '3.25rem/1.05', h1: '2.25rem/1.1', h2: '1.625rem/1.2', h3: '1.1875rem/1.35', body: '1rem/1.65', caption: '0.78125rem/1.45' },
  expressive: { display: '5.5rem/0.92', h1: '3.5rem/1', h2: '2.25rem/1.1', h3: '1.4375rem/1.28', body: '1.0625rem/1.7', caption: '0.8125rem/1.5' },
  institutional: { display: '4rem/1', h1: '2.75rem/1.08', h2: '1.875rem/1.18', h3: '1.3125rem/1.32', body: '1.0625rem/1.68', caption: '0.8125rem/1.5' },
};

const PRESETS = [
  {
    id: 'cabinet-switzer',
    name: 'Cabinet Grotesk / Switzer',
    heading: 'cabinet-grotesk',
    body: 'switzer',
    weights: { heading: [700, 800], body: [400, 500] },
    scale: 'product',
    personality: ['confident', 'contemporary', 'architectural'],
    suitableFor: ['website', 'web-app', 'dashboard', 'one-pager'],
    densities: ['medium', 'airy'],
    note: 'Tight, slightly condensed display over a workmanlike UI face. The safest pairing that does not look like a template.',
  },
  {
    id: 'gambetta-general-sans',
    name: 'Gambetta / General Sans',
    heading: 'gambetta',
    body: 'general-sans',
    weights: { heading: [500, 600], body: [400, 500] },
    scale: 'editorial',
    personality: ['editorial', 'sophisticated', 'publication'],
    suitableFor: ['website', 'one-pager', 'slides', 'social'],
    densities: ['airy'],
    note: 'Serif display for authority, neutral body for reading. Use when the page carries real writing, not a slogan.',
  },
  {
    id: 'clash-general-sans',
    name: 'Clash Display / General Sans',
    heading: 'clash-display',
    body: 'general-sans',
    weights: { heading: [600, 700], body: [400, 500] },
    scale: 'expressive',
    personality: ['expressive', 'bold', 'creative-technology'],
    suitableFor: ['website', 'mobile-app', 'one-pager'],
    densities: ['medium'],
    note: 'Loud display face with a quiet reading face. Good for launches and product theatres; poor for dense data.',
  },
  {
    id: 'zodiak-switzer',
    name: 'Zodiak / Switzer',
    heading: 'zodiak',
    body: 'switzer',
    weights: { heading: [600, 700], body: [400, 500] },
    scale: 'institutional',
    personality: ['luxury', 'financial', 'premium-editorial'],
    suitableFor: ['website', 'one-pager', 'slides'],
    densities: ['airy', 'medium'],
    note: 'Serif with weight and a neutral instrument beside it. Restraint reads as expense here — do not add decoration.',
  },
  {
    id: 'satoshi-cabinet',
    name: 'Satoshi / Cabinet Grotesk',
    heading: 'cabinet-grotesk',
    body: 'satoshi',
    weights: { heading: [700, 800], body: [400, 500] },
    scale: 'product',
    personality: ['modern-product', 'saas', 'systematic'],
    suitableFor: ['web-app', 'dashboard', 'mobile-app'],
    densities: ['dense', 'medium'],
    note: 'Interface first: Satoshi carries dense UI copy, Cabinet takes the numbers and section heads.',
  },
  {
    id: 'panchang-switzer',
    name: 'Panchang / Switzer',
    heading: 'panchang',
    body: 'switzer',
    weights: { heading: [600, 700], body: [400, 500] },
    scale: 'expressive',
    personality: ['experimental', 'technical', 'futuristic'],
    suitableFor: ['website', 'one-pager', 'social'],
    densities: ['medium'],
    note: 'Geometric display as a graphic object. Use sparingly and keep body copy plain — the contrast is the point.',
  },
];

function list() {
  return PRESETS.map((p) => ({
    id: p.id,
    name: p.name,
    heading: FAMILIES[p.heading].name,
    body: FAMILIES[p.body].name,
    kind: `${FAMILIES[p.heading].kind} + ${FAMILIES[p.body].kind}`,
    personality: p.personality,
    suitableFor: p.suitableFor,
    scale: p.scale,
    source: SOURCE,
    license: LICENSE,
    preview: cssHref(p),
  }));
}

function byId(id) {
  return PRESETS.find((p) => p.id === id) || null;
}

/** CSS request URL. Files come from ITF's API; nothing is bundled or reshared. */
function cssHref(preset) {
  if (!preset) return '';
  const fam = (id, weights) => `f[]=${id}@${weights.join(',')}`;
  const parts = [
    fam(preset.heading, preset.weights.heading),
    fam(preset.body, preset.weights.body),
  ];
  return `https://api.fontshare.com/v2/css?${parts.join('&')}&display=swap`;
}

/**
 * Resolve a preset into the facts a prompt or a gate needs: family stacks,
 * scale steps, the stylesheet to link, and the licence record to carry forward.
 */
function resolve(preset) {
  if (!preset) return null;
  const h = FAMILIES[preset.heading];
  const b = FAMILIES[preset.body];
  return {
    id: preset.id,
    name: preset.name,
    headingFamily: h.name,
    bodyFamily: b.name,
    headingStack: `'${h.name}', ${h.kind === 'serif' ? 'Georgia, serif' : 'system-ui, sans-serif'}`,
    bodyStack: `'${b.name}', ${b.kind === 'serif' ? 'Georgia, serif' : 'system-ui, sans-serif'}`,
    headingWeights: preset.weights.heading,
    bodyWeights: preset.weights.body,
    scale: SCALES[preset.scale],
    scaleName: preset.scale,
    cssHref: cssHref(preset),
    personality: preset.personality,
    suitableFor: preset.suitableFor,
    note: preset.note,
    license: { source: SOURCE, id: LICENSE, url: LICENSE_URL, redistribution: false },
  };
}

/** Pick a preset from the brief when the user has not chosen one. */
const SIGNALS = [
  [/dashboard|admin|console|analytics|saas|product|app\b/i, 'satoshi-cabinet'],
  [/editorial|magazine|journal|essay|publication|newsletter|report/i, 'gambetta-general-sans'],
  [/luxury|finance|bank|investment|premium|private|wealth|hotel/i, 'zodiak-switzer'],
  [/launch|festival|music|creative|studio|agency|experimental|bold/i, 'clash-general-sans'],
  [/technical|engineering|infrastructure|aerospace|robotics|data/i, 'panchang-switzer'],
  [/restaurant|cafe|retreat|garden|farm|museum|archive/i, 'gambetta-general-sans'],
  [/landing|website|startup|service|clinic|workshop|school/i, 'cabinet-switzer'],
];

function inferFromBrief(brief) {
  const text = String(brief || '');
  for (const [re, id] of SIGNALS) if (re.test(text)) return id;
  return 'cabinet-switzer';
}

/** Never Inter, never a display face for reading copy, never a silent fallback. */
function audit(html, resolved) {
  const findings = [];
  if (!resolved) return findings;
  const css = (html.match(/<style[^>]*>([\s\S]*?)(?:<\/style>|$)/gi) || []).join('\n');
  const stacks = [...css.matchAll(/font-family\s*:([^;}]+)/gi)].map((m) => m[1].trim());
  const bodyRules = [...css.matchAll(/(?:^|})\s*(body|html|:root|p|li|td)\b[^{]*\{([^}]*)\}/gi)].map((m) => m[2]);
  const joined = stacks.join(' ');

  const stock = joined.match(/\b(Inter|Geist)\b(?! Mono)/i);
  if (stock && !/Switzer|General Sans|Satoshi|Cabinet|Gambetta|Zodiak|Panchang|Clash/i.test(css)) {
    findings.push({ severity: 'P1', rule: 'type-inter', message: `${stock[1]} is the default-font tell. Use the typography preset that was chosen for this design.` });
  }
  const headingUsed = new RegExp(resolved.headingFamily.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(css);
  const bodyUsed = new RegExp(resolved.bodyFamily.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(css);
  if (!headingUsed && !bodyUsed) {
    findings.push({
      severity: 'P1',
      rule: 'type-preset',
      message: `The chosen typography is ${resolved.name}, but the document uses neither family. Link the Fontshare stylesheet and use '${resolved.headingFamily}' for headings and '${resolved.bodyFamily}' for body text.`,
    });
  }
  const displayForBody = bodyRules.some((r) => new RegExp(resolved.headingFamily, 'i').test(r) && /font-size\s*:\s*(0?\.\d+rem|1(?:\.\d+)?rem|[0-9]{1,2}px)/.test(r));
  if (displayForBody) {
    findings.push({ severity: 'P2', rule: 'type-display-body', message: `'${resolved.headingFamily}' is being used for small reading text. Display faces belong in headings; set body copy in '${resolved.bodyFamily}'.` });
  }
  return findings;
}

module.exports = { PRESETS, FAMILIES, SCALES, SOURCE, LICENSE, LICENSE_URL, list, byId, cssHref, resolve, inferFromBrief, audit };
