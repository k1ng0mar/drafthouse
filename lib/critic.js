'use strict';
/**
 * Self-review: the critic pass.
 *
 * The gate checks mechanics (contrast, overflow, placeholders). The critic
 * checks taste — the "does this look bad / does something stand out that
 * shouldn't" judgment. Rubric is the craft canon from research/PROCEDURE.md
 * (OpenDesign's charter + Claude Design's anti-habit stance):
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

Review against this rubric:

1. First impression: would a design director point at anything and say "what is THAT?"? Name the single most standout element that shouldn't stand out.
2. The AI gloss — flag any of: purple/blue gradient washes; gradients on every background; emoji used as functional icons; the "colored vertical bar + rounded card" callout pattern; icons bolted beside every heading; hover states that dim text; invented metrics or fake-looking filler; generic SaaS template smell; three or more solid buttons competing for the same action in one viewport.
3. Hierarchy: is there ONE clear focal point per screen? Can you tell in 3 seconds what this page is and what you're supposed to do? Do section headers, body, and captions form an obvious scale ladder?
4. Restraint: one accent color used sparingly; whitespace doing real work; no decoration that isn't communication.
5. Domain fit: does it read as THIS product for THIS audience (per the brief), or could the same page sell anything?
6. Typography: display and body faces distinct; sizes form a ladder; no orphaned 1-2 character last lines; nothing set so tight or so large it clips.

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

function criticMessages(html, brief, gateReport) {
  const gateLine = gateReport && gateReport.findings && gateReport.findings.length
    ? `The mechanical checker already flagged (being fixed separately): ${gateReport.findings.map((f) => f.message).join('; ')}`
    : 'The mechanical checker found no issues.';
  return [
    { role: 'system', content: CRITIC_SYSTEM },
    {
      role: 'user',
      content: `BRIEF:\n${(brief || '(no brief text)')}\n\n${gateLine}\n\nDESIGN HTML:\n${html}`,
    },
  ];
}

/** Parse the critic's reply; tolerate fences and prose around the JSON. */
function parseCritic(text) {
  if (!text) return null;
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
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
    {
      role: 'user',
      content: `${systemBlockText}\n\nBRIEF:\n${brief || '(no brief text)'}\n\nCURRENT HTML:\n${currentHtml}\n\nA SENIOR DESIGN DIRECTOR REVIEWED THIS DESIGN AND FOUND:\n${list}\n\nDirector's summary: ${critique.summary}\n\nFix every [P0] and as many [P1] as possible without changing anything else about the design. Keep the design system, the content, and the structure — this is a polish pass, not a redesign.
Do NOT introduce placeholder image services (picsum, placehold.co, pravatar, unsplash source links, example.com) — you cannot fetch photographs, so use designed fields (typographic or gradient compositions in the system's colors) instead.
Output the complete corrected HTML document only.`,
    },
  ];
}

module.exports = { CRITIC_SYSTEM, criticMessages, parseCritic, criticFixMessages };
