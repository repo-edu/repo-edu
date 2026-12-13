import { execa } from "execa"
import { z } from "zod"
import { isTestSourcePath } from "../../architecture-check/src/inventory.js"
import { durationText } from "./output-readings.js"
import type { StoredCommitRound } from "./round-data-files.js"
import { repoRelativeFilePathSchema } from "./round-data-findings.js"
import {
  type EvidenceBasis,
  evidenceBasisSchema,
  type FindingOrigin,
  findingOriginSchema,
  keptChainOf,
  type PartState,
  partStateSchema,
  type SeedTryBeyondScope,
  type SeedTryChain,
  type SeedTryChainReport,
  type SeedTryLineCounts,
  type SeedTryProductChoice,
  type SeedTryRecord,
  type SeedTryReportMeta,
  type SeedTryRoundCounts,
  type SeedTrySeedSteps,
  type SeedTryTestCase,
  type SeedTryTierCounts,
  type StoredSeedTryReportPart,
  type StoredSeriousFinding,
  seedTryReportFilename,
  type TestCaseKind,
  testCaseKindSchema,
  testCaseKindValues,
} from "./seed-try-records.js"
import type { Assistant } from "./selection.js"

const oneLine = z.string().regex(/^\S[^\r\n]*$/)
const optionalOneLine = z.string().regex(/^[^\r\n]*$/)
const nonEmptyText = z.string().regex(/\S/)

/** One finding kept by a try chain's commit rounds, handed to the report session. */
export type SeedTryReportFindingInput = {
  /** Stable key inside the build (`r<round>-f<number>` or `r<round>-u<index>`). */
  readonly id: string
  readonly round: number
  readonly number: number | null
  readonly tier: "A" | "B" | "C" | "D"
  readonly title: string
}

/** One build's read-only inputs handed to the report session. */
export type SeedTryReportBuildInput = {
  readonly build: number
  readonly copyPath: string
  readonly buildCommit: string
  readonly fixCommits: readonly string[]
  readonly endCommit: string
  readonly keptFindings: readonly SeedTryReportFindingInput[]
}

/** Model identity of the assistant that ran the report session. */
export type SeedTryReportWriter = {
  readonly assistant: Assistant
  readonly model: string
  readonly effort: string | null
  readonly tag: string
}

export type SeedTryReportPartBuildState = {
  readonly afterBuild: PartState
  readonly atEnd: PartState
  readonly basis: EvidenceBasis
  readonly note: string
}

export type SeedTryReportPart = {
  readonly description: string
  readonly builds: Readonly<Record<string, SeedTryReportPartBuildState>>
}

export type SeedTrySeriousFindingClassification = {
  readonly origin: FindingOrigin
  readonly basis: EvidenceBasis
  readonly explanation: string
}

export type SeedTryReportBuildAssessment = {
  readonly seedSteps: SeedTrySeedSteps
  readonly seriousFindings: Readonly<
    Record<string, SeedTrySeriousFindingClassification>
  >
  readonly productChoices: readonly SeedTryProductChoice[]
  readonly beyondScope: readonly SeedTryBeyondScope[]
  readonly testCases: readonly SeedTryTestCase[]
  readonly untestedFixedParts: readonly number[]
}

export type SeedTryReportResult = {
  readonly parts: readonly SeedTryReportPart[]
  readonly builds: Readonly<Record<string, SeedTryReportBuildAssessment>>
}

/**
 * Parse `git diff --numstat -z` output into added source lines and added test
 * lines using redesign-need Decision 10's test-file rule (`isTestSourcePath`).
 */
export function parseNumstatZ(stdout: string): SeedTryLineCounts {
  let source = 0
  let test = 0
  if (stdout.length === 0) return { source, test }
  const tokens = stdout.split("\0")
  let index = 0
  while (index < tokens.length) {
    const entry = tokens[index]
    index += 1
    if (entry.length === 0) continue
    const firstTab = entry.indexOf("\t")
    const secondTab = firstTab === -1 ? -1 : entry.indexOf("\t", firstTab + 1)
    if (firstTab === -1 || secondTab === -1) continue
    const addedText = entry.slice(0, firstTab)
    const pathPart = entry.slice(secondTab + 1)
    let filePath: string
    if (pathPart.length === 0) {
      index += 1
      filePath = tokens[index] ?? ""
      index += 1
    } else {
      filePath = pathPart
    }
    if (addedText === "-" || filePath.length === 0) continue
    const added = Number.parseInt(addedText, 10)
    if (!Number.isFinite(added) || added <= 0) continue
    if (isTestSourcePath(filePath)) test += added
    else source += added
  }
  return { source, test }
}

/** Count added source and test lines between two commits in a worktree copy. */
export async function countDiffLines(
  copyRoot: string,
  fromCommit: string,
  toCommit: string,
): Promise<SeedTryLineCounts> {
  if (fromCommit === toCommit) return { source: 0, test: 0 }
  const { stdout } = await execa(
    "git",
    ["diff", "--numstat", "-z", fromCommit, toCommit],
    { cwd: copyRoot, stripFinalNewline: false },
  )
  return parseNumstatZ(stdout)
}

/** Count kept findings per tier for each finished round of a try chain in round order. */
export function keptFindingsByRound(
  rounds: readonly StoredCommitRound[],
): readonly SeedTryRoundCounts[] {
  return rounds
    .filter((round) => round.status === "finished")
    .toSorted((left, right) => left.round - right.round)
    .map((round) => {
      const kept = { A: 0, B: 0, C: 0, D: 0 }
      for (const finding of round.effectiveFindings ?? []) {
        if (finding.outcome !== "kept" && finding.outcome !== "unmatched")
          continue
        const finalTier = finding.finalTier ?? finding.tier
        kept[finalTier] += 1
      }
      return { round: round.round, kept }
    })
}

/** Sum per-round kept finding counts into total counts per tier. */
export function sumTierCounts(
  rounds: readonly SeedTryRoundCounts[],
): SeedTryTierCounts {
  const total = { A: 0, B: 0, C: 0, D: 0 }
  for (const entry of rounds) {
    total.A += entry.kept.A
    total.B += entry.kept.B
    total.C += entry.kept.C
    total.D += entry.kept.D
  }
  return total
}

/** Extract every kept finding from finished rounds of a try chain in round order. */
export function keptFindingsForReport(
  rounds: readonly StoredCommitRound[],
): readonly SeedTryReportFindingInput[] {
  const ordered = rounds
    .filter((round) => round.status === "finished")
    .toSorted((left, right) => left.round - right.round)
  const items: SeedTryReportFindingInput[] = []
  for (const round of ordered) {
    let unmatchedIndex = 0
    for (const finding of round.effectiveFindings ?? []) {
      if (finding.outcome !== "kept" && finding.outcome !== "unmatched")
        continue
      const finalTier = finding.finalTier ?? finding.tier
      let id: string
      if (finding.number !== null) {
        id = `r${round.round}-f${finding.number}`
      } else {
        unmatchedIndex += 1
        id = `r${round.round}-u${unmatchedIndex}`
      }
      items.push({
        id,
        round: round.round,
        number: finding.number,
        tier: finalTier,
        title: finding.title,
      })
    }
  }
  return items
}

/** Sum recorded assistant milliseconds across all rounds of a try chain. */
export function chainAssistantMilliseconds(
  rounds: readonly StoredCommitRound[],
): number {
  let total = 0
  for (const round of rounds) {
    for (const phase of round.allPhases) total += phase.milliseconds
  }
  return total
}

/**
 * Strict result schema for the seed-try report session, keyed explicitly by
 * each build number and each kept tier A/B finding ID so every assistant's
 * structured output validates exact coverage.
 */
export function seedTryReportSchema(
  builds: readonly SeedTryReportBuildInput[],
): z.ZodType<SeedTryReportResult> {
  const partBuildState = z.strictObject({
    afterBuild: partStateSchema.describe(
      "State of this part right after the build commit: fixed, partly-fixed or open",
    ),
    atEnd: partStateSchema.describe(
      "State of this part at the chain's final commit: fixed, partly-fixed or open",
    ),
    basis: evidenceBasisSchema.describe(
      "How the session verified this part state: read, ran or inferred",
    ),
    note: optionalOneLine.describe(
      "Short single-line note when partly fixed or changed by fixes, else empty string",
    ),
  })
  const partSchema = z.strictObject({
    description: oneLine.describe(
      "One concrete part of the seed's fault, shared across all builds",
    ),
    builds: z
      .strictObject(
        Object.fromEntries(
          builds.map((build) => [String(build.build), partBuildState]),
        ),
      )
      .describe("State of this part in each build, keyed by build number"),
  })
  const seriousClassification = z.strictObject({
    origin: findingOriginSchema.describe(
      "Whether this kept A/B finding was left-open from the seed or introduced by the build",
    ),
    basis: evidenceBasisSchema.describe(
      "How the session verified the origin: read, ran or inferred",
    ),
    explanation: oneLine.describe("Short factual reason for the origin"),
  })
  const seedSteps = z.strictObject({
    wrongResultGone: z
      .boolean()
      .describe("Whether the seed's wrong result is gone at the chain's end"),
    basis: evidenceBasisSchema.describe(
      "How the session verified the seed's steps: read, ran or inferred",
    ),
    trace: nonEmptyText.describe(
      "Brief trace of the seed's steps through this build's code",
    ),
  })
  const productChoice = z.strictObject({
    choice: oneLine.describe(
      "One product choice this build made that the seed does not settle",
    ),
    basis: evidenceBasisSchema.describe(
      "How the session verified this choice: read, ran or inferred",
    ),
    location: oneLine.describe(
      "File path and symbol or behaviour where the choice appears",
    ),
  })
  const beyondScope = z.strictObject({
    change: oneLine.describe("What changed outside the seed's scope"),
    basis: evidenceBasisSchema.describe(
      "How the session verified this out-of-scope change: read, ran or inferred",
    ),
    location: oneLine.describe("File path and symbol where the change sits"),
  })
  const testCase = z.strictObject({
    file: repoRelativeFilePathSchema.describe(
      "Repo-relative path of the test file with / separators",
    ),
    name: oneLine.describe("Name of the added or changed test case"),
    kind: testCaseKindSchema.describe(
      "One of the five kinds: behaviour, guard, literal, fixture-update or weak",
    ),
    basis: evidenceBasisSchema.describe(
      "How the session verified this test case: read, ran or inferred",
    ),
    note: optionalOneLine.describe(
      "Short single-line note on why it has this kind, else empty string",
    ),
  })

  const buildSchemas = Object.fromEntries(
    builds.map((build) => {
      const serious = build.keptFindings.filter(
        (finding) => finding.tier === "A" || finding.tier === "B",
      )
      return [
        String(build.build),
        z.strictObject({
          seedSteps,
          seriousFindings: z
            .strictObject(
              Object.fromEntries(
                serious.map((finding) => [finding.id, seriousClassification]),
              ),
            )
            .describe(
              "Origin classification for every kept tier A or B finding in this chain, keyed by finding id",
            ),
          productChoices: z
            .array(productChoice)
            .describe("Product choices this build made beyond the seed"),
          beyondScope: z
            .array(beyondScope)
            .describe("Places where this build goes beyond the seed's scope"),
          testCases: z
            .array(testCase)
            .describe(
              "Added or changed test cases between startCommit and endCommit",
            ),
          untestedFixedParts: z
            .array(z.int().positive())
            .describe(
              "Unique one-based part numbers from `parts` that this build fixed or partly fixed at endCommit without an added or changed test",
            ),
        }),
      ]
    }),
  )

  return z
    .strictObject({
      parts: z
        .array(partSchema)
        .min(1)
        .describe("Shared list of concrete parts of the seed's fault"),
      builds: z
        .strictObject(buildSchemas)
        .describe("Per-build report details keyed by one-based build number"),
    })
    .superRefine((data, context) => {
      const partCount = data.parts.length
      for (const build of builds) {
        const key = String(build.build)
        const assessment = data.builds[key]
        const seen = new Set<number>()
        assessment.untestedFixedParts.forEach((partNumber, index) => {
          if (partNumber > partCount) {
            context.addIssue({
              code: "custom",
              message: `Untested fixed part ${partNumber} exceeds the ${partCount} reported parts`,
              path: ["builds", key, "untestedFixedParts", index],
            })
            return
          }
          if (seen.has(partNumber)) {
            context.addIssue({
              code: "custom",
              message: `Duplicate untested fixed part ${partNumber}`,
              path: ["builds", key, "untestedFixedParts", index],
            })
            return
          }
          seen.add(partNumber)
          const state = data.parts[partNumber - 1].builds[key]
          if (state.atEnd === "open") {
            context.addIssue({
              code: "custom",
              message: `Untested fixed part ${partNumber} is marked open at end for build ${build.build}`,
              path: ["builds", key, "untestedFixedParts", index],
            })
          }
        })
      }
    })
}

/** Combine the report session's structured result with try metadata for `try.json`. */
export function applySeedTryReport(input: {
  readonly chains: readonly SeedTryChain[]
  readonly builds: readonly SeedTryReportBuildInput[]
  readonly result: SeedTryReportResult
  readonly writer: SeedTryReportWriter
  readonly milliseconds: number
}): {
  readonly report: SeedTryReportMeta
  readonly chains: readonly SeedTryChain[]
} {
  const buildByIndex = new Map(
    input.builds.map((build) => [build.build, build]),
  )
  const parts: StoredSeedTryReportPart[] = input.result.parts.map((part) => ({
    description: part.description,
    states: input.chains.map((chain) => {
      const state = part.builds[String(chain.index)]
      return {
        build: chain.index,
        afterBuild: state.afterBuild,
        atEnd: state.atEnd,
        basis: state.basis,
        note: state.note,
      }
    }),
  }))

  const report: SeedTryReportMeta = {
    file: seedTryReportFilename,
    assistant: input.writer.assistant,
    model: input.writer.model,
    effort: input.writer.effort,
    tag: input.writer.tag,
    milliseconds: Math.max(0, Math.round(input.milliseconds)),
    parts,
  }

  const chains: SeedTryChain[] = input.chains.map((chain) => {
    const assessment = input.result.builds[String(chain.index)]
    const buildInput = buildByIndex.get(chain.index)
    const seriousInputs = (buildInput?.keptFindings ?? []).filter(
      (finding): finding is SeedTryReportFindingInput & { tier: "A" | "B" } =>
        finding.tier === "A" || finding.tier === "B",
    )
    const seriousFindings: StoredSeriousFinding[] = seriousInputs.map(
      (finding) => {
        const classified = assessment.seriousFindings[finding.id]
        return {
          id: finding.id,
          round: finding.round,
          number: finding.number,
          tier: finding.tier,
          title: finding.title,
          origin: classified.origin,
          basis: classified.basis,
          explanation: classified.explanation,
        }
      },
    )
    const chainReport: SeedTryChainReport = {
      seedSteps: assessment.seedSteps,
      seriousFindings,
      productChoices: [...assessment.productChoices],
      beyondScope: [...assessment.beyondScope],
      testCases: [...assessment.testCases],
      untestedFixedParts: [...assessment.untestedFixedParts],
    }
    return { ...chain, report: chainReport }
  })

  return { report, chains }
}

/** Count test cases by each of the five fixed kinds. */
export function countTestCaseKinds(
  testCases: readonly SeedTryTestCase[],
): Record<TestCaseKind, number> {
  const counts: Record<TestCaseKind, number> = {
    behaviour: 0,
    guard: 0,
    literal: 0,
    "fixture-update": 0,
    weak: 0,
  }
  for (const entry of testCases) counts[entry.kind] += 1
  return counts
}

/** Count parts fixed and partly fixed for one build after the build and at the chain's end. */
export function countPartStates(
  parts: readonly StoredSeedTryReportPart[],
  buildIndex: number,
): {
  readonly total: number
  readonly fixedAfterBuild: number
  readonly partlyAfterBuild: number
  readonly fixedAtEnd: number
  readonly partlyAtEnd: number
} {
  let fixedAfterBuild = 0
  let partlyAfterBuild = 0
  let fixedAtEnd = 0
  let partlyAtEnd = 0
  for (const part of parts) {
    const state = part.states.find(
      (candidate) => candidate.build === buildIndex,
    )
    if (state === undefined) continue
    if (state.afterBuild === "fixed") fixedAfterBuild += 1
    else if (state.afterBuild === "partly-fixed") partlyAfterBuild += 1
    if (state.atEnd === "fixed") fixedAtEnd += 1
    else if (state.atEnd === "partly-fixed") partlyAtEnd += 1
  }
  return {
    total: parts.length,
    fixedAfterBuild,
    partlyAfterBuild,
    fixedAtEnd,
    partlyAtEnd,
  }
}

const partStateLabel: Record<PartState, string> = {
  fixed: "fixed",
  "partly-fixed": "partly fixed",
  open: "open",
}

const findingOriginLabel: Record<FindingOrigin, string> = {
  "left-open": "left open",
  introduced: "introduced",
}

const testCaseKindLabel: Record<TestCaseKind, string> = {
  behaviour: "Behaviour",
  guard: "Guard",
  literal: "Literal",
  "fixture-update": "Fixture update",
  weak: "Weak",
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")
}

function formatLineCounts(lines: SeedTryLineCounts | null): string {
  if (lines === null) return "—"
  return `+${lines.source}/+${lines.test}`
}

function formatPartProgress(
  fixed: number,
  partly: number,
  total: number,
): string {
  return partly > 0
    ? `${fixed} (+${partly} partly)/${total}`
    : `${fixed}/${total}`
}

function formatPartCell(state: {
  readonly afterBuild: PartState
  readonly atEnd: PartState
  readonly basis: EvidenceBasis
  readonly note: string
}): string {
  const transition =
    state.afterBuild === state.atEnd
      ? partStateLabel[state.atEnd]
      : `${partStateLabel[state.afterBuild]} -> ${partStateLabel[state.atEnd]}`
  const detail =
    state.note.length > 0 ? `${state.basis}; ${state.note}` : state.basis
  return escapeCell(`${transition} (${detail})`)
}

function headingLine(
  baseLevel: number,
  title: string,
  headingOffset: number,
): string {
  const depth = Math.min(6, baseLevel + headingOffset)
  return `${"#".repeat(depth)} ${title}`
}

function formatKeptLine(record: SeedTryRecord): string | null {
  const kept = keptChainOf(record)
  if (kept === null || kept.keptCommits === null) return null
  const coder = `${kept.coder.assistant} ${kept.release} ${kept.coder.effort}`
  const commits = kept.keptCommits
    .map((sha) => `\`${sha.slice(0, 6)}\``)
    .join(", ")
  return `- Kept: chain ${kept.index} (${coder}) — ${commits}`
}

/**
 * Render the Markdown try report combining the runner's phase counts and the
 * report session's six fixed parts, without ranking or recommendations.
 */
export function formatSeedTryReport(
  record: SeedTryRecord,
  options: { readonly headingOffset?: number } = {},
): string {
  if (record.report === null)
    throw new Error(
      `Cannot render try report for ${record.seed.name} without report results`,
    )

  const headingOffset = options.headingOffset ?? 0
  const { report, seed, startCommit, chains } = record
  const effortText = report.effort ?? "effort unavailable"
  const keptLine = formatKeptLine(record)
  const lines: string[] = [
    headingLine(1, `Seed try report: ${seed.name}`, headingOffset),
    "",
    `- Source: \`${seed.source}\``,
    `- Start commit: \`${startCommit.slice(0, 6)}\` (\`${startCommit}\`)`,
    `- Scope: ${seed.scope}`,
    `- Report session: ${report.assistant} ${report.model} ${effortText} (\`${report.tag}\`, ${durationText(report.milliseconds)})`,
    ...(keptLine === null ? [] : [keptLine]),
    "",
    headingLine(2, "Builds", headingOffset),
    "",
    "| # | Coder | Build | Rounds | Kept (A/B/C/D) | Parts (build -> end) | Choices | Beyond scope | Tests (B/G/L/F/W) | Lines src/test (build -> end) | Time (build / chain) |",
    "| ---: | --- | --- | --- | --- | --- | ---: | ---: | --- | --- | --- |",
  ]

  for (const chain of chains) {
    const coder = `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`
    const buildState =
      chain.keptCommits !== null
        ? "built (kept)"
        : chain.build.status === "built"
          ? "built"
          : "not finished"
    const endingText =
      chain.series.ending !== null
        ? `${chain.series.rounds} (${chain.series.ending})`
        : `${chain.series.rounds} (${chain.series.status})`
    const kept = sumTierCounts(chain.series.findingsByRound)
    const keptText = `${kept.A}/${kept.B}/${kept.C}/${kept.D}`
    const partCounts = countPartStates(report.parts, chain.index)
    const partsText = `${formatPartProgress(partCounts.fixedAfterBuild, partCounts.partlyAfterBuild, partCounts.total)} -> ${formatPartProgress(partCounts.fixedAtEnd, partCounts.partlyAtEnd, partCounts.total)}`
    const choicesCount = chain.report?.productChoices.length ?? 0
    const beyondCount = chain.report?.beyondScope.length ?? 0
    const kinds = countTestCaseKinds(chain.report?.testCases ?? [])
    const testsText = testCaseKindValues.map((kind) => kinds[kind]).join("/")
    const linesText = `${formatLineCounts(chain.build.lines)} -> ${formatLineCounts(chain.series.lines)}`
    const timeText = `${durationText(chain.build.milliseconds)} / ${durationText(chain.series.milliseconds)}`
    lines.push(
      `| ${chain.index} | ${escapeCell(coder)} | ${buildState} | ${escapeCell(endingText)} | ${keptText} | ${escapeCell(partsText)} | ${choicesCount} | ${beyondCount} | ${testsText} | ${linesText} | ${timeText} |`,
    )
  }

  lines.push(
    "",
    "Tests columns: Behaviour / Guard / Literal / Fixture update / Weak.",
    "",
    headingLine(2, "Parts of the fault", headingOffset),
    "",
  )

  const partHeaders = [
    "#",
    "Part",
    ...chains.map(
      (chain) =>
        `${chain.index}. ${escapeCell(`${chain.release} ${chain.coder.effort}`)}`,
    ),
  ]
  const partAlign = ["---:", "---", ...chains.map(() => "---")]
  lines.push(`| ${partHeaders.join(" | ")} |`)
  lines.push(`| ${partAlign.join(" | ")} |`)

  report.parts.forEach((part, index) => {
    const cells = chains.map((chain) => {
      const state = part.states.find((entry) => entry.build === chain.index)
      return state === undefined ? "—" : formatPartCell(state)
    })
    lines.push(
      `| ${index + 1} | ${escapeCell(part.description)} | ${cells.join(" | ")} |`,
    )
  })

  for (const chain of chains) {
    const coder = `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`
    const chainReport = chain.report
    lines.push(
      "",
      headingLine(2, `Build ${chain.index}: ${coder}`, headingOffset),
      "",
    )
    const buildCommitText =
      chain.build.commit === null
        ? "none"
        : `\`${chain.build.commit.slice(0, 6)}\` (\`${chain.build.commit}\`)`
    const fixCommitsText =
      chain.series.commits.length === 0
        ? "none"
        : chain.series.commits
            .map((sha) => `\`${sha.slice(0, 6)}\` (\`${sha}\`)`)
            .join(", ")
    const seriesSummary =
      chain.series.label === null
        ? chain.series.status
        : `\`${chain.series.label}\`, ${chain.series.rounds} ${chain.series.rounds === 1 ? "round" : "rounds"} (${chain.series.ending ?? chain.series.status})`
    lines.push(
      `- Copy: \`${chain.copy}\``,
      `- Build commit: ${buildCommitText}`,
      `- Fix commits: ${fixCommitsText}`,
      ...(chain.keptCommits === null
        ? []
        : [
            `- Kept commits: ${chain.keptCommits.map((sha) => `\`${sha.slice(0, 6)}\` (\`${sha}\`)`).join(", ")}`,
          ]),
      `- Chain: ${seriesSummary}`,
      `- Added lines: build ${formatLineCounts(chain.build.lines)}; end ${formatLineCounts(chain.series.lines)}`,
      `- Time: build ${durationText(chain.build.milliseconds)}; chain ${durationText(chain.series.milliseconds)}`,
    )

    if (chain.series.findingsByRound.length > 0) {
      const roundLines = chain.series.findingsByRound
        .map(
          (entry) =>
            `round ${entry.round}: A ${entry.kept.A}, B ${entry.kept.B}, C ${entry.kept.C}, D ${entry.kept.D}`,
        )
        .join("; ")
      lines.push(`- Kept findings by round: ${roundLines}`)
    } else {
      lines.push("- Kept findings by round: none")
    }

    if (chainReport === null) continue

    lines.push(
      "",
      headingLine(3, "Seed's steps", headingOffset),
      "",
      `- Wrong result gone: ${chainReport.seedSteps.wrongResultGone ? "yes" : "no"} (${chainReport.seedSteps.basis})`,
      "",
      chainReport.seedSteps.trace,
    )

    lines.push(
      "",
      headingLine(3, "Kept tier A and B findings", headingOffset),
      "",
    )
    if (chainReport.seriousFindings.length === 0) {
      lines.push("None.")
    } else {
      chainReport.seriousFindings.forEach((finding, index) => {
        const numberText =
          finding.number === null ? "unnumbered" : `finding ${finding.number}`
        lines.push(
          `${index + 1}. Round ${finding.round}, ${numberText} ([${finding.tier}]): ${finding.title} — ${findingOriginLabel[finding.origin]} (${finding.basis}): ${finding.explanation}`,
        )
      })
    }

    lines.push("", headingLine(3, "Product choices", headingOffset), "")
    if (chainReport.productChoices.length === 0) {
      lines.push("None.")
    } else {
      chainReport.productChoices.forEach((entry, index) => {
        lines.push(
          `${index + 1}. ${entry.choice} — \`${entry.location}\` (${entry.basis})`,
        )
      })
    }

    lines.push(
      "",
      headingLine(3, "Places beyond the seed's scope", headingOffset),
      "",
    )
    if (chainReport.beyondScope.length === 0) {
      lines.push("None.")
    } else {
      chainReport.beyondScope.forEach((entry, index) => {
        lines.push(
          `${index + 1}. ${entry.change} — \`${entry.location}\` (${entry.basis})`,
        )
      })
    }

    lines.push("", headingLine(3, "Test cases", headingOffset), "")
    const kinds = countTestCaseKinds(chainReport.testCases)
    const totalsText = testCaseKindValues
      .map((kind) => `${testCaseKindLabel[kind]} ${kinds[kind]}`)
      .join(", ")
    lines.push(`Totals: ${totalsText}.`)
    if (chainReport.testCases.length === 0) {
      lines.push("", "No added or changed test cases.")
    } else {
      lines.push("")
      chainReport.testCases.forEach((entry, index) => {
        const noteSuffix = entry.note.length > 0 ? ` — ${entry.note}` : ""
        lines.push(
          `${index + 1}. [${testCaseKindLabel[entry.kind]}] \`${entry.file}\` — ${entry.name} (${entry.basis})${noteSuffix}`,
        )
      })
    }

    if (chainReport.untestedFixedParts.length === 0) {
      lines.push("", "Untested fixed parts: none.")
    } else {
      const untestedList = chainReport.untestedFixedParts
        .map((partNumber) => {
          const description =
            report.parts[partNumber - 1]?.description ?? `part ${partNumber}`
          return `${partNumber}. ${description}`
        })
        .join("; ")
      lines.push("", `Untested fixed parts: ${untestedList}.`)
    }
  }

  return lines.join("\n")
}

/**
 * Render a try whose report session has not finished yet, showing the runner's
 * recorded build and chain counts without starting a session.
 */
export function formatSeedTryPendingSummary(
  record: SeedTryRecord,
  options: { readonly headingOffset?: number } = {},
): string {
  const headingOffset = options.headingOffset ?? 0
  const keptLine = formatKeptLine(record)
  const lines: string[] = [
    headingLine(
      1,
      `Seed try: ${record.seed.name} (${record.status})`,
      headingOffset,
    ),
    "",
    `- Source: \`${record.seed.source}\``,
    `- Start commit: \`${record.startCommit.slice(0, 6)}\` (\`${record.startCommit}\`)`,
    `- Scope: ${record.seed.scope}`,
    ...(keptLine === null ? [] : [keptLine]),
    "",
    headingLine(2, "Builds", headingOffset),
    "",
    "| # | Coder | Build | Rounds | Kept (A/B/C/D) | Lines src/test (build -> end) | Time (build / chain) |",
    "| ---: | --- | --- | --- | --- | --- | --- |",
  ]
  for (const chain of record.chains) {
    const coder = `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`
    const buildState =
      chain.keptCommits !== null
        ? "built (kept)"
        : chain.build.status === "built"
          ? "built"
          : chain.build.status
    const endingText =
      chain.series.ending !== null
        ? `${chain.series.rounds} (${chain.series.ending})`
        : `${chain.series.rounds} (${chain.series.status})`
    const kept = sumTierCounts(chain.series.findingsByRound)
    const keptText = `${kept.A}/${kept.B}/${kept.C}/${kept.D}`
    const linesText = `${formatLineCounts(chain.build.lines)} -> ${formatLineCounts(chain.series.lines)}`
    const timeText = `${durationText(chain.build.milliseconds)} / ${durationText(chain.series.milliseconds)}`
    lines.push(
      `| ${chain.index} | ${escapeCell(coder)} | ${buildState} | ${escapeCell(endingText)} | ${keptText} | ${linesText} | ${timeText} |`,
    )
  }
  lines.push("", "Report session has not finished yet.")
  return lines.join("\n")
}

type CoderAggregate = {
  readonly coder: string
  started: number
  finishedBuilds: number
  chainsKept: number
  finishedChains: number
  finishedChainRounds: number
  findings: { A: number; B: number; C: number; D: number }
  reportedChains: number
  totalParts: number
  fixedAfterBuild: number
  partlyAfterBuild: number
  fixedAtEnd: number
  partlyAtEnd: number
  productChoices: number
  testCases: Record<TestCaseKind, number>
  builtMilliseconds: number
  finishedChainMilliseconds: number
}

/**
 * Render one comparison table over all stored tries with one row per coder,
 * naming no rank or recommendation.
 */
export function formatSeedTryCoderTable(
  tries: readonly SeedTryRecord[],
): string {
  const byCoder = new Map<string, CoderAggregate>()
  const rowFor = (coder: string): CoderAggregate => {
    let row = byCoder.get(coder)
    if (row === undefined) {
      row = {
        coder,
        started: 0,
        finishedBuilds: 0,
        chainsKept: 0,
        finishedChains: 0,
        finishedChainRounds: 0,
        findings: { A: 0, B: 0, C: 0, D: 0 },
        reportedChains: 0,
        totalParts: 0,
        fixedAfterBuild: 0,
        partlyAfterBuild: 0,
        fixedAtEnd: 0,
        partlyAtEnd: 0,
        productChoices: 0,
        testCases: {
          behaviour: 0,
          guard: 0,
          literal: 0,
          "fixture-update": 0,
          weak: 0,
        },
        builtMilliseconds: 0,
        finishedChainMilliseconds: 0,
      }
      byCoder.set(coder, row)
    }
    return row
  }

  for (const record of tries) {
    for (const chain of record.chains) {
      const coder = `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`
      const row = rowFor(coder)
      row.started += 1
      if (chain.build.status === "built") {
        row.finishedBuilds += 1
        row.builtMilliseconds += chain.build.milliseconds
      }
      if (chain.keptCommits !== null) row.chainsKept += 1
      if (chain.series.status === "finished") {
        row.finishedChains += 1
        row.finishedChainRounds += chain.series.rounds
        row.finishedChainMilliseconds += chain.series.milliseconds
      }
      const kept = sumTierCounts(chain.series.findingsByRound)
      row.findings.A += kept.A
      row.findings.B += kept.B
      row.findings.C += kept.C
      row.findings.D += kept.D
      if (record.report !== null && chain.report !== null) {
        row.reportedChains += 1
        const parts = countPartStates(record.report.parts, chain.index)
        row.totalParts += parts.total
        row.fixedAfterBuild += parts.fixedAfterBuild
        row.partlyAfterBuild += parts.partlyAfterBuild
        row.fixedAtEnd += parts.fixedAtEnd
        row.partlyAtEnd += parts.partlyAtEnd
        row.productChoices += chain.report.productChoices.length
        const kinds = countTestCaseKinds(chain.report.testCases)
        for (const kind of testCaseKindValues)
          row.testCases[kind] += kinds[kind]
      }
    }
  }

  const ordered = [...byCoder.values()].sort((left, right) =>
    left.coder < right.coder ? -1 : left.coder > right.coder ? 1 : 0,
  )
  const lines = [
    "| Coder | Started | Finished | Chains kept | Rounds/chain | Findings (A/B/C/D) | Parts (build -> end) | Choices | Tests (B/G/L/F/W) | Minutes (build / chain) |",
    "| --- | ---: | ---: | ---: | ---: | --- | --- | ---: | --- | --- |",
  ]
  for (const row of ordered) {
    const roundsPerChain =
      row.finishedChains === 0
        ? "—"
        : (row.finishedChainRounds / row.finishedChains).toFixed(1)
    const findingsText = `${row.findings.A}/${row.findings.B}/${row.findings.C}/${row.findings.D}`
    const partsText =
      row.totalParts === 0
        ? "—"
        : `${formatPartProgress(row.fixedAfterBuild, row.partlyAfterBuild, row.totalParts)} -> ${formatPartProgress(row.fixedAtEnd, row.partlyAtEnd, row.totalParts)}`
    const choicesText =
      row.reportedChains === 0 ? "—" : String(row.productChoices)
    const testsText =
      row.reportedChains === 0
        ? "—"
        : testCaseKindValues.map((kind) => row.testCases[kind]).join("/")
    const buildMin =
      row.finishedBuilds === 0
        ? "—"
        : (row.builtMilliseconds / (row.finishedBuilds * 60_000)).toFixed(1)
    const chainMin =
      row.finishedChains === 0
        ? "—"
        : (
            row.finishedChainMilliseconds /
            (row.finishedChains * 60_000)
          ).toFixed(1)
    lines.push(
      `| ${escapeCell(row.coder)} | ${row.started} | ${row.finishedBuilds} | ${row.chainsKept} | ${roundsPerChain} | ${findingsText} | ${escapeCell(partsText)} | ${choicesText} | ${testsText} | ${buildMin} / ${chainMin} |`,
    )
  }
  lines.push(
    "",
    "Tests columns: Behaviour / Guard / Literal / Fixture update / Weak.",
  )
  return lines.join("\n")
}

/**
 * Render the `## Tries` and `## Per coder` sections appended to
 * `file-audit print` when at least one seed try exists.
 */
export function formatSeedTryPrintSections(
  tries: ReadonlyMap<string, SeedTryRecord>,
): readonly string[] {
  if (tries.size === 0) return []
  const ordered = [...tries.values()].sort((left, right) =>
    left.seed.name < right.seed.name
      ? -1
      : left.seed.name > right.seed.name
        ? 1
        : 0,
  )
  const lines: string[] = ["", "## Tries"]
  for (const record of ordered) {
    lines.push(
      "",
      record.report !== null
        ? formatSeedTryReport(record, { headingOffset: 2 })
        : formatSeedTryPendingSummary(record, { headingOffset: 2 }),
    )
  }
  lines.push("", "## Per coder", "", formatSeedTryCoderTable(ordered))
  return lines
}
