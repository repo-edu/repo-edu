import { errorMessage, type ModelReleases } from "./feedback.js"
import type { OpenDeferral } from "./open-deferrals.js"
import { phaseSelection } from "./output-format.js"
import type {
  ChoiceScope,
  ContestScope,
  DeferralScope,
  PhaseInput,
  PhaseResult,
} from "./phase.js"
import { fixOutcomeSummary } from "./phase-outcome.js"
import type { PhaseRun, RoundPhases } from "./phase-runs.js"
import { concludeFixed } from "./round-completion.js"
import type { LandedCommit } from "./round-data.js"
import type { RoundFinding } from "./round-data-findings.js"
import { settleRoundFindings } from "./round-data-settlement.js"
import type {
  FixerSide,
  LandedRecord,
  RoundDependencies,
} from "./round-dependencies.js"
import { targetLabel } from "./round-paths.js"
import type { Review } from "./round-review.js"
import {
  contestScope,
  disputedFindings,
  openContests,
  recordWinners,
  rulingQuestions,
  seriousFindings,
} from "./round-rulings.js"
import {
  type PanelRun,
  phaseContext,
  type RoundInput,
  type RoundResult,
} from "./round-setup.js"
import type { RulingInput, RulingQuestion } from "./ruling-wait.js"
import type { Assistant } from "./selection.js"
import type { RoundSettings } from "./settings.js"
import {
  parseSubject,
  planForm,
  type Repository,
  seriesLabel,
} from "./subject.js"
import {
  type AuditTarget,
  planPhase,
  planStem,
  type RoundContext,
} from "./target.js"

/**
 * Whether two phases run on the same release and effort. Each model name reads
 * as the release startup resolved it to, so an alias and its release match.
 */
function samePhaseSelection(
  first: PhaseRun,
  second: PhaseRun,
  releases: Record<Assistant, ModelReleases>,
): boolean {
  if (first.assistant !== second.assistant) return false
  const one = phaseSelection(first.model, releases[first.assistant])
  const other = phaseSelection(second.model, releases[second.assistant])
  return one.model === other.model && one.effort === other.effort
}

/** The auditor run(s) compared against the fix model for a ruling notice. */
export type FixerAuditors =
  | { readonly kind: "single"; readonly run: PhaseRun }
  | {
      readonly kind: "multi"
      readonly slots: readonly {
        readonly auditor: number
        readonly run: PhaseRun
      }[]
    }

/**
 * Name every reviewed role that uses the same selected model and effort as the
 * fix: the auditor (or each matching auditor's 1-based lane position on a
 * merged round), a matching panel vetter named by its tag, both when the same
 * selection fills both roles, or neither.
 */
export function selectedFixerSide(
  fix: PhaseRun,
  auditors: FixerAuditors,
  panel: readonly PanelRun[],
  releases: Record<Assistant, ModelReleases>,
): FixerSide {
  const same = (run: PhaseRun) => samePhaseSelection(fix, run, releases)
  const vet = panel.find(({ run }) => same(run))?.tag
  if (auditors.kind === "single") {
    if (same(auditors.run))
      return vet === undefined ? "auditor" : { auditor: true, vet }
    return vet === undefined ? "neither" : { vet }
  }
  const matched = auditors.slots
    .filter(({ run }) => same(run))
    .map(({ auditor }) => auditor)
  if (matched.length > 0)
    return vet === undefined
      ? { auditors: matched }
      : { auditors: matched, vet }
  return vet === undefined ? "neither" : { vet }
}

/** Target and repository roots needed to run a round's pre-fix wait and fix loop. */
export type FixTargetInput = RoundContext &
  AuditTarget & {
    readonly deferrals?: readonly OpenDeferral[]
  }

/** Outcome of the single pre-fix ruling wait shared by single- and multi-auditor rounds. */
export type PreFixWaitOutcome =
  | {
      readonly status: "ready"
      readonly choices: ChoiceScope["choices"]
    }
  | {
      readonly status: "awaiting-ruling"
      readonly sessionId: null
      readonly commits: readonly LandedCommit[]
    }
  | {
      readonly status: "failed"
      readonly phase: "ruling-input"
      readonly sessionId: null
      readonly reason: string
      readonly commits: readonly LandedCommit[]
    }

/**
 * Ask the user every question open before the fix starts in one wait, so no
 * fix writes a recommendation for them. A stored winner is not asked again; a
 * choice is, because only winners are stored.
 */
export async function awaitPreFixRuling(
  options: {
    readonly questions: readonly RulingQuestion[]
    readonly reports: readonly string[]
    readonly fixerSide: FixerSide
    readonly panelTags: readonly string[]
    readonly storedCommits: readonly LandedCommit[]
    readonly applyAnswer: (
      rulings: RulingInput["rulings"],
      chosen: ReadonlySet<number>,
    ) => void
  },
  dependencies: Pick<RoundDependencies, "requestRuling">,
): Promise<PreFixWaitOutcome> {
  if (options.questions.length === 0) return { status: "ready", choices: [] }
  let answer: RulingInput | null
  try {
    answer = await dependencies.requestRuling({
      document: null,
      reports: options.reports,
      fixerSide: options.fixerSide,
      questions: options.questions,
      panel: options.panelTags,
    })
  } catch (error) {
    return {
      status: "failed",
      phase: "ruling-input",
      sessionId: null,
      reason: errorMessage(error),
      commits: options.storedCommits,
    }
  }
  if (answer === null) {
    return {
      status: "awaiting-ruling",
      sessionId: null,
      commits: options.storedCommits,
    }
  }
  options.applyAnswer(
    answer.rulings,
    new Set(answer.choices.map(({ finding }) => finding)),
  )
  return { status: "ready", choices: answer.choices }
}

/** Inputs that separate single-report and merged multi-auditor fix runs. */
export type FixOptions = {
  readonly fixRun: PhaseRun
  readonly rulingFile: string
  /** The primary report first (audit or merge report), followed by its supporting reports. */
  readonly reports: readonly [string, ...string[]]
  readonly fixerSide: FixerSide
  readonly panelTags: readonly string[]
  readonly storedCommits: readonly LandedCommit[]
  readonly questions: readonly RulingQuestion[]
  readonly applyAnswer: (
    rulings: RulingInput["rulings"],
    chosen: ReadonlySet<number>,
  ) => void
  readonly contests: () => ContestScope | null
  readonly openContests: () => readonly number[]
  readonly findingsToSettle: () => readonly RoundFinding[]
}

/** Result of running the pre-fix wait, fix session loop and landed-record checks. */
export type FixExecutionOutcome =
  | {
      readonly status: "finished"
      readonly commits: readonly LandedCommit[]
      readonly findings: readonly RoundFinding[]
      readonly settling: string | null
    }
  | {
      readonly status: "awaiting-ruling"
      readonly sessionId: string | null
      readonly commits: readonly LandedCommit[]
    }
  | {
      readonly status: "failed"
      readonly phase: "fix" | "ruling-input"
      readonly sessionId: string | null
      readonly reason: string
      readonly commits: readonly LandedCommit[]
    }

/**
 * Run the shared pre-fix ruling wait, fix session loop (resuming after any
 * in-fix ruling) and finished-fix record, contest and seed checks.
 */
export async function runFix(
  input: FixTargetInput,
  options: FixOptions,
  dependencies: RoundDependencies,
): Promise<FixExecutionOutcome> {
  const waited = await awaitPreFixRuling(options, dependencies)
  if (waited.status !== "ready") return waited
  const { choices } = waited

  const context = phaseContext(input)
  const { repoEduRoot, planRoot, roundKind } = context
  const deferralScope: DeferralScope | null =
    input.deferrals === undefined ? null : { deferrals: input.deferrals }
  const repositories: readonly { root: string; repository: Repository }[] = [
    { root: repoEduRoot, repository: "repo-edu" },
    { root: planRoot, repository: "plan" },
  ]
  const fixFailure = (
    sessionId: string | null,
    error: unknown,
    commits: readonly LandedCommit[],
  ): Extract<FixExecutionOutcome, { readonly status: "failed" }> => ({
    status: "failed",
    phase: "fix",
    sessionId,
    reason: errorMessage(error),
    commits,
  })
  let before: readonly string[]
  // The commits the stopped fix landed count for this round as if the new fix
  // had landed them; the new fix sees them as moved heads.
  let landed: readonly (readonly LandedRecord[])[]
  try {
    before = await Promise.all(
      repositories.map(({ root }) => dependencies.readHead(root)),
    )
    const kept = await Promise.all(
      options.storedCommits.map(({ repository, sha }) =>
        dependencies.readRecord(
          repository === "repo-edu" ? repoEduRoot : planRoot,
          sha,
          repository,
        ),
      ),
    )
    landed = repositories.map(({ repository }) =>
      kept.filter((record) => record.repository === repository),
    )
  } catch (error) {
    return fixFailure(null, error, options.storedCommits)
  }
  // The fix receives every contest and split with the winner the ruler or the
  // user named (omitting any lane ruler's winner superseded by a user winner
  // or keep-and-drop choice on a merged round), and every choice the user
  // made, from its first call.
  const contests = options.contests()
  const fileAudit = "source" in input
  let fixInput: PhaseInput<"fix"> = {
    phase: "fix",
    ...(fileAudit ? { fileAudit: true as const } : {}),
    ...options.fixRun,
    ...context,
    arguments: [
      options.reports[0],
      ...options.reports.slice(1),
      ...(deferralScope === null ? [] : [deferralScope]),
      ...(contests === null ? [] : [contests]),
      ...(choices.length === 0 ? [] : [{ choices }]),
    ],
    rulingFile: options.rulingFile,
    sessionId: null,
  }
  let commits: readonly LandedCommit[] = landed
    .flat()
    .map(({ repository, sha }) => ({ repository, sha }))
  // A commit belongs to the round when it opens with the round's own form: a
  // plan round's stem or a commit/file round's label. Another plan's round,
  // another series and hand-run work carry another form or none.
  const belongsToRound =
    "plan" in input
      ? (record: LandedRecord) =>
          planForm(record.subject)?.stem === planStem(input.plan)
      : (record: LandedRecord) =>
          seriesLabel(record.subject) === targetLabel(input)
  // A fix may commit before it fails, is interrupted or asks for a ruling.
  // Read its records after every invocation so every exit retains the same
  // exact scope evidence as a finished fix.
  const readFixRecords = async (): Promise<
    readonly (readonly LandedRecord[])[]
  > =>
    (
      await Promise.all(
        repositories.map(({ root, repository }, index) =>
          dependencies.readRecords(root, before[index], repository),
        ),
      )
    ).map((records) => records.filter(belongsToRound))
  const collectFixRecords = async (): Promise<void> => {
    const found = await readFixRecords()
    landed = landed.map((records, index) => {
      const joined = new Map(
        [...records, ...(found[index] ?? [])].map((record) => [
          record.sha,
          record,
        ]),
      )
      return [...joined.values()]
    })
    commits = landed.flat().map(({ repository, sha }) => ({ repository, sha }))
  }
  // A fix that finds a decision the reviews could not raise writes a ruling;
  // its own session resumes with the user's reply.
  let pendingRuling = false
  while (true) {
    if (pendingRuling) {
      const sessionId: string | null = fixInput.sessionId
      if (sessionId === null)
        throw new Error("A ruling has no fix session to resume")
      let answer: RulingInput | null
      try {
        answer = await dependencies.requestRuling({
          document: options.rulingFile,
          reports: options.reports,
          fixerSide: options.fixerSide,
          questions: [],
          panel: options.panelTags,
        })
      } catch (error) {
        return {
          status: "failed",
          phase: "ruling-input",
          sessionId,
          reason: errorMessage(error),
          commits,
        }
      }
      if (answer === null)
        return {
          status: "awaiting-ruling",
          sessionId,
          commits,
        }
      fixInput = { ...fixInput, sessionId, rulingReply: answer.reply }
      pendingRuling = false
    }
    let fix: PhaseResult<"fix">
    try {
      fix = await dependencies.runPhase.fix(fixInput)
    } catch (error) {
      try {
        await collectFixRecords()
      } catch (recordError) {
        return fixFailure(fixInput.sessionId, recordError, commits)
      }
      return fixFailure(fixInput.sessionId, error, commits)
    }
    try {
      await collectFixRecords()
    } catch (error) {
      return fixFailure(fix.sessionId, error, commits)
    }
    if (fix.status === "failed") {
      return {
        status: "failed",
        phase: "fix",
        sessionId: fix.sessionId,
        reason: fix.reason,
        commits,
      }
    }

    if (fix.status === "needs-ruling") {
      try {
        await dependencies.checkFile(options.rulingFile)
      } catch (error) {
        return fixFailure(fix.sessionId, error, commits)
      }
      fixInput = { ...fixInput, sessionId: fix.sessionId }
      pendingRuling = true
      continue
    }

    try {
      const unresolved = options.openContests()
      if (unresolved.length > 0)
        throw new Error(
          `The finished fix left serious contests or splits without winners: ${unresolved.map((number) => `finding ${number}`).join(", ")}`,
        )
      // The fix ends the round and has answered every ruling it asked, so
      // its settling advice is the recommendation the series rules read. The
      // audit report's closing line stands only when no fix ran.
      const widening =
        "plan" in input &&
        roundKind === "planning" &&
        planPhase(input.plan) === "widening"
      if (widening && fix.settling === null)
        throw new Error("A widening fix must return settling advice")
      if (!widening && fix.settling !== null)
        throw new Error("Only a widening fix returns settling advice")
      // A plan fix lands the record with its change; a commit round whose
      // findings all need a listed-file change, or a file round with no
      // applied finding (all dropped or all seeds), lands nothing.
      if ("plan" in input && landed.every((records) => records.length === 0))
        throw new Error("The finished fix landed no commit for a plan target")
      for (const [index, records] of landed.entries()) {
        for (const { subject } of records) {
          parseSubject(subject, repositories[index].repository)
        }
      }
      if (fileAudit && fix.seeds === undefined)
        throw new Error(
          "A finished file-audit fix needs its settled seeds list",
        )
      if (!fileAudit && fix.seeds !== undefined)
        throw new Error("Only a file-audit fix returns settled seeds")
      const findings = settleRoundFindings(
        options.findingsToSettle(),
        landed.flat(),
        fix.seeds,
      )
      const fixOutcome = fixOutcomeSummary(findings, fix.settling)
      if (fixOutcome !== null) dependencies.setSlotOutcome?.("fix", fixOutcome)
      return {
        status: "finished",
        commits,
        findings,
        settling: fix.settling,
      }
    } catch (error) {
      return fixFailure(fix.sessionId, error, commits)
    }
  }
}

/**
 * Fix a round whose reviews left findings. Ask the user every question the
 * reviews leave open and run the fix, resuming its session after each ruling
 * it asks for. Check the finished fix's records, then finish the round.
 */
export async function fixRound(
  input: RoundInput,
  phases: RoundPhases,
  panel: readonly PanelRun[],
  review: Review,
  dependencies: RoundDependencies,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
): Promise<RoundResult> {
  const context = phaseContext(input)
  const report = input.documents.report
  let account = review.account
  const fixed = await runFix(
    input,
    {
      fixRun: phases.fix,
      rulingFile: input.documents.ruling,
      reports: [report, ...review.twins],
      fixerSide: selectedFixerSide(
        phases.fix,
        { kind: "single", run: phases.audit },
        panel,
        releases,
      ),
      panelTags: panel.map((vet) => vet.tag),
      storedCommits: input.stored?.commits ?? [],
      questions: rulingQuestions(account),
      applyAnswer: (rulings, chosen) => {
        account = recordWinners(account, rulings, "user", chosen)
      },
      contests: () => contestScope(account.findings, disputedFindings(account)),
      openContests: () => openContests(account, seriousFindings(account)),
      findingsToSettle: () => account.findings,
    },
    dependencies,
  )
  if (fixed.status === "failed") {
    return {
      ...fixed,
      ...phases.fix,
      ...context,
      account,
    }
  }
  if (fixed.status === "awaiting-ruling") {
    return {
      status: "awaiting-ruling",
      report,
      sessionId: fixed.sessionId,
      commits: fixed.commits,
      account,
    }
  }
  account = {
    ...account,
    ...(fixed.settling === null ? {} : { settling: fixed.settling }),
    findings: fixed.findings,
  }
  return concludeFixed(
    { ...input, report },
    phases,
    fixed.commits,
    account,
    dependencies,
    settings,
  )
}
