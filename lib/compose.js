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

/** Palette → the semantic colour names the gate and prompt already speak. */
function colorsFromPalette(p) {
  if (!p) return null;
  const t = p.tokens;
  return {
    background: t.bg,
    surface: t.surface,
    surfaceRaised: t.surfaceRaised,
    text: t.text,
    muted: t.muted,
    border: t.border,
    borderStrong: t.borderStrong,
    accent: t.accent,
    accentHover: t.accentHover,
    accentText: t.accentText,
    signal: t.signal,
    signalText: t.signalText,
    focusRing: t.focusRing,
  };
}

/**
 * @param {{designSystemId?:string, directionId?:string, paletteId?:string, typographyId?:string}} sel
 * @returns {{system:object, dir:object|null, palette:object|null, type:object|null}}
 */
function composeSystem(sel = {}) {
  const ds = designsystem.get(sel.designSystemId);
  const dsLocked = Boolean(sel.designSystemId) || Boolean(ds && ds.id !== 'default');
  const dir = dsLocked ? null : directions.byId(sel.directionId) || null;

  const palette = dsLocked
    ? null
    : palettes.byId(sel.paletteId) || (dir && dir.palette ? palettes.byId(dir.palette) : null);

  const typePreset = dsLocked
    ? null
    : typography.byId(sel.typographyId) || (dir && dir.typography ? typography.byId(dir.typography) : null);
  const type = typography.resolve(typePreset);

  const baseColors = colorsFromPalette(palette)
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
      palette,
      typography: type,
    },
  };
}

module.exports = { composeSystem, colorsFromPalette };
