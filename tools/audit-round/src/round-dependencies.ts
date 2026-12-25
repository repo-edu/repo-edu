import type { CleanCompletion, CleanInput } from "./clean.js"
import type { PlanRoots } from "./context.js"
import type { ChainEpisodeInput } from "./episode.js"
import type {
  WatchEvidence,
  WatchEvidenceInput,
} from "./episode-watch-evidence.js"
import type { ClosedRoundFiles } from "./evidence.js"
import type { LifecycleCommit } from "./git-commit.js"
import type {
  ChainGlanceResult,
  GlanceDecision,
  GlanceInput,
  WatchGrade,
} from "./glance.js"
import type { PhaseInput, PhaseResult, RoundPhase } from "./phase.js"
import type { PlanStep } from "./plan-steps.js"
import type {
  LandedCommit,
  RoundAccount,
  StoredWatchResult,
} from "./round-data.js"
import type { MultiFileRoundState } from "./round-setup.js"
import type { RulingInput, RulingQuestion } from "./ruling-wait.js"
import type { SeriesEvidence, SeriesEvidenceInput } from "./series-evidence.js"
import type { AuditTarget } from "./target.js"
import type { FixerSide } from "./viewer-protocol.js"

export type { FixerSide }

/** What the ruling notice and the waiting run need from the round coordinator. */
export type RulingRequest = {
  /** The ruling a fix wrote; null for the questions asked before the fix. */
  readonly document: string | null
  /** The audit report, then the vet, rebuttal and ruler reports the round has. */
  readonly reports: readonly string[]
  readonly fixerSide: FixerSide
  /** The findings the user answers before the fix; a fix's own ruling asks none. */
  readonly questions: readonly RulingQuestion[]
  /** The round's panel tags, which the user may name as winners. */
  readonly panel: readonly string[]
}

/** One commit record a finished fix landed, with its hosting repository. */
export type LandedRecord = LandedCommit & {
  readonly subject: string
  readonly message: string
}

export type RoundDependencies = {
  readonly checkFile: (file: string) => Promise<void>
  readonly completeClean: (input: CleanInput) => Promise<CleanCompletion>
  readonly readHead: (root: string) => Promise<string>
  readonly readSteps: (plan: string) => Promise<readonly PlanStep[]>
  /** Refuse a fresh file audit when the audited source file has uncommitted changes. */
  readonly requireCommittedFile: (
    repoEduRoot: string,
    source: string,
  ) => Promise<void>
  /** Resolve the plan's current file after a fix may have changed its phase. */
  readonly resolvePlan: (roots: PlanRoots, stem: string) => Promise<string>
  /**
   * Whether a file exists: a round's kept report, or the plan a finished close
   * left in place.
   */
  readonly fileExists: (file: string) => Promise<boolean>
  /** Move a closed plan's round data beside its archived plan and commit it; null without data. */
  readonly archiveRoundData: (
    stem: string,
    tag: string,
    record: string,
  ) => Promise<LifecycleCommit | null>
  /** Move a closed plan's round files into its own folder of the evidence checkout. */
  readonly moveRoundFiles: (stem: string) => Promise<ClosedRoundFiles>
  readonly readRecords: (
    root: string,
    before: string,
    repository: LandedRecord["repository"],
  ) => Promise<readonly LandedRecord[]>
  /** Read one commit a stopped round already landed, with its subject and message. */
  readonly readRecord: (
    root: string,
    sha: string,
    repository: LandedRecord["repository"],
  ) => Promise<LandedRecord>
  readonly runPhase: {
    readonly [P in RoundPhase]: (
      input: PhaseInput<P>,
    ) => Promise<PhaseResult<P>>
  }
  /**
   * The glance that decides whether the watch runs. It reads the commit record
   * and the watch's own history, never the round, and rejects when the record
   * cannot be read at all.
   */
  readonly glance: (input: GlanceInput) => Promise<GlanceDecision>
  /**
   * The glance for a seed-try build chain. Reads the copy's bounded history
   * and the chain's retained rounds once so a due watch uses the same commits
   * and graded copy head.
   */
  readonly chainGlance: (input: ChainEpisodeInput) => Promise<ChainGlanceResult>
  readonly watchEvidence: (input: WatchEvidenceInput) => Promise<WatchEvidence>
  readonly seriesEvidence: (
    input: SeriesEvidenceInput,
  ) => Promise<SeriesEvidence>
  /** Apply open plan-bound deferrals before the implementation series decision. */
  readonly chainDeferrals: (
    target: Extract<AuditTarget, { scope: string }>,
  ) => Promise<DeferralChainOutcome>
  /** Publish settled findings (and any admitted chain watch) before later phases read this round. */
  readonly writeSettledRound: (
    commits: readonly LandedCommit[],
    account: RoundAccount,
    multiFile?: MultiFileRoundState,
    watch?: StoredWatchResult | null,
  ) => void
  /** Select which slot key's reported tag credits landed fix commits (defaults to `"audit"`). */
  readonly setCommitCredit?: (key: string) => void
  /** Publish one auditor lane's review outcome as soon as that lane finishes. */
  readonly setAuditorLaneStatus?: (
    auditorIndex: number,
    status: "finished" | "failed",
  ) => void
  /** Publish a slot's summary line after the slot has finished (for example a settled fix). */
  readonly setSlotOutcome?: (key: string, outcome: string) => void
  /** Save an admitted watch document before its cadence record. */
  readonly writeWatchDocument: (
    file: string,
    document: string,
    grade: WatchGrade,
  ) => Promise<void>
  /** Replace only this episode's cadence entry after its document is durable. */
  readonly writeWatchRecord: (input: {
    readonly cacheRoot: string
    readonly stem: string
    readonly heads: Readonly<Record<"repo-edu" | "plan", string>>
    readonly grade: WatchGrade
  }) => Promise<void>
  /** Waits for the user's answer to the ruling; null when the wait ends unanswered. */
  readonly requestRuling: (
    request: RulingRequest,
  ) => Promise<RulingInput | null>
}

export type DeferralChainOutcome =
  | "none"
  | "finished"
  | "failed"
  | "awaiting-ruling"
  | "phase-change"
  | "red-watch"
  | "stop-requested"
