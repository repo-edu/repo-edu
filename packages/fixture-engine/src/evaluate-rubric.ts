export const RUBRIC_AXES = [
  "blame_richness",
  "author_variation",
  "timeline_shape",
  "chart_legibility",
  "commit_message_quality",
  "surface_plausibility",
  "style_fidelity",
] as const

type RubricAxis = (typeof RUBRIC_AXES)[number]

export const AXIS_HEADINGS: Record<RubricAxis, string> = {
  blame_richness: "blame",
  author_variation: "authors",
  timeline_shape: "timeline",
  chart_legibility: "charts",
  commit_message_quality: "messages",
  surface_plausibility: "surface",
  style_fidelity: "style",
}

export const AXIS_DESCRIPTIONS: Record<RubricAxis, string> = {
  blame_richness:
    "per-file blame shows multiple authors per module with varied commit ages",
  author_variation:
    "per-author charts show distinguishable signatures and reasonably balanced LOC",
  timeline_shape:
    "round-by-round view shows a visible pattern; no single round dominates by size",
  chart_legibility:
    "distributions readable — no giant file dominating, no swarm of trivial stubs",
  commit_message_quality:
    'messages read like real student commits, not LLM boilerplate ("Refactor code")',
  surface_plausibility:
    "30-second eyeball: no syntax errors, broken control flow, or pass-stub functions",
  style_fidelity: "repository honours the plan's stated style",
}

export interface Score {
  blame_richness: number
  author_variation: number
  timeline_shape: number
  chart_legibility: number
  commit_message_quality: number
  surface_plausibility: number
  style_fidelity: number
  notes: Record<RubricAxis, string>
}

export function buildPrompt(args: {
  project: string
  plan: string
  styleName: string
  styleDescription: string
  repoTree: string[]
  repoFiles: string
  gitLogText: string
}): string {
  return [
    "You are evaluating one student-project repository for use as a demo in repo-edu's analysis tab.",
    "The audience is computer-science teachers seeing the per-author / per-file / per-module charts and blame tables.",
    "They will not run the code. Eyeball only — do not trace logic and do not attempt to execute anything.",
    "",
    "Score the repository on each axis from 1 (poor) to 5 (excellent):",
    "",
    "- blame_richness: per-file blame tables show multiple authors per module with varied commit ages — non-trivial blame mosaic.",
    "- author_variation: per-author charts show distinguishable contribution signatures and reasonably balanced LOC across the team — not one author owning the bulk while others trickle in. A 60/20/20 LOC split or worse is a red flag even if commit counts look even, EXCEPT when the style explicitly hands round 1 to one author (big-bang, walking-skeleton, spike-and-stabilize): in those styles the round-1 author legitimately leads on LOC, so judge balance from the post-round-1 work instead.",
    "- timeline_shape: commits across rounds form a visible pattern in the round-by-round view (growth curve, refactor pulses, slice deliveries) AND no single round dominates by size — round 1 should be comparable to later rounds unless the style explicitly defines a foundation commit (big-bang, walking-skeleton, spike-and-stabilize).",
    "- chart_legibility: distributions readable; no one giant file dominating, no swarm of trivial stubs.",
    '- commit_message_quality: messages read like real student commits, not LLM boilerplate ("Initial implementation", "Refactor code").',
    "- surface_plausibility: at a 30-second teacher glance, no syntax errors, broken control flow, nonsense identifiers, or pass-stub functions in modules the plan said were implemented. Eyeball only.",
    `- style_fidelity: the repository honours the plan's stated style "${args.styleName}", described below.`,
    "",
    `## Style: ${args.styleName}`,
    "",
    args.styleDescription,
    "",
    "## Project",
    "",
    args.project,
    "",
    "## Plan",
    "",
    args.plan,
    "",
    "## Repository tree",
    "",
    args.repoTree.map((p) => `- ${p}`).join("\n"),
    "",
    "## Repository files",
    "",
    args.repoFiles,
    "",
    "## Git log",
    "",
    "```",
    args.gitLogText,
    "```",
    "",
    "Return strict JSON only, no prose, no fences, no commentary. Schema:",
    "",
    "{",
    '  "blame_richness": <1-5 integer>,',
    '  "author_variation": <1-5 integer>,',
    '  "timeline_shape": <1-5 integer>,',
    '  "chart_legibility": <1-5 integer>,',
    '  "commit_message_quality": <1-5 integer>,',
    '  "surface_plausibility": <1-5 integer>,',
    '  "style_fidelity": <1-5 integer>,',
    '  "notes": {',
    '    "blame_richness": "<one short sentence>",',
    '    "author_variation": "<one short sentence>",',
    '    "timeline_shape": "<one short sentence>",',
    '    "chart_legibility": "<one short sentence>",',
    '    "commit_message_quality": "<one short sentence>",',
    '    "surface_plausibility": "<one short sentence>",',
    '    "style_fidelity": "<one short sentence>"',
    "  }",
    "}",
  ].join("\n")
}

function extractJson(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith("{")) return trimmed
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fenced) return fenced[1].trim()
  const start = trimmed.indexOf("{")
  const end = trimmed.lastIndexOf("}")
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1)
  throw new Error(`no JSON object found in evaluator reply:\n${text}`)
}

export function parseScore(reply: string): Score {
  const obj = JSON.parse(extractJson(reply)) as Record<string, unknown>
  const score: Partial<Score> = {}
  for (const axis of RUBRIC_AXES) {
    const v = obj[axis]
    if (typeof v !== "number") {
      throw new Error(`evaluator reply missing numeric "${axis}":\n${reply}`)
    }
    ;(score as Record<string, number | string | object>)[axis] = v
  }
  const rawNotes = obj.notes
  const notes: Record<RubricAxis, string> = Object.fromEntries(
    RUBRIC_AXES.map((a) => [a, ""]),
  ) as Record<RubricAxis, string>
  if (rawNotes && typeof rawNotes === "object" && !Array.isArray(rawNotes)) {
    for (const axis of RUBRIC_AXES) {
      const v = (rawNotes as Record<string, unknown>)[axis]
      notes[axis] = typeof v === "string" ? v : ""
    }
  } else if (typeof rawNotes === "string") {
    // Legacy single-string notes — drop into blame_richness slot so nothing's lost.
    notes.blame_richness = rawNotes
  }
  score.notes = notes
  return score as Score
}

export function totalScore(s: Score): number {
  return RUBRIC_AXES.reduce((sum, axis) => sum + (s[axis] as number), 0)
}
