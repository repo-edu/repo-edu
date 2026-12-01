import { join } from "node:path"
import type { CleanCompletion, CleanInput } from "./clean.js"
import type { PlanRoots } from "./context.js"
import type { WatchEvidence, WatchEvidenceInput } from "./episode.js"
import type { ClosedRoundFiles } from "./evidence.js"
import type { GlanceDecision, GlanceInput, WatchGrade } from "./glance.js"
import type { SeriesEvidence, SeriesEvidenceInput } from "./judge.js"
import type { LifecycleCommit } from "./lifecycle.js"
import type { OpenDeferral } from "./open-deferrals.js"
import type { PlanStep } from "./plan-steps.js"
import type { AuditReport, AuditScope, FindingIdentity } from "./report.js"
import type {
  FindingRebuttal,
  FindingReview,
  LandedCommit,
  PanelVet,
  ReportFinding,
  RoundAccount,
  RulingWinner,
} from "./round-data.js"
import type { RulerReading } from "./ruler-report.js"
import type { RulingInput, RulingQuestion } from "./ruling-wait.js"
import type {
  Auditor,
  Coder,
  Density,
  PhaseSelection,
  RoundSettings,
} from "./settings.js"
import type {
  DesignResult,
  PickCandidate,
  PickResult,
} from "./split-result-schema.js"
import type { Repository, Tag } from "./subject.js"
import type {
  AuditTarget,
  CommitAuditGroup,
  RoundContext,
  RoundKind,
} from "./target.js"

export const assistants = ["claude", "codex", "gemini"] as const
export type Assistant = (typeof assistants)[number]

/** The letter a commit subject's capability tag opens with, naming the vendor. */
export const assistantLetters: Record<Assistant, Tag["vendor"]> = {
  claude: "a",
  codex: "o",
  gemini: "g",
}

export function assistantForLetter(letter: string): Assistant | null {
  return named(assistantLetters, letter)
}

/**
 * The phases an assistant session can run. `implement`, `close` and a file
 * split's design and pick run outside audit rounds.
 */
export type Phase =
  | "pick"
  | "design"
  | "audit"
  | "vet"
  | "rebut"
  | "rule"
  | "fix"
  | "implement"
  | "watch"
  | "close"

export type RoundPhase = Exclude<Phase, "implement" | "design" | "pick">

/** Each phase's skill name, which names its workflow folder. */
export const phaseSkills: Record<Phase, string> = {
  design: "design",
  pick: "pick",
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
 * working checkout. The watch, implementation, design and pick use Repo Edu's
 * workflows. Loop-close uses the plan checkout's workflow.
 */
export function phaseWorkflow(
  input: Pick<RoundContext, "cwd" | "repoEduRoot" | "planRoot"> & {
    phase: Phase
  },
): string {
  const root =
    input.phase === "close"
      ? input.planRoot
      : input.phase === "implement" ||
          input.phase === "watch" ||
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

/** The model tiers a round may ask its auditor for, as the command line names them. */
export const strengths = ["base", "top"] as const
export type Strength = (typeof strengths)[number]

/** The reasoning efforts a round may ask for. */
export const efforts = ["low", "medium", "high", "xhigh"] as const
export type Effort = (typeof efforts)[number]

/** The command-line option an auditor selection came from. */
export type AuditorOption = "--auditor" | "--first"

/** The command route that supplied a round's auditor. */
export type AuditorSelectionSource = "settings" | AuditorOption

/**
 * The command-line option a split call's designers or picker came from:
 * `--models` names the designers of `split design` and `--model` the picker
 * of `split pick`.
 */
export type SplitOption = "--models" | "--model"

/** Every command-line option that names selections in the entry grammar. */
export type SelectionOption = AuditorOption | SplitOption

/**
 * What the auditor's phases run on in place of the assistant's default
 * selection. `none` keeps the defaults. A listed auditor names both fields from
 * the target work class's auditor list. An assistant name
 * on the command line keeps the defaults under its option's name. A tag names
 * its option, so the settings header says which one set a field; a null tag
 * field reads the defaults. The override binds audit and rebuttal because the
 * rebuttal answers for the audit report on the audit's model. A split call's
 * command-line designer or picker reads the same way under its own option,
 * which `Option` keeps apart from a round's.
 */
export type AuditorOverride<Option extends SelectionOption = AuditorOption> =
  | "none"
  | {
      readonly listed: { readonly model: string; readonly effort: Effort }
    }
  | { readonly option: Option; readonly defaults: true }
  | {
      readonly option: Option
      readonly strength: Strength | null
      readonly effort: Effort | null
    }

/** An auditor nothing names beyond its assistant, which every other phase is. */
export const noOverride: AuditorOverride = "none"

/**
 * The letter a capability tag gives a strength: `b` for the base tier and `t`
 * for the top one. A model the ladder does not name reads `u`, unlisted.
 */
export const strengthLetters: Record<Strength, "b" | "t"> = {
  base: "b",
  top: "t",
}

/** The letter a capability tag closes with, naming the reasoning effort. */
export const effortLetters: Record<Effort, "l" | "m" | "h" | "x"> = {
  low: "l",
  medium: "m",
  high: "h",
  xhigh: "x",
}

/** Who audits a round, and whatever the list or command line named of the model. */
export type AuditorSeat<Option extends SelectionOption = AuditorOption> = {
  readonly assistant: Assistant
  readonly override: AuditorOverride<Option>
}

/** The selection that runs a listed auditor of the target work class. */
export function listedSeat(auditor: Auditor): AuditorSeat {
  return {
    assistant: auditor.assistant,
    override: { listed: { model: auditor.model, effort: auditor.effort } },
  }
}

function named<K extends string>(
  letters: Record<K, string>,
  letter: string | undefined,
): K | null {
  if (letter === undefined) return null
  const keys = Object.keys(letters) as K[]
  return keys.find((key) => letters[key] === letter) ?? null
}

/**
 * Assistant names select the assistant's default selection. Capability tags
 * may name a tier and effort; unnamed fields read the defaults. The three
 * alphabets share no letter, so a partial tag says
 * which fields it named. The `u` a subject may carry says the model is on
 * neither tier, which is a reading and not a request, so it is not accepted.
 */
export function parseAuditor<Option extends SelectionOption>(
  value: string,
  option: Option,
): AuditorSeat<Option> | null {
  const fullName = assistants.find((assistant) => assistant === value)
  if (fullName !== undefined)
    return { assistant: fullName, override: { option, defaults: true } }
  const match = /^([a-z])([bt])?([lmhx])?$/.exec(value)
  if (match === null) return null
  const assistant = assistantForLetter(match[1])
  if (assistant === null) return null
  return {
    assistant,
    override: {
      option,
      strength: named(strengthLetters, match[2]),
      effort: named(effortLetters, match[3]),
    },
  }
}

/**
 * Which strength a reported model belongs to, or null when it belongs to
 * neither. The table names a family and an assistant reports one release of it, so a
 * reported `claude-opus-5` answers to the `opus` entry.
 */
export function modelStrength(
  assistant: Assistant,
  model: string,
  config: Pick<RoundSettings, "strengthModels">,
): Strength | null {
  return (
    strengths.find((strength) => {
      const name = config.strengthModels[assistant][strength]
      return name !== undefined && model.includes(name)
    }) ?? null
  )
}

/**
 * The capability tag a selection spells: the assistant's letter, the
 * strength's letter and the effort's letter, each from its own alphabet so a
 * character decodes without its position. A model on neither tier spells `u`.
 */
export function selectionTag(
  assistant: Assistant,
  model: string,
  effort: Effort,
  config: Pick<RoundSettings, "strengthModels">,
): string {
  const strength = modelStrength(assistant, model, config)
  return `${assistantLetters[assistant]}${strength === null ? "u" : strengthLetters[strength]}${effortLetters[effort]}`
}

/** One field of a phase's selection, with what named it. */
export type PinnedField<Value extends string = string> = {
  readonly value: Value
  /** What named the field, as the run's settings header prints it. */
  readonly source: string
}

/**
 * What a phase runs on. Every field is named: by the command line, by the
 * phase's own pin or by the assistant's default selection. The assistant's own
 * configuration never enters.
 */
export type PinnedModel = {
  readonly model: PinnedField
  readonly effort: PinnedField<Effort>
}

/** Who fills one phase of a round, and what that phase runs on. */
export type PhaseRun = {
  readonly assistant: Assistant
  readonly model: PinnedModel
}

/** An assistant's default selection, as the settings header names it. */
export function defaultModel(
  assistant: Assistant,
  config: RoundSettings,
  source = "audit-round defaults",
): PinnedModel {
  const { model, effort } = config.defaults[assistant]
  return { model: { value: model, source }, effort: { value: effort, source } }
}

/**
 * What the audit and the rebuttal it shares run on. A listed entry names both
 * fields; a command-line name or tag names what it spells; every field nothing
 * names reads the assistant's default selection.
 */
function auditModel(
  seat: AuditorSeat<SelectionOption>,
  config: RoundSettings,
): PinnedModel {
  const { assistant, override } = seat
  if (override === "none") return defaultModel(assistant, config)
  if ("listed" in override) {
    const source = "audit-round auditors"
    return {
      model: { value: override.listed.model, source },
      effort: { value: override.listed.effort, source },
    }
  }
  if ("defaults" in override)
    return defaultModel(assistant, config, override.option)
  const defaults = defaultModel(assistant, config)
  let model = defaults.model
  if (override.strength !== null) {
    const value = config.strengthModels[assistant][override.strength]
    if (value === undefined)
      throw new Error(
        `No model configured for strengthModels.${assistant}.${override.strength}`,
      )
    model = { value, source: override.option }
  }
  return {
    model,
    effort:
      override.effort !== null
        ? { value: override.effort, source: override.option }
        : defaults.effort,
  }
}

/** The audit and the rebuttal it shares, on what the selection names. */
export function auditPhase(
  seat: AuditorSeat<SelectionOption>,
  config: RoundSettings,
): PhaseRun {
  return { assistant: seat.assistant, model: auditModel(seat, config) }
}

/** Who designs and who picks in one split call, and on what. */
export type SplitRoles = {
  readonly designers: readonly {
    readonly run: PhaseRun
    readonly density: Density
  }[]
  readonly picker: PhaseRun
}

/**
 * The single owner of who runs a split call's phases. The settings name the
 * designers and the picker. `--models` replaces the designer list and
 * `--model` the picker for one call, each entry read as an auditor entry is.
 * A tag spells no density, so a command-line designer designs at `normal`.
 */
export function splitRoles(
  config: RoundSettings,
  named: {
    readonly designers?: readonly AuditorSeat<SplitOption>[]
    readonly picker?: AuditorSeat<SplitOption>
  },
): SplitRoles {
  return {
    designers:
      named.designers === undefined
        ? config.split.designers.map((designer) => ({
            run: implementationPhase(designer, "audit-round split designers"),
            density: designer.density,
          }))
        : named.designers.map((seat) => ({
            run: auditPhase(seat, config),
            density: "normal",
          })),
    picker:
      named.picker === undefined
        ? implementationPhase(config.split.picker, "audit-round split picker")
        : auditPhase(named.picker, config),
  }
}

/**
 * The panel that vets a round's audit report: every vetter of the target work
 * class's list, in list order, whatever the auditor's assistant.
 */
export function panelPhases(
  workClass: RoundKind,
  config: RoundSettings,
): readonly PhaseRun[] {
  return auditRoles(workClass, config).vetters.map((vetter) =>
    implementationPhase(vetter, `audit-round ${workClass} vetters`),
  )
}

/**
 * The watch reads joined trajectory evidence, so the auditor does not select
 * it: the target work class's audit level names its one writer.
 */
export function watchPhase(
  workClass: RoundKind,
  config: RoundSettings,
): PhaseRun {
  return implementationPhase(
    config[auditLevels[workClass]].watch,
    `audit-round ${workClass} watch`,
  )
}

/**
 * The ruler judges every contest and split on a C or D finding, so the auditor
 * does not select it: the target work class's audit level names its one judge.
 */
export function rulerPhase(
  workClass: RoundKind,
  config: RoundSettings,
): PhaseRun {
  return implementationPhase(
    auditRoles(workClass, config).ruler,
    `audit-round ${workClass} ruler`,
  )
}

/** Who fixes a round, and what named that selection for the settings header. */
export type RoundFixer = {
  readonly fixer: Coder
  readonly fixerSource: string
}

/**
 * The one owner of a target's work class. A commit target is implementation
 * work when any group is in Repo Edu and planning work otherwise.
 */
export function targetWorkClass(target: AuditTarget): RoundKind {
  if (!("groups" in target)) return target.roundKind
  return target.groups.some((group) => group.repository === "repo-edu")
    ? "implementation"
    : "planning"
}

/**
 * The settings level that holds each work class's auditor list, vetter panel
 * and ruler.
 */
export const auditLevels = {
  planning: "planningAudit",
  implementation: "implementationAudit",
} as const satisfies Record<RoundKind, string>

/** The roles every audit level names. */
type AuditRoles = Pick<
  RoundSettings["implementationAudit"],
  "auditors" | "vetters" | "ruler"
>

/** The auditor list, vetter panel and ruler of one work class. */
export function auditRoles(
  workClass: RoundKind,
  config: RoundSettings,
): AuditRoles {
  return config[auditLevels[workClass]]
}

/**
 * The single owner of who fixes a round. Planning work fixes on the planning
 * fixer: every planning round, before and after `ready`, and a commit target
 * whose groups are all in the plan repo. Code work fixes on a coder: an
 * implementation target on its plan's ready assignment, and a commit target
 * with a Repo Edu group on the first coder. The caller reads the assignment
 * only for an implementation plan target; an implementation target without one
 * also takes the first coder.
 */
export function roundFixer(
  target: AuditTarget,
  assigned: Coder | null,
  config: RoundSettings,
): RoundFixer {
  const planning: RoundFixer = {
    fixer: config.planningAudit.fixer,
    fixerSource: "audit-round planning fixer",
  }
  const firstCoder: RoundFixer = {
    fixer: config.coders[0],
    fixerSource: "audit-round coders",
  }
  if (targetWorkClass(target) === "planning") return planning
  if ("groups" in target) return firstCoder
  return assigned === null
    ? firstCoder
    : { fixer: assigned, fixerSource: "ready assignment" }
}

/**
 * Who runs each phase of a round. Every phase has one run except the vet,
 * whose panel runs one vet session per listed vetter in list order.
 */
export type RoundPhases = Readonly<
  Record<Exclude<RoundPhase, "vet">, PhaseRun>
> & {
  readonly vet: readonly PhaseRun[]
}

/**
 * The single owner of who runs each round phase and on what. The runner invokes
 * from this value and the run's settings header prints it, so what a run says
 * it ran on is what it ran with.
 */
export function roundPhases(
  auditor: Assistant,
  override: AuditorOverride,
  config: RoundSettings,
  { fixer, fixerSource }: RoundFixer,
  workClass: RoundKind,
): RoundPhases {
  const audit = auditPhase({ assistant: auditor, override }, config)
  return {
    audit,
    vet: panelPhases(workClass, config),
    // The rebuttal answers for the audit report on the same model and effort.
    rebut: audit,
    rule: rulerPhase(workClass, config),
    fix: implementationPhase(fixer, fixerSource),
    watch: watchPhase(workClass, config),
    close: closePhase(config),
  }
}

/** A coder selection as a phase runs it, under what named it. */
export function implementationPhase(
  coder: Coder,
  source = "ready assignment",
): PhaseRun {
  return {
    assistant: coder.assistant,
    model: {
      model: { value: coder.model, source },
      effort: { value: coder.effort, source },
    },
  }
}

/**
 * Loop-close is no part of a round; it runs alone on its own settings, whoever
 * audits. A field that says `default` reads the assistant's default selection.
 */
export function closePhase(config: RoundSettings): PhaseRun {
  const pin: PhaseSelection = config.close
  const { assistant } = config.close
  const defaults = defaultModel(assistant, config)
  const own = <Value extends string>(value: Value): PinnedField<Value> => ({
    value,
    source: "audit-round settings",
  })
  return {
    assistant,
    model: {
      model: pin.model === "default" ? defaults.model : own(pin.model),
      effort: pin.effort === "default" ? defaults.effort : own(pin.effort),
    },
  }
}

/**
 * Every model a round's phases may name for one assistant, whoever audits:
 * the default selection, every class's listed auditors, vetters, ruler and
 * watch writer, the planning fixer, the coders, the close's own pin, the split
 * designers and picker and each tier a tag can ask for.
 */
export function namedModels(
  assistant: Assistant,
  config: RoundSettings,
): ReadonlySet<string> {
  const runs: PhaseRun[] = [
    ...[
      ...config.planningAudit.auditors,
      ...config.planningAudit.vetters,
      config.planningAudit.ruler,
      config.planningAudit.fixer,
      config.planningAudit.watch,
      ...config.coders,
      ...config.implementationAudit.auditors,
      ...config.implementationAudit.vetters,
      config.implementationAudit.ruler,
      config.implementationAudit.watch,
      ...config.split.designers,
      config.split.picker,
    ].map((entry) => implementationPhase(entry)),
    closePhase(config),
  ]
  return new Set([
    config.defaults[assistant].model,
    ...Object.values(config.strengthModels[assistant]).filter(
      (name) => name !== undefined,
    ),
    ...runs
      .filter((run) => run.assistant === assistant)
      .map((run) => run.model.model.value),
  ])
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
  return recorded(phase) || phase === "rule" || phase === "implement"
}

/** The open-deferral object a phase receives. */
export type DeferralScope = {
  readonly deferrals: readonly OpenDeferral[]
}

/**
 * Every contest and split of the round with its winner once one is named. The
 * runner asks the user before the fix starts, so every winner, the ruler's and
 * the user's, arrives with the first call; an entry without one keeps the
 * fix's commits blocked. The argument keeps its historical name; a split's
 * finding enters it too.
 */
export type ContestScope = {
  readonly contests: readonly {
    readonly finding: number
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
 * Which reviewed side uses the same selected model and effort as the fix: the
 * auditor, one vetter of the panel named by its tag, or neither.
 */
export type FixerSide = "auditor" | "neither" | { readonly vet: string }

/**
 * The findings a ruler judges, each with the tier its audit report gave it.
 */
export type RulerScope = {
  readonly findings: readonly {
    readonly finding: number
    readonly tier: ReportFinding["tier"]
  }[]
}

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
  audit: {
    readonly reportScope: AuditScope
    readonly arguments: readonly [
      report: string,
      target: string | CommitAuditGroup,
      ...scopeGroupsOrDeferrals: (string | CommitAuditGroup | DeferralScope)[],
    ]
    readonly sessionId: null
  }
  vet: {
    readonly findings: readonly FindingIdentity[]
    readonly arguments: readonly [report: string, vet: string]
    readonly sessionId: null
  }
  rebut: {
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
  rule: {
    /** Every vet report of the panel, in panel order, then the rebuttal report. */
    readonly arguments: readonly [
      report: string,
      ...reports: string[],
      ruler: string,
      scope: RulerScope,
    ]
    /** The round's panel tags, which a winner may name. */
    readonly panel: readonly string[]
    readonly sessionId: null
  }
  fix: {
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
  implement: {
    readonly arguments: readonly [
      plan: string,
      step: number,
      shares: readonly Repository[],
      release: string,
      effort: Effort,
    ]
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
          deferrals: DeferralScope,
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
}

type PhaseInputs = {
  [K in Phase]: PhaseArguments[K] &
    PhaseRun &
    (K extends "design" | "pick"
      ? Omit<RoundContext, "roundKind">
      : RoundContext) & {
      readonly phase: K
    }
}

export type PhaseInput<P extends Phase = Phase> = PhaseInputs[P]

export type AssistantTurnInput = PhaseInput

/** One commit record a finished fix landed, with its hosting repository. */
export type LandedRecord = LandedCommit & {
  readonly subject: string
  readonly message: string
}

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
 */
type FixResult =
  | {
      readonly status: "finished"
      readonly sessionId: string
      readonly settling: string | null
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

export type ReportPhase = "audit" | "vet" | "rebut" | "rule"

type PhaseControlResults = {
  pick: ReportResult
  design: ReportResult
  audit: ReportResult
  vet: ReportResult
  rebut: ReportResult
  rule: ReportResult
  fix: FixResult
  implement: ImplementResult
  watch: ReportResult
  close: ReportResult
}

/** The phase outcome before the runner admits any returned document. */
export type PhaseControlResult<P extends Phase = Phase> =
  | PhaseFailure
  | PhaseControlResults[P]

type PhaseResults = {
  pick: ReportResult & { readonly pick: PickResult }
  design: ReportResult & { readonly design: DesignResult }
  audit: ReportResult & { readonly report: AuditReport }
  vet: ReportResult & { readonly reviews: readonly FindingReview[] }
  rebut: ReportResult & { readonly answers: readonly FindingRebuttal[] }
  rule: RuleResult
  fix: FixResult
  implement: ImplementResult
  watch: WatchResult
  close: ReportResult
}

/** Internal results, admitted only after the complete invocation has settled. */
export type PhaseResult<P extends Phase = Phase> =
  | PhaseFailure
  | PhaseResults[P]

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

export type RoundDependencies = {
  readonly checkFile: (file: string) => Promise<void>
  readonly completeClean: (input: CleanInput) => Promise<CleanCompletion>
  readonly readHead: (root: string) => Promise<string>
  readonly readSteps: (plan: string) => Promise<readonly PlanStep[]>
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
  readonly watchEvidence: (input: WatchEvidenceInput) => Promise<WatchEvidence>
  readonly seriesEvidence: (
    input: SeriesEvidenceInput,
  ) => Promise<SeriesEvidence>
  /** Apply open plan-bound deferrals before the implementation series decision. */
  readonly chainDeferrals: (
    target: Extract<AuditTarget, { scope: string }>,
  ) => Promise<DeferralChainOutcome>
  /** Publish settled findings before the watch and series rules read the current entry. */
  readonly writeSettledRound: (
    commits: readonly LandedCommit[],
    account: RoundAccount,
  ) => void
  /** Save an admitted watch document before its cadence record. */
  readonly writeWatchDocument: (file: string, document: string) => Promise<void>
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
