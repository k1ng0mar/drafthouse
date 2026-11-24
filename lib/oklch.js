/**
 * OKLCH colour work — for deriving tints honestly and for the live scrub.
 *
 * Storage stays hex: the gate compares WCAG contrast in sRGB, browsers get
 * plain values, and nothing in the pipeline has to depend on oklch() support.
 * OKLCH is used where it earns its keep: perceptual tinting, hue/chroma
 * adjustment, and gamut-safe lightening/darkening.
 *
 * Every function that moves a colour re-checks contrast, because a scrub that
 * quietly breaks AA is worse than no scrub.
 */

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function hexToRgb(hex) {
  const m = String(hex || '').trim().replace('#', '');
  const h = m.length === 3 ? m.split('').map((c) => c + c).join('') : m;
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function rgbToHex(rgb) {
  return '#' + rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}

const toLinear = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const toSrgb = (v) => { const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055; return c * 255; };

function rgbToOklab([r, g, b]) {
  const R = toLinear(r), G = toLinear(g), B = toLinear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb([L, a, b]) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  return [
    toSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function hexToOklch(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const [L, a, b] = rgbToOklab(rgb);
  return { l: L, c: Math.hypot(a, b), h: (Math.atan2(b, a) * 180) / Math.PI };
}

function oklchToHex({ l, c, h }) {
  const rad = (h * Math.PI) / 180;
  const rgb = oklabToRgb([l, c * Math.cos(rad), c * Math.sin(rad)]);
  return rgbToHex(rgb);
}

/** Does this colour survive sRGB? (out-of-gamut shows up as clipping) */
function inGamut({ l, c, h }) {
  const rad = (h * Math.PI) / 180;
  const rgb = oklabToRgb([l, c * Math.cos(rad), c * Math.sin(rad)]);
  return rgb.every((v) => v >= -0.5 && v <= 255.5);
}

/** Reduce chroma until the colour fits sRGB, keeping lightness and hue. */
function toGamut(col) {
  if (inGamut(col)) return col;
  let lo = 0, hi = col.c;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut({ ...col, c: mid })) lo = mid; else hi = mid;
  }
  return { ...col, c: lo };
}

/** Shift a colour in OKLCH, clamped to gamut. */
function shift(hex, { dh = 0, dc = 0, dl = 0 } = {}) {
  const base = hexToOklch(hex);
  if (!base) return hex;
  const moved = toGamut({
    l: clamp(base.l + dl, 0, 1),
    c: Math.max(0, base.c + dc),
    h: (base.h + dh + 360) % 360,
  });
  return oklchToHex(moved);
}

function luminanceOf(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const la = luminanceOf(a), lb = luminanceOf(b);
  if (la == null || lb == null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function deltaE(a, b) {
  const A = hexToRgb(a), B = hexToRgb(b);
  if (!A || !B) return 0;
  const x = rgbToOklab(A), y = rgbToOklab(B);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) * 100;
}

/**
 * Move `fg` in lightness until it clears `need` against `bg`.
 * Direction is chosen once, from which side has more headroom — so the hue is
 * preserved and the result stays in the same colour family instead of snapping
 * to black or white.
 */
function towardContrast(fg, bg, need = 4.5) {
  if ((contrast(fg, bg) || 0) >= need) return fg;
  const base = hexToOklch(fg);
  if (!base) return fg;
  const goLighter = luminanceOf(bg) < 0.18;
  let lo = 0, hi = 1;
  // binary search on the smallest lightness change that passes
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    const l = goLighter ? base.l + (1 - base.l) * mid : base.l * (1 - mid);
    const candidate = oklchToHex(toGamut({ ...base, l }));
    if ((contrast(candidate, bg) || 0) >= need) hi = mid; else lo = mid;
  }
  const l = goLighter ? base.l + (1 - base.l) * hi : base.l * (1 - hi);
  return oklchToHex(toGamut({ ...base, l }));
}

/**
 * A focus ring must not be the control it outlines. Keep the palette's hue and
 * separate by lightness/chroma instead of inventing a new hue — a violet ring
 * around a cobalt button looks like a mistake, a darker cobalt ring does not.
 */
function distinctRing(ring, primary, bg) {
  const needed = 3;
  if (deltaE(ring, primary) >= 8 && (contrast(ring, bg) || 0) >= needed) return ring;
  const base = hexToOklch(ring || primary);
  if (!base) return ring;
  const pageIsLight = (luminanceOf(bg) || 0) > 0.35;
  // Move away from the page first (that is what makes a ring visible), and
  // take the smallest move that also clears the primary.
  const dirs = pageIsLight ? [-1, 1] : [1, -1];
  for (const dir of dirs) {
    for (const step of [0.12, 0.18, 0.24, 0.3, 0.36]) {
      const candidate = oklchToHex(toGamut({
        l: clamp(base.l + dir * step, 0.06, 0.97),
        c: Math.min(base.c + 0.02, 0.33),
        h: base.h,
      }));
      if (deltaE(candidate, primary) >= 8 && (contrast(candidate, bg) || 0) >= needed) return candidate;
    }
  }
  return ring;
}

/**
 * Live scrub: rotate the tint of the neutral surfaces only.
 *
 * Accents keep their identity (a red stays red); the paper/greysheet takes the
 * hue the user is dragging. Text and muted text are re-checked and nudged until
 * they pass AA on every surface they sit on.
 */
function retintNeutrals(p, { dh = 0, dc = 0 } = {}) {
  const out = { ...p };
  const neutrals = ['background', 'surface', 'surfaceRaised', 'surfaceSunken', 'borderSubtle', 'borderStrong'];
  for (const key of neutrals) {
    if (!out[key]) continue;
    out[key] = shift(out[key], { dh, dc });
  }
  const surfaces = ['background', 'surface', 'surfaceRaised', 'surfaceSunken'].filter((k) => out[k]);
  for (const key of ['text', 'textMuted']) {
    if (!out[key]) continue;
    let v = out[key];
    for (const s of surfaces) v = towardContrast(v, out[s], 4.5);
    out[key] = v;
  }
  // Rings are re-derived after the paper moves, so they never merge with it.
  if (out.focusRing) out.focusRing = distinctRing(out.focusRing, out.primary, out.background);
  return out;
}

module.exports = {
  hexToRgb, rgbToHex, hexToOklch, oklchToHex, inGamut, toGamut, shift,
  contrast, deltaE, towardContrast, distinctRing, retintNeutrals, luminanceOf,
};
