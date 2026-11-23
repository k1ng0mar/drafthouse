# DIRECTION.md — Drafthouse Studio frontend

## Brief (self-authored; user mandate: "works like Claude Design, any model, any harness")

- **What:** Drafthouse Studio — a local web app. Chat panel + live canvas. The user
  describes a design, watches it generate onto the canvas in real time, then refines
  it by chat, element comments, direct text edits, and sliders.
- **The one job:** in the next ten seconds: type a brief and see a design appear.
  Every session after that: refine without breaking flow.
- **Three words for how it should feel:** workmanlike, alert, precise.
- **References from outside the web:** a print shop's proofing bench; an architect's
  light table; a recording console's VU meter bridge.
- **What exists:** the working app (server.js + vanilla JS). Redesigning the shell,
  not the machinery. No marketing site — this is a tool used for hours.
- **Image generation:** not used; richness comes from the artifact itself and drawn
  elements.

## Category default refused

AI design tools (v0, bolt.new, the shadcn generation) ship **the Dark Dev Tool**:
zinc-on-#0B0B0C, Inter or Geist, indigo/violet accent, breadcrumb, filter tabs,
boxes in boxes. Our current v1 UI is exactly this face with an orange swap.
Refused: zinc greys, Inter/Geist default reach, indigo accent, KPI-card rows,
boxes-in-boxes, mono eyebrows on everything.

## The three explorations

Post-exploration note (user decision): the **Stitch / Folio reference design language**
was adopted for the build — warm-neutral Material-style surfaces (#FFF8F6 ground,
tonal container shifts, hairlines), Libre Baskerville display + Lato body + Red Hat
Mono data, radius family 4/6/8/12/16, dot-grid canvas workbench.

Deliberate, answered to the scan:
- **Lato** is the reference design's own body face (the Folio artifact ships Lato +
  Libre Baskerville + Red Hat Mono); keeping it keeps the studio visually consistent
  with the artifacts it produces. Not a default reach — an inherited system.
- **The dot grid** is the canvas workbench texture from the same reference — it marks
  the stage as a workbench, not a page. One surface only, never behind text.

| | A — "Proof bench" | B — "Night draft" | C — "Colour field" |
|---|---|---|---|
| source | printed object (print shop proof) | place (drafting studio at night) | place (gallery wall) |
| ground | cool light paper | warm graphite, tungsten-lit | deep slate-blue colour field |
| type | Archivo (grotesque) + Newsreader notes | IBM Plex Sans + Plex Mono data | Zilla Slab + system sans |
| accent | proofing red | tungsten amber | ochre |
| richness | the artifact as a live proof sheet + red proofing marks | the lightbox glow + blueprint grid | the framed canvas as hung artwork |
| shell | split bench: notes left, sheet right | split: console left, lightbox right | single wall: canvas center, chat as slim lectern |
| motion | self-drawing crop marks on the sheet | scanline sweep while streaming | kinetic type on the wordmark |

Signature (carried into the build): **the streaming artifact is the show** — the
canvas is treated as a physical object under work (proof marks / lightbox / hung
frame), and generation status reads like a machine, not a spinner.
