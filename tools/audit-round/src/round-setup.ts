import {
  type CommitGroup,
  type CommitTarget,
  planRepositoryPrefix,
} from "./commit-target.js"
import type { WatchGrade } from "./glance.js"
import type { OpenDeferral } from "./open-deferrals.js"
import type { RoundDocuments } from "./output-runs.js"
import type { Phase, PhaseFailure } from "./phase.js"
import type { PhaseRun, RoundFixer } from "./phase-runs.js"
import type {
  ComputedSeriesAnswer,
  LandedCommit,
  MergedGroup,
  RoundAccount,
  RoundData,
  StoredWatchResult,
} from "./round-data.js"
import type { KnownFileAuditSeed, RoundFinding } from "./round-data-findings.js"
import type { DeferralChainOutcome } from "./round-dependencies.js"
import {
  type Assistant,
  type AuditorOverride,
  type AuditorSelectionSource,
  type Effort,
  efforts,
} from "./selection.js"
import type { Auditor } from "./settings.js"
import type { Repository } from "./subject.js"
import type { AuditTarget, RoundContext } from "./target.js"

/** One vetter of the round's panel: what it runs on, its vet report and its tag. */
export type PanelRun = {
  readonly run: PhaseRun
  readonly report: string
  readonly tag: string
}

/** What names a round before it starts: its target, who audits and fixes and on what. */
export type RoundSetup = RoundContext &
  RoundFixer & {
    readonly auditor: Assistant
    readonly fast?: boolean
    /** The command route that supplied this round's auditor. */
    readonly auditorSelectionSource: AuditorSelectionSource
    /** What the command line asked of the auditor's phases; absent asks nothing. */
    readonly override?: AuditorOverride
    /**
     * The auditor list the runner routes between, present only for an automatic
     * series.
     */
    readonly pool?: readonly Auditor[]
    /** The open deferrals this round must inspect and settle. */
    readonly deferrals?: readonly OpenDeferral[]
    /** Stored seeds handed to a file round's audit and vet phases. */
    readonly knownSeeds?: readonly KnownFileAuditSeed[]
  } & AuditTarget

/** Where a watch that follows a plan round writes, and where it keeps its history. */
export type PlanWatchTarget = {
  /** The watch's document, named for the round the watch follows. */
  readonly file: string
  /** The shared `audit-round` cache, which holds the watch's own history. */
  readonly cacheRoot: string
}

/** Where a watch that follows a seed-try chain round writes, and where its workflow lives. */
export type ChainWatchTarget = {
  /** The watch's document, named for the round inside the try folder. */
  readonly file: string
  /** The runner installation root that supplies the watch workflow and its `reads`. */
  readonly workflowRoot: string
}

/** Where a watch that follows a round writes and gets its workflow or history. */
export type WatchTarget = PlanWatchTarget | ChainWatchTarget

export type RoundInput = RoundSetup & {
  readonly documents: RoundDocuments
  /** The round's Markdown transcript, whose name starts every file of the round. */
  readonly transcript: string
  /** Null when the user asked for no watch, whatever the commit record says. */
  readonly watch: WatchTarget | null
  /**
   * The stored round data entry of the stopped round this run continues,
   * absent for a new round. It supplies the saved findings, verdicts,
   * rebuttal answers and winners. It also holds the landed commits and the
   * outcome of the fix or clean completion.
   */
  readonly stored?: RoundData
}

/**
 * One stored commit group as a round's target carries it. A group stored
 * before its references were kept names each commit by its full ID, as a later
 * round of a commit series does.
 */
function storedCommitGroup(group: {
  readonly repository: Repository
  readonly commits: readonly string[]
  readonly startingHead: string
  readonly references?: readonly string[]
}): CommitGroup {
  const commits = group.commits as [string, ...string[]]
  return {
    repository: group.repository,
    references: (group.references ??
      commits.map((commit, index) =>
        group.repository === "plan" && index === 0
          ? `${planRepositoryPrefix}${commit}`
          : commit,
      )) as [string, ...string[]],
    startingHead: group.startingHead,
    commits,
    shortReferences: commits.map((commit) => commit.slice(0, 6)) as [
      string,
      ...string[],
    ],
  }
}

/**
 * What a continued round's setup takes from its stored entry. The kept audit
 * report fixes the auditor, so the audit and the rebuttal, which answers for
 * it, run on the selection the stored audit launched on. The fix of a chained
 * round or of a plan-scoped implementation round receives the deferral list its
 * kept audit report judged, not the list read from Git again. A commit round keeps the exact commits and references its
 * kept audit report judged, while the call's target has already moved on to
 * the fixes landed since. Every other phase takes the current settings, as in
 * a new round. Spread it over the setup the call would give a new round.
 */
export function continuedSetup(
  stored: RoundData,
): Pick<
  RoundSetup,
  "auditor" | "auditorSelectionSource" | "override" | "deferrals" | "knownSeeds"
> &
  Partial<Pick<CommitTarget, "originalGroups" | "groups">> {
  const audit = stored.phases.find((phase) => phase.phase === "audit")
  const { model, effort } = audit?.launched ?? stored.auditor
  if (effort === null || !efforts.includes(effort as Effort))
    throw new Error(
      `The stopped round ${stored.target} ${stored.round} recorded no supported audit effort`,
    )
  return {
    auditor: stored.auditor.assistant,
    auditorSelectionSource:
      stored.auditor.chosenBy === "command-line"
        ? "--auditor"
        : stored.auditor.chosenBy === "--first"
          ? "settings"
          : stored.auditor.chosenBy,
    override: { listed: { model, effort: effort as Effort } },
    ...("deferrals" in stored && stored.deferrals !== undefined
      ? { deferrals: stored.deferrals }
      : {}),
    ...("source" in stored && stored.knownSeeds !== undefined
      ? { knownSeeds: stored.knownSeeds }
      : {}),
    ...("groups" in stored
      ? {
          originalGroups: stored.originalGroups.map(storedCommitGroup) as [
            CommitGroup,
            ...CommitGroup[],
          ],
          groups: stored.groups.map(storedCommitGroup) as [
            CommitGroup,
            ...CommitGroup[],
          ],
        }
      : {}),
  }
}

/**
 * Whether the stopped round's stored account carries its outcomes, so its fix
 * or its clean completion ended: every finding has an outcome, and a round
 * without findings landed its clean record.
 */
export function settledAccount(stored: RoundData): boolean {
  return stored.findings.length === 0
    ? stored.commits.length > 0
    : stored.findings.every((finding) => finding.outcome !== null)
}

/** The account a stored entry holds. A planning entry stores no judged repositories. */
export function storedAccount(stored: RoundData): RoundAccount {
  return {
    settling: "settling" in stored ? stored.settling : "",
    judgedRepos: "judgedRepos" in stored ? stored.judgedRepos : ["plan"],
    findings: stored.findings,
    ...(stored.reports === undefined ? {} : { reports: stored.reports }),
  }
}

export type RoundFailure = PhaseFailure &
  PhaseRun &
  RoundContext & {
    readonly phase: Phase | "ruling-input" | "complete"
  }

/** State returned by a multi-auditor round so output publishes all round entries atomically. */
export type MultiFileRoundState = {
  readonly reports: readonly {
    readonly auditorIndex: number
    readonly tag: string
    readonly account: RoundAccount
    readonly commits: readonly LandedCommit[]
    /** True when this sole non-empty report owns the round's fix (no merge ran). */
    readonly ownsFix: boolean
  }[]
  /** Present once the merge phase started (even if it failed); null when fewer than two reports held findings. */
  readonly merge: {
    readonly tag: string
    readonly written: boolean
    readonly groups: readonly MergedGroup[]
    readonly findings: readonly RoundFinding[]
    readonly commits: readonly LandedCommit[]
    readonly judgedRepos: readonly Repository[]
    /** The fix's settling advice on a planning merge entry; omitted on other kinds. */
    readonly settling?: string
  } | null
}

export type RoundResult = (
  | {
      readonly status: "finished"
      readonly report: string
      /** True only when the audit report itself contained no findings. */
      readonly cleanAudit: boolean
      /** The runner's series answer; manual, red-watch and phase-change rounds have none. */
      readonly decision: ComputedSeriesAnswer | null
      /** The grade the watch that followed the round recorded; null when none ran. */
      readonly watch: WatchGrade | null
      /** The chained planning round's outcome before this round's decision. */
      readonly deferralChain: DeferralChainOutcome
    }
  | {
      readonly status: "awaiting-ruling"
      readonly report: string
      /** The fix session that wrote the ruling; null for a question asked before the fix. */
      readonly sessionId: string | null
    }
  | RoundFailure
) & {
  readonly commits: readonly LandedCommit[]
  readonly account: RoundAccount
  readonly multiFile?: MultiFileRoundState
  /** Admitted watch result published for a seed-try build chain round. */
  readonly storedWatch?: StoredWatchResult
}

/** A round that stopped, with what it landed and the account it reached. */
export type FailedRound = Extract<RoundResult, { readonly status: "failed" }>

/** The roots and kind every phase input and every failure of a round carries. */
export function phaseContext(input: RoundContext): RoundContext {
  const {
    cwd,
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    roundKind,
  } = input
  return {
    cwd,
    repoEduRoot,
    planRoot,
    activeRoot,
    evidenceRoot,
    roundRoot,
    roundKind,
  }
}
