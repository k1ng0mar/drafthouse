# Procedure research: how Claude Design actually works + what OpenDesign's code teaches

*Sources: Nate Parrott interview (Behind the Craft, 2026-11-15; ai-primer summary), Claude Academy tutorial, designproject.io workflow essay, Sudarshan Srinivas essay, Shipverra guide, SkillForge six-step framework, and the OpenDesign source tree (/tmp/od-study, Apache-2.0-style study only — no code copied).*

## 1. The canonical Claude Design procedure

Not "options in chat" — an **interview**, then a plan, then variants.

1. **Front-load context.** User brings a brief/PRD, screenshots or sketches, or a codebase. "You get out what you put in."
2. **The interview.** The standalone tool asked **~8 questions before generating** (Parrott: "we could not ask too many questions. People just loved it."). Questions cover: product requirements, audience, **how many versions**, **how divergent**, vibe, colors, structure. Every question has a skip / "decide for me".
3. **Design system sign-off flow** (when a DS is attached): the user signs off on tokens, type scale, and color values **one by one** before any screen is generated.
4. **Wireframe-first for hard layouts.** For difficult structures: reason about the problem → reference familiar interfaces people already understand ("think about other inboxes people use") → wireframe in that structure → only then style.
5. **Go wide, then converge.** Generate many variants (2–5 typical; Parrott asks for "10–11 different options, different fonts, different colors, different visual styles"), each on its own artboard. Then: "none of these are quite right, but I like a bit of 1 and a bit of 3 — give me 5 more based on those."
6. **Refine** via chat / inline comments / direct edit. **Export/handoff** to Claude Code.

### The anti-habit prompt line (verbatim, from Parrott)

> "For this particular model, you tend to overly bias toward these two fonts and colors. So don't use them unless the user asks you to."

The named habitual kit: **serif text, off-white background, orange accents, bars along card edges.**
⚠️ Directly relevant to us: our own studio chrome is serif + warm off-white + tungsten accent — our generate prompt must carry this warning or every artifact will drift toward our own taste.

## 2. What OpenDesign's source teaches (implementation-grade)

OpenDesign ships the same procedure as code. Files studied: `apps/daemon/src/prompts/core-slim.ts` (the charter), `directions.ts` (direction library), `apps/web/src/artifacts/question-form.ts` (host renderer), `docs/prompt-composition.md`, `docs/design-systems.md`.

### a) `<question-form>` protocol — the interview, as a host contract
- The model emits `<question-form id title>{json}</question-form>` and **ends its turn**. The host parses it (`question-form.ts`), renders real form controls inline in chat, and returns answers as a `[form answers — …]` message; the charter tells the model to treat those answers as **locked** and never re-ask.
- Question budget: **1–3 typical, max 5** (complex tasks). Ask only what would *materially affect direction, structure, or delivery format*.
- The bank, in priority order: `output` (deck / landing / app prototype / dashboard), `platform` (≤4 options), `audience`, `brand` (fixed values `pick_direction` | `brand_spec` | `reference_match`), `scale` (# screens), `constraints` (free text).
- Every question gets a **`defaultValue`** recommended preselect ("(Recommended)" label + one-line why). User stays free to change it. If the user says "skip questions" → skip. Local revisions → never a form.
- Types: radio, checkbox, select, text, textarea, number, range, date, color, file, switch… aliases tolerated (`<ask-question>`).

### b) The direction library — determinism instead of improvisation
`directions.ts`: distilled "5 schools × 20 philosophies". Each direction = id + label + mood + real references + display/body font stacks + **six OKLch palette tokens** (bg/surface/fg/muted/border/accent) + concrete posture cues ("no shadows, no rounded cards — borders + whitespace do the work").
- **Render-time**: directions appear as choices in the question form. One radio click → a deterministic palette + type stack, "no model improvisation".
- **Build-time**: the chosen spec is injected into the system prompt and bound to the artifact's `:root`.
- When a brand source exists: **never guess colors** — extract hex from CSS/screenshots into a `brand-spec.md` (6 OKLch tokens + 3–5 observed rules). When nothing exists: pick the best-matching library direction; **do not ask again**.

### c) Instruction priority ladder (in-charter)
1. User's explicit request this turn → 2. active skill (workflow) + design system (visual tokens), neither may replace real referents with invented imagery → 3. user's global memory → 4. the charter itself.

### d) Three-phase lifecycle
**Clarify → Design → Refine**, each with its own rules. Refinement rules worth stealing verbatim:
- *Change only what the user named* — edit in place, never reconstruct from memory.
- *Design-system tokens bind on every turn* — a refine may not reintroduce raw hex.
- *Locked constraints persist* ("don't change X" survives turns until explicitly lifted).

### e) Pre-delivery verification (ordered, once, minimal-fix)
1. completeness (unclosed tags, leftover placeholders, walk the primary flow) → 2. skill P0 checklist → 3. visual/interaction (overlaps, clipping, charts with no data encoding, **duplicate primary CTAs**, hover/focus contrast never below default) → 4. imagery provenance (real referents, no hotlinks, aspect ratios preserved) → 5. render **at most once**, only if static review can't decide; never narrate renderer failures to the user.

### f) Craft rules we don't enforce yet (gate candidates)
- **One action, one primary CTA** per viewport; a long page may repeat it once at the end; 3+ buttons for the same action = failed delivery.
- **One accent color, ≤2 appearances per screen.** Display and body typefaces must differ.
- Hover moves background ±0.06–0.12 OKLch L — **never** text toward muted; disabled is the only state allowed to reduce contrast; every focusable element gets `:focus-visible`.
- No purple gradient wash, no emoji-as-icons, no "colored bar + rounded card" callouts, no Inter/Roboto/Fraunces as display faces, **no warm beige/cream backgrounds by default** (⚠️ second hit on our own taste), no invented metrics.
- No orphaned 1–2-character last lines; `white-space: nowrap` must not push text into neighbors; charts need filled data encoding.
- 44px touch targets; no horizontal scroll on mobile (redesign, don't squeeze).
- `data-od-id="kebab-case"` on regions/CTAs/cards → **adopt as `data-dh-id`**: makes inline comments and surgical edits unambiguous.
- Real imagery before layout; never hotlink; preserve intrinsic aspect ratios; honest labeled placeholders only when acquisition genuinely fails.

### g) Design-system package format
`manifest.json` (schemaVersion, id, name, category, description, source provenance, files map) + `DESIGN.md` (agent prose) + `tokens.css` (compiled custom properties); rich profile adds `USAGE.md`, `components.html` + derived manifest, design-tokens JSON, preview pages — with a package-quality guard. Our design systems are close; the gap is **observed rules** (3–5 prose laws) and provenance.

## 3. Gap analysis → build order for Drafthouse Studio

| # | Feature | Source | Status |
|---|---------|--------|--------|
| 1 | **Interview flow** (`<question-form>`-style, model-driven, 1–5 questions, defaults, "decide for me", skip) | CD + OD | build now |
| 2 | **Anti-habit line** in generate prompt (name serif/off-white/warm-accent/left-bars) | CD | build now |
| 3 | **Direction library** — 7 directions, hex token sets + posture cues, host-owned in the interview with swatches, binds as the visual system + gate reference | OD | **done** |
| 4 | **Multi-variant generation** (2–3 artboards, mix-and-match follow-ups) | CD | next |
| 5 | Gate upgrades: one-primary-CTA, hover/focus contrast, orphan lines, accent budget, display≠body font, data-dh-id injection | OD | next |
| 6 | Refine discipline in prompt: change-only-what's-named, tokens bind every turn, constraints persist | OD | prompt-only, cheap |
| 7 | DS observed-rules + provenance in package format | OD | later |
| 8 | Wireframe-first mode referencing familiar interfaces | CD | later (fidelity chip exists) |
