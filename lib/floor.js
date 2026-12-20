'use strict';
/*
 * The craft floor.
 *
 * Drafthouse's generated designs are held to two published standards, and this
 * module is the one place both the gate and the prompt read them from, so what
 * the model is told and what it is checked against cannot drift apart:
 *
 *   lib/gate.js    → check() runs inside checkStatic(); a ban lands as a P0 and
 *                    blocks export exactly like the studio's own rules.
 *   lib/prompt.js  → floorBrief() in the generate system prompt,
 *                    floorReminder() in the refine system prompt,
 *                    floorFixGuide() in the gate fix round.
 *
 * Tiering follows the sources rather than invention:
 *
 *   - A **ban** (Hallmark's floor gates: correctness, access, honesty, and the
 *     house rules — the eyebrow, template punctuation, the tracked-caps label —
 *     plus Impeccable's focus rule, which is access) is P0 and never ignorable.
 *     No admired page breaks one on purpose, so a design may not either.
 *   - A **craft check** (Hallmark's §5 F-checks, which its own text calls
 *     "finish" checks — "reported and answered, never blocking" — and
 *     Impeccable's verify list) is P1 and ignorable. Impeccable is explicit
 *     that "a pinned brief or the committed visual world overrides anything
 *     here except a line marked as a ban", which is exactly this split.
 *
 * The one rule that spans both is floor-screen-budget: over budget it is a P1
 * note, past twice the budget the page has lost its shape and it becomes a
 * ban. Section count is scope, not correctness, so unlike the other bans it
 * can be recorded as deliberate with data-dh-ignore.
 */

/* ------------------------------------------------------------------ *
 * Helpers. Self-contained on purpose: gate.js requires this module, so
 * anything shared would be circular.
 * ------------------------------------------------------------------ */

/** Every <style> element's CSS text. */
function styleCss(html) {
  const out = [];
  const re = /<style\b[^>]*>([\s\S]*?)(?:<\/style\s*>|$)/gi;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out.join('\n');
}

/**
 * CSS with whole at-rule blocks removed. A brace-balanced scan, because the
 * rule regex below cannot see through nested braces.
 */
function dropBlocks(css, opener) {
  const re = new RegExp(opener, 'gi');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(css))) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    out += css.slice(last, m.index);
    last = i;
    re.lastIndex = last;
  }
  return out + css.slice(last);
}

/**
 * Motion declarations as authored, minus @keyframes start states and minus the
 * prefers-reduced-motion overrides — those are the fix, not the fault, and
 * reading them is how a duration check flags its own remedy.
 */
function motionCss(css) {
  return dropBlocks(css, '@(?:keyframes\\b[^{]*|media[^{]*prefers-reduced-motion[^{]*)\\{');
}

/** Every CSS rule as { sel, body }. */
function cssRules(css) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) out.push({ sel: m[1].trim(), body: m[2], inline: false });
  return out;
}

/** Every inline style="" declaration as { sel, body, inline, tag }. */
function inlineRules(html) {
  const out = [];
  const re = /<([a-z0-9][\w-]*)\b([^>]*?)\sstyle\s*=\s*(["'])([\s\S]*?)\3/gi;
  let m;
  while ((m = re.exec(html))) out.push({ sel: '<' + m[1], body: m[4], inline: true, tag: m[1] });
  return out;
}

/** Every declaration in the document, stylesheets and inline styles alike. */
function declarations(html) {
  return cssRules(styleCss(html)).concat(inlineRules(html));
}

/** A length as em, or null when it is not a length. 16px to the em. */
function em(value) {
  const m = /^\s*(-?[\d.]+)\s*(em|rem|px)?\s*$/i.exec(String(value || ''));
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = (m[2] || 'em').toLowerCase();
  return unit === 'px' ? n / 16 : n;
}

/** A length as px, or null. em and rem both read as 16px here, which is the
 *  only honest assumption without knowing the parent. */
function px(value) {
  const m = /^\s*(-?[\d.]+)\s*(em|rem|px)?\s*$/i.exec(String(value || ''));
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = (m[2] || 'em').toLowerCase();
  return unit === 'px' ? n : n * 16;
}

/* ------------------------------------------------------------------ *
 * The floor.
 * ------------------------------------------------------------------ */

/** Sections a screen of each type is expected to hold. Absent types have no
 *  budget: an app screen or a token sheet is not a page with sections. */
const BUDGETS = {
  'one-pager': 6,
  website: 8,
  slides: 12,
  social: 3,
  email: 8,
  wireframe: 8,
  diagram: 3,
};

/** Top-level <section> elements — nested sections do not add to the budget. */
function topLevelSections(html) {
  const body = String(html).replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  const re = /<\/?section\b[^>]*>/gi;
  let depth = 0;
  let n = 0;
  let m;
  while ((m = re.exec(body))) {
    if (m[0][1] === '/') depth = Math.max(0, depth - 1);
    else { if (depth === 0) n++; depth++; }
  }
  return n;
}

const FLOORS = [
  /* ---------------- bans: P0, never ignorable ---------------- */

  {
    rule: 'floor-focus',
    ban: true,
    severity: 'P0',
    prompt: 'Keyboard focus is never removed. Every link, button and field keeps a visible :focus-visible ring — an outline in the accent colour with about 2px of offset — and no rule sets outline: none unless something else takes its place.',
    fix: 'a link or control with no keyboard focus treatment, or a :focus rule that sets outline:none with nothing in its place. Keyboard users get no indication of where they are. Add a :focus-visible rule (outline in the accent colour, 2px offset) and never remove it.',
    detect(html) {
      const bare = String(html).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
      const controls = (bare.match(/<(?:a|button|input|select|textarea|summary)\b/gi) || []).length;
      if (!controls) return null;
      const css = styleCss(html);
      if (!/:focus/.test(css)) return { kind: 'missing', controls };
      const removed = cssRules(css).filter((d) =>
        /:(?:focus|focus-visible)\b/.test(d.sel)
        && /(?:^|;)\s*outline\s*:\s*(?:none|0)(?:\s*!important)?\s*(?:;|$)/i.test(d.body)
        && !/(?:box-shadow|border(?:-color|-width)?|background|color|text-decoration|fill|stroke)/i.test(d.body));
      return removed.length ? { kind: 'removed', sel: removed[0].sel } : null;
    },
    message: (hit) => (hit.kind === 'missing'
      ? `No :focus or :focus-visible styling anywhere, though the page has ${hit.controls} link(s) or control(s). Keyboard users get no indication of where they are. Add a :focus-visible rule (outline in the accent colour, ~2px offset) and never remove it.`
      : `"${hit.sel.trim()}" sets outline:none with nothing taking its place. A control you can click but cannot reach is a defect — give it a visible :focus-visible ring.`),
  },

  {
    rule: 'floor-reduced-motion',
    ban: true,
    severity: 'P0',
    prompt: 'Every transition, animation and smooth scroll writes a @media (prefers-reduced-motion: reduce) fallback in the same edit — animation-duration and transition-duration collapsed, scroll-behavior back to auto.',
    fix: 'motion with no prefers-reduced-motion fallback. Write the fallback in the same edit: a @media (prefers-reduced-motion: reduce) block collapsing animation-duration and transition-duration and resetting scroll-behavior.',
    detect(html) {
      const css = styleCss(html);
      const moves = /(?:animation|transition)\s*:/i.test(css) || /@keyframes/i.test(css) || /scroll-behavior\s*:\s*smooth/i.test(css);
      if (!moves) return null;
      return /prefers-reduced-motion/i.test(css) ? null : { kind: 'missing' };
    },
    message: () => 'Motion is declared but there is no @media (prefers-reduced-motion: reduce) block anywhere. Anyone who has asked their system to reduce motion still gets it. Add the fallback: animation-duration and transition-duration collapsed, scroll-behavior back to auto.',
  },

  {
    rule: 'floor-template-punct',
    ban: true,
    severity: 'P0',
    prompt: 'No template punctuation: never ™ ® © on a wordmark, heading or nav item. It is decoration pretending to be a legal fact.',
    fix: '™ ® © on a wordmark, heading or nav item. Template punctuation — delete it unless the mark is genuinely registered, and never as decoration.',
    detect(html) {
      // Entities decode first: a wordmark written as Acme&#8482; is the same
      // mark as Acme™, and only one of those survives a raw character test.
      const decode = (s) => s.replace(/<[^>]+>/g, ' ')
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
      const heads = [...String(html).matchAll(/<(h[1-6]|nav)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
        .map((m) => decode(m[2])).join(' ');
      const marks = [...String(html).matchAll(/class="[^"]*(?:wordmark|logo|brand|masthead|site-title)[^"]*"[^>]*>([\s\S]{0,300})/gi)]
        .map((m) => decode(m[1])).join(' ');
      const hay = heads + ' ' + marks;
      return /[™®©]/.test(hay) ? { chars: [...new Set(hay.match(/[™®©]/g))].join(' ') } : null;
    },
    message: (hit) => `${hit.chars} sitting on a wordmark, heading or nav item. Template punctuation is a reflex, not a legal fact — remove it unless the mark is actually registered, and never as decoration.`,
  },

  {
    rule: 'floor-tracked-caps',
    ban: true,
    severity: 'P0',
    prompt: 'No tracked-caps label: uppercase text with wide letter-spacing is a kicker by another name, at any size. Let the heading carry the section.',
    fix: 'a tracked-caps label — uppercase text with wide letter-spacing, at any size. It is a kicker wearing a different size. Set the label in sentence case at the body face, or delete it and let the heading do the work.',
    detect(html) {
      const hits = [];
      for (const d of declarations(html)) {
        if (!/text-transform\s*:\s*uppercase/i.test(d.body)) continue;
        const ls = /letter-spacing\s*:\s*([^;]+)/i.exec(d.body);
        if (!ls) continue;
        const track = em(ls[1]);
        if (track == null || track < 0.12) continue;
        // Small labels are tell-eyebrow's; this rule owns the ones at any size
        // that rule misses, so a kicker is never counted twice.
        const fs = /font-size\s*:\s*([^;]+)/i.exec(d.body);
        if (fs && px(fs[1]) != null && px(fs[1]) < 14) continue;
        let uses = 0;
        const classes = [...d.sel.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
        if (classes.length) {
          for (const c of classes) uses += (String(html).match(new RegExp('class="[^"]*\\b' + c + '\\b', 'g')) || []).length;
        } else {
          const tag = /^<([a-z][\w-]*)$/.exec(d.sel);
          uses = tag ? (String(html).match(new RegExp('<' + tag[1] + '\\b', 'gi')) || []).length : 1;
        }
        if (uses) hits.push({ sel: d.sel, uses });
      }
      return hits.length ? { hits } : null;
    },
    message: (hit) => `${hit.hits.length} tracked-caps label(s) (${hit.hits.slice(0, 3).map((h) => h.sel.trim()).join(', ')}). Uppercase set wide is a kicker at any size — it is the pattern the eyebrow rule exists to stop. Set the label in sentence case, or drop it and let the heading carry the section.`,
  },

  {
    rule: 'floor-honored-source',
    ban: true,
    severity: 'P0',
    prompt: 'Nothing loads from another site. No <img src="https://…">, no external srcset, no CSS url(https://…). Photos go in data-dh-photo slots — the studio downloads, serves and credits them — and everything else is drawn, inline or in the document.',
    fix: 'an asset loaded from another site. A design that honours a source must ship the artefact: replace the external URL with a data-dh-photo slot (the studio downloads and credits it) or with a designed field, so the page stands alone when the source does not.',
    detect(html) {
      const hits = new Set();
      for (const m of String(html).matchAll(/\s(?:src|srcset|data-src)\s*=\s*(["'])([\s\S]*?)\1/gi)) {
        for (const part of m[2].split(',')) {
          const url = part.trim().split(/\s+/)[0];
          if (/^https?:\/\//i.test(url)) hits.add(url);
        }
      }
      for (const m of String(html).matchAll(/url\(\s*(["']?)(https?:\/\/[^)'"]+)\1\s*\)/gi)) {
        // @font-face sources are the one legitimate absolute URL: they are
        // declared once in the document and loaded by the browser like any
        // other font the design system asks for.
        if (/\.(?:woff2?|ttf|otf|eot)(?:[?#]|$)/i.test(m[2])) continue;
        hits.add(m[2]);
      }
      return hits.size ? { hits: [...hits] } : null;
    },
    message: (hit) => `${hit.hits.length} asset(s) loaded from another site (${hit.hits.slice(0, 2).map((u) => u.replace(/^https?:\/\//, '').slice(0, 60)).join(', ')}${hit.hits.length > 2 ? ', …' : ''}). A named source is honoured, not shipped as-is: the page breaks when the source does. Use a data-dh-photo slot or a designed field instead.`,
  },

  {
    rule: 'floor-alt-text',
    ban: true,
    severity: 'P0',
    prompt: 'Every <img> carries alt text that says what the picture shows. A purely decorative image gets alt="" — never a missing alt, and never a file name or a URL standing in for a description.',
    fix: 'an image with no alt text, or with a file name or URL where the description belongs. A screen reader announces the source instead of the picture. Describe what it shows in a few words; use alt="" for an image that is purely decorative.',
    detect(html) {
      const hits = [];
      for (const m of String(html).matchAll(/<img\b([^>]*)>/gi)) {
        const attrs = m[1];
        // Explicitly hidden from assistive tech needs no description.
        if (/\s(?:aria-hidden|role)\s*=\s*(["'])(?:true|presentation|none)\1/i.test(attrs)) continue;
        const alt = /\salt\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs);
        // alt="" is the correct way to mark a decorative image, not a defect.
        if (!alt) {
          const ident = (/\sclass\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs) || [])[2] || attrs.trim().slice(0, 50);
          hits.push({ kind: 'missing', value: ident });
          continue;
        }
        const value = alt[2].trim();
        if (!value) continue;
        if (/^https?:\/\/\S+$/i.test(value) || /\.(?:png|jpe?g|gif|webp|avif|svg|bmp)(?:[?#]\S*)?$/i.test(value)) {
          hits.push({ kind: 'junk', value: value.slice(0, 60) });
        }
      }
      return hits.length ? { hits } : null;
    },
    message: (hit) => {
      const missing = hit.hits.filter((h) => h.kind === 'missing');
      const junk = hit.hits.filter((h) => h.kind === 'junk');
      const parts = [];
      if (missing.length) parts.push(`${missing.length} image(s) with no alt attribute at all (first: “${missing[0].value}”)`);
      if (junk.length) parts.push(`${junk.length} with a file name or URL instead of a description (first: “${junk[0].value}”)`);
      return `${parts.join(' and ')}. A screen reader announces the source rather than the picture. Describe what each image shows in a few words, or use alt="" for one that is purely decorative.`;
    },
  },

  {
    rule: 'floor-svg-a11y',
    ban: true,
    severity: 'P0',
    prompt: 'Every inline <svg> that carries meaning is announced: role="img" with an aria-label, or a <title> as its first child. Decoration carries aria-hidden="true". A diagram nobody can describe is invisible to a screen reader.',
    fix: 'an inline svg with no accessible name. A screen reader announces nothing, so the drawing is invisible. Add role="img" and an aria-label that states what the drawing shows, or put a <title> first inside the svg; mark a purely decorative svg aria-hidden="true".',
    detect(html) {
      const hits = [];
      for (const m of String(html).matchAll(/<svg\b([^>]*)>([\s\S]*?)(?:<\/svg\s*>|$)/gi)) {
        const attrs = m[1];
        const body = m[2];
        if (/\saria-hidden\s*=\s*(["'])true\1/i.test(attrs)) continue;
        if (/\srole\s*=\s*(["'])(?:presentation|none)\1/i.test(attrs)) continue;
        const labelled = /\saria-label\s*=\s*(["'])[^"']+\1/i.test(attrs)
          || (() => {
            const ref = /\saria-labelledby\s*=\s*(["'])([^"']+)\1/i.exec(attrs);
            if (!ref) return false;
            const ids = new Set([...String(html).matchAll(/\sid\s*=\s*["']([^"']+)["']/gi)].map((x) => x[1]));
            return ref[2].split(/\s+/).some((id) => ids.has(id));
          })();
        if (labelled) continue;
        if (/^\s*<title\b[^>]*>[\s\S]*?\S[\s\S]*?<\/title>/i.test(body)) continue;
        const where = (/\sclass\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs) || [])[2] || attrs.trim().slice(0, 40);
        hits.push({ where });
      }
      return hits.length ? { hits } : null;
    },
    message: (hit) => `${hit.hits.length} inline svg(s) with no accessible name (first: “${hit.hits[0].where}”). Add role="img" plus an aria-label that states what the drawing shows, or a <title> as the first child; mark decoration aria-hidden="true".`,
  },

  /* ---------------- craft checks: P1, ignorable ---------------- */

  {
    rule: 'floor-grid-track',
    ban: false,
    severity: 'P1',
    prompt: 'No grid track declared as 0px — a zero-width column hides everything in it. Use minmax(0, 1fr) when a track must be allowed to shrink.',
    fix: 'a grid track declared as 0px (or 0%). That column is zero wide, so its content is invisible. Use minmax(0, 1fr) — the unitless zero is the minimum, not a track — or give the track a real size.',
    detect(html) {
      const hits = [];
      for (const d of declarations(html)) {
        const re = /grid-template-(?:columns|rows)\s*:\s*([^;]+)/gi;
        let m;
        while ((m = re.exec(d.body))) {
          // minmax(0px, 1fr) is the recommended fix for overflow and must not
          // read as a zero track; only a bare 0px track collapses content.
          const value = m[1].replace(/minmax\(\s*0(?:px|rem|em|%|)\s*,/gi, 'minmax(0,');
          if (/(?:^|[\s,(])0(?:px|rem|em|%)(?:$|[\s,)])/i.test(value)) hits.push({ sel: d.sel, value: m[1].trim() });
        }
      }
      return hits.length ? { hits } : null;
    },
    message: (hit) => `${hit.hits.length} grid track(s) declared as 0px (${hit.hits.slice(0, 2).map((h) => `${h.sel.trim()}: ${h.value}`).join('; ')}). A zero-width track hides its content — use minmax(0, 1fr) where the track must be allowed to shrink.`,
  },

  {
    rule: 'floor-metrics-token',
    ban: false,
    severity: 'P1',
    prompt: 'Colours and sizes come from tokens: no hex value and no px font-size inside a style="" attribute. An inline literal is a value the system does not have.',
    fix: 'a hex colour or px font-size written inline in a style="" attribute. That is a value chosen outside the system. Use the token (var(--…)), or add a knob for it so it is editable.',
    detect(html) {
      const hits = [];
      for (const d of inlineRules(html)) {
        const hex = /#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/i.test(d.body);
        const size = /font-size\s*:\s*[\d.]+px/i.test(d.body);
        if (hex || size) hits.push({ tag: d.tag, kind: hex && size ? 'colour and size' : hex ? 'colour' : 'size' });
      }
      return hits.length ? { hits } : null;
    },
    message: (hit) => `${hit.hits.length} element(s) with a raw ${hit.hits[0].kind} literal inline (${[...new Set(hit.hits.map((h) => h.tag))].slice(0, 4).join(', ')}). An inline hex or px font-size is a value the design system does not have — use the token, or declare a knob for it.`,
  },

  {
    rule: 'floor-display-cap',
    ban: false,
    severity: 'P1',
    prompt: 'Display type stays at or under 6rem (96px). Beyond that it stops being a headline and becomes an image of one.',
    fix: 'display type over 6rem (96px). Past that it stops being a headline. Pull the clamp\'s maximum back under 96px and let weight, spacing and the surrounding scale carry the emphasis instead.',
    detect(html) {
      let max = 0;
      let where = '';
      for (const d of declarations(html)) {
        for (const m of d.body.matchAll(/font-size\s*:\s*([^;]+)/gi)) {
          for (const n of m[1].matchAll(/(-?[\d.]+)(?:px|rem)\b/gi)) {
            const value = parseFloat(n[1]) * (/rem/i.test(n[0]) ? 16 : 1);
            if (value > max) { max = value; where = d.sel.trim(); }
          }
        }
      }
      return max > 96 ? { max, where } : null;
    },
    message: (hit) => `Display type reaches ${Math.round(hit.max)}px in "${hit.where}" — over the 6rem (96px) ceiling. Pull the clamp's maximum back under 96px; weight and spacing do the emphasis work, not size alone.`,
  },

  {
    rule: 'floor-motion-duration',
    ban: false,
    severity: 'P1',
    prompt: 'Motion sits between 100ms and 1500ms: nothing so fast it reads as a flash, nothing so slow it feels stuck. State feedback around 150ms, a page reveal up to about 1200ms.',
    fix: 'motion outside the 100ms–1500ms band. Anything under 100ms reads as a flash and anything over 1500ms feels stuck. State feedback around 150ms; a page reveal up to about 1200ms.',
    detect(html) {
      const css = motionCss(styleCss(html));
      const hits = [];
      const re = /(?:transition|animation)(?:-[a-z]+)?\s*:\s*([^;]+)/gi;
      let m;
      while ((m = re.exec(css))) {
        for (const t of m[1].matchAll(/(-?[\d.]+)(ms|s)\b/gi)) {
          const ms = parseFloat(t[1]) * (/ms$/i.test(t[2]) ? 1 : 1000);
          if (ms > 0 && (ms < 100 || ms > 1500)) { hits.push({ value: `${t[1]}${t[2]}`, ms }); break; }
        }
      }
      return hits.length ? { hits } : null;
    },
    message: (hit) => `${hit.hits.length} transition(s) or animation(s) outside the 100ms–1500ms band (${[...new Set(hit.hits.map((h) => h.value))].slice(0, 4).join(', ')}). Under 100ms reads as a flash, over 1500ms feels stuck — state feedback around 150ms, a page reveal up to about 1200ms.`,
  },

  {
    rule: 'floor-clip-viewport',
    ban: false,
    severity: 'P1',
    prompt: 'No clip-path: inset() reveal driven by a viewport height. If the first paint is blank, a visitor who lands mid-page sees nothing.',
    fix: 'a clip-path: inset() reveal sized to a viewport height or 100%. The first paint is blank, so anyone landing mid-page sees nothing. Reveal on a real trigger (a hover, a focus, or a short transform) instead, or start the element visible.',
    detect(html) {
      const css = motionCss(styleCss(html));
      const hits = [];
      for (const d of cssRules(css)) {
        // An interaction or a pseudo-element is a real trigger; a rule that
        // applies unconditionally is a blank first paint.
        if (/:hover|:focus|:active|::before|::after/i.test(d.sel)) continue;
        const m = /clip-path\s*:\s*inset\(([^)]*)\)/i.exec(d.body);
        if (!m) continue;
        if (/(?:^|[\s,])100(?:vh|dvh|svh|%)(?:$|[\s,)])/i.test(m[1])) hits.push({ sel: d.sel.trim() });
      }
      return hits.length ? { hits } : null;
    },
    message: (hit) => `${hit.hits.length} clip-path: inset() reveal(s) sized to a viewport height (${hit.hits.slice(0, 3).map((h) => h.sel).join(', ')}). The first paint is blank, so a visitor landing mid-page sees nothing — reveal on a real trigger or start the element visible.`,
  },

  {
    rule: 'floor-motion-cheap',
    ban: false,
    severity: 'P1',
    prompt: 'Motion animates transform and opacity. Never transition width, height, top, left, right, margin or padding, and never write transition: all — those force layout on every frame. Entrances are 8-24px of translate or a scale from 0.95, never from 0.',
    fix: 'a transition on a layout property (width, height, top, left, right, margin, padding), a transition: all, or an entrance scaling up from 0. Layout properties reflow the page on every frame. Rewrite it as transform translate or scale and opacity, name the properties explicitly, and start a scaling surface at 0.95.',
    detect(html) {
      const css = motionCss(styleCss(html));
      const hits = [];
      const PROP = /(?:^|[\s,])(?:width|height|top|right|bottom|left|margin(?:-[a-z]+)?|padding(?:-[a-z]+)?|inset)(?:$|[\s,])/i;
      for (const d of cssRules(css)) {
        const decl = /(?:transition|animation)(?:-property)?\s*:\s*([^;]+)/i.exec(d.body);
        if (!decl) continue;
        const value = decl[1];
        if (/(?:^|[\s,])all(?:$|[\s,])/i.test(value)) hits.push({ sel: d.sel.trim(), kind: 'transition: all' });
        else if (PROP.test(value)) hits.push({ sel: d.sel.trim(), kind: 'a layout property' });
      }
      for (const m of String(html).matchAll(/(?:^|[\s;{"'])transform\s*:\s*([^;"'}]*scale[^;"'}]*)/gi)) {
        const z = /scale[XY]?\(\s*0(?:\.0+)?\s*\)/i.exec(m[1]);
        if (z) hits.push({ sel: 'transform', kind: 'scale from 0' });
      }
      return hits.length ? { hits } : null;
    },
    message: (hit) => `${hit.hits.length} motion declaration(s) that cost a layout (first: "${hit.hits[0].sel}" — ${hit.hits[0].kind}). Animate transform and opacity only, name the properties instead of transition: all, and scale a surface in from 0.95.`,
  },

  {
    rule: 'floor-gesture',
    ban: false,
    severity: 'P1',
    prompt: 'One signature motion for the page. No page-wide parallax — no script that reads scroll position and writes a transform — and no second looping animation family alongside the first.',
    fix: 'a second signature motion: either a script reading scroll position and writing a transform (page-wide parallax) or a second looping animation family. Keep one motion for the page and let everything else be state feedback.',
    detect(html) {
      const scripts = [...String(html).matchAll(/<script\b[^>]*>([\s\S]*?)(?:<\/script\s*>|$)/gi)].map((m) => m[1]);
      let parallax = false;
      for (const js of scripts) {
        const reads = /scrollY|pageYOffset|scrollTop|onscroll|addEventListener\(\s*['"]scroll['"]/.test(js);
        const writes = /(?:style\.)?transform\s*=|translate3?\s*\(/.test(js);
        if (reads && writes) { parallax = true; break; }
      }
      const css = styleCss(html);
      const names = new Set([...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
      const infinite = new Set();
      for (const decl of css.matchAll(/animation(?:-[a-z]+)?\s*:\s*([^;]+)/gi)) {
        if (!/\binfinite\b/i.test(decl[1])) continue;
        for (const name of names) {
          // A spinner or a marquee is its own defect with its own rule; this
          // one is about a second *design* motion competing with the first.
          if (/(?:spin|rotate|marquee|ticker|loading|pulse|blink|caret|progress)/i.test(name)) continue;
          if (new RegExp('\\b' + name + '\\b').test(decl[1])) infinite.add(name);
        }
      }
      if (!parallax && infinite.size < 2) return null;
      return { parallax, families: [...infinite] };
    },
    message: (hit) => [
      hit.parallax ? 'A script reads scroll position and writes a transform — page-wide parallax moves the whole page against the reader.' : '',
      hit.families.length >= 2 ? `${hit.families.length} looping animation families (${hit.families.join(', ')}). One signature motion per page; the rest is state feedback.` : '',
    ].filter(Boolean).join(' '),
  },

  {
    rule: 'floor-screen-budget',
    ban: false,
    severity: (hit) => (hit.over > hit.budget * 2 ? 'P0' : 'P1'),
    prompt: 'Keep the section count inside the budget for this artifact type — a page that needs more than twice its budget has lost its shape.',
    fix: 'more sections than this artifact type has budget for. Cut or merge: a screen that needs more than twice its budget has lost its shape, and a reader will not reach the end of it.',
    detect(html, opts = {}) {
      const budget = BUDGETS[opts.type];
      if (!budget) return null;
      const over = topLevelSections(html);
      return over > budget ? { over, budget, type: opts.type } : null;
    },
    message: (hit) => `${hit.over} top-level sections on a ${hit.type} (budget ${hit.budget}). Beyond the budget a screen stops being a page and becomes a scroll — cut or merge sections until the shape is legible.`,
  },
];

/** Rules that may never be waived, by data-dh-ignore or by the project. */
const BANS = new Set(FLOORS.filter((f) => f.ban).map((f) => f.rule));

/**
 * Which family each rule belongs to, merged into lib/profile.js's FAMILY so
 * type-scoping has exactly one owner. A wireframe drops ornament and type (it
 * has no brand to measure); a design system keeps them but is exempt from the
 * kicker specimen it documents.
 */
const FAMILY = {
  'floor-focus': 'structure',
  'floor-reduced-motion': 'structure',
  'floor-honored-source': 'structure',
  'floor-svg-a11y': 'structure',
  'floor-alt-text': 'content',
  'floor-template-punct': 'content',
  'floor-screen-budget': 'layout',
  'floor-tracked-caps': 'ornament',
  'floor-grid-track': 'layout',
  'floor-metrics-token': 'type',
  'floor-display-cap': 'type',
  'floor-motion-duration': 'ornament',
  'floor-motion-cheap': 'ornament',
  'floor-clip-viewport': 'ornament',
  'floor-gesture': 'ornament',
};

/**
 * Run the floor. Returns [{ severity, rule, message }] in floor order; an
 * empty array means the document clears it. Type-scoping happens afterwards in
 * checkStatic and run, via lib/profile.js, exactly as it does for every other
 * rule — this module decides what applies, not to which artifact.
 */
function check(html, opts = {}) {
  const out = [];
  for (const f of FLOORS) {
    let hit = null;
    try { hit = f.detect(html, opts); } catch { hit = null; }
    if (!hit) continue;
    const severity = typeof f.severity === 'function' ? f.severity(hit, opts) : f.severity;
    if (!severity) continue;
    out.push({ severity, rule: f.rule, message: f.message(hit, opts) });
  }
  return out;
}

/**
 * What the generate system prompt is told. Two tiers, in the sources' own
 * words. The craft checks are stated up front as well as checked, because a
 * fix round costs a whole model turn that saying it here saves.
 */
function floorBrief() {
  return [
    'CRAFT FLOOR — checked before anything ships. The first list is the contract: these are bans, not suggestions.',
    ...FLOORS.filter((f) => f.ban).map((f) => '- ' + f.prompt),
    '',
    'And the standard the build is measured against — a deliberate choice may override one of these, a reflex may not:',
    ...FLOORS.filter((f) => !f.ban).map((f) => '- ' + f.prompt),
  ].join('\n');
}

/** What the refine system prompt is reminded of, in one line. */
function floorReminder() {
  return 'The craft floor still holds after every edit: no kicker or tracked-caps label, no ™ ® © on a wordmark, a visible :focus-visible ring on every control, a prefers-reduced-motion fallback for every motion, and no asset loaded from another site.';
}

/** Per-rule instructions for the gate fix round, in the gate's own voice. */
function floorFixGuide() {
  return FLOORS.map((f) => `For ${f.rule} findings: ${f.fix}`).join('\n');
}

module.exports = {
  FLOORS,
  BANS,
  BUDGETS,
  FAMILY,
  check,
  floorBrief,
  floorReminder,
  floorFixGuide,
  topLevelSections,
};
