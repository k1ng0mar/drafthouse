# Spec: Multi-artboard — v2.1

The biggest visible gap vs. Stitch (Figma handoff, multi-screen) and Claude Design
(multi-screen flows). Grounded in the current data model; no breaking changes.

## Concept

An **artboard** is one screen/page of a design. Today a project has a single
`artifact.html`. After this spec: a project holds an ordered list of artboards;
the canvas shows one at a time with a filmstrip; generation/refine/gate/critic
operate per artboard; export emits one file per artboard (+ an index page).

## Data model (`lib/store.js`)

```js
project.artifact          // stays: the ACTIVE artboard's html (back-compat)
project.artboards = [     // new; v1 migration synthesizes one entry
  { id: 'ab_<hex6>', name: 'Home', html: '…', gate: report|null, critic: obj|null,
    overrides: { vars: {}, texts: {} }, direction: 'editorial'|null, updated: ts }
]
project.activeArtboard = 'ab_x' // id; absent → first
```

- `versions[]` snapshots stay project-global; each version records
  `artboardId` + `artboardName` so History can filter per artboard.
- Migration (lazy, on load): if `!project.artboards && project.artifact?.html`,
  synthesize `artboards = [{ id, name: 'Screen 1', html: artifact.html, … }]`.
  Old clients (harness API consumers) keep working — they read `artifact.html`.

## UI (`public/`)

- **Filmstrip** under the canvas toolbar: thumbnails (rendered via `scripts/shot.mjs`
  at 72px wide, cached per artboard hash), name, `＋` to add. Active highlighted.
- Canvas/Code view + comment/edit/sliders operate on the active artboard only —
  zero changes to the canvas runtime (it already works on one document).
- Rename = double-click the strip label. Reorder = drag (defer to v2.2 if costly).
- Assistant awareness: sending a brief with artboards > 1 asks the model to treat
  it as a new screen unless the user says otherwise (see prompt changes).

## Generation & refine

- `POST /api/generate` gains `artboard` body field: `new` (default for artboard 1
  or explicit "add a screen"), or an existing artboard id to regenerate it.
- `POST /api/refine` gains `artboardId`; comment selectors already resolve within
  the rendered document, so a comment on artboard 2 refines artboard 2.
- `POST /api/projects/:id/answers` (interview) → lands on the artboard the form
  came from (`pendingForm.artboardId`).
- **Flow briefs**: if the brief mentions multiple screens ("landing + pricing +
  signup"), the model may return multiple `<dh-artboard name="…">` documents in
  one response; the server splits them into N artboards in one version group.
  Parser: reuse the fenced-block scanner — a `dh-artboard` wrapper is optional
  sugar; fall back to one artboard per fenced full document, capped at 5.

## Gate & critic

- Gate runs per artboard at generation time (already the unit of work).
- Vision critic: screenshot the active artboard only (shot.mjs already takes one
  page). The critic prompt names the artboard ("pricing page of 3").
- Project-level `gate`/`critic` fields keep the ACTIVE artboard's reports
  (back-compat with existing UI + harness API).

## Sliders/overrides

- Overrides stay per-artboard (they live inside the artboard object). The sliders
  panel edits the active artboard. "Apply to all screens" = copy vars to every
  artboard (one button in the sliders panel).

## Export

- `GET /api/projects/:id/export` → ZIP-less v1: `?artboard=<id>` returns that
  artboard; no param returns active. New `GET /api/projects/:id/export/all`
  returns a single HTML index with client-side tab switching between embedded
  artboards (no server dependency, stays standalone-HTML philosophy).
- PDF: `scripts/export-pdf.mjs` renders each artboard via playwright-core
  `page.pdf()` (borrowed from OD's 0.13 playbook) — separate follow-up.

## Harness/MCP surface

- `drafthouse_generate` gains optional `artboard` + returns `artboards` list.
- `drafthouse_export` gains `artboard`/`all`.
- Headless REST mirrors the body fields.

## Phasing

1. **P1 — data model + migration + filmstrip + per-artboard refine/export.**
   The core: multi-screen projects work end to end.
2. **P2 — flow briefs** (multi-artboard generation from one brief, `dh-artboard`
   split) + thumbnails cache.
3. **P3 — "apply to all screens", reorder/duplicate artboard, PDF export,
   DESIGN.md interop (from OPENDESIGN-COMPARE.md borrow-list).**

Estimate: P1 touches store.js, server.js (4 routes), app.js (strip + active
switching), panels.js (history filter); no canvas.js changes. ~1 focused session.

## Non-goals

- True multi-artboard canvas (Figma-style free positioning) — the filmstrip is the
  deliberate scope cut; OD and Claude Design don't do free-position canvases either.
- Shared component layer across artboards (design system tokens already give
  consistency; component sharing is a post-3.0 idea).
