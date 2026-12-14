import { commitAuditGroups } from "./commit-target.js"
import { errorMessage } from "./feedback.js"
import type { OpenDeferral } from "./open-deferrals.js"
import type {
  DeferralScope,
  FinishedReport,
  Phase,
  PhaseFailure,
  ReportPhase,
  SeedScope,
} from "./phase.js"
import type { PhaseRun } from "./phase-runs.js"
import type { AuditScope, FindingIdentity } from "./report.js"
import type { RoundAccount, RoundData } from "./round-data.js"
import {
  type FindingRebuttal,
  type KnownFileAuditSeed,
  type PanelVet,
  type RoundFinding,
  reviewedRoundFindings,
} from "./round-data-findings.js"
import type { RoundDependencies } from "./round-dependencies.js"
import { recordWinners, rulerFindings } from "./round-rulings.js"
import {
  type FailedRound,
  type PanelRun,
  phaseContext,
  storedAccount,
} from "./round-setup.js"
import {
  type AuditTarget,
  parseStepScope,
  planPhase,
  type RoundContext,
  reportTarget,
} from "./target.js"

/** The tier the audit report gave one of its findings. */
function auditTier(
  findings: readonly FindingIdentity[],
  number: number,
): RoundFinding["tier"] {
  const finding = findings.find((candidate) => candidate.number === number)
  if (finding === undefined)
    throw new Error(`The ruler was given no audit report finding ${number}`)
  return finding.tier
}

/** Restore winners once the reports and reviews they judged have been retained. */
function restoreWinners(
  account: RoundAccount,
  saved: readonly RoundFinding[],
  namedBy: "ruler" | "user",
): RoundAccount {
  const rulings = new Map(saved.map(({ number, ruling }) => [number, ruling]))
  return {
    ...account,
    findings: account.findings.map((finding) => {
      const ruling = rulings.get(finding.number)
      return ruling?.namedBy === namedBy ? { ...finding, ruling } : finding
    }),
  }
}

/** One report phase may fail before its session can start. */
export async function reportPhase<P extends ReportPhase>(
  invoke: () => Promise<PhaseFailure | FinishedReport<P>>,
): Promise<PhaseFailure | FinishedReport<P>> {
  try {
    return await invoke()
  } catch (error) {
    return {
      status: "failed",
      sessionId: null,
      reason: errorMessage(error),
    }
  }
}

/** Resolve the repository set and heads before the audit session starts. */
async function auditScope(
  input: ReviewInput,
  dependencies: Pick<RoundDependencies, "readHead" | "readSteps">,
): Promise<AuditScope> {
  const target = reportTarget(input)
  if ("groups" in input) {
    return {
      target,
      planPhase: null,
      heads: (["plan", "repo-edu"] as const).flatMap((repository) => {
        const group = input.groups.find(
          (group) => group.repository === repository,
        )
        return group === undefined
          ? []
          : [{ repository, head: group.startingHead }]
      }),
    }
  }
  if ("source" in input) {
    return {
      target,
      planPhase: null,
      fileAudit: true,
      heads: [
        {
          repository: "repo-edu",
          head: await dependencies.readHead(input.repoEduRoot),
        },
      ],
    }
  }
  if (input.roundKind === "planning") {
    return {
      target,
      planPhase: planPhase(input.plan),
      heads: [
        {
          repository: "plan",
          head: await dependencies.readHead(input.planRoot),
        },
      ],
    }
  }
  const scope = parseStepScope(input.scope)
  const steps = await dependencies.readSteps(input.plan)
  if (!scope.ok || scope.last > steps.length)
    throw new Error(
      `Step scope ${input.scope} is outside the plan's ${steps.length} listed steps`,
    )
  const selected = new Set(
    steps
      .slice(scope.first - 1, scope.last)
      .flatMap((step) => step.repositories),
  )
  if (input.deferrals?.length) selected.add("repo-edu")
  const heads = await Promise.all(
    (["plan", "repo-edu"] as const)
      .filter((repository) => selected.has(repository))
      .map(async (repository) => ({
        repository,
        head: await dependencies.readHead(
          repository === "plan" ? input.planRoot : input.repoEduRoot,
        ),
      })),
  )
  return { target, planPhase: null, heads }
}

function findingIdentities(account: RoundAccount): readonly FindingIdentity[] {
  return account.findings.flatMap(({ number, tier }) =>
    number === null ? [] : [{ number, tier }],
  )
}

function storedVet(stored: RoundData, tag: string): PanelVet {
  return {
    vet: tag,
    reviews: stored.findings.flatMap(({ number, tier, reviews }) => {
      const saved = reviews.find(({ vet }) => vet === tag)
      if (number === null || saved === undefined) return []
      const { verdict, revisedTier } = saved
      return [
        {
          number,
          tier,
          verdict,
          ...(revisedTier === undefined ? {} : { revisedTier }),
        },
      ]
    }),
  }
}

function storedRebuttals(stored: RoundData): readonly FindingRebuttal[] {
  return stored.findings.flatMap(({ number, tier, reviews }) =>
    number === null
      ? []
      : reviews.flatMap(({ vet, answer }) =>
          answer === null ? [] : [{ number, tier, vet, answer }],
        ),
  )
}

/** Report paths one audit-to-ruler review pipeline owns. */
export type ReviewDocuments = {
  readonly report: string
  readonly rebut: string
  readonly ruler: string | null
}

/** Inputs to one report's review pipeline, shared by single- and multi-auditor rounds. */
export type ReviewInput = RoundContext &
  AuditTarget & {
    readonly deferrals?: readonly OpenDeferral[]
    readonly knownSeeds?: readonly KnownFileAuditSeed[]
    readonly documents: ReviewDocuments
    readonly stored?: RoundData
    /** One-based position in the round's auditor list on a multi-auditor round. */
    readonly reportIndex?: number
  }

/** Phase selections needed by one report's review pipeline. */
export type ReviewPhases = {
  readonly audit: PhaseRun
  readonly rebut: PhaseRun
  readonly rule: PhaseRun | null
}

export type Review = {
  readonly account: RoundAccount
  /** The vet, rebuttal and ruler reports the fix reads after the audit report. */
  readonly twins: readonly string[]
  /** True when the audit and every review phase that ran came from kept files. */
  readonly keptReview: boolean
}

/** Run the report phases, reusing only admitted results whose files and inputs still stand. */
export async function reviewRound(
  input: ReviewInput,
  phases: ReviewPhases,
  panel: readonly PanelRun[],
  dependencies: RoundDependencies,
): Promise<Review | FailedRound> {
  const context = phaseContext(input)
  const { report, rebut, ruler } = input.documents
  const stored = input.stored
  const reportSlot =
    input.reportIndex === undefined ? {} : { reportIndex: input.reportIndex }
  let account: RoundAccount = { settling: "", judgedRepos: [], findings: [] }
  const stopped = (
    phase: Phase,
    run: PhaseRun,
    failure: PhaseFailure,
  ): FailedRound => ({
    ...failure,
    phase,
    ...run,
    ...context,
    commits: [],
    account,
  })
  const deferralScope: readonly DeferralScope[] =
    input.deferrals === undefined ? [] : [{ deferrals: input.deferrals }]
  const seedScope: readonly SeedScope[] =
    "source" in input &&
    input.knownSeeds !== undefined &&
    input.knownSeeds.length > 0
      ? [{ seeds: input.knownSeeds }]
      : []
  const keptAudit = stored?.reports !== undefined
  if (keptAudit) {
    account = {
      ...storedAccount(stored),
      findings: reviewedRoundFindings(stored.findings),
    }
  } else {
    let reportScope: AuditScope | undefined
    let planHash: string | undefined
    const audited = await reportPhase<"audit">(async () => {
      if ("source" in input)
        await dependencies.requireCommittedFile(input.repoEduRoot, input.source)
      reportScope = await auditScope(input, dependencies)
      if ("plan" in input)
        planHash = await dependencies.readPlanHash(input.plan)
      return dependencies.runPhase.audit({
        phase: "audit",
        ...reportSlot,
        ...phases.audit,
        ...context,
        reportScope,
        arguments:
          "groups" in input
            ? [report, ...commitAuditGroups(input)]
            : "source" in input
              ? [report, input.source, ...seedScope]
              : input.roundKind === "planning"
                ? [report, input.plan, ...deferralScope]
                : [report, input.plan, input.scope, ...deferralScope],
        sessionId: null,
      })
    })
    if (audited.status === "failed")
      return stopped("audit", phases.audit, audited)
    account = {
      settling: audited.report.settling,
      judgedRepos: audited.report.judgedRepos,
      ...(reportScope === undefined || reportScope.heads.length === 0
        ? {}
        : { auditedHeads: reportScope.heads }),
      ...(planHash === undefined ? {} : { planHash }),
      findings: reviewedRoundFindings(audited.report.findings),
    }
  }
  account = {
    ...account,
    reports: { audit: true, vets: [], rebut: false, rule: false },
  }
  const findings = findingIdentities(account)
  if (findings.length === 0)
    return { account, twins: [], keptReview: keptAudit }

  const keptVets = stored?.reports?.vets ?? []
  const vetted = await Promise.all(
    panel.map(async (vet) => {
      const kept =
        stored !== undefined &&
        keptVets.includes(vet.tag) &&
        (await dependencies.fileExists(vet.report))
      const result = kept
        ? storedVet(stored, vet.tag)
        : await reportPhase<"vet">(() =>
            dependencies.runPhase.vet({
              phase: "vet",
              ...reportSlot,
              ...vet.run,
              ...context,
              findings,
              arguments: [report, vet.report, ...seedScope],
              sessionId: null,
            }),
          )
      return { vet, kept, result }
    }),
  )
  const vets = vetted.flatMap(({ vet, result }) =>
    "reviews" in result ? [{ vet: vet.tag, reviews: result.reviews }] : [],
  )
  const savedVets = {
    audit: true as const,
    vets: vets.map(({ vet }) => vet),
    rebut: false,
    rule: false,
  }
  account = {
    ...account,
    reports: savedVets,
    findings: reviewedRoundFindings(account.findings, vets),
  }
  for (const { vet, result } of vetted)
    if ("status" in result && result.status === "failed")
      return stopped("vet", vet.run, result)

  const twins = panel.map((vet) => vet.report)
  const keptPanel =
    keptAudit &&
    keptVets.length === panel.length &&
    vetted.every(({ kept }) => kept)
  if (
    vets.every(({ reviews }) =>
      reviews.every(({ verdict }) => verdict === "accept"),
    )
  )
    return { account, twins, keptReview: keptPanel }

  const keptRebut =
    stored?.reports?.rebut === true &&
    keptPanel &&
    (await dependencies.fileExists(rebut))
  const rebutted = keptRebut
    ? { answers: storedRebuttals(stored) }
    : await reportPhase<"rebut">(() =>
        dependencies.runPhase.rebut({
          phase: "rebut",
          ...reportSlot,
          ...phases.rebut,
          ...context,
          findings,
          reviews: vets,
          arguments: [report, ...twins, rebut],
          sessionId: null,
        }),
      )
  if ("status" in rebutted && rebutted.status === "failed")
    return stopped("rebut", phases.rebut, rebutted)
  const savedRebut = { ...savedVets, rebut: true }
  account = {
    ...account,
    reports: savedRebut,
    findings: reviewedRoundFindings(account.findings, vets, rebutted.answers),
  }
  twins.push(rebut)

  let keptReview = keptRebut
  const given = rulerFindings(account).map((number) => ({
    finding: number,
    tier: auditTier(findings, number),
  }))
  if (given.length > 0) {
    const rulerRun = phases.rule
    if (rulerRun === null || ruler === null)
      throw new Error(
        "A file round has no ruler because every file-audit finding is tier A or B",
      )
    const keptRuler =
      keptRebut &&
      stored?.reports?.rule === true &&
      (await dependencies.fileExists(ruler))
    keptReview = keptRuler
    if (keptRuler) {
      account = restoreWinners(account, stored.findings, "ruler")
    } else {
      const ruled = await reportPhase<"rule">(() =>
        dependencies.runPhase.rule({
          phase: "rule",
          ...reportSlot,
          ...rulerRun,
          ...context,
          arguments: [report, ...twins, ruler, { findings: given }],
          panel: panel.map(({ tag }) => tag),
          sessionId: null,
        }),
      )
      if (ruled.status === "failed") return stopped("rule", rulerRun, ruled)
      const choices = new Set(
        ruled.reading.winners.flatMap(({ number, choice }) =>
          choice === null ? [] : [number],
        ),
      )
      account = recordWinners(
        account,
        ruled.reading.winners.map(({ number, winner, reason }) => ({
          finding: number,
          winner,
          reason,
        })),
        "ruler",
        choices,
      )
    }
    account = {
      ...account,
      reports: { ...savedRebut, rule: true },
    }
    twins.push(ruler)
  }
  return {
    account: keptRebut
      ? restoreWinners(account, stored.findings, "user")
      : account,
    twins,
    keptReview,
  }
}
