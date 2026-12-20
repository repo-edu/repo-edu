import { z } from "zod"
import {
  complexitySchema,
  findingLabelSchema,
  growthPatternSchema,
  harmSchema,
  raritySchema,
  reachSchema,
} from "./finding-tokens.js"
import {
  type ReportFinding,
  type RoundFindingLocation,
  repoRelativeFilePathSchema,
} from "./round-data-findings.js"
import type { Repository } from "./subject.js"
import type { PlanPhase } from "./target.js"

export type FindingIdentity = Pick<ReportFinding, "number" | "tier">
export type JudgedHead = {
  readonly repository: Repository
  readonly head: string
}

export type AuditScope = {
  readonly target: string
  readonly planPhase: PlanPhase | null
  readonly heads: readonly JudgedHead[]
  /** Present and true for a standing-file audit round. */
  readonly fileAudit?: true
}

export type AuditReport = {
  readonly settling: string
  readonly findings: readonly ReportFinding[]
  readonly judgedRepos: readonly Repository[]
}

export const oneLine = z.string().regex(/^\S[^\r\n]*$/)
const nonEmptyText = z.string().regex(/\S/)
export const findingTier = z.enum(["A", "B", "C", "D"])
const fileAuditTier = z.enum(["A", "B"])
export const settlingAdvice = z.strictObject({
  recommendation: z.enum(["settle", "keep open"]),
  reason: oneLine,
})
export const fileAuditSeedInput = z.strictObject({
  name: findingLabelSchema
    .refine(
      (name) => name !== "next",
      'The seed name "next" is reserved for file-audit build next.',
    )
    .describe(
      'Wide kebab-case plan name naming the problem area and never the fix. The name "next" is reserved.',
    ),
  scope: oneLine.describe(
    "The part of the code the plan would own, without designing a fix",
  ),
  files: z
    .array(repoRelativeFilePathSchema)
    .min(1)
    .describe(
      "Repo-relative paths of every file the finding names, matching its places",
    ),
})

const section = { section: findingLabelSchema }
const area = { area: findingLabelSchema, covers: z.array(findingLabelSchema) }
const planningLocation = z.strictObject({
  kind: z.literal("planning"),
  field: z.enum(["excess", "missing"]),
  ...section,
})
const planLocation = z.strictObject({ kind: z.literal("plan"), ...section })
const repoEduLocation = z.strictObject({ kind: z.literal("repo-edu"), ...area })
const deferredRepoEdu = z.strictObject({
  kind: z.literal("deferred"),
  repository: z.literal("repo-edu"),
  ...area,
})
const deferredPlan = z.strictObject({
  kind: z.literal("deferred"),
  repository: z.literal("plan"),
  plan: z.string().regex(/^[^\]\r\n]*[^\s\]][^\]\r\n]*$/),
})

function locationSchema(scope: AuditScope) {
  if (scope.planPhase !== null) return planningLocation
  if (scope.fileAudit === true) return repoEduLocation
  if (scope.heads.length === 2) return z.union([planLocation, repoEduLocation])
  return scope.heads[0]?.repository === "plan"
    ? z.union([planLocation, deferredRepoEdu])
    : z.union([repoEduLocation, deferredPlan])
}

function fileAuditSchema() {
  const common = {
    title: oneLine.describe("The finding's title"),
    tier: fileAuditTier,
    location: repoEduLocation,
    growthPattern: growthPatternSchema,
    reach: reachSchema,
    evidence: z.string().describe("The finding's evidence in Markdown"),
    planReason: oneLine.describe(
      "One sentence stating why fixing this fault needs a plan or needs none",
    ),
  }
  const nonOrdinary = raritySchema.exclude(["ordinary"])
  const noPlan = {
    needsPlan: z.literal(false),
    complexity: complexitySchema,
    correction: nonEmptyText.describe(
      "The correction in Markdown, with its burden account and any required trade explanation",
    ),
    seed: z.null(),
  }
  /**
   * A finding that needs a plan names no correction, so its complexity is
   * null (omitted in the report and round data) and its three seed fields
   * stand in place of a correction.
   */
  const withPlan = {
    needsPlan: z.literal(true),
    complexity: z.null(),
    correction: z.null(),
    seed: fileAuditSeedInput,
  }
  const finding = z.union([
    z.strictObject({
      ...common,
      rarity: z.literal("ordinary"),
      harm: z.null(),
      ...noPlan,
    }),
    z.strictObject({
      ...common,
      rarity: nonOrdinary,
      harm: harmSchema,
      ...noPlan,
    }),
    z.strictObject({
      ...common,
      rarity: z.literal("ordinary"),
      harm: z.null(),
      ...withPlan,
    }),
    z.strictObject({
      ...common,
      rarity: nonOrdinary,
      harm: harmSchema,
      ...withPlan,
    }),
  ])
  return z.strictObject({
    opening: z
      .string()
      .describe(
        "Dropped issues met while looking for tier A and B findings, in Markdown",
      ),
    findings: z.array(finding),
    settling: z.null(),
  })
}

function ordinaryAuditSchema(scope: AuditScope) {
  const fields = {
    title: oneLine.describe("The finding's title"),
    tier: findingTier,
    location: locationSchema(scope),
    growthPattern: growthPatternSchema,
    reach: reachSchema,
    complexity: complexitySchema,
    evidence: z.string().describe("The finding's evidence in Markdown"),
  }
  const finding = z.union([
    z.strictObject({
      ...fields,
      rarity: z.literal("ordinary"),
      harm: z.null(),
    }),
    z.strictObject({
      ...fields,
      rarity: raritySchema.exclude(["ordinary"]),
      harm: harmSchema,
    }),
  ])
  return z.strictObject({
    opening: z
      .string()
      .describe("Free Markdown after the heading, target and judged repos"),
    findings: z.array(finding),
    settling: scope.planPhase === "widening" ? settlingAdvice : z.null(),
  })
}

type FileAuditFinding = z.infer<
  ReturnType<typeof fileAuditSchema>
>["findings"][number]
type OrdinaryAuditFinding = z.infer<
  ReturnType<typeof ordinaryAuditSchema>
>["findings"][number]
type AuditAnswerFinding = FileAuditFinding | OrdinaryAuditFinding

export type AuditAnswer =
  | z.infer<ReturnType<typeof fileAuditSchema>>
  | z.infer<ReturnType<typeof ordinaryAuditSchema>>

export function auditSchema(scope: AuditScope): z.ZodType<AuditAnswer> {
  return scope.fileAudit === true
    ? fileAuditSchema()
    : ordinaryAuditSchema(scope)
}

export function placeTokens(location: RoundFindingLocation): readonly string[] {
  switch (location.kind) {
    case "planning":
      return [`[field:${location.field}]`, `[section:${location.section}]`]
    case "plan":
      return [`[section:${location.section}]`]
    case "deferred":
      if (location.repository === "plan") return [`[plan:${location.plan}]`]
      break
  }
  return [
    `[area:${location.area}]`,
    ...location.covers.map((cover) => `[cover:${cover}]`),
  ]
}

export function auditReport(
  scope: AuditScope,
  answer: AuditAnswer,
): { readonly text: string; readonly report: AuditReport } {
  const rawFindings: readonly AuditAnswerFinding[] = answer.findings
  const ordered: readonly AuditAnswerFinding[] =
    scope.planPhase === null
      ? rawFindings
      : [
          ...rawFindings.filter(
            ({ location }) =>
              location.kind === "planning" && location.field === "excess",
          ),
          ...rawFindings.filter(
            ({ location }) =>
              location.kind === "planning" && location.field === "missing",
          ),
        ]
  const findings = ordered.map((item, index) => {
    const fileItem: FileAuditFinding | null = "needsPlan" in item ? item : null
    const complexity = item.complexity === null ? undefined : item.complexity
    const seed =
      fileItem === null || fileItem.seed === null
        ? undefined
        : {
            name: fileItem.seed.name,
            scope: fileItem.seed.scope,
            files: [...new Set(fileItem.seed.files)],
          }
    const finding: ReportFinding = {
      number: index + 1,
      title: item.title,
      tier: item.tier,
      location: item.location,
      growthPattern: item.growthPattern,
      reach: item.reach,
      rarity: item.rarity,
      ...(item.harm === null ? {} : { harm: item.harm }),
      ...(complexity === undefined ? {} : { complexity }),
      ...(seed === undefined ? {} : { seed }),
    }
    const tokens = [
      ...placeTokens(finding.location),
      `[growth-pattern:${finding.growthPattern}]`,
      `[reach:${finding.reach}]`,
      `[rarity:${finding.rarity}]`,
      ...(item.harm === null ? [] : [`[harm:${item.harm}]`]),
      ...(complexity === undefined ? [] : [`[complexity:${complexity}]`]),
    ]
    const planLine =
      fileItem === null
        ? ""
        : `Needs a plan: ${fileItem.needsPlan ? "yes" : "no"}. ${fileItem.planReason}`
    const resolution =
      fileItem === null
        ? ""
        : fileItem.needsPlan
          ? seed === undefined
            ? ""
            : [
                "#### Seed",
                `- Name: \`${seed.name}\`\n- Scope: ${seed.scope}\n- Files: ${seed.files.map((file) => `\`${file}\``).join(", ")}`,
              ].join("\n\n")
          : `#### Correction\n\n${fileItem.correction.trim()}`
    return {
      finding,
      text: [
        `### ${finding.number}. ${finding.tier}: ${finding.title}`,
        tokens.join(" "),
        planLine,
        item.evidence.trim(),
        resolution,
      ]
        .filter(Boolean)
        .join("\n\n"),
    }
  })
  const field = (
    heading: string,
    empty: string,
    members: typeof findings,
  ): string =>
    [
      `## ${heading}`,
      members.length === 0
        ? empty
        : members.map(({ text }) => text).join("\n\n"),
    ].join("\n\n")
  const planningField = (key: "excess" | "missing") =>
    findings.filter(
      ({ finding: { location } }) =>
        location.kind === "planning" && location.field === key,
    )
  const fields =
    scope.planPhase === null
      ? [field("Findings", "No findings.", findings)]
      : [
          field(
            "Excess functionality",
            "No excess findings.",
            planningField("excess"),
          ),
          field(
            "Missing functionality",
            "No missing findings.",
            planningField("missing"),
          ),
        ]
  const settling =
    answer.settling === null
      ? ""
      : `${answer.settling.recommendation}. ${answer.settling.reason}`
  const text = [
    scope.fileAudit === true
      ? "# File audit workflow"
      : scope.planPhase === null
        ? "# Implementation audit workflow"
        : "# Planning round workflow",
    `Target: ${scope.target}\nJudged repos: ${scope.heads.map(({ repository, head }) => `${repository}@${head.slice(0, 6)}`).join(", ")}`,
    answer.opening.trim(),
    ...fields,
    settling && `Settling: ${settling}`,
  ]
    .filter(Boolean)
    .join("\n\n")
  return {
    text,
    report: {
      settling,
      findings: findings.map(({ finding }) => finding),
      judgedRepos: scope.heads.map(({ repository }) => repository),
    },
  }
}
