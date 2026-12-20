import { join } from "node:path"
import type { PlanBlockedSplit } from "./close-split.js"
import type { CommitAuditGroup } from "./commit-target.js"
import type {
  MergeReading,
  MergeReportBundle,
  MergeReportInput,
} from "./file-audit-merge.js"
import type { WatchGrade } from "./glance.js"
import type { OpenDeferral } from "./open-deferrals.js"
import type { PlanDesignResult } from "./phase-result-schema.js"
import type { PhaseRun } from "./phase-runs.js"
import type { AuditReport, AuditScope, FindingIdentity } from "./report.js"
import type {
  FindingRebuttal,
  FindingReview,
  FixSeedEntry,
  KnownFileAuditSeed,
  PanelVet,
  ReportFinding,
  RulingWinner,
} from "./round-data-findings.js"
import type { RulerFinding, RulerReading } from "./ruler-report.js"
import type {
  SeedTryReportBuildInput,
  SeedTryReportResult,
} from "./seed-try-report.js"
import type { Effort } from "./selection.js"
import type {
  DesignResult,
  PickCandidate,
  PickResult,
} from "./split-result-schema.js"
import type { Repository } from "./subject.js"
import type { RoundContext } from "./target.js"

/**
 * The phases an assistant session can run. `implement`, `close`, a file
 * split's design and pick, plan design and pick from requirements, and a seed
 * try's report session run outside audit rounds.
 */
export type Phase =
  | "pick"
  | "design"
  | "plan-design"
  | "plan-pick"
  | "audit"
  | "vet"
  | "rebut"
  | "merge"
  | "rule"
  | "fix"
  | "implement"
  | "watch"
  | "close"
  | "try-report"

export type RoundPhase = Exclude<
  Phase,
  "implement" | "design" | "pick" | "plan-design" | "plan-pick" | "try-report"
>

/** Each skill-backed phase's skill name, which names its workflow folder. */
export const phaseSkills: Record<
  Exclude<Phase, "try-report" | "merge">,
  string
> = {
  design: "design",
  pick: "pick",
  "plan-design": "plan-design",
  "plan-pick": "plan-pick",
  audit: "audit",
  vet: "vet",
  rebut: "rebut",
  rule: "rule",
  fix: "fix",
  implement: "implement",
  watch: "watch",
  close: "close",
}

/**
 * A round phase's workflow follows the round's kind, so it lives in the
 * working checkout. A file round's audit loads the file-audit workflow in
 * Repo Edu, a seed build loads the seed-build workflow in Repo Edu's
 * implement skill and a seed-try report loads its reference file in the
 * runner's references folder outside `.agents/skills/`. The watch,
 * implementation, design and pick use Repo Edu's workflows. Loop-close and
 * plan design and pick use the plan checkout's workflows.
 */
export function phaseWorkflow(
  input: Pick<RoundContext, "cwd" | "repoEduRoot" | "planRoot"> & {
    phase: Phase
    reportScope?: Pick<AuditScope, "target" | "fileAudit">
    fileAudit?: true
    seedBuild?: boolean
    workflowRoot?: string
  },
): string {
  if (input.phase === "try-report")
    return join(
      input.repoEduRoot,
      "tools/audit-round/references/seed-try-report.md",
    )
  if (input.phase === "merge")
    return join(
      input.repoEduRoot,
      input.fileAudit === true
        ? ".agents/skills/audit/references/file-audit-merge.md"
        : ".agents/skills/audit/references/round-merge.md",
    )
  if (input.phase === "audit" && input.reportScope?.fileAudit === true)
    return join(
      input.repoEduRoot,
      ".agents/skills/audit/references/file-audit.md",
    )
  if (input.phase === "implement" && input.seedBuild === true)
    return join(
      input.repoEduRoot,
      ".agents/skills/implement/references/seed-build.md",
    )
  const root =
    input.phase === "close" ||
    input.phase === "plan-design" ||
    input.phase === "plan-pick"
      ? input.planRoot
      : input.phase === "watch"
        ? (input.workflowRoot ?? input.repoEduRoot)
        : input.phase === "implement" ||
            input.phase === "design" ||
            input.phase === "pick"
          ? input.repoEduRoot
          : input.cwd
  return join(
    root,
    ".agents/skills",
    phaseSkills[input.phase],
    "references",
    "workflow.md",
  )
}

/**
 * The phases that carry out the round's work, which the round's commit model
 * record names. The ruler lands nothing, so the record leaves it out. The
 * ruling and the watch are separate documents.
 */
export function recorded(phase: Phase): boolean {
  return (
    phase === "audit" || phase === "vet" || phase === "rebut" || phase === "fix"
  )
}

/** The phases whose assistant text is kept in a round or step transcript. */
export function transcribed(phase: Phase): boolean {
  return (
    recorded(phase) ||
    phase === "merge" ||
    phase === "rule" ||
    phase === "implement"
  )
}

/** The open-deferral object a phase receives. */
export type DeferralScope = {
  readonly deferrals: readonly OpenDeferral[]
}

/** The stored seeds a file round's audit and vet phases receive so they do not repeat them. */
export type SeedScope = {
  readonly seeds: readonly KnownFileAuditSeed[]
}

export type CloseReview = DeferralScope & {
  readonly planBlockedSplits?: readonly PlanBlockedSplit[]
}

/**
 * Every contest and split of the round with its winner once one is named,
 * omitting on a merged round any lane ruler's winner superseded by a user
 * winner or keep-and-drop choice. The runner asks the user before the fix
 * starts, so every applicable winner, the ruler's and the user's, arrives with
 * the first call; an entry without one keeps the fix's commits blocked. The
 * argument keeps its historical name; a split's finding enters it too.
 */
export type ContestScope = {
  readonly contests: readonly {
    readonly finding: number
    readonly source?: { readonly auditor: number; readonly finding: number }
    readonly winner?: RulingWinner
    readonly reason?: string
  }[]
}

/**
 * The choices the user made before the fix, each on one finding and in the
 * user's words. A choice credits no reviewer, so the runner passes it here and
 * stores none.
 */
export type ChoiceScope = {
  readonly choices: readonly {
    readonly finding: number
    readonly choice: string
  }[]
}

/**
 * The findings a ruler judges, each with the tier its audit report gave it.
 */
export type RulerScope = {
  readonly findings: readonly {
    readonly finding: number
    readonly tier: ReportFinding["tier"]
  }[]
}

type PhaseArguments = {
  design: {
    /** The designer's one-based position in settings identifies its output. */
    readonly number: number
    readonly arguments: readonly [
      source: string,
      hash: string,
      density: import("./settings.js").Density,
    ]
    readonly sessionId: null
  }
  pick: {
    readonly arguments: readonly [
      source: string,
      hash: string,
      designs: readonly PickCandidate[],
    ]
    readonly sessionId: null
  }
  "plan-design": {
    /** The designer's one-based position in settings identifies its output. */
    readonly number: number
    readonly arguments: readonly [stem: string, requirements: readonly string[]]
    readonly sessionId: null
  }
  "plan-pick": {
    readonly arguments: readonly [
      stem: string,
      tag: string,
      record: string,
      requirements: readonly string[],
      statements: readonly string[],
      designs: readonly string[],
    ]
    readonly sessionId: null
  }
  audit: {
    /** One-based position in the round's auditor list on a multi-auditor round. */
    readonly reportIndex?: number
    readonly reportScope: AuditScope
    readonly arguments: readonly [
      report: string,
      target: string | CommitAuditGroup,
      ...scopeGroupsOrDeferrals: (
        | string
        | CommitAuditGroup
        | DeferralScope
        | SeedScope
      )[],
    ]
    readonly sessionId: null
  }
  vet: {
    /** One-based position in the round's auditor list on a multi-auditor round. */
    readonly reportIndex?: number
    readonly findings: readonly FindingIdentity[]
    readonly arguments: readonly [
      report: string,
      vet: string,
      ...seeds: SeedScope[],
    ]
    readonly sessionId: null
  }
  rebut: {
    /** One-based position in the round's auditor list on a multi-auditor round. */
    readonly reportIndex?: number
    readonly findings: readonly FindingIdentity[]
    readonly reviews: readonly PanelVet[]
    /** Every vet report of the panel, in panel order, before the output. */
    readonly arguments: readonly [
      report: string,
      ...vets: string[],
      rebut: string,
    ]
    readonly sessionId: null
  }
  merge: {
    /** Present and true on a standing-file audit round; omitted on plan and commit rounds. */
    readonly fileAudit?: true
    /** Source path relative to Repo Edu for a file target, or the audited target description otherwise. */
    readonly target: string
    readonly reports: readonly MergeReportInput[]
    readonly arguments: readonly [
      target: string,
      reports: readonly MergeReportBundle[],
      mergeReport: string,
      ...seeds: SeedScope[],
    ]
    readonly sessionId: null
  }
  rule: {
    /** One-based position in the round's auditor list on a multi-auditor round. */
    readonly reportIndex?: number
    /** Every vet report of the panel, in panel order, then the rebuttal report. */
    readonly arguments: readonly [
      report: string,
      ...reports: string[],
      ruler: string,
      scope: RulerScope,
    ]
    /** The round's panel tags, which a winner may name. */
    readonly panel: readonly string[]
    /** Runner-only finding titles and reviews for rendering `-6-rule` headings and summaries. */
    readonly findings: readonly RulerFinding[]
    readonly sessionId: null
  }
  fix: {
    /** Present and true on a standing-file audit round, which returns settled seeds. */
    readonly fileAudit?: true
    readonly arguments: readonly [
      report: string,
      ...twinsDeferralsContestsOrChoices: (
        | string
        | DeferralScope
        | ContestScope
        | ChoiceScope
      )[],
    ]
    readonly rulingFile: string
  } & (
    | { readonly sessionId: null; readonly rulingReply?: never }
    | {
        readonly sessionId: string
        /** Present after the runner collected ruling input; absent for recovery before a ruling exists. */
        readonly rulingReply?: string
      }
  )
  implement: (
    | {
        readonly seedBuild?: false
        readonly arguments: readonly [
          plan: string,
          step: number,
          shares: readonly Repository[],
          release: string,
          effort: Effort,
        ]
      }
    | {
        readonly seedBuild: true
        /** One-based coder slot in the try, distinguishing parallel builds in output. */
        readonly number: number
        /** The full seed brief handed to the coder on a fresh session. */
        readonly seed: string
        readonly arguments: readonly [
          seedName: string,
          release: string,
          effort: Effort,
        ]
      }
  ) & {
    readonly rulingFile: string
  } & (
      | { readonly sessionId: null; readonly rulingReply?: never }
      | {
          readonly sessionId: string
          /** Absent when a failed worker resumes on the generic continuation. */
          readonly rulingReply?: string
        }
    )
  watch: {
    readonly evidence: string
    /**
     * Runner installation root for the watch workflow and its `reads`. Used by
     * seed-try chains whose worktree copy can predate the workflow while
     * keeping `cwd` and `repoEduRoot` in the copy.
     */
    readonly workflowRoot?: string
    /** Present and true when watching a seed-try build chain rather than a plan episode. */
    readonly chain?: true
    readonly arguments: readonly []
    readonly sessionId: null
  }
  close: {
    /** An abort reason closes an episode that never shipped. */
    readonly arguments:
      | readonly [
          plan: string,
          tag: string,
          record: string,
          review: CloseReview,
        ]
      | readonly [
          plan: string,
          tag: string,
          record: string,
          deferrals: DeferralScope,
          reason: string,
        ]
    readonly sessionId: null
  }
  "try-report": {
    /** The full seed brief handed to the report session. */
    readonly seed: string
    /** Absolute paths of every build's sibling worktree copy for read-only inspection. */
    readonly extraDirectories: readonly string[]
    readonly arguments: readonly [
      seedName: string,
      startCommit: string,
      builds: readonly SeedTryReportBuildInput[],
    ]
    readonly sessionId: null
  }
}

type PhaseInputs = {
  [K in Phase]: PhaseArguments[K] &
    PhaseRun &
    (K extends "design" | "pick" | "plan-design" | "plan-pick" | "try-report"
      ? Omit<RoundContext, "roundKind">
      : RoundContext) & {
      readonly phase: K
    }
}

export type PhaseInput<P extends Phase = Phase> = PhaseInputs[P]

/** A plan-step implementation worker input. */
export type PlanImplementInput = Extract<
  PhaseInput<"implement">,
  { readonly seedBuild?: false }
>

/** A seed-try build worker input. */
export type SeedBuildInput = Extract<
  PhaseInput<"implement">,
  { readonly seedBuild: true }
>

export type AssistantTurnInput = PhaseInput

export type PhaseFailure = {
  readonly status: "failed"
  readonly reason: string
  readonly sessionId: string | null
}

/** One measurement of how full an assistant's session is. */
export type SessionContext = {
  readonly tokens: number
  /** Null when the assistant does not report the size of its window. */
  readonly window: number | null
}

type ReportResult = {
  readonly status: "finished"
  readonly sessionId: string
}

export type WatchResult = ReportResult & {
  readonly document: string
  readonly grade: WatchGrade
}

/**
 * A finished fix carries the settling advice it returned, or null when it
 * returned none. Only a widening round requires one; the round enforces that.
 * A finished file-audit fix also carries its settled `seeds` list.
 */
type FixResult =
  | {
      readonly status: "finished"
      readonly sessionId: string
      readonly settling: string | null
      /** Present on a finished file-audit fix; omitted on plan and commit fixes. */
      readonly seeds?: readonly FixSeedEntry[]
    }
  | {
      readonly status: "needs-ruling"
      readonly sessionId: string
    }

type ImplementResult =
  | ReportResult
  | {
      readonly status: "needs-ruling"
      readonly sessionId: string
    }

/** A finished ruler returns its admitted winners and the sources it opened. */
export type RuleResult = ReportResult & { readonly reading: RulerReading }

export type ReportPhase = "audit" | "vet" | "rebut" | "merge" | "rule"

type PhaseControlResults = {
  pick: ReportResult
  design: ReportResult
  "plan-design": ReportResult
  "plan-pick": ReportResult
  audit: ReportResult
  vet: ReportResult
  rebut: ReportResult
  merge: ReportResult
  rule: ReportResult
  fix: FixResult
  implement: ImplementResult
  watch: ReportResult
  close: ReportResult
  "try-report": ReportResult
}

/** The phase outcome before the runner admits any returned document. */
export type PhaseControlResult<P extends Phase = Phase> =
  PhaseFailure | PhaseControlResults[P]

type PhaseResults = {
  pick: ReportResult & { readonly pick: PickResult }
  design: ReportResult & { readonly design: DesignResult }
  "plan-design": ReportResult & { readonly design: PlanDesignResult }
  "plan-pick": ReportResult
  audit: ReportResult & { readonly report: AuditReport }
  vet: ReportResult & { readonly reviews: readonly FindingReview[] }
  rebut: ReportResult & { readonly answers: readonly FindingRebuttal[] }
  merge: ReportResult & { readonly merge: MergeReading }
  rule: RuleResult
  fix: FixResult
  implement: ImplementResult
  watch: WatchResult
  close: ReportResult
  "try-report": ReportResult & { readonly report: SeedTryReportResult }
}

/** Internal results, admitted only after the complete invocation has settled. */
export type PhaseResult<P extends Phase = Phase> =
  PhaseFailure | PhaseResults[P]

export type FinishedReport<P extends ReportPhase = ReportPhase> =
  PhaseResults[P]

/**
 * A session the user is handed or told how to resume. It carries its phase's run, so
 * a resumed session continues on the model the round ran it on.
 */
export type InteractiveSession = PhaseRun &
  RoundContext & {
    readonly sessionId: string
  }
