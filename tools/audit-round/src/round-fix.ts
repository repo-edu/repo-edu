import { errorMessage, type ModelReleases } from "./feedback.js"
import { phaseSelection } from "./output-format.js"
import type {
  ChoiceScope,
  DeferralScope,
  PhaseInput,
  PhaseResult,
} from "./phase.js"
import type { PhaseRun, RoundPhases } from "./phase-runs.js"
import { concludeFixed } from "./round-completion.js"
import type { LandedCommit } from "./round-data.js"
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
  type FailedRound,
  type PanelRun,
  phaseContext,
  type RoundInput,
  type RoundResult,
} from "./round-setup.js"
import type { RulingInput } from "./ruling-wait.js"
import type { Assistant } from "./selection.js"
import type { RoundSettings } from "./settings.js"
import {
  parseSubject,
  planForm,
  type Repository,
  seriesLabel,
} from "./subject.js"
import { planPhase, planStem } from "./target.js"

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

/**
 * Name whether the fix uses the selected model and effort of the auditor or of
 * one vetter of the panel, which it names by its tag.
 */
function selectedFixerSide(
  phases: Pick<RoundPhases, "audit" | "fix">,
  panel: readonly PanelRun[],
  releases: Record<Assistant, ModelReleases>,
): FixerSide {
  const same = (run: PhaseRun) => samePhaseSelection(phases.fix, run, releases)
  if (same(phases.audit)) return "auditor"
  const vet = panel.find(({ run }) => same(run))
  return vet === undefined ? "neither" : { vet: vet.tag }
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
  const { repoEduRoot, planRoot, roundKind } = context
  const stored = input.stored
  const report = input.documents.report
  const { twins } = review
  let account = review.account
  // One wait before the fix asks every question the reviews leave, so no fix
  // writes a recommendation for them. A stored winner is not asked again; a
  // choice is, because only winners are stored.
  const fixerSide = selectedFixerSide(phases, panel, releases)
  const tags = panel.map((vet) => vet.tag)
  const reports = [report, ...twins]
  const questions = rulingQuestions(account)
  let choices: ChoiceScope["choices"] = []
  if (questions.length > 0) {
    const asked = stored?.commits ?? []
    let answer: RulingInput | null
    try {
      answer = await dependencies.requestRuling({
        document: null,
        reports,
        fixerSide,
        questions,
        panel: tags,
      })
    } catch (error) {
      return {
        status: "failed",
        phase: "ruling-input",
        ...phases.fix,
        ...context,
        sessionId: null,
        reason: errorMessage(error),
        commits: asked,
        account,
      }
    }
    if (answer === null)
      return {
        status: "awaiting-ruling",
        report,
        sessionId: null,
        commits: asked,
        account,
      }
    choices = answer.choices
    account = recordWinners(
      account,
      answer.rulings,
      "user",
      new Set(choices.map(({ finding }) => finding)),
    )
  }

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
  ): FailedRound => ({
    status: "failed",
    sessionId,
    phase: "fix",
    ...phases.fix,
    ...context,
    reason: errorMessage(error),
    commits,
    account,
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
      (stored?.commits ?? []).map(({ repository, sha }) =>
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
    return fixFailure(null, error, stored?.commits ?? [])
  }
  // The fix receives every contest and split with the winner the ruler or the
  // user named, and every choice the user made, from its first call.
  const serious = seriousFindings(account)
  const contests = contestScope(account.findings, disputedFindings(account))
  const fileAudit = "source" in input
  let fixInput: PhaseInput<"fix"> = {
    phase: "fix",
    ...(fileAudit ? { fileAudit: true as const } : {}),
    ...phases.fix,
    ...context,
    arguments: [
      report,
      ...twins,
      ...(deferralScope === null ? [] : [deferralScope]),
      ...(contests === null ? [] : [contests]),
      ...(choices.length === 0 ? [] : [{ choices }]),
    ],
    rulingFile: input.documents.ruling,
    sessionId: null,
  }
  let commits: readonly LandedCommit[] = landed
    .flat()
    .map(({ repository, sha }) => ({ repository, sha }))
  // A commit belongs to the round when it opens with the round's own form: a
  // plan round's stem or a commit round's series label. Another plan's round,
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
          document: input.documents.ruling,
          reports,
          fixerSide,
          questions: [],
          panel: tags,
        })
      } catch (error) {
        return {
          status: "failed",
          phase: "ruling-input",
          ...phases.fix,
          ...context,
          sessionId,
          reason: errorMessage(error),
          commits,
          account,
        }
      }
      if (answer === null)
        return {
          status: "awaiting-ruling",
          report,
          sessionId,
          commits,
          account,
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
        ...fix,
        phase: "fix",
        ...phases.fix,
        ...context,
        commits,
        account,
      }
    }

    if (fix.status === "needs-ruling") {
      try {
        await dependencies.checkFile(input.documents.ruling)
      } catch (error) {
        return fixFailure(fix.sessionId, error, commits)
      }
    }

    if (fix.status === "finished") {
      try {
        const unresolved = openContests(account, serious)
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
        if (fix.settling !== null)
          account = { ...account, settling: fix.settling }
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
        account = {
          ...account,
          findings: settleRoundFindings(
            account.findings,
            landed.flat(),
            fix.seeds,
          ),
        }
      } catch (error) {
        return fixFailure(fix.sessionId, error, commits)
      }
      return concludeFixed(
        input,
        phases,
        commits,
        account,
        dependencies,
        settings,
      )
    }

    fixInput = { ...fixInput, sessionId: fix.sessionId }
    pendingRuling = true
  }
}
