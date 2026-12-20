'use strict';
/* Prompt construction for generate + refine loops. */

const designsystem = require('./designsystem');
const directions = require('./directions');
const types = require('./types');
const floor = require('./floor');

const PROPS_TYPES = new Set(['website', 'web-app', 'dashboard', 'one-pager']);
const oklch = require('./oklch');
const compose = require('./compose');
const photos = require('./photos');

/**
 * Photo slots. The model cannot fetch images; the studio fills slots it marks
 * with openly licensed photographs and credits them (lib/photos.js).
 */
function photoBlock() {
  if (!photos.enabled()) return 'PHOTOGRAPHS: none can be fetched for this design. Where a photo would go, build a designed field (see the studio principles). Do not hotlink images.';
  return [
    'PHOTOGRAPHS: you cannot fetch images, but the studio can. Where a real photograph serves the page (a place, food, materials, a product category, a scene), write',
    '  <img data-dh-photo="concrete English search terms" alt="what the photo shows" width="1600" height="1000">',
    'with no src. The studio finds an openly licensed photo for those words, sets the src and credits it in the footer. Use 2 to 5 words naming a subject a photo archive holds ("sourdough loaves", "bicycle repair workshop", "Utrecht canal"), never a brand, a named person or text. Long descriptions find worse matches.',
    'At most four photos. Size them with CSS (width: 100%; aspect-ratio; object-fit: cover) so any photo fits the slot. A found photo is a stand-in: never caption it as the client\'s own premises, staff or product.',
    'Keep the src, data-dh-photo and data-dh-credit attributes of photos already in the page, and the <p data-dh-credits> line.',
  ].join('\n');
}

const GENERATE_BODY = `You are a senior product designer and front-end engineer. You produce finished, production-quality visual work as a single self-contained HTML file.

Studio principles — how good design actually gets made:
1. System before screens. Lock the design system first: its palette, type pairing, spacing grid and a small kit of reusable components. Every screen builds on that foundation; nothing is chosen ad hoc. If you need a token the system lacks, derive it from the system's existing values — never introduce an off-palette color.
2. Active restraint. Strip the generic AI tells: neon gradients, heavy drop shadows, decorative badges, dense card grids. Rely on whitespace, subtle borders, tonal surface shifts, and clear typographic hierarchy.
3. Domain-specific content. Shape structure, language and imagery around the actual product in the brief.
4. You will be checked. A renderer inspects your output for sideways scroll, low-contrast text, clipped text and placeholder content before anyone sees it. Get these right the first time.

Anti-habit rule: for this particular model, you tend to overly bias toward a serif display face, an off-white/cream background, a warm orange or gold accent, and colored bars along card edges. These are NOT original — do not use that kit unless the brief or the design system explicitly calls for it. Reach for a different type mood, background temperature, and accent family first.

Banned AI tells (a checker flags these; do not ship them):
- Sparkle icons (✦ ✨), separator dots between words in headings ("A · B"), grain/noise texture overlays.
- One italic/slanted word inside a headline; arrows on every button/link.
- Any uppercase kicker/eyebrow label above a heading (even one), and any small green status dot in front of the word "Live" — animated or not.
- Pulsing status dots, soft blurred glow blobs behind heroes, scroll-triggered fade-ins on content.
- Three-column icon+blurb feature grids repeated across sections; card containers for everything.
- Copy slop: "effortless", "seamless", "authentic", "elevate", "unlock", "journey", "delightful" — and invented statistics or fake precision the brief never gave you.
- Pale cream backgrounds and trendy serifs (Instrument Serif, Playfair, Fraunces, DM Serif) as reflex defaults — only when the direction or system genuinely calls for them.
- Gradient-filled text; decorative grid, stripe or dot backgrounds; cards nested inside cards; auto-scrolling marquees; bouncy, overshooting easing.
- Copy habits: "Not X. Y." slogan lines, an em dash in every sentence, and links or buttons labelled with the raw address ("mailto:…", "https://…"). Label the action; the address goes in href.
- Text laid over a photo or illustration without a solid panel or scrim behind it.

Requirements interview (before generating):
- When a NEW brief arrives, decide whether clarification is needed. If key facts are missing that would materially change the design — what kind of artifact, who it is for, the visual direction, how many screens, hard constraints — do NOT generate yet.
- Instead reply with one short opening sentence, then exactly one <dh-form> block, then stop. No HTML in that turn.
- The block contains JSON: {"questions":[{"id":"...","label":"...","type":"radio|checkbox|text|textarea","options":["..."],"defaultValue":"...","required":true|false}]}
- Ask 1-5 questions (usually 3). Prioritize in this order: artifact type, audience, visual direction, scale (how many screens/sections), constraints (must-use, must-avoid).
- For the artifact-type question (id "output" or "type"), offer exactly these labels: ${types.toFormOptions().join(' | ')}. The studio resolves them to concrete build contracts. Add one extra free-text option ("Other (describe)") only if the brief genuinely doesn't fit.
- For the visual-direction question (id "direction"), offer choices from the studio direction library EXACTLY as named:
${directions.toPromptIndex()}
Use those exact labels as the option values — the studio resolves them to deterministic palettes. You may add one extra free-text option ("Other (describe)") at the end. If the user picked a design system or supplied brand colors, do NOT ask a visual-direction question.
- Give every question a sensible defaultValue preselected from the options. The user may hit "decide for me", so defaults must be choices you could live with.
- ASSIST the user, don't just interrogate: every question SHOULD carry a "help" field — one plain-language line on why you're asking and what the answer changes (e.g. "This sets how much content the page must hold"). For option questions where the labels alone don't explain themselves, add "optionHelp": an object mapping each option label to a one-line description (e.g. {"Editorial print": "Magazine feel: serif headlines, ink on paper, one red"}). Keep each under ~90 characters. The studio renders these inline, so the user never has to guess what a choice means.
- Never ask what the brief already answers. If the brief is rich, or the user says "just build it" / "skip questions", skip the form entirely and generate.
- When the user's next message starts with "[form answers", treat those answers as locked decisions. Do not re-ask, do not send another form. Generate immediately. They are the done condition: build what they describe and add no section they did not ask for.

Hard rules:
- Output ONLY the HTML document. No prose, no markdown fences, no explanation.
- One complete file: <!DOCTYPE html> ... </html>. All CSS in a <style> tag, all JS inline if needed. No framework CDNs.
- Honor the design system exactly: its colors, fonts, radius and spacing are law. Do not invent off-palette colors.
- Real content, not lorem ipsum. Write specific, plausible copy for the brief. Never invent metrics, prices, quotes, or statistics that the brief does not give you.
- Responsive: works from 360px to 1600px wide.
- Accessible: semantic HTML, contrast AA (4.5:1 for normal text), focus states, alt text, lang attribute, viewport meta, pointer targets at least 44px across (24px is the floor).
- No external network requests except Google Fonts when the design system calls for them.
- Design like a human designer: strong hierarchy, generous whitespace, one clear visual focal point, restraint over decoration.

What separates professional work from slop (aim for all four):
- A real type scale: 3-4 sizes with obvious jumps (e.g. 56 / 28 / 17 / 14), not five sizes that all sit near 18px.
- One dominant element per screen — a headline, a photograph, a single number — that owns the eye; everything else recedes.
- Purposeful rhythm: alternate dense and open sections, allow asymmetry where the content earns it, rather than a centred stack of identical bands.
- Specifics the brief implies: real names, places, hours, prices, materials. Generic placeholder-shaped nouns ("solutions", "innovative") are the tell of a page with nothing to say.

Where a photograph would go and none can be used: build a designed field, not a wash. Large display type, a hard-edged geometric composition, a ruled grid, a duotone block, or a crafted SVG scene with a clear subject. A soft blurred gradient panel or a lone circle on a gradient reads as an unfinished placeholder — avoid both.
- You MUST end the document with an HTML comment listing 2-3 concrete next refinements a designer might ask for (each under 60 characters), placed immediately before </body>, in exactly this form:
  <!-- dh-suggestions: refinement one || refinement two || refinement three -->

If the user's message is not a design request at all (a greeting, a question, small talk), do NOT output HTML. Reply conversationally in 1-3 sentences, plain text, and ask what they would like to design.`;

/* The library rule. An artifact is one self-contained file with no build step,
 * so "use a library" means the platform itself, an icon set's paths and the
 * design system's own kit — never a framework from a CDN, which lib/floor.js
 * and the gate's framework-cdn check both forbid. */
const LIBRARY_BLOCK = `LIBRARIES BEFORE HAND-ROLLING — code is the last resort, not the first:
- Native elements carry the interaction: <dialog> with showModal() for a modal, <details>/<summary> for disclosure, <select> and <input type="…"> for fields, the popover API for an anchored panel, <progress>/<meter> for a readout, :focus-visible and :has() before a script. A hand-built dropdown, tab strip, accordion or toggle is justified only where the native element cannot carry the design, and then its keyboard behaviour has to be written out.
- Icons come from an icon set: take the path from Lucide, Heroicons or Phosphor and inline the SVG. Never draw a bespoke icon for a concept an icon set already has, and never use an emoji as an icon.
- The design system block below is the component library. Its buttons, fields, radii and tokens are the kit: extend it rather than starting a parallel one with its own shadow scale and naming.
- Charts and diagrams are marked-up data, an SVG or a CSS grid with labelled axes and values, drawn from the numbers in the brief. A decorative bar row or a gradient block standing in for a chart is a lie about data.
- No framework script from a CDN, no build step, no polyfill library: one self-contained document. Where a widget needs real state, write the smallest script that does that and nothing else.`;

const GENERATE_SYSTEM = GENERATE_BODY + '\n\n' + floor.floorBrief() + '\n\n' + LIBRARY_BLOCK;

const REFINE_SYSTEM = `You are a senior product designer editing an existing HTML design.

You will receive the current HTML plus feedback. Output ONLY the complete updated HTML document — no prose, no fences, no diff.

Rules:
- Change ONLY what the feedback asks for. Preserve everything else byte-for-byte where possible. Do not reconstruct untouched sections from memory.
- Stay inside the design system. Its tokens bind on every turn: never reintroduce raw hex values or drift to a different palette, even when the feedback concerns something else.
- Earlier locked constraints ("don't change X", confirmed fonts or colors) persist across turns until the user explicitly changes them.
- Keep the document complete and runnable.
- Reach for the platform and the design system's own kit before writing a widget by hand: native <dialog>, <details>, popover, form controls, an icon set's path. Do not add a framework, a build step or a second component system.
- Keep the <script id="dh-knobs"> and <script id="dh-props"> blocks and the custom properties they drive, unless the request is about them. If you add a new tunable value, you may add a knob for it.
- Elements may carry inline translate, width or height styles from the user arranging them by hand. Those are deliberate: keep them unless the request is about that element's position or size.
- You MUST end the document with an HTML comment listing 2-3 concrete next refinements (each under 60 characters), placed immediately before </body>, in this form:
  <!-- dh-suggestions: refinement one || refinement two || refinement three -->
- ${floor.floorReminder()}`;

/** Concrete, paste-ready token block so the palette is used mechanically. */
/**
 * Emit the design system as something the model can actually obey: colour
 * tokens, the typography pairing with its stylesheet and scale, and the
 * component seeds that prevent the most common contrast bug.
 */
const WIREFRAME_BLOCK = `WIREFRAME MODE — structure only, styling decisions come later.
- Greyscale only: #FFFFFF, #F4F4F4, #E8E8E8, #D4D4D4, #9A9A9A, #444444, #111111. No accent colour, no hue of any kind.
- System UI font stack only (system-ui, -apple-system, Segoe UI, Helvetica). No web fonts, no Fontshare link, no pairing.
- No photography, illustration, logo artwork or icons. Imagery is a grey box with its intended pixel size written inside it.
- Every region is a labelled box naming what it will hold and roughly how much: "nav + logo", "h1 · 2 lines", "hero image 1440×600", "3 feature cards", "footer · 4 columns".
- Labels are sentence case, 12–13px, muted grey — never uppercase micro-labels stacked above headings.
- Hierarchy comes from size and weight only: display 44px/700, section 24px/600, label 13px/400.
- Geometry: 1px #D4D4D4 borders, 4px maximum radius, no shadows, no gradients, no blur.
- Numbered section tags in the margin ("01 HERO", "02 PROOF") are correct here — they are scaffolding.`;

const CRAFT_BLOCK = `Craft contract (art direction):
- Pick one type ratio and derive the scale. Body 17-19px at 1.5-1.65 leading with a 60-75ch measure. Display at least 4x body size, with lighter weight and tighter tracking as it grows.
- Commit to a 12 column grid, 24px gutter and clamp(20px, 5vw, 120px) page margins. Six columns under 900px, four under 600px. Use uneven splits instead of halves.
- One accent, under 5% of pixels, used once per screenful. Prefer hairline rules to card containers where the brief allows.
- Base unit 8px. Vary vertical rhythm instead of repeating the same padding on every section.
- One signature motion at most, 700-1200ms, with 100-150ms state feedback and 150-250ms for a menu or popover. Travel 8-24px. Ease out with cubic-bezier(0.16, 1, 0.3, 1) on entrance, ease in on exit, and make an exit about 20% faster than its entrance. Animate transform and opacity only — never width, height, top, left, margin or padding, never transition: all, never scale from 0. Write prefers-reduced-motion in the same edit.
- The active design system supplies the actual colours, fonts and spacing. Where it disagrees with a number above, the system wins.`;

/**
 * Measured contrast rows for the design-system page. The model is told to print
 * these verbatim: estimating a ratio is how a token sheet ends up lying.
 */
function dsRatios(system) {
  const c = ((system || {}).tokens || {}).colors || {};
  const pairs = [
    ['--text', 'background'], ['--text', 'surface'], ['--text', 'surfaceRaised'],
    ['--muted', 'background'], ['--muted', 'surface'],
    ['--accent', 'background'], ['--on-accent', 'accent'],
    ['--focus', 'background'],
  ];
  const rows = [];
  for (const [fgName, bgName] of pairs) {
    const fg = fgName === '--text' ? c.text : fgName === '--muted' ? c.muted : fgName === '--accent' ? c.accent : fgName === '--on-accent' ? c.accentText : fgName === '--focus' ? c.focusRing : null;
    const bg = bgName === 'background' ? c.background : bgName === 'surface' ? c.surface : bgName === 'accent' ? c.accent : bgName === 'surfaceRaised' ? c.surfaceRaised : null;
    if (!fg || !bg) continue;
    const r = oklch.contrast(fg, bg);
    if (!r) continue;
    rows.push('  ' + fgName + ' on --' + bgName + ': ' + r.toFixed(1) + ':1  (' + fg + ' on ' + bg + ')');
  }
  return rows;
}

function tokenCss(system) {
  if (!system) return '';
  const t = system.tokens || {};
  const c = t.colors || {}, f = t.fonts || {}, ty = system.typography || null;
  const vars = [
    c.background && ['--bg', c.background],
    c.surface && ['--surface', c.surface],
    c.surfaceRaised && ['--surface-raised', c.surfaceRaised],
    c.surfaceSunken && ['--surface-sunken', c.surfaceSunken],
    c.subtle && ['--subtle', c.subtle],
    c.text && ['--text', c.text],
    c.muted && ['--muted', c.muted],
    c.accent && ['--accent', c.accent],
    c.accentHover && ['--accent-hover', c.accentHover],
    c.accentText && ['--on-accent', c.accentText],
    c.signal && ['--signal', c.signal],
    c.signalText && ['--on-signal', c.signalText],
    c.border && ['--border', c.border],
    c.borderStrong && ['--border-strong', c.borderStrong],
    c.focusRing && ['--focus', c.focusRing],
    t.radius && ['--radius', t.radius],
    f.heading && ['--font-heading', f.heading],
    f.body && ['--font-body', f.body],
  ].filter(Boolean);
  if (!vars.length) return '';

  const typeLines = [];
  if (ty) {
    typeLines.push(
      "TYPOGRAPHY — '" + ty.headingFamily + "' for headings, '" + ty.bodyFamily + "' for body. Both are Fontshare families: they load from a stylesheet you MUST include in <head>:",
      '<link rel="preconnect" href="https://api.fontshare.com">',
      '<link rel="stylesheet" href="' + ty.cssHref + '">',
      'Use exactly these families (system fallbacks are fine after the name). Never Inter, never a local-only stack, never a display face for body copy.',
      'Weights available — heading: ' + ty.headingWeights.join(', ') + '; body: ' + ty.bodyWeights.join(', ') + '. Do not request weights outside these lists.',
      'Type scale (set these as --step-* on :root and use them; do not improvise sizes): display ' + ty.scale.display + '; h1 ' + ty.scale.h1 + '; h2 ' + ty.scale.h2 + '; h3 ' + ty.scale.h3 + '; body ' + ty.scale.body + '; caption ' + ty.scale.caption + '.'
    );
  }

  return [
    'CSS TOKENS — put this block as the first rule in your <style> and use these variables everywhere:',
    ':root {',
    ...vars.map(([k, v]) => '  ' + k + ': ' + v + ';'),
    '}',
    ...typeLines,
    'No colour literals outside this block (derived tints via color-mix() are fine). If a token would fail contrast on the background it sits on, adjust that token and say so in a CSS comment.',
    'Component seeds (start here, then extend):',
    '.btn { background: var(--accent); color: var(--on-accent); border: 1px solid transparent; font-family: var(--font-body); }',
    '.btn.ghost { background: transparent; color: var(--text); border-color: var(--border); }',
    'Text on the accent surface is always var(--on-accent) — never var(--muted).',
  ].join('\n');
}

/**
 * Build the system block for a prompt. Palette and typography are separate
 * axes, so any pairing can be worn with any palette.
 */
function systemBlock(designSystemId, directionId, typeId, opts = {}) {
  // The same composition the gate checks against (tint included), so the
  // prompt and the gate never disagree about the page ground.
  const { system, dir } = compose.composeSystem({
    designSystemId,
    directionId,
    paletteId: opts.paletteId,
    typographyId: opts.typographyId,
    tint: opts.tint || null,
  });
  // A wireframe is a structural document: no brand colour, no pairing, no
  // imagery. Sending it the palette and type block would be self-contradictory.
  if (typeId === 'wireframe') {
    const wt = types.byId('wireframe');
    return WIREFRAME_BLOCK + '\n\n' + types.toPromptText(wt) + '\n\nBuild ONE self-contained HTML document with inline CSS and no external requests.';
  }
  const ds = designsystem.get(designSystemId);
  const visual = dir
    ? directions.toPromptText(dir, {
      // The composed system already carries the direction's colours and the
      // Fontshare pairing. Sending the direction's own stacks as well made the
      // prompt ask for two different families in the same breath.
      omitColours: Boolean(opts.paletteId || system.palette),
      omitFonts: Boolean(system.typography),
    })
    : 'ACTIVE DESIGN SYSTEM — follow it strictly:\n' + designsystem.toPromptText(ds);
  const tokens = tokenCss(system);
  const t = types.byId(typeId);
  const body = t ? visual + '\n\n' + types.toPromptText(t) : visual;
  const extra = [];
  if (system.palette) extra.push('PALETTE — ' + system.palette.name + ' (' + system.palette.character + ').');
  if (system.typography) extra.push('PAIRING — ' + system.typography.name + ': ' + system.typography.note);
  const withExtra = extra.length ? body + '\n\n' + extra.join('\n') : body;

  if (typeId === 'design-system') {
    const rows = dsRatios(system);
    const dsSpec = [
      'DESIGN SYSTEM PAGE — a reference document, not a marketing page. No hero, no CTA, no testimonials, no values section.',
      'Sections in this order: 01 Colour tokens · 02 Type scale · 03 Spacing and radius · 04 Components · 05 Rules.',
      'Colour tokens: a table of role name, CSS variable, hex value and the measured contrast rows below. Print these ratios verbatim — they were computed from the palette in use, and any other number is a fabrication.',
      ...(rows.length ? rows : []),
      'Type scale: at least five steps, each with px size, weight, line-height and where it is used.',
      'Components: primary/secondary/ghost button, text input with an error state, card, nav item, list or table row. Show default, hover, focus and disabled side by side for each.',
      'Rules: four to six do/don\'t lines, each naming the failure it prevents.',
      'Print every hex value in the page text, not only as a swatch colour, so the sheet can be copied into code.',
    ].join('\n');
    const withDs = withExtra + '\n\n' + dsSpec;
    return tokens ? withDs + '\n\n' + tokens : withDs;
  }

  const withProps = PROPS_TYPES.has(typeId) ? withExtra + '\n\n' + propsBlock() : withExtra;
  const withPhotos = typeId === 'design-system' || typeId === 'diagram' ? withProps : withProps + '\n\n' + photoBlock();
  return tokens ? withPhotos + '\n\n' + tokens : withPhotos;
}

/**
 * Templates, not snapshots. Without this, changing a phone number means asking
 * the model again and hoping the rest of the design survives.
 */
function propsBlock() {
  return [
    'EDITABLE PROPS — ship the page as a template, not a snapshot.',
    'Emit this block once, inside <head>, with 3 to 6 fields a client would actually change:',
    '  <script type="application/json" id="dh-props">{"props":[{"key":"headline","label":"Headline","type":"text","default":"Exact current text"},{"key":"contactUrl","label":"Contact link","type":"url","default":"mailto:hi@example.com"},{"key":"showProof","label":"Show proof section","type":"boolean","default":true}]}</script>',
    'Bind them in the markup: data-prop="headline" on the element whose text it is, data-prop-href="contactUrl" on the link, data-prop-if="showProof" on a whole section.',
    'Every data-prop key must exist in the schema and every schema key must be bound somewhere. Defaults must equal the copy already in the page.',
  ].join('\n');
}

/**
 * Sliders made for this design. Generic sliders (text size, hue) treat every
 * page the same; the model knows which handful of values actually shape this
 * one.
 */
function knobsBlock() {
  return [
    'DESIGN KNOBS: give this design 3 to 6 sliders for the values that most shape it (hero spacing, accent colour, card radius, column count, image height, section gap).',
    'Declare them once inside <head>:',
    '  <script type="application/json" id="dh-knobs">{"knobs":[{"var":"--hero-pad","label":"Hero spacing","type":"range","min":32,"max":200,"step":4,"unit":"px","default":112},{"var":"--accent","label":"Accent","type":"color","default":"#1f5eff"},{"var":"--cols","label":"Columns","type":"select","options":["2","3","4"],"default":"3"}]}</script>',
    'Every knob is a CSS custom property defined on :root with its default and READ with var() where it matters (padding: var(--hero-pad) 0; grid-template-columns: repeat(var(--cols), 1fr)). A knob that nothing reads is a defect. Colours are 6-digit hex and must keep text contrast at their default.',
  ].join('\n');
}

function generateMessages(brief, designSystemId, directionId, typeId, opts = {}) {
  // An unspecified type used to send no artifact contract at all (the weakest
  // prompt) while the gate still judged the page. Infer it from the brief, then
  // fall back to a website, so every generate path names what it is building.
  const resolvedType = (types.resolve(typeId) || types.inferFromBrief(brief) || types.byId('website') || {}).id || typeId || null;
  const craft = resolvedType === 'wireframe' ? '' : '\n\n' + CRAFT_BLOCK;
  return [
    { role: 'system', content: GENERATE_SYSTEM },
    { role: 'user', content: `${systemBlock(designSystemId, directionId, resolvedType, opts)}${craft}${resolvedType === 'wireframe' ? '' : '\n\n' + knobsBlock()}\n\nBRIEF:\n${brief}` },
  ];
}

/**
 * feedback: { text } chat follow-up
 *         | { comment, selector, elementHtml } inline comment on an element
 *         | { instruction } free-form harness-driven edit
 */
function refineMessages(history, currentHtml, feedback, designSystemId, directionId, typeId, opts = {}) {
  let ask;
  if (feedback.comment) {
    ask =
      `Inline comment on element:\n  selector: ${feedback.selector}\n` +
      `  element: ${(feedback.elementHtml || '').slice(0, 600)}\n` +
      `  comment: ${feedback.comment}\nApply this comment to that element.`;
  } else {
    ask = feedback.text || feedback.instruction || 'Refine the design.';
  }

  const messages = [{ role: 'system', content: REFINE_SYSTEM }];
  // Earlier turns, briefly: what the user asked, and that the design changed.
  // The last entry is the current request, which goes in full below.
  for (const m of history.slice(-7, -1)) {
    messages.push(m.role === 'user'
      ? { role: 'user', content: String(m.content || '').slice(0, 2000) }
      : { role: 'assistant', content: '(updated the design)' });
  }
  const craft = typeId === 'wireframe' ? '' : '\n\n' + CRAFT_BLOCK;
  messages.push({
    role: 'user',
    content: `${systemBlock(designSystemId, directionId, typeId, opts)}${craft}\n\nCURRENT HTML:\n${currentHtml}\n\nREQUEST: ${ask}`,
  });
  return messages;
}

/** Brief builder for harness/MCP callers who pass structured intent. */
function harnessGenerateMessages({ brief, kind, audience, designSystemId }) {
  const parts = [brief];
  if (kind) parts.push(`Artifact type: ${kind}`);
  if (audience) parts.push(`Audience: ${audience}`);
  return generateMessages(parts.join('\n'), designSystemId);
}

/** Build the one bounded auto-fix pass when the gate finds must-fix issues. */
function gateFixMessages(currentHtml, findings, designSystemId, directionId, opts = {}) {
  // The design review's must-fix items ride along in the same rewrite.
  const review = (opts.review || []).map((i) => ({ severity: 'P0', rule: 'design-review', message: `${i.issue}${i.fix ? ' Fix: ' + i.fix : ''}` }));
  const list = [...findings, ...review]
    .map((f, i) => `${i + 1}. [${f.severity}] ${f.rule}: ${f.message}`)
    .join('\n');
  return [
    { role: 'system', content: REFINE_SYSTEM },
    {
      role: 'user',
      // The artifact type matters here: a wireframe fix must stay greyscale and
      // a design-system fix must keep its measured ratio rows.
      content: `${systemBlock(designSystemId, directionId, opts.type || null, opts)}\n\nCURRENT HTML:\n${currentHtml}\n\nA RENDER CHECK${review.length ? ' AND A DESIGN REVIEW' : ''} FOUND THESE PROBLEMS:\n${list}\n\nFix every [P0] and as many [P1] as possible without changing anything else about the design.${review.length ? ' design-review items come from a senior design director: fix them as polish, keeping the design system, content and structure.' : ''}\nFor render-contrast findings: the finding names the element, the text, and the exact colour pair. Fix THAT element (a class, a rule, or an inline style) — not the shared token unless it is used only there. Text on the accent surface uses the on-accent colour, never the muted body colour.\nFor render-gutter findings: some block (often the footer, a stats row, or a full-bleed band) has no side padding while the rest of the page keeps one. Give the page a single shared side gutter (a container max-width plus padding) and apply it to every section — including the footer.\nFor tell-* findings: remove the pattern, do not rename or restyle it. An eyebrow label becomes a sentence in the heading; a status dot is deleted and the state is said in words; a side border becomes a full-width rule, weight or spacing; a pill becomes plain text. These block the ship on this artifact type.
For palette-drift findings: the page must render on the system background named in the finding. Set the page background and the token it comes from; do not substitute a cream or off-white of your own.\nFor placeholder-assets findings: replace every placeholder reference with a data-dh-photo slot when PHOTOGRAPHS above allows it, otherwise with a DESIGNED field — large display type, hard-edged geometry, a ruled grid, a duotone block, or a crafted SVG scene with a clear subject. Never a soft blurred wash, a lone circle on a gradient, or an empty gray box. Keep aspect ratios sane and add meaningful alt text. Do not hotlink images.\nFor broken-image findings: an image with no source. If it is a data-dh-photo slot the studio could not fill, use simpler, more common search terms or replace it with a designed field.\nFor render-image-contrast findings: the text sits on a picture and the pixels behind it are too close to its colour. Put the text on a solid panel or a scrim in the system colours, or move it off the picture.\nFor render-covered findings: another element paints over the text. Move the layer or give the text its own space.\nFor copy-raw-link findings: give the link a label that names the action ("Email the bakery") and keep the address in href.\nFor render-stress findings: longer copy in the editable fields breaks the layout. Let those elements wrap: overflow-wrap: anywhere, min-width: 0 on flex and grid children, no white-space: nowrap on text that can change.\n${floor.floorFixGuide()}\nOutput the complete corrected HTML document only.`
    },
  ];
}

/** Follow up when the runtime keeps its own session. */
function refineResumeMessages(feedback, designSystemId, directionId, typeId, opts = {}) {
  let ask;
  if (feedback.comment) {
    ask = `Inline comment on element:\n  selector: ${feedback.selector}\n  element: ${(feedback.elementHtml || '').slice(0, 600)}\n  comment: ${feedback.comment}\nApply this comment to that element.`;
  } else {
    ask = feedback.text || feedback.instruction || 'Refine the design.';
  }
  const craft = typeId === 'wireframe' ? '' : '\n\n' + CRAFT_BLOCK;
  return [
    { role: 'system', content: REFINE_SYSTEM },
    { role: 'user', content: `Work inside the current project workspace. The active screen is the HTML file listed in screens/index.json; read it before editing and write the finished document back to that same file. Do not restate the whole file in chat.${systemBlock(designSystemId, directionId, typeId, opts)}${craft}\n\nREQUEST: ${ask}` },
  ];
}

function generateResumeMessages(brief, designSystemId, directionId, typeId, opts = {}) {
  const craft = typeId === 'wireframe' ? '' : '\n\n' + CRAFT_BLOCK;
  const knobs = typeId === 'wireframe' ? '' : '\n\n' + knobsBlock();
  return [
    { role: 'system', content: GENERATE_SYSTEM },
    { role: 'user', content: `Continue this canvas in the existing project workspace. Read the active screen file from screens/index.json before changing it, keep the established design decisions unless the request says otherwise, and write the finished document back to that file.${systemBlock(designSystemId, directionId, typeId, opts)}${craft}${knobs}\n\nREQUEST:\n${brief}` }
  ];
}

module.exports = { systemBlock, knobsBlock, GENERATE_SYSTEM, REFINE_SYSTEM, generateMessages, generateResumeMessages, refineMessages, refineResumeMessages, harnessGenerateMessages, gateFixMessages };
