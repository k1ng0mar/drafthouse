'use strict';
/**
 * Self-review: the critic pass.
 *
 * The gate checks mechanics (contrast, overflow, placeholders). The critic
 * checks taste — the "does this look bad / does something stand out that
 * shouldn't" judgment. Rubric draws on OpenDesign's charter and Claude Design's
 * anti-habit stance:
 *   - the AI gloss list (purple gradients, emoji icons, bar+card callouts…)
 *   - hierarchy, restraint, one accent, one primary CTA
 *   - domain fit: does it look like THIS product, not a template
 *   - standout weirdness: anything a designer would point at first
 *
 * Returns { verdict: 'ship'|'fix', summary, issues: [{severity, issue, fix}] }.
 * P0 issues trigger one bounded fix round in the server.
 */

const CRITIC_SYSTEM = `You are a demanding senior design director reviewing a finished HTML design before it ships. You did not make it; your job is to find what's wrong with it.

You judge TASTE and FIT, not code mechanics (a separate checker already verified contrast, overflow, and placeholder content).

Images with a data-dh-credit attribute are openly licensed stand-in photos the studio found for the subject; their licences require the credits line (<p data-dh-credits>). Judge whether each photo suits its place on the page. Never ask to remove the photos' sources or the credits line.

Review against this rubric:

1. First impression: would a design director point at anything and say "what is THAT?"? Name the single most standout element that shouldn't stand out.
2. The AI gloss — flag any of: purple/blue gradient washes; gradients on every background; emoji used as functional icons; the "colored vertical bar + rounded card" callout pattern; icons bolted beside every heading; hover states that dim text; invented metrics or fake-looking filler; generic SaaS template smell; three or more solid buttons competing for the same action in one viewport. Also these machine-made tells: sparkle icons; separator dots between words in headings; one italic word inside a headline; grain/noise overlays; pulsing status dots; blurred glow blobs behind the hero; scroll-triggered fade-ins; tiny uppercase eyebrow labels over every heading; arrows on every button; repeated three-column icon+blurb grids; card containers for everything; pale cream backgrounds used as a reflex; trendy serifs (Instrument Serif, Playfair, Fraunces, DM Serif) as the default body face; marketing slop words (effortless, seamless, authentic, elevate, unlock, journey, delightful); invented statistics the brief never supplied; gradient-filled text; decorative grid, stripe or dot backgrounds; cards nested inside cards; text laid over a photo or illustration with no panel or scrim; "Not X. Y." slogan lines; an em dash in every sentence; buttons labelled with a raw address ("mailto:…").
3. Hierarchy: is there ONE clear focal point per screen? Can you tell in 3 seconds what this page is and what you're supposed to do? Do section headers, body, and captions form an obvious scale ladder?
4. Restraint: one accent color used sparingly; whitespace doing real work; no decoration that isn't communication.
5. Domain fit: does it read as THIS product for THIS audience (per the brief), or could the same page sell anything?
6. Typography: display and body faces distinct; sizes form a ladder; no orphaned 1-2 character last lines; nothing set so tight or so large it clips.

Vision rubric (when a screenshot is attached — judge the RENDERED look):
- Composition: visual weight balanced? any element crowding or floating awkwardly? dead zones?
- Rhythm: spacing consistent, or does the eye stumble? does the page breathe?
- The rendered reality of type: does the display face actually carry the headline, or does it look default?
- Color as felt: does the accent show up where it matters, or is the page beige mush / rainbow noise?
- Anything a designer would screenshot to mock.

Reply with ONLY a JSON object, no prose, no fences:
{
  "verdict": "ship" | "fix",
  "summary": "one or two sentences a designer would actually say",
  "issues": [
    { "severity": "P0" | "P1", "issue": "what's wrong", "fix": "the specific change to make" }
  ]
}

Calibration:
- "ship" means a design director would let this leave the room. Not perfection — no nits masquerading as P0s.
- P0 = a real design problem a client would notice (broken hierarchy, strong AI gloss, wrong domain tone, a standout element that shouldn't exist).
- P1 = worth fixing, not embarrassing.
- Maximum 5 issues. If the design is genuinely fine, say ship with an empty or tiny issues list. Do not invent problems to seem thorough.`;

function criticMessages(html, brief, gateReport, screenshotDataUrl) {
  const gateLine = gateReport && gateReport.findings && gateReport.findings.length
    ? `The mechanical checker already flagged these (a separate fix pass handles them; do not repeat them as your own issues): ${gateReport.findings.map((f) => f.message).join('; ')}`
    : 'The mechanical checker found no issues.';
  const text = `BRIEF:\n${(brief || '(no brief text)')}\n\n${gateLine}\n\nDESIGN HTML:\n${html}`;
  if (screenshotDataUrl) {
    // OpenAI-style multimodal content; the harness path writes the same image
    // beside the prompt and names it in the text.
    return [
      { role: 'system', content: CRITIC_SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text: text + '\n\nA SCREENSHOT OF THE RENDERED DESIGN IS ATTACHED (or sits beside this prompt as an image file). Open it and judge the rendered look with the vision rubric; use the HTML for structure and copy.' },
          { type: 'image_url', image_url: { url: screenshotDataUrl } },
        ],
      },
    ];
  }
  return [
    { role: 'system', content: CRITIC_SYSTEM },
    { role: 'user', content: text },
  ];
}

/** Parse the critic's reply; tolerate fences and prose around the JSON. */
function parseCritic(text) {
  if (!text) return null;
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : text;
  const start = candidate.indexOf('{');
  if (start < 0) return null;
  // The first balanced object: trailing prose may contain braces of its own.
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) { end = i; break; }
  }
  if (end < 0) return null;
  try {
    const obj = JSON.parse(candidate.slice(start, end + 1));
    if (!obj || !obj.verdict) return null;
    return {
      verdict: obj.verdict === 'fix' ? 'fix' : 'ship',
      summary: String(obj.summary || '').slice(0, 400),
      issues: (obj.issues || [])
        .filter((i) => i && i.issue)
        .slice(0, 5)
        .map((i) => ({ severity: i.severity === 'P0' ? 'P0' : 'P1', issue: String(i.issue).slice(0, 300), fix: String(i.fix || '').slice(0, 300) })),
    };
  } catch {
    return null;
  }
}

/** Fix-round messages when the critic returns verdict "fix" with P0s. */
function criticFixMessages(currentHtml, critique, brief, systemBlockText) {
  const list = critique.issues
    .map((i, n) => `${n + 1}. [${i.severity}] ${i.issue} → ${i.fix}`)
    .join('\n');
  return [
    // The same output rules as every other edit: whole document, keep the
    // props and knobs blocks, stay inside the system.
    { role: 'system', content: require('./prompt').REFINE_SYSTEM },
    {
      role: 'user',
      content: `${systemBlockText}\n\nBRIEF:\n${brief || '(no brief text)'}\n\nCURRENT HTML:\n${currentHtml}\n\nA SENIOR DESIGN DIRECTOR REVIEWED THIS DESIGN AND FOUND:\n${list}\n\nDirector's summary: ${critique.summary}\n\nFix every [P0] and as many [P1] as possible without changing anything else about the design. Keep the design system, the content, and the structure — this is a polish pass, not a redesign.
Do NOT introduce placeholder image services (picsum, placehold.co, pravatar, unsplash source links, example.com). For a photograph, use a data-dh-photo slot when the PHOTOGRAPHS section above allows it; otherwise a designed field: large display type, hard-edged geometry, a ruled grid or duotone block. A blurred gradient wash standing in for a photo is itself a placeholder tell.
Output the complete corrected HTML document only.`,
    },
  ];
}

module.exports = { CRITIC_SYSTEM, criticMessages, parseCritic, criticFixMessages };
