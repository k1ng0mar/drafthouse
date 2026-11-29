'use strict';
/* Built-in preset design systems. These are real systems in the picker, not
 * palette-only data: each binds a colour set to a named type pairing so a
 * generated page can be rebuilt from the choice alone. */

const palettes = require('./palettes');
const typography = require('./typography');

const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const SPACING = { unit: '8px', scale: [4, 8, 12, 16, 24, 32, 48, 64, 96] };

const PALETTE_TYPES = {
  'braun-anodized': 'cabinet-switzer',
  'swiss-klein': 'cabinet-switzer',
  'celadon-sumi': 'gambetta-general-sans',
  'limestone-drafting': 'zodiak-switzer',
  'carbon-cobalt': 'satoshi-cabinet',
  'ultramarine-lemon': 'clash-general-sans',
  'obsidian-precision': 'satoshi-cabinet',
  'titanium-vermilion': 'panchang-switzer',
  'nordic-fjord': 'satoshi-cabinet',
  'phosphor-amber': 'panchang-switzer',
  'ink-ember': 'satoshi-cabinet',
  'oxblood-bone': 'zodiak-switzer',
  'basalt-citron': 'clash-general-sans',
  'midnight-signal': 'cabinet-switzer',
  'forest-brass': 'gambetta-general-sans',
};

const STUDIO_THEMES = [
  {
    id: 'theme-ink',
    name: 'Ink',
    radius: '6px',
    colors: {
      background: '#F2EEE7', surface: '#E5DFD5', surfaceRaised: '#DDD6CA',
      surfaceSunken: '#D4CCBF', text: '#171717', muted: '#5C574F',
      border: '#C9C1B5', borderStrong: '#A49B8D', accent: '#A93B28',
      accentText: '#FFFFFF', subtle: '#E3DDD2',
    },
    fonts: { heading: '"Zodiak", Georgia, serif', body: '"Zodiak", Georgia, serif', mono: MONO },
    guidance: 'Warm paper, near-black ink and one vermilion signal. Zodiak carries both display and reading text; keep the accent to actions and key marks.',
  },
  {
    id: 'theme-obsidian',
    name: 'Obsidian',
    radius: '4px',
    colors: {
      background: '#111310', surface: '#20231E', surfaceRaised: '#282C25',
      surfaceSunken: '#171A16', text: '#E9E9DF', muted: '#B9BBAE',
      border: '#4A503F', borderStrong: '#858B7C', accent: '#C4E66A',
      accentText: '#111310', subtle: '#2E332A',
    },
    fonts: { heading: '"Ranade", "Helvetica Neue", Arial, sans-serif', body: '"Ranade", "Helvetica Neue", Arial, sans-serif', mono: MONO },
    guidance: 'Graphite ground, bone text and acid lime kept strictly for actions and state. Ranade is the only family; let spacing do the work.',
  },
  {
    id: 'theme-midnight',
    name: 'Midnight',
    radius: '6px',
    colors: {
      background: '#111827', surface: '#1D2939', surfaceRaised: '#26344A',
      surfaceSunken: '#161F2E', text: '#F3F0E9', muted: '#B7BECC',
      border: '#4B5A70', borderStrong: '#929BAA', accent: '#4A6BD0',
      accentText: '#FFFFFF', subtle: '#2A3A52',
    },
    fonts: { heading: '"Satoshi", "Helvetica Neue", Arial, sans-serif', body: '"Satoshi", "Helvetica Neue", Arial, sans-serif', mono: MONO },
    guidance: 'Slate depth, warm white text and cobalt held to one action per screen. Satoshi keeps dense interface copy quiet.',
  },
];

function fromPalette(palette, typeId) {
  const type = typography.resolve(typography.byId(typeId));
  const t = palette.tokens;
  return {
    id: palette.id,
    name: palette.name,
    source: 'preset',
    paletteId: palette.id,
    typographyId: typeId,
    tokens: {
      colors: {
        background: t.background, surface: t.surface, surfaceRaised: t.surfaceRaised,
        surfaceSunken: t.surfaceSunken, text: t.text, muted: t.textMuted,
        border: t.borderSubtle, borderStrong: t.borderStrong, accent: t.primary,
        accentHover: t.primaryHover, accentText: t.onPrimary, subtle: t.primarySubtle,
        signal: t.accent, signalText: t.onAccent, focusRing: t.focusRing,
      },
      fonts: { heading: type.headingStack, body: type.bodyStack, mono: MONO },
      spacing: SPACING,
      radius: palette.mode === 'dark' ? '4px' : '6px',
    },
    guidance: `${palette.character}. ${type.note}`,
  };
}

const PRESETS = [
  ...palettes.list().map((p) => fromPalette(p, PALETTE_TYPES[p.id])),
  ...STUDIO_THEMES.map((t) => ({
    id: t.id,
    name: t.name,
    source: 'studio-theme',
    tokens: { colors: t.colors, fonts: t.fonts, spacing: SPACING, radius: t.radius },
    guidance: t.guidance,
  })),
];

function list() {
  return PRESETS.map((p) => JSON.parse(JSON.stringify(p)));
}

function byId(id) {
  const hit = PRESETS.find((p) => p.id === id);
  return hit ? JSON.parse(JSON.stringify(hit)) : null;
}

module.exports = { list, byId };
