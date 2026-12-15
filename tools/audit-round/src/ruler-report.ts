import { z } from "zod"
import { formatReview, reviewDisposition } from "./file-audit-merge.js"
import { type FindingIdentity, oneLine } from "./report.js"
import type { RoundFindingReview, RulingWinner } from "./round-data-findings.js"

export type RulerFinding = FindingIdentity & {
  readonly title: string
  readonly reviews: readonly RoundFindingReview[]
}

export type RulerWinner = FindingIdentity & {
  readonly winner: RulingWinner
  readonly reason: string
  readonly choice: string | null
}

export type RulerReading = {
  readonly winners: readonly RulerWinner[]
  readonly sources: readonly string[]
}

const source = z.strictObject({
  source: z
    .string()
    .regex(/^(?:\/[^\s`][^`\r\n]*|[0-9a-f]{6})$/)
    .describe("An absolute file path or a six-character commit ID"),
  place: oneLine.nullable().describe("The location in the source"),
})

const point = z.strictObject({
  question: oneLine.describe("The disputed point"),
  sources: z.array(source).describe("The sources opened for this point"),
  record: z.string().describe("The evidence record for this point in Markdown"),
})

export function rulerSchema(
  given: readonly FindingIdentity[],
  panel: readonly string[],
) {
  const entry = z.strictObject({
    points: z.array(point).min(1),
    winner: z.union([
      z.enum(["report", "neither"]),
      z.array(z.enum(panel)).min(1),
    ]),
    reason: oneLine.describe("The winner's reason"),
    openChoice: oneLine
      .nullable()
      .describe("The question left open for the user"),
  })
  return z.strictObject({
    headDrift: z
      .string()
      .nullable()
      .describe(
        "Note on head drift in Markdown when a judged repo moved since the audited head; null when none moved",
      ),
    findings: z.strictObject(
      Object.fromEntries(given.map(({ number }) => [number, entry])),
    ),
  })
}

function formatWinner(winner: RulingWinner): string {
  return typeof winner === "string" ? winner : winner.join(", ")
}

function rulerHeadingTag(
  finding: RulerFinding,
  winner: RulingWinner,
  reason: string,
  openChoice: string | null,
): "" | " (dropped)" | " (needs ruling)" {
  if (openChoice !== null) return " (needs ruling)"
  if (finding.reviews.length === 0) return ""
  const disposition = reviewDisposition({
    reviews: finding.reviews,
    ruling: { winner, reason, namedBy: "ruler" },
  })
  if (disposition === "dropped") return " (dropped)"
  if (disposition === "open") return " (needs ruling)"
  return ""
}

export function rulerReport(
  given: readonly RulerFinding[],
  answer: z.infer<ReturnType<typeof rulerSchema>>,
  evidenceLabel?: string,
): {
  readonly text: string
  readonly displayText: string
  readonly reading: RulerReading
} {
  const entries = given.map((finding) => {
    const { number, tier, title, reviews } = finding
    const { points, winner, reason, openChoice } =
      answer.findings[String(number)]
    const openedSources = points.flatMap(({ sources }) =>
      sources.map(({ source }) => source),
    )
    if (openedSources.length === 0)
      throw new Error(`Ruler finding ${number} names no opened source`)
    const headingTag = rulerHeadingTag(finding, winner, reason, openChoice)
    const rulingText = [
      `### ${number}. ${tier}${headingTag}: ${title}`,
      `Winner: ${formatWinner(winner)}. ${reason}`,
      openChoice === null ? "" : `Open choice: ${openChoice}`,
      reviews.length > 0
        ? `Review: ${reviews.map(formatReview).join(", ")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n")
    const pointTexts = points.map(({ question, sources, record }, index) => {
      const openedBlock =
        sources.length === 0
          ? ""
          : [
              "Opened:",
              sources
                .map(
                  ({ source, place }) =>
                    `- \`${source}\`${place === null ? "" : `, ${place}`}`,
                )
                .join("\n"),
            ].join("\n\n")
      return [
        `#### Point ${index + 1}: ${question}`,
        record.trim(),
        openedBlock,
      ]
        .filter(Boolean)
        .join("\n\n")
    })
    return {
      winner: { number, tier, winner, reason, choice: openChoice },
      sources: openedSources,
      rulingText,
      evidenceText: [`### Finding ${number}`, ...pointTexts].join("\n\n"),
    }
  })
  const drift = answer.headDrift?.trim() ?? ""
  return {
    text: [
      "# Ruler report",
      drift,
      "## Rulings",
      ...entries.map(({ rulingText }) => rulingText),
      "## Evidence",
      ...entries.map(({ evidenceText }) => evidenceText),
    ]
      .filter(Boolean)
      .join("\n\n"),
    displayText: [
      drift,
      ...entries.map(({ rulingText }) => rulingText),
      evidenceLabel ? `Full evidence: \`${evidenceLabel}\`` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    reading: {
      winners: entries.map(({ winner }) => winner),
      sources: [...new Set(entries.flatMap(({ sources }) => sources))],
    },
  }
}

/** Match sources against actual tool invocations and files supplied whole. */
export function unopenedSources(
  sources: readonly string[],
  toolLines: readonly string[],
  supplied: readonly string[],
): readonly string[] {
  return sources.filter(
    (source) =>
      !supplied.includes(source) &&
      !toolLines.some((line) => line.includes(source)),
  )
}
