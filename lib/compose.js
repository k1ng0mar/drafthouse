/**
 * Compose a design system from independent axes.
 *
 *   colour   ← lib/palettes.js   (or a direction's house colours, or the user's own DS)
 *   type     ← lib/typography.js (Fontshare preset, with licence metadata)
 *   structure← directions.js     (posture: rhythm, restraint, layout rules)
 *
 * Any palette can be worn with any pairing: Carbon/Cobalt with Gambetta, or
 * Petrol/Persimmon with Cabinet Grotesk. Nothing about that combination is
 * "incompatible", so it must not be modelled as one preset.
 */

const directions = require('./directions');
const palettes = require('./palettes');
const typography = require('./typography');
const designsystem = require('./designsystem');
const oklch = require('./oklch');

/**
 * Canonical palette schema → the semantic colour names the gate and prompt
 * speak. One mapping, in one place: adding a token means touching this line
 * and nothing else.
 */
function colorsFromPalette(p) {
  if (!p) return null;
  const t = p.tokens;
  return {
    background: t.background,
    surface: t.surface,
    surfaceRaised: t.surfaceRaised,
    surfaceSunken: t.surfaceSunken,
    text: t.text,
    muted: t.textMuted,
    border: t.borderSubtle,
    borderStrong: t.borderStrong,
    accent: t.primary,
    accentHover: t.primaryHover,
    accentText: t.onPrimary,
    subtle: t.primarySubtle,
    signal: t.accent,
    signalText: t.onAccent,
    focusRing: t.focusRing,
  };
}

/**
 * Directions carry nine colour roles by hand. Expand them to the same fifteen
 * roles a curated palette carries, so prompts, the gate, DESIGN.md and exports
 * all see a complete, AA-checked system — including a focus ring that is
 * distinct from the accent it outlines.
 */
function tokensFromDirection(dir) {
  const c = dir && dir.tokens && dir.tokens.colors;
  if (!c) return null;
  const light = (oklch.luminanceOf(c.background) || 0) > 0.35;
  const step = light ? -0.06 : 0.06;
  return {
    background: c.background,
    surface: c.surface,
    surfaceRaised: c.surface,
    surfaceSunken: oklch.shift(c.background, { dl: step }),
    text: c.text,
    textMuted: c.muted,
    borderSubtle: c.border,
    borderStrong: c.text,
    primary: c.accent,
    primaryHover: oklch.shift(c.accent, { dl: step }),
    onPrimary: c.accentText,
    primarySubtle: oklch.shift(c.surface, { dl: step }),
    accent: c.accent,
    onAccent: c.accentText,
    focusRing: oklch.distinctRing(c.accent, c.accent, c.background),
  };
}

/**
 * @param {{designSystemId?:string, directionId?:string, paletteId?:string, typographyId?:string}} sel
 * @returns {{system:object, dir:object|null, palette:object|null, type:object|null}}
 */
function composeSystem(sel = {}) {
  const ds = designsystem.get(sel.designSystemId);
  // Only a system the user chose locks the look; "default" is the picker's
  // starting value. Counting it as a choice dropped every direction, so the
  // gate and fix rounds pulled pages back to the default colours.
  const dsLocked = Boolean(ds && ds.id !== 'default');
  const dir = dsLocked ? null : directions.byId(sel.directionId) || null;

  const dirTokens = dir ? tokensFromDirection(dir) : null;
  const dirPalette = dirTokens ? {
    id: 'direction-' + dir.id,
    name: dir.label,
    mode: (oklch.luminanceOf(dirTokens.background) || 0) > 0.35 ? 'light' : 'dark',
    character: dir.mood.split(':')[0],
    tokens: dirTokens,
  } : null;

  const palette = dsLocked
    ? null
    : palettes.byId(sel.paletteId) || dirPalette;

  const typePreset = dsLocked
    ? null
    : typography.byId(sel.typographyId) || (dir && dir.typography ? typography.byId(dir.typography) : null);
  const type = typography.resolve(typePreset);

  // Live tint: rotate the palette's neutrals in OKLCH, re-check AA after.
  // Accents keep their identity — a red stays red, the paper takes the hue.
  const tint = sel.tint && (sel.tint.hue || sel.tint.chroma) ? sel.tint : null;
  const tintedPalette = palette && tint
    ? { ...palette, tokens: oklch.retintNeutrals(palette.tokens, { dh: Number(tint.hue) || 0, dc: Number(tint.chroma) || 0 }) }
    : palette;

  const baseColors = colorsFromPalette(tintedPalette)
    || (dir && dir.tokens.colors)
    || (ds && ds.tokens && ds.tokens.colors)
    || null;

  const fonts = type
    ? { heading: type.headingStack, body: type.bodyStack }
    : (dir && dir.tokens.fonts) || (ds && ds.tokens && ds.tokens.fonts) || null;

  const radius = (dir && dir.tokens.radius) || (ds && ds.tokens && ds.tokens.radius) || '8px';

  const name = dir ? dir.label : (ds ? ds.name : 'Drafthouse default');
  const guidance = dir ? dir.posture.join('; ') : '';

  return {
    dir,
    palette,
    type,
    system: {
      name,
      tokens: { colors: baseColors, fonts, radius },
      guidance,
      directionId: dir ? dir.id : null,
      paletteId: palette ? palette.id : null,
      typographyId: type ? type.id : null,
      tint,
      palette: tintedPalette,
      typography: type,
    },
  };
}

module.exports = { composeSystem, colorsFromPalette };
