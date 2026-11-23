# Reference notes — Claude Design field intelligence (2026-11-23)

Sources: LATAM field guide (creandoimperiosia.substack.com), two UI screenshots,
one exported artifact HTML ("Folio — Design Workspace"). Files in this folder.

## New product facts (not in SPECS.md)

1. **Fidelity choice at project creation** — wireframe vs high-fidelity. Wireframe =
   structure only, for fast iteration; hi-fi = final look.
2. **Clarifying questions before generation ("plan mode for visual")** — Claude asks
   about style, mono vs multi palette, how much UI visible, emotional register
   (editorial / playful / minimal / corporate), user approves the plan, THEN it
   generates. "Decide for me" is always available. This is the anti-thrash feature.
3. **Three edit tools, not two**: Comment (conceptual changes per element), Edit
   (direct property manipulation, no model), **Draw** (draw arrows/circles/underlines
   on the canvas, send with text; the model reads the visual annotation).
4. **Context import**: paste a URL → full scrape (palette, type, structure, copy,
   CTAs) → UX audit + redesign proposal. GitHub repo (selective file read). Figma
   files. Excel with real data → working interactive dashboards.
5. **Six export paths**: PDF, PPTX (font caveat), Canva connector, code only, full
   project files, **handoff command → Claude Code reads the design via API and
   builds the real site**.
6. Design system processing takes 10–20 min server-side; multiple systems; one per
   client. Generation burns credits aggressively (~65% of a Pro weekly limit for
   system + prototype in 3 prompts).

## UI patterns observed

### Shot 1 — claude.ai/design empty state
- Left panel tabs: **Chat | Comments**. Empty state: "Start with context" with four
  entry buttons: Design System · Add screenshot · Attach codebase · Drag in a Figma file.
- Composer has **removable context chips** ("Hi-fi design" ×, "Interactive prototype" ×).
- Canvas empty state: "Creations will appear here" + "Start with a sketch";
  "New sketch" / "Paste" actions; drop-files zone for images/docs/references/Figma/folders.

### Shot 2 — third-party layer editor (not Claude Design; comparison reference)
- Dark 3-column editor: Pages/Layers/Assets tree, git branch pill ("main"), Publish.
- **Agent panel shows the work**: "Thought 12s → Edited 7 layers, removed 2 → Done!"
  with per-step timings and a model selector ("GPT 6.1 Sol") in the composer footer.
- Lesson: agents that edit *layers* (not whole files) can show surgical, auditable steps.

### Artifact HTML — "Folio" design workspace (quality bar + pattern library)
- Generated artifact conventions: single HTML file, Tailwind CDN, full token system
  (light+dark Material-style roles), Google Fonts, Material Symbols, `data-stitch-vh`
  markers (Stitch-pipeline signature).
- Patterns worth adopting into the studio:
  - **Mode switcher: Canvas | Prototype | Code** (three views of the same artifact)
  - **Rail tabs: Assistant | History | Assets**
  - **Version history cards** (v1/v2/v3, one-line change summary, Restore button)
  - **Suggested next steps** (clickable follow-up prompts)
  - **Multi-artboard stage** (01 Desktop 1280×800 selected + 02 Mobile 390×844 sibling)
  - **Artboard header actions**: "Edit with AI" | "Live preview"
  - Selection corner handles; comment pins with Resolve
  - **"Generate variation"** button on the canvas
  - Composer shows **"Target: 01 · Desktop"** (which artboard the prompt applies to)
  - Export menu: .fig / .zip (HTML+Tailwind) / tokens JSON

## Implications for the studio roadmap (priority order)

1. **Clarify-then-generate**: before first generation, ask 3–4 short questions
   (fidelity, palette, density, mood) with a "decide for me" default. Cheap, huge
   quality win, matches Claude Design's plan-first flow.
2. **Version history**: every generate/refine already replaces artifact.html —
   snapshot it instead (v1, v2, …) with one-line summaries + restore. Low effort.
3. **Multi-artboard**: project holds named artboards (desktop/mobile); composer
   targets one; render siblings side by side.
4. **Draw mode**: freehand/shape annotations over the canvas, sent with the comment
   (screenshot region + instruction → vision-capable models can use it).
5. **URL import for design systems**: fetch page CSS → reuse the CSS-import extractor.
6. **Code view** of the artifact (trivial: show the HTML) + **Prototype mode** later.
7. **Suggested next steps** after each generation (model returns 2 follow-ups).
