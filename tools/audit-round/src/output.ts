import { format } from "date-fns"
import { isInterruptedSignal } from "./assistant-process.js"
import type { CloseResult } from "./close.js"
import { commitStamps } from "./commit-stamps.js"
import type {
  Feedback,
  ModelReleases,
  ModelSelection,
  PhaseOutput,
  PhaseRecorder,
} from "./feedback.js"
import { type ModelReference, modelChangeNotice } from "./model-change.js"
import type { OpenDeferral } from "./open-deferrals.js"
import {
  modelText,
  phaseSelection,
  phaseText,
  pinnedSelection,
  type RanPhase,
  type RunEntry,
  slotKey,
} from "./output-format.js"
import {
  type Context,
  contextChange,
  contextText,
  elapsedText,
  phaseTokenText,
  toolText,
} from "./output-readings.js"
import {
  type AssistantTurnInput,
  type PhaseControlResult,
  transcribed,
} from "./phase.js"
import { recoveryCommand } from "./requests.js"
import type {
  CommitMergeRoundData,
  CommitRoundData,
  ComputedSeriesAnswer,
  FileAuditMergeRoundData,
  FileAuditRoundData,
  ImplementationMergeRoundData,
  ImplementationRoundData,
  ImplementationRoundEntry,
  MergeRoundData,
  ModelTokenUsage,
  PlanningMergeRoundData,
  PlanningRoundData,
  RequestedStop,
  RoundAccount,
  RoundData,
  RoundEntry,
  SeriesAnswer,
  StoredWatchResult,
} from "./round-data.js"
import {
  type SingleRoundData,
  writeRoundData,
  writeRoundEntries,
} from "./round-data-files.js"
import type { KnownFileAuditSeed } from "./round-data-findings.js"
import { documentTag } from "./round-paths.js"
import type { MultiFileRoundState, RoundResult } from "./round-setup.js"
import { rulingCommandsText } from "./ruling-dialog.js"
import {
  type RulingInput,
  rulingAnswerText,
  type WaitingRuling,
  waitingRulingText,
} from "./ruling-wait.js"
import type { RunClock, RunMark } from "./run-clock.js"
import { openRunFiles, type RunFiles, type RunPaths } from "./run-files.js"
import {
  type Assistant,
  reportedSelectionTag,
  selectionTag,
} from "./selection.js"
import type { Auditor, RoundSettings } from "./settings.js"
import type { Terminal, TerminalLineKind } from "./terminal.js"
import {
  auditorLaneId,
  slotPhaseGroupKey,
  type ViewerEventPayload,
  type ViewerRunEmitter,
} from "./viewer-events.js"
import {
  DEFAULT_LANE_ID,
  type SlotClock,
  type ViewerLaneStatus,
  type ViewerModelSelection,
  type ViewerNoticeLevel,
  type ViewerReportKind,
  type ViewerWatchGrade,
} from "./viewer-protocol.js"

/** The rule that sets a phase start or a glance off from what came before. */
const separator = "─".repeat(72)
/**
 * The rule that boxes a whole run in. A chain prints rounds back to back, so
 * the run boundary needs a heavier mark than the phase boundaries inside it.
 */
const runRule = "═".repeat(72)

export type OutputOptions = {
  readonly terminal: Terminal
  readonly verbose?: boolean
  /**
   * The invocation's one clock. Every output of a chained run shares it, so
   * the run reading spans them and each user wait leaves every reading alike.
   */
  readonly clock: RunClock
  readonly openFiles?: typeof openRunFiles
  /** Optional viewer run emitter beside the terminal. */
  readonly viewer?: ViewerRunEmitter
  /** Owning lane ID (`"default"` if omitted; `null` for multi-lane or converging outputs). */
  readonly laneId?: string | null
  /** Stable round ID within the viewer run (allocated from `viewer` if omitted). */
  readonly roundId?: string
  /** Optional abort signal so released unfinished slots can distinguish interruption from failure. */
  readonly signal?: AbortSignal
}

/** Metadata needed to publish a multi-auditor round's report and merge entries. */
export type MultiFileRoundDataConfig = {
  readonly path: string
  readonly target: string
  readonly round: number
  readonly started: string
  readonly pool?: readonly Auditor[]
  readonly reports: readonly {
    readonly auditorIndex: number
    readonly tag: string
    readonly settings: RoundData["settings"]
    readonly auditor: RoundData["auditor"]
  }[]
  readonly merge: {
    readonly tag: string
    readonly settings: MergeRoundData["settings"]
    readonly merger: MergeRoundData["merger"]
  }
} & (
  | {
      readonly phase: "widening" | "detailing"
      /** A chained round's deferral list, which marks it as chained. */
      readonly deferrals?: readonly OpenDeferral[]
    }
  | {
      readonly scope: string
      /** The deferral list into Repo Edu its audit received. */
      readonly deferrals?: readonly OpenDeferral[]
    }
  | {
      readonly originalGroups: RoundDataCommitGroups
      readonly groups: RoundDataCommitGroups
    }
  | {
      readonly source: string
      readonly knownSeeds?: readonly KnownFileAuditSeed[]
    }
)

/** One restored phase slot for a continued multi-auditor file round. */
export type ContinuedSlot = {
  readonly key: string
  readonly phase: RanPhase
}

/** One kept finished audit from a continued round, emitted as `slot-kept` when the round opens. */
export type KeptAuditDescriptor = {
  /** One-based auditor position on a multi-auditor round; omitted on single-auditor rounds. */
  readonly auditorIndex?: number
  readonly assistant: Assistant
  readonly model: string
  readonly effort: string | null
  readonly tag: string
  readonly reportPath: string
  readonly outcome: string | null
}

/** Metadata for one Level-1 auditor lane (`auditor-<index>`) of a parallel round. */
export type AuditorLaneDescriptor = {
  readonly auditorIndex: number
  readonly assistant: Assistant
  readonly model: string
  readonly effort: string | null
}

/** What one command run is called, which phases it runs and where it records. */
export type Run = {
  readonly settings: RoundSettings
  /** The run's kind, as the terminal names it when it ends. */
  readonly name: string
  readonly title: string
  /** Short label for the viewer's round strip (`span` or `"round"` unless named). */
  readonly label?: string
  readonly openingNote?: string
  /** The plan stem or commit label the run serves; a ruling wait answers to it. */
  readonly target: string
  /** What the stamps call this run's own reading: `round` unless named. */
  readonly span?: string
  /** A commit series' label opens every record its rounds land. */
  readonly series?: string
  readonly phases: readonly RunEntry[]
  readonly releases: Record<Assistant, ModelReleases>
  readonly paths: RunPaths
  /** Earlier applied selections used only to surface a model or effort change. */
  readonly previousModels: readonly ModelReference[]
  /** The stored phase measurements of the stopped round this run continues. */
  readonly continued?: RoundData["phases"]
  /** Restored keyed phase measurements for a continued multi-auditor file round. */
  readonly continuedSlots?: readonly ContinuedSlot[]
  /** Kept finished audits from a continued round, emitted as `slot-kept` right after `round-started`. */
  readonly keptAudits?: readonly KeptAuditDescriptor[]
  /**
   * The command that continues a round when it stops, which every round run
   * carries. A resumed phase session cannot finish the round, so a stopped
   * round names this command rather than its session's.
   */
  readonly rerun?: string
  /** Present for every active plan-target round, with settled and final writes. */
  readonly data?: {
    readonly path: string
    readonly target: string
    readonly round: number
    readonly tag: string
    readonly settings: RoundData["settings"]
    readonly auditor: RoundData["auditor"]
    readonly pool?: readonly Auditor[]
    /**
     * When the round's audit started. A continued round keeps its stored
     * start, because its kept audit report read the code at that time.
     */
    readonly started: string
  } & (
    | {
        readonly phase: "widening" | "detailing"
        /** A chained round's deferral list, which marks it as chained. */
        readonly deferrals?: readonly OpenDeferral[]
        /** The range whose series this chained round opened. */
        readonly openedSeriesScope?: string
      }
    | {
        readonly scope: string
        /** The deferral list into Repo Edu its audit received. */
        readonly deferrals?: readonly OpenDeferral[]
      }
    | {
        readonly originalGroups: RoundDataCommitGroups
        readonly groups: RoundDataCommitGroups
      }
    | {
        readonly source: string
        readonly knownSeeds?: readonly KnownFileAuditSeed[]
      }
  )
  /** Present for multi-auditor rounds, which write one entry per report plus an optional merge entry. */
  readonly multiFileData?: MultiFileRoundDataConfig
  /** Present for multi-auditor rounds, naming each parallel Level-1 auditor lane (`auditor-<n>`). */
  readonly auditorLanes?: readonly AuditorLaneDescriptor[]
  /** Whether this round sits in a loop that honours a viewer stop-after-round request. */
  readonly stopAfter?: boolean
  /** The reading that dates the run files. */
  readonly started: number
}

type RoundDataCommitGroups = readonly {
  readonly repository: "repo-edu" | "plan"
  readonly commits: readonly [string, ...string[]]
  readonly startingHead: string
  /** The references the audit report's `Target:` line repeats. */
  readonly references?: readonly [string, ...string[]]
}[]

/** Multi-auditor rounds run each auditor's audit, vet, rebuttal and ruler side by side. */
function multiReportPhase(
  input: AssistantTurnInput,
): input is Extract<
  AssistantTurnInput,
  { readonly phase: "audit" | "vet" | "rebut" | "rule" }
> & { readonly reportIndex: number } {
  return (
    (input.phase === "audit" ||
      input.phase === "vet" ||
      input.phase === "rebut" ||
      input.phase === "rule") &&
    input.reportIndex !== undefined
  )
}

/** Vetters, designers, seed builds and parallel file-audit readers run side by side. */
function sideBySide(input: AssistantTurnInput): boolean {
  return (
    input.phase === "vet" ||
    input.phase === "design" ||
    input.phase === "plan-design" ||
    (input.phase === "implement" && input.seedBuild === true) ||
    multiReportPhase(input)
  )
}

/** Output report path written by report phases, from `Phase routing` arguments. */
function slotReportPath(input: AssistantTurnInput): string | null {
  switch (input.phase) {
    case "audit":
      return input.arguments[0]
    case "vet":
      return input.arguments[1]
    case "rebut": {
      const path = input.arguments.at(-1)
      return typeof path === "string" ? path : null
    }
    case "merge":
      return input.arguments[2]
    case "rule": {
      const path = input.arguments.at(-2)
      return typeof path === "string" ? path : null
    }
    default:
      return null
  }
}

/** One piece of the runner's own work that is still running. */
type RunningStep = { readonly name: string; readonly started: RunMark }

/**
 * One running invocation. The vetters of a panel run at the same time, so each
 * has its own slot under its tag and their stamps never share a baseline.
 */
type ActiveSlot = {
  readonly input: AssistantTurnInput
  /** The slot's key, which opens every line the output writes for it. */
  readonly key: string
  /** Owning viewer lane ID (`auditor-<n>` on multi-report file phases, else the output's lane). */
  readonly laneId: string | null
  readonly started: RunMark
  context: Context | null
  /** Where the next tool line's step time counts from: the previous tool line, else the phase start. */
  previousToolMark: RunMark
  previousToolTokens: number | null
  statusTokens: number | null
  /**
   * A vetter's texts, held until that vetter ends and then written whole, so
   * each vetter's text stands together under its transcript heading. Null for
   * every other phase, whose text streams under its own stamp.
   */
  readonly held: string[] | null
  /**
   * The closing stamp of an invocation released without finishing, fixed
   * when it ended. Releasing writes nothing, so a failed record write cannot
   * hide the phase's outcome; the round's finish writes it with the slot's
   * held texts. Null while the invocation runs.
   */
  ended: string | null
}

export class RoundOutput<R extends Run = Run> {
  readonly paths: R["paths"]
  readonly phase: PhaseOutput
  readonly roundId: string
  private readonly laneId: string | null
  private readonly auditorLanes: readonly AuditorLaneDescriptor[]
  private readonly files: RunFiles
  private readonly clock: RunClock
  /** Where this round's reading counts from: the output's construction. */
  private readonly round: RunMark
  /** Running invocations by slot key. */
  private readonly active = new Map<string, ActiveSlot>()
  /** The runner's own running steps, which the live status line follows too. */
  private readonly steps = new Set<RunningStep>()
  private timer: ReturnType<typeof setInterval> | undefined
  private lastSlotKey: string | null = null
  private waitingRulingTarget: string | null = null
  /**
   * Started phases in order by slot key, with each assistant's applied selection and
   * the assistant time the phase took. Before a phase reports, its launch
   * selection lets that child identify itself. Feedback replaces that
   * selection without changing another phase's record. A resumed phase adds
   * each finished invocation's time and replaces tokens with the latest
   * session total. A fresh session starts its phase's record over, so a phase
   * a continued round runs again drops what its stopped run spent.
   */
  private readonly ran = new Map<string, RanPhase>()
  /** Slot key whose reported tag credits landed fix commits (defaults to `"audit"`). */
  private commitCredit = slotKey("audit")
  /** Published review outcomes for Level-1 auditor lanes so later shared phases never overwrite them. */
  private readonly auditorLaneStatuses = new Map<number, ViewerLaneStatus>()
  /**
   * Entries published for a finished answered implementation round so a
   * stop-after-round request can add its range mark on the answer-owning entry.
   */
  private finishedImplementationRound: {
    readonly path: string
    readonly entries: readonly ImplementationRoundEntry[]
  } | null = null

  constructor(
    private readonly run: R,
    private readonly options: OutputOptions,
  ) {
    this.clock = options.clock
    this.round = options.clock.mark()
    this.auditorLanes = run.auditorLanes ?? []
    this.laneId =
      options.laneId !== undefined
        ? options.laneId
        : this.auditorLanes.length > 0
          ? null
          : DEFAULT_LANE_ID
    this.roundId = options.roundId ?? options.viewer?.nextRoundId() ?? "round-0"
    for (const phase of run.continued ?? []) {
      if (phase.phase === "judge") continue
      const tag = phase.phase === "vet" ? phase.tag : undefined
      this.ran.set(slotKey(phase.phase, tag), {
        phase: phase.phase,
        ...(tag === undefined ? {} : { tag }),
        assistant: phase.assistant,
        launched: phase.launched ?? {
          model: phase.model,
          effort: phase.effort,
        },
        selection: { model: phase.model, effort: phase.effort },
        spent: phase.milliseconds,
        tokens: phase.tokens,
        peakContext: phase.peakContext,
        compactions: phase.compactions,
      })
    }
    for (const slot of run.continuedSlots ?? []) {
      this.ran.set(slot.key, slot.phase)
    }
    this.paths = run.paths
    this.files = (options.openFiles ?? openRunFiles)(this.paths)
    this.phase = {
      start: async (input, prompt) => this.start(input, prompt),
    }
    try {
      const started = `Started ${format(new Date(run.started), "yyyy-MM-dd'T'HH:mm:ss.SSSxxx")}`
      const texts =
        this.paths.markdown === null ? "" : `\nTexts: ${this.paths.markdown}`
      const opening = [run.title, run.openingNote, started].filter(
        (line) => line !== undefined,
      )
      this.transcribe(`# ${opening.join("\n\n")}\n`)
      // The heavy rule sits directly above the title so the run opening is
      // the first thing a reader sees after the previous run's closing rule.
      this.say(
        `\n${runRule}\n${opening.join("\n")}\nLog: ${this.paths.log}${texts}`,
      )
      for (const lane of this.auditorLanes) {
        this.emitAuditorLane(lane, "in-progress")
      }
      this.emit({
        type: "round-started",
        laneId: this.laneId,
        roundId: this.roundId,
        name: run.name,
        title: run.title,
        label: run.label ?? run.span ?? "round",
        target: run.target,
        spanLabel: run.span ?? "round",
        openingNote: run.openingNote ?? null,
        logPath: this.paths.log,
        markdownPath: this.paths.markdown,
        phases: run.phases.map(({ phase, tag, assistant, model }) => {
          const resolved = phaseSelection(model, run.releases[assistant])
          const { source } = phaseText(model, run.releases[assistant])
          return {
            slotKey: slotKey(phase, tag),
            phase,
            assistant,
            model: resolved.model,
            effort: resolved.effort,
            source,
          }
        }),
        stopAfter: run.stopAfter === true,
      })
      for (const kept of run.keptAudits ?? []) {
        const isMultiReport = kept.auditorIndex !== undefined
        const key = slotKey(
          "audit",
          isMultiReport ? String(kept.auditorIndex) : undefined,
        )
        const laneId =
          this.laneId === null && isMultiReport
            ? auditorLaneId(kept.auditorIndex)
            : this.laneId
        this.emit({
          type: "slot-kept",
          laneId,
          roundId: this.roundId,
          slotKey: key,
          phase: "audit",
          auditor: kept.auditorIndex ?? null,
          phaseGroupKey: slotPhaseGroupKey(
            "audit",
            key,
            this.laneId !== null && isMultiReport,
          ),
          assistant: kept.assistant,
          selection: {
            model: kept.model,
            effort: kept.effort,
            tag: kept.tag,
          },
          reportPath: kept.reportPath,
          outcome: kept.outcome,
        })
      }
      if (run.phases.length > 0) this.models(run.releases)
    } catch (error) {
      this.files.close()
      throw error
    }
  }

  message = async (
    text: string,
    level: ViewerNoticeLevel = "info",
  ): Promise<void> => {
    this.say(text)
    this.emit({
      type: "notice",
      laneId: this.laneId,
      roundId: this.roundId,
      slotKey: null,
      level,
      text,
    })
  }

  /**
   * Keep a text in the log alone and return the log's path, so the terminal
   * names where a long text is in place of printing it.
   */
  keep = async (text: string): Promise<string> => {
    this.files.log(text)
    return this.paths.log
  }

  /** Runner bookkeeping belongs in both records, without inventing an AI phase. */
  cleanCompletion(text: string): void {
    this.say(`[complete] ${text}`)
    this.transcribe(`## Clean completion\n\n${text}\n`)
    this.emit({
      type: "notice",
      laneId: this.laneId,
      roundId: this.roundId,
      slotKey: null,
      level: "info",
      text: `[complete] ${text}`,
    })
  }

  /** Emit a runner-written Markdown document (`watch`, split `design`/`pick`, `try-report`). */
  reportDocument(
    kind: ViewerReportKind,
    path: string | null,
    content: string,
    slotKey: string | null,
    grade?: ViewerWatchGrade,
  ): void {
    this.emit({
      type: "report",
      laneId: this.laneId,
      roundId: this.roundId,
      slotKey,
      kind,
      path,
      content,
      ...(grade === undefined ? {} : { grade }),
    })
  }

  watchDocument(
    document: string,
    path?: string,
    grade?: ViewerWatchGrade,
  ): void {
    if (grade !== undefined) {
      const line = `[watch] grade: ${grade}`
      this.files.log(line)
      this.options.terminal.write(line, `grade:${grade}`)
    }
    this.transcribe(`## Watch\n\n${document}\n`)
    this.options.terminal.write(document, "markdown")
    this.reportDocument("watch", path ?? null, document, "watch", grade)
  }
  /**
   * One piece of the runner's own work, shown the way a phase is: a start
   * line, a place in the live status line and an ending line with its time
   * and the outcome's word. Work that throws ends as `did not finish`.
   */
  step = async <T>(
    name: string,
    work: () => Promise<T>,
    outcome: (value: T) => string,
  ): Promise<T> => {
    const step: RunningStep = { name, started: this.clock.mark() }
    this.steps.add(step)
    this.say(`[${name}] starting`)
    if (this.options.viewer !== undefined) {
      this.emit({
        type: "slot-started",
        laneId: this.laneId,
        roundId: this.roundId,
        slotKey: name,
        phase: "step",
        auditor: null,
        phaseGroupKey: slotPhaseGroupKey("step", name),
        assistant: null,
        selection: null,
        mode: null,
        reportPath: null,
        clock: this.slotClock(step.started),
      })
    }
    this.watch()
    let ending = "did not finish"
    let threw = true
    try {
      const value = await work()
      ending = outcome(value)
      threw = false
      return value
    } finally {
      this.steps.delete(step)
      const slotMs = Math.max(0, Math.round(this.clock.elapsed(step.started)))
      this.say(`[${name}] ${elapsedText(slotMs)}  ${ending}`)
      if (this.options.viewer !== undefined) {
        this.emit({
          type: "slot-finished",
          laneId: this.laneId,
          roundId: this.roundId,
          slotKey: name,
          status: threw
            ? isInterruptedSignal(this.options.signal)
              ? "interrupted"
              : "failed"
            : ending === "failed"
              ? "failed"
              : "finished",
          reason: null,
          outcome: ending,
          tokens: [],
          clock: {
            slotMs,
            spanLabel: this.run.span ?? "round",
            spanMs: Math.max(0, Math.round(this.clock.elapsed(this.round))),
            runMs: Math.max(
              0,
              Math.round(this.clock.elapsed(this.clock.invocation)),
            ),
          },
        })
      }
      this.follow()
    }
  }

  /**
   * This run's own time and the invocation's, on a line that outlasts the
   * last stamp.
   */
  timeLine(): string {
    return `${this.run.name} time ${elapsedText(this.clock.elapsed(this.round))}, run time ${elapsedText(this.clock.elapsed(this.clock.invocation))}.`
  }

  /** A message that opens a new section of the run, set off the way a phase start is. */
  section = async (text: string): Promise<void> => {
    this.say(`\n${separator}\n${text}`)
    this.emit({
      type: "notice",
      laneId: this.laneId,
      roundId: this.roundId,
      slotKey: null,
      level: "section",
      text,
    })
  }
  warning = async (text: string): Promise<void> => {
    this.say(`Warning: ${text}`)
    this.emit({
      type: "notice",
      laneId: this.laneId,
      roundId: this.roundId,
      slotKey: null,
      level: "warning",
      text,
    })
  }

  models(releases: Record<Assistant, ModelReleases>): void {
    // Rows keep the run's phase order, with the vetters in panel order.
    // Each field reports what named it: an option, the phase's pin or the defaults.
    const rows = this.run.phases.map(({ phase, tag, assistant, model }) => ({
      phase: slotKey(phase, tag),
      assistant,
      ...phaseText(model, releases[assistant]),
    }))
    const width = (column: (row: (typeof rows)[number]) => string) =>
      Math.max(...rows.map((row) => column(row).length))
    const phaseWidth = width(({ phase }) => phase)
    const assistantWidth = width(({ assistant }) => assistant)
    const modelWidth = width(({ model }) => model)
    const effortWidth = width(({ effort }) => effort)
    const text = rows
      .map(
        ({ phase, assistant, model, effort, source }) =>
          `${phase.padEnd(phaseWidth)}  ${assistant.padEnd(assistantWidth)}  ${model.padEnd(modelWidth)} ${effort.padEnd(effortWidth)}  ${source}`,
      )
      .join("\n")
    this.say(text, "detail")
    // Fenced, so the column alignment survives markdown rendering.
    this.transcribe(`\`\`\`text\n${text}\n\`\`\`\n`)
  }

  /** Select which slot key's reported tag credits landed fix commits. */
  setCommitCredit(key: string): void {
    this.commitCredit = key
  }

  /**
   * Effective audit selection for a single-auditor round: the audit phase's
   * latest observed model and effort, falling back to the round's opening
   * auditor record before the audit reports.
   */
  auditSelection(): ModelSelection | null {
    const observed = this.ran.get(slotKey("audit"))?.selection
    if (observed !== undefined) return observed
    const opening = this.run.data?.auditor
    return opening === undefined
      ? null
      : { model: opening.model, effort: opening.effort }
  }

  /** Publish one auditor lane's review outcome as soon as that lane finishes. */
  setAuditorLaneStatus(
    auditorIndex: number,
    status: "finished" | "failed",
  ): void {
    const lane = this.auditorLanes.find(
      (candidate) => candidate.auditorIndex === auditorIndex,
    )
    if (lane === undefined) return
    const resolved: ViewerLaneStatus =
      status === "failed" && isInterruptedSignal(this.options.signal)
        ? "interrupted"
        : status
    this.auditorLaneStatuses.set(auditorIndex, resolved)
    this.emitAuditorLane(lane, resolved)
  }

  /** Publish a slot's summary line after the slot has finished (for example a settled fix). */
  setSlotOutcome(key: string, outcome: string): void {
    if (this.options.viewer === undefined) return
    this.emit({
      type: "slot-outcome",
      laneId: this.laneId,
      roundId: this.roundId,
      slotKey: key,
      outcome,
    })
  }

  /**
   * What the commit-msg hook stamps into a commit this run's work lands, read
   * when a child starts so it names only the phases that ran by then and times
   * only those that finished. A clean round that skipped the vet and the
   * rebuttal stamps neither.
   */
  commitStamps = (): ReturnType<typeof commitStamps> =>
    commitStamps(
      this.run.phases,
      this.ran,
      this.run.settings,
      this.run.series ?? null,
      this.commitCredit,
    )

  private emit(payload: ViewerEventPayload): void {
    this.options.viewer?.emit(payload)
  }

  private emitSlot(
    slot: ActiveSlot,
    payload:
      | { readonly type: "session"; readonly sessionId: string }
      | {
          readonly type: "model"
          readonly assistant: Assistant
          readonly selection: ViewerModelSelection
        }
      | { readonly type: "context"; readonly context: Context }
      | {
          readonly type: "tokens"
          readonly models: readonly ModelTokenUsage[]
        }
      | { readonly type: "compaction"; readonly count: number }
      | { readonly type: "text"; readonly text: string }
      | { readonly type: "diagnostic"; readonly text: string },
  ): void {
    if (this.options.viewer === undefined) return
    this.emit({
      ...payload,
      laneId: slot.laneId,
      roundId: this.roundId,
      slotKey: slot.key,
      clock: this.slotClock(slot.started),
    })
  }

  private slotClock(started: RunMark): SlotClock {
    return {
      slotMs: Math.max(0, Math.round(this.clock.elapsed(started))),
      spanLabel: this.run.span ?? "round",
      spanMs: Math.max(0, Math.round(this.clock.elapsed(this.round))),
      runMs: Math.max(0, Math.round(this.clock.elapsed(this.clock.invocation))),
    }
  }

  private say(text: string, kind: TerminalLineKind = "milestone"): void {
    this.files.log(text)
    this.options.terminal.write(text, kind)
  }

  private transcribe(text: string): void {
    this.files.markdown?.(text)
  }

  /** The three readings a stamp opens with: its own, this run's and the invocation's. */
  private readings(key: string, started: RunMark): string {
    return `\n[${key}] ${elapsedText(this.clock.elapsed(started))}  ${this.run.span ?? "round"} ${elapsedText(this.clock.elapsed(this.round))}  run ${elapsedText(this.clock.elapsed(this.clock.invocation))}`
  }

  private stamp(slot: ActiveSlot): string {
    const { key, started, context, statusTokens } = slot
    const measurement = contextText(context, changeSince(context, statusTokens))
    return `${this.readings(key, started)}${measurement ? `  ${measurement}` : ""}`
  }

  /** The invocations still running, which the live status line follows. */
  private running(): ActiveSlot[] {
    return [...this.active.values()].filter((slot) => slot.ended === null)
  }

  /** The live status line: one stamp per running invocation and runner step. */
  private status(): void {
    this.options.terminal.status(
      [
        ...this.running().map((slot) => this.stamp(slot)),
        ...[...this.steps].map(({ name, started }) =>
          this.readings(name, started),
        ),
      ].join(""),
    )
  }

  /** Show the live status line and keep it ticking while anything runs. */
  private watch(): void {
    this.status()
    if (this.timer === undefined) {
      this.timer = setInterval(() => this.status(), 1000)
      this.timer.unref()
    }
  }

  /** Written stamps chain: each reports the context added since the previous one. */
  private report(slot: ActiveSlot): string {
    const stamp = this.stamp(slot)
    if (slot.context !== null) slot.statusTokens = slot.context.tokens
    return stamp
  }

  private start(input: AssistantTurnInput, prompt: string): PhaseRecorder {
    this.clock.active()
    const started = this.clock.mark()
    // Vetter tags, report positions, designer positions and seed-build slots distinguish concurrent sessions.
    const tag =
      input.phase === "design" ||
      input.phase === "plan-design" ||
      (input.phase === "implement" && input.seedBuild === true)
        ? String(input.number)
        : input.phase === "vet"
          ? input.reportIndex !== undefined
            ? `${input.reportIndex} ${documentTag(input.arguments[1])}`
            : documentTag(input.arguments[1])
          : (input.phase === "audit" ||
                input.phase === "rebut" ||
                input.phase === "rule") &&
              input.reportIndex !== undefined
            ? String(input.reportIndex)
            : undefined
    const key = slotKey(input.phase, tag)
    const isMultiReport = multiReportPhase(input)
    const laneId =
      this.laneId === null && isMultiReport
        ? auditorLaneId(input.reportIndex)
        : this.laneId
    const phaseGroupKey = slotPhaseGroupKey(
      input.phase,
      key,
      this.laneId !== null && isMultiReport,
    )
    const slot: ActiveSlot = {
      input,
      key,
      laneId,
      started,
      context: null,
      previousToolMark: started,
      previousToolTokens: null,
      // A fresh session starts empty, so its first stamp reports the startup context.
      statusTokens: input.sessionId === null ? 0 : null,
      held: input.phase === "vet" || multiReportPhase(input) ? [] : null,
      ended: null,
    }
    this.active.set(key, slot)
    const earlier = input.sessionId === null ? undefined : this.ran.get(key)
    const initialSelection = phaseSelection(
      input.model,
      this.run.releases[input.assistant],
    )
    this.ran.set(key, {
      phase: input.phase,
      ...(tag === undefined ? {} : { tag }),
      assistant: input.assistant,
      launched: pinnedSelection(input.model),
      selection: initialSelection,
      spent: earlier?.spent ?? null,
      tokens: earlier?.tokens ?? [],
      peakContext: earlier?.peakContext ?? null,
      compactions: earlier?.compactions ?? 0,
    })
    const mode = this.mode(slot)
    const title =
      input.phase === this.run.phases[0]?.phase ? "" : `${this.run.title}\n`
    this.say(
      `\n${separator}\n${title}[${key}] starting ${input.assistant} (${mode})`,
    )
    this.files.log(`[${key}] prompt:\n${prompt}\n`)
    if (slot.held === null) this.heading(slot)
    if (this.options.viewer !== undefined) {
      this.emit({
        type: "slot-started",
        laneId: slot.laneId,
        roundId: this.roundId,
        slotKey: key,
        phase: input.phase,
        auditor: isMultiReport ? input.reportIndex : null,
        phaseGroupKey,
        assistant: input.assistant,
        selection: {
          ...initialSelection,
          tag: selectionTag(
            input.assistant,
            initialSelection.model,
            initialSelection.effort,
            this.run.settings,
          ),
        },
        mode,
        reportPath: slotReportPath(input),
        clock: this.slotClock(started),
      })
    }
    this.watch()
    return {
      observe: async (feedback) => this.observe(slot, feedback),
      finish: async (result, outcome = null) =>
        this.finishPhase(slot, result, outcome),
      release: (reason) => this.releasePhase(slot, reason),
    }
  }

  private mode(slot: ActiveSlot): "fresh" | "resumed" {
    return slot.input.sessionId === null ? "fresh" : "resumed"
  }

  /** The transcript heading that opens a phase's texts. */
  private heading(slot: ActiveSlot): void {
    if (transcribed(slot.input.phase))
      this.transcribe(
        `## ${slot.key} (${slot.input.assistant}, ${this.mode(slot)})\n`,
      )
  }

  /** Write one phase text to the terminal and its transcript when present. */
  private text(slot: ActiveSlot, text: string): void {
    if (transcribed(slot.input.phase)) this.transcribe(`${text}\n`)
    if (text.length > 0) this.options.terminal.write(text, "markdown")
  }

  /** Write a concurrent session's held texts together under its heading. */
  private flush(slot: ActiveSlot): void {
    if (slot.held === null) return
    this.heading(slot)
    if (slot.held.length === 0) return
    this.say(this.report(slot), "detail")
    for (const text of slot.held.splice(0)) this.text(slot, text)
  }

  private observe(slot: ActiveSlot, feedback: Feedback): void {
    const terminal = this.options.terminal
    const active = slot
    if (this.active.get(slot.key) !== slot || slot.ended !== null)
      throw new Error(
        `Phase feedback arrived after the ${slot.key} phase ended`,
      )
    this.clock.active()
    const prefix = `[${slot.key}]`
    const hasViewer = this.options.viewer !== undefined
    switch (feedback.type) {
      case "session":
        this.say(
          `${prefix} ${active.input.assistant} session ${feedback.sessionId}`,
          "detail",
        )
        if (feedback.sessionId.length > 0)
          this.emitSlot(slot, {
            type: "session",
            sessionId: feedback.sessionId,
          })
        break
      case "model": {
        const run = this.phaseRun(slot.key)
        this.ran.set(slot.key, {
          ...run,
          selection: feedback.selection,
        })
        this.say(
          `${prefix} ${active.input.assistant} ${modelText(feedback.selection)}`,
          "detail",
        )
        this.emitSlot(slot, {
          type: "model",
          assistant: active.input.assistant,
          selection: {
            ...feedback.selection,
            tag: reportedSelectionTag(
              active.input.assistant,
              feedback.selection,
              this.run.settings,
            ),
          },
        })
        const notice = modelChangeNotice(
          this.run.previousModels,
          active.input.phase,
          active.input.assistant,
          run.launched,
          feedback.selection,
        )
        if (notice !== null) {
          this.say(`Warning: ${notice}`)
          this.emit({
            type: "notice",
            laneId: slot.laneId,
            roundId: this.roundId,
            slotKey: slot.key,
            level: "warning",
            text: notice,
          })
        }
        break
      }
      case "context": {
        const run = this.phaseRun(slot.key)
        active.context = feedback
        this.ran.set(slot.key, {
          ...run,
          peakContext: fullerContext(run.peakContext, feedback),
        })
        this.emitSlot(slot, {
          type: "context",
          context: { tokens: feedback.tokens, window: feedback.window },
        })
        break
      }
      case "compaction": {
        const run = this.phaseRun(slot.key)
        const count = run.compactions + 1
        this.ran.set(slot.key, {
          ...run,
          compactions: count,
        })
        this.emitSlot(slot, { type: "compaction", count })
        if (
          run.compactions === 0 &&
          ["audit", "vet", "rebut", "merge", "rule", "fix"].includes(
            active.input.phase,
          )
        ) {
          const text = `The ${slot.key} phase compacted. Use a narrower scope instead of a larger context window.`
          this.say(`Warning: ${text}`)
          this.emit({
            type: "notice",
            laneId: slot.laneId,
            roundId: this.roundId,
            slotKey: slot.key,
            level: "warning",
            text,
          })
        }
        break
      }
      case "tokens": {
        const run = this.phaseRun(slot.key)
        const totals: readonly ModelTokenUsage[] =
          feedback.update.kind === "selected-model"
            ? [{ model: run.selection.model, ...feedback.update.tokens }]
            : feedback.update.models
        this.ran.set(slot.key, { ...run, tokens: totals })
        this.emitSlot(slot, { type: "tokens", models: [...totals] })
        break
      }
      case "text":
        if (feedback.text.length === 0) break
        this.emitSlot(slot, { type: "text", text: feedback.text })
        if (slot.held !== null) {
          slot.held.push(feedback.text)
          break
        }
        this.say(this.report(slot), "detail")
        this.text(slot, feedback.text)
        break
      case "diagnostic":
        this.say(`${prefix} ${feedback.text}`, "detail")
        this.emitSlot(slot, { type: "diagnostic", text: feedback.text })
        break
      case "structured-result": {
        const result =
          slot.input.phase === "plan-design"
            ? JSON.stringify(feedback.value, ["status", "reason"])
            : JSON.stringify(feedback.value)
        this.files.log(`${prefix} result: ${result}\n`)
        break
      }
      case "tool": {
        if (feedback.invocation !== null) {
          const stepElapsed = this.clock.elapsed(active.previousToolMark)
          const roundElapsed = this.clock.elapsed(this.round)
          const runElapsed = this.clock.elapsed(this.clock.invocation)
          const line = `${sideBySide(slot.input) ? `${prefix} ` : ""}${toolText(
            feedback.invocation,
            elapsedText(stepElapsed),
            elapsedText(roundElapsed),
            elapsedText(runElapsed),
            active.context,
            changeSince(active.context, active.previousToolTokens),
          )}`
          this.files.log(line)
          if (this.options.verbose)
            terminal?.write(line.slice(0, 160), "detail")
          if (hasViewer) {
            const invocation = feedback.invocation.replace(/[\r\n\t]/g, " ")
            if (invocation.length > 0) {
              this.emit({
                type: "tool",
                laneId: slot.laneId,
                roundId: this.roundId,
                slotKey: slot.key,
                invocation,
                stepMs: Math.max(0, Math.round(stepElapsed)),
                context:
                  active.context === null
                    ? null
                    : {
                        tokens: active.context.tokens,
                        window: active.context.window,
                      },
                contextDelta:
                  active.context !== null && active.previousToolTokens !== null
                    ? active.context.tokens - active.previousToolTokens
                    : null,
                clock: {
                  slotMs: Math.max(
                    0,
                    Math.round(this.clock.elapsed(slot.started)),
                  ),
                  spanLabel: this.run.span ?? "round",
                  spanMs: Math.max(0, Math.round(roundElapsed)),
                  runMs: Math.max(0, Math.round(runElapsed)),
                },
              })
            }
          }
          active.previousToolMark = this.clock.mark()
          active.previousToolTokens = active.context?.tokens ?? null
        }
        break
      }
    }
    this.status()
  }

  private finishPhase(
    slot: ActiveSlot,
    result: PhaseControlResult,
    outcome: string | null = null,
  ): void {
    if (this.active.get(slot.key) !== slot || slot.ended !== null)
      throw new Error("A phase finished without starting")
    this.flush(slot)
    this.say(this.end(slot))
    this.active.delete(slot.key)
    this.lastSlotKey = slot.key
    // The run's finish line owns the failure reason, session and resume command.
    this.say(`[${slot.key}] ${result.status}`)
    if (this.options.viewer !== undefined) {
      this.emit({
        type: "slot-finished",
        laneId: slot.laneId,
        roundId: this.roundId,
        slotKey: slot.key,
        status: result.status,
        reason: result.status === "failed" ? result.reason : null,
        outcome,
        tokens: [...this.phaseRun(slot.key).tokens],
        clock: this.slotClock(slot.started),
      })
    }
    this.follow()
  }

  /**
   * Stop timing one invocation: add its time to its phase record and return
   * its closing stamp with its tokens. Only memory changes, so an invocation
   * released without finishing keeps the time and tokens it spent.
   */
  private end(slot: ActiveSlot): string {
    const run = this.phaseRun(slot.key)
    this.ran.set(slot.key, {
      ...run,
      spent: (run.spent ?? 0) + this.clock.elapsed(slot.started),
    })
    return `${this.report(slot)}${tokenSuffix(run.tokens)}`
  }

  /** Stop following one invocation; one that never finished waits for the round's finish. */
  private releasePhase(slot: ActiveSlot, reason?: string): void {
    if (this.active.get(slot.key) === slot && slot.ended === null) {
      slot.ended = this.end(slot)
      this.lastSlotKey = slot.key
      if (this.options.viewer !== undefined) {
        const interrupted = isInterruptedSignal(this.options.signal)
        this.emit({
          type: "slot-finished",
          laneId: slot.laneId,
          roundId: this.roundId,
          slotKey: slot.key,
          status: interrupted ? "interrupted" : "failed",
          reason: interrupted ? null : (reason ?? null),
          outcome: null,
          tokens: [...this.phaseRun(slot.key).tokens],
          clock: this.slotClock(slot.started),
        })
      }
    }
    this.follow()
  }

  /** The live status keeps any invocation or runner step still running. */
  private follow(): void {
    if (this.running().length === 0 && this.steps.size === 0) this.release()
    else this.status()
  }

  get title(): string {
    return this.run.title
  }

  get target(): string {
    return this.run.target
  }

  /** Print the notice in place of the ruling's text; the chat explains the ruling. */
  beginRuling(ruling: WaitingRuling, rulingText: string | null): void {
    this.release()
    this.waitingRulingTarget = ruling.target
    this.say(
      `\n${separator}\n${waitingRulingText(ruling)}\n${rulingCommandsText(ruling.target)}\nThe run waits for that answer; Ctrl-C stops without one.`,
    )
    if (this.options.viewer !== undefined) {
      this.emit({
        type: "ruling-requested",
        laneId: this.laneId,
        roundId: this.roundId,
        slotKey: ruling.ruling === null ? null : this.lastSlotKey,
        ruling,
        rulingText: ruling.ruling === null ? null : rulingText,
      })
    }
    this.clock.active()
  }

  /** Say that the ruling dialog did not show; the notice already holds what the user needs. */
  dialogFailed(reason: string): void {
    const text = `The ruling dialog did not show: ${reason}`
    this.say(text)
    this.emit({
      type: "notice",
      laneId: this.laneId,
      roundId: this.roundId,
      slotKey: null,
      level: "warning",
      text,
    })
  }

  /**
   * Record the user's answer. A choice is stored nowhere else, so the
   * transcript and the log keep it beside the winners and the reply.
   */
  endRuling(answer: RulingInput | null): void {
    this.clock.awaited()
    const target = this.waitingRulingTarget ?? this.run.target
    this.waitingRulingTarget = null
    const text = answer === null ? null : rulingAnswerText(answer)
    if (text !== null) {
      this.files.log(`[ruling] User answer:\n${text}`)
      this.transcribe(`## User ruling\n\n${text}\n`)
    }
    this.emit({
      type: "ruling-answered",
      laneId: this.laneId,
      roundId: this.roundId,
      target,
      answered: answer !== null,
      summary: text,
    })
  }

  /** Publish the settled account (and any admitted chain watch) before later phases read this round. */
  writeSettledRound(
    commits: readonly RoundData["commits"][number][],
    account: RoundAccount,
    multiFile?: MultiFileRoundState,
    storedWatch: StoredWatchResult | null = null,
  ): void {
    if (this.run.multiFileData !== undefined) {
      if (multiFile === undefined)
        throw new Error(
          "A multi-auditor round settled without its multi-report account",
        )
      this.writeMultiFileRoundData("in-progress", multiFile, null, storedWatch)
      return
    }
    this.writeRoundData("in-progress", commits, account, null, storedWatch)
  }

  finish(result: RoundResult | CloseResult, signal?: AbortSignal): void {
    // An invocation that never finished keeps the time it spent; its texts
    // and closing stamp precede the run's final line.
    const unfinished = [...this.active.values()].map((slot) => ({
      slot,
      wasOpen: slot.ended === null,
      stamp: slot.ended ?? this.end(slot),
    }))
    this.active.clear()
    const roundStatus: RoundData["status"] =
      result.status === "finished"
        ? "finished"
        : result.status === "awaiting-ruling"
          ? "awaiting-ruling"
          : isInterruptedSignal(signal)
            ? "interrupted"
            : "failed"
    const storedWatch =
      "storedWatch" in result ? (result.storedWatch ?? null) : null
    if (this.run.data !== undefined) {
      if (!("commits" in result))
        throw new Error("A round ended without its landed commit account")
      this.writeRoundData(
        roundStatus,
        result.commits,
        result.account,
        result.status === "finished" ? result.decision : null,
        storedWatch,
      )
    }
    if (this.run.multiFileData !== undefined) {
      if (!("multiFile" in result) || result.multiFile === undefined)
        throw new Error(
          "A multi-auditor round ended without its multi-report account",
        )
      this.writeMultiFileRoundData(
        roundStatus,
        result.multiFile,
        result.status === "finished" ? result.decision : null,
        storedWatch,
      )
    }
    this.release()
    for (const { slot, wasOpen, stamp } of unfinished) {
      this.flush(slot)
      this.say(stamp)
      if (wasOpen && this.options.viewer !== undefined) {
        this.emit({
          type: "slot-finished",
          laneId: slot.laneId,
          roundId: this.roundId,
          slotKey: slot.key,
          status: roundStatus === "interrupted" ? "interrupted" : "failed",
          reason: result.status === "failed" ? result.reason : null,
          outcome: null,
          tokens: [...this.phaseRun(slot.key).tokens],
          clock: this.slotClock(slot.started),
        })
      }
    }
    if (result.status === "finished") {
      const text = `${this.run.name} finished.`
      this.say(text)
      this.emit({
        type: "notice",
        laneId: this.laneId,
        roundId: this.roundId,
        slotKey: null,
        level: "info",
        text,
      })
    } else {
      const failure =
        result.status === "failed"
          ? `\n[${result.phase}] failed: ${result.reason}`
          : null
      if (failure !== null) this.transcribe(`${failure}\n`)
      const outcome =
        failure ?? "Stopped without a ruling. The round files are retained."
      const session = `Session: ${result.sessionId ?? "unavailable"}`
      const recovery = this.recoveryText(result)
      const text = [outcome, session, recovery]
        .filter((line) => line !== null)
        .join("\n")
      this.say(text)
      this.emit({
        type: "notice",
        laneId: this.laneId,
        roundId: this.roundId,
        slotKey: null,
        level: "warning",
        text,
      })
    }
    // The closing rule pairs with the opening one, so the chain's messages
    // between rounds sit outside both boxes.
    this.say(runRule)
    if ("commits" in result) {
      const fallback: ViewerLaneStatus =
        result.status === "finished" || result.status === "awaiting-ruling"
          ? "finished"
          : isInterruptedSignal(signal)
            ? "interrupted"
            : "failed"
      for (const lane of this.auditorLanes) {
        const settled = this.auditorLaneStatuses.get(lane.auditorIndex)
        if (settled === "finished" || settled === "interrupted") continue
        if (settled === "failed") {
          if (isInterruptedSignal(signal)) {
            this.auditorLaneStatuses.set(lane.auditorIndex, "interrupted")
            this.emitAuditorLane(lane, "interrupted")
          }
          continue
        }
        this.auditorLaneStatuses.set(lane.auditorIndex, fallback)
        this.emitAuditorLane(lane, fallback)
      }
    }
  }

  private emitAuditorLane(
    lane: AuditorLaneDescriptor,
    status: ViewerLaneStatus,
  ): void {
    if (this.options.viewer === undefined) {
      return
    }
    const observed = this.ran.get(
      slotKey("audit", String(lane.auditorIndex)),
    )?.selection
    const model = observed?.model ?? lane.model
    const effort = observed !== undefined ? observed.effort : lane.effort
    this.emit({
      type: "lane-updated",
      laneId: auditorLaneId(lane.auditorIndex),
      roundId: this.roundId,
      kind: "auditor",
      index: lane.auditorIndex,
      label: `Auditor ${lane.auditorIndex}`,
      assistant: lane.assistant,
      model,
      effort,
      worktreePath: null,
      status,
    })
  }

  /**
   * Record where a viewer stop-after-round request ended a range run after this
   * finished implementation round, on the entry that owns its series answer.
   */
  recordRequestedStop(mark: RequestedStop): void {
    const saved = this.finishedImplementationRound
    if (saved === null) {
      if (this.run.data === undefined && this.run.multiFileData === undefined)
        return
      throw new Error(
        "Cannot record a requested stop without a finished answered implementation round",
      )
    }
    const answered = saved.entries.filter((entry) => entry.judge !== null)
    if (answered.length !== 1)
      throw new Error(
        "Cannot record a requested stop without a single answer-owning entry",
      )
    const updated: readonly ImplementationRoundEntry[] = saved.entries.map(
      (entry) =>
        entry.judge !== null ? { ...entry, requestedStop: mark } : entry,
    )
    writeRoundEntries(saved.path, updated)
    this.finishedImplementationRound = { path: saved.path, entries: updated }
  }

  /**
   * What a failed or stopped run prints after its outcome. A round names the
   * command that continues it, because a resumed phase session cannot finish
   * the round: only the runner saves the reports and stores the entry. A close
   * names its assistant recovery command when its session is known.
   */
  recoveryText(
    result:
      | Extract<RoundResult, { readonly status: "awaiting-ruling" | "failed" }>
      | Extract<CloseResult, { readonly status: "failed" }>,
  ): string | null {
    if ("commits" in result) {
      if (this.run.rerun === undefined)
        throw new Error("A round run names no command that continues it")
      return `Rerun: ${this.run.rerun}`
    }
    return result.sessionId === null
      ? null
      : `Resume: ${recoveryCommand({ ...result, sessionId: result.sessionId })}`
  }

  release(): void {
    clearInterval(this.timer)
    this.timer = undefined
    this.options.terminal.clear()
  }

  close(): void {
    try {
      for (const slot of this.active.values()) {
        if (slot.ended === null) this.releasePhase(slot)
      }
      this.active.clear()
      this.release()
    } finally {
      this.files.close()
    }
  }

  private phaseRun(key: string): RanPhase {
    const run = this.ran.get(key)
    if (run === undefined)
      throw new Error("Phase feedback arrived before its phase started")
    return run
  }

  private phaseMeasurement(key: string, ran: RanPhase) {
    const entry = this.run.phases.find(
      (candidate) => slotKey(candidate.phase, candidate.tag) === key,
    )
    const assistant = ran.assistant ?? entry?.assistant
    if (assistant === undefined)
      throw new Error(`Run data has no ${key} phase owner`)
    return {
      assistant,
      model: ran.selection.model,
      effort: ran.selection.effort,
      launched: ran.launched,
      milliseconds: Math.round(ran.spent as number),
      tokens: [...ran.tokens],
      peakContext: ran.peakContext,
      compactions: ran.compactions,
    }
  }

  private writeMultiFileRoundData(
    status: RoundData["status"],
    multiFile: MultiFileRoundState,
    decision: ComputedSeriesAnswer | SeriesAnswer | null,
    storedWatch: StoredWatchResult | null = null,
  ): void {
    this.finishedImplementationRound = null
    const config = this.run.multiFileData
    if (config === undefined) return
    const storedDecision = storedSeriesAnswer(decision)
    const isFile = "source" in config
    const mergeOwnsAnswer =
      !isFile && multiFile.merge !== null && multiFile.merge.written
    const soleFixIndex =
      isFile || mergeOwnsAnswer
        ? null
        : (multiFile.reports.find((report) => report.ownsFix)?.auditorIndex ??
          null)
    const firstReportIndex = multiFile.reports[0]?.auditorIndex ?? null
    const answerLaneIndex =
      isFile || mergeOwnsAnswer ? null : (soleFixIndex ?? firstReportIndex)
    const entries: RoundEntry[] = []
    for (const report of multiFile.reports) {
      const reportConfig = config.reports.find(
        (candidate) => candidate.auditorIndex === report.auditorIndex,
      )
      if (reportConfig === undefined)
        throw new Error(
          `Multi-auditor round has no config for auditor ${report.auditorIndex}`,
        )
      const auditKey = slotKey("audit", String(report.auditorIndex))
      const vetPrefix = `vet ${report.auditorIndex} `
      const rebutKey = slotKey("rebut", String(report.auditorIndex))
      const ruleKey = slotKey("rule", String(report.auditorIndex))
      const auditor = this.ran.get(auditKey)?.selection ?? reportConfig.auditor
      const phases: RoundData["phases"] = [...this.ran].flatMap(
        ([key, ran]): RoundData["phases"] => {
          if (ran.spent === null) return []
          if (key === auditKey)
            return [{ phase: "audit", ...this.phaseMeasurement(key, ran) }]
          if (key.startsWith(vetPrefix))
            return [
              {
                phase: "vet",
                tag: key.slice(vetPrefix.length),
                ...this.phaseMeasurement(key, ran),
              },
            ]
          if (key === rebutKey)
            return [{ phase: "rebut", ...this.phaseMeasurement(key, ran) }]
          if (key === ruleKey)
            return [{ phase: "rule", ...this.phaseMeasurement(key, ran) }]
          if (multiFile.merge === null && report.ownsFix && key === "fix")
            return [{ phase: "fix", ...this.phaseMeasurement(key, ran) }]
          if (multiFile.merge === null && report.ownsFix && key === "watch")
            return [{ phase: "watch", ...this.phaseMeasurement(key, ran) }]
          return []
        },
      )
      const ownsAnswer = !isFile && report.auditorIndex === answerLaneIndex
      const common = {
        target: config.target,
        round: config.round,
        tag: report.tag,
        started: config.started,
        status,
        settings: reportConfig.settings,
        auditor: {
          ...reportConfig.auditor,
          model: auditor.model,
          effort: auditor.effort,
        },
        phases,
        ...(report.account.reports === undefined
          ? {}
          : {
              reports: {
                ...report.account.reports,
                vets: [...report.account.reports.vets],
              },
            }),
        commits: [...report.commits],
        findings: [...report.account.findings],
        auditorIndex: report.auditorIndex,
        ...(ownsAnswer && config.pool !== undefined
          ? { pool: [...config.pool] }
          : {}),
        judge: ownsAnswer ? storedDecision : null,
      }
      if ("phase" in config) {
        const entry: PlanningRoundData = {
          ...common,
          phase: config.phase,
          settling: report.account.settling,
          ...(config.deferrals === undefined
            ? {}
            : { deferrals: [...config.deferrals] }),
        }
        entries.push(entry)
      } else if ("scope" in config) {
        const entry: ImplementationRoundData = {
          ...common,
          scope: config.scope,
          judgedRepos: [...report.account.judgedRepos],
          ...(config.deferrals === undefined
            ? {}
            : { deferrals: [...config.deferrals] }),
        }
        entries.push(entry)
      } else if ("source" in config) {
        const entry: FileAuditRoundData = {
          ...common,
          source: config.source,
          judgedRepos: [...report.account.judgedRepos],
          ...(config.knownSeeds === undefined
            ? {}
            : { knownSeeds: [...config.knownSeeds] }),
        }
        entries.push(entry)
      } else {
        const entry: CommitRoundData = {
          ...common,
          originalGroups: config.originalGroups.map(
            ({ repository, commits, startingHead }) => ({
              repository,
              commits: [...commits],
              startingHead,
            }),
          ),
          groups: config.groups.map((group) => ({
            repository: group.repository,
            commits: [...group.commits],
            startingHead: group.startingHead,
            ...(group.references === undefined
              ? {}
              : { references: [...group.references] }),
          })),
          judgedRepos: [...report.account.judgedRepos],
          ...(multiFile.merge === null && report.ownsFix && storedWatch !== null
            ? { watch: storedWatch }
            : {}),
        }
        entries.push(entry)
      }
    }
    if (multiFile.merge !== null) {
      const merger = this.ran.get("merge")?.selection ?? config.merge.merger
      const commonMerge = {
        entryKind: "merge" as const,
        target: config.target,
        round: config.round,
        tag: multiFile.merge.tag,
        started: config.started,
        status,
        settings: config.merge.settings,
        merger: {
          ...config.merge.merger,
          model: merger.model,
          effort: merger.effort,
        },
        reports: { merge: multiFile.merge.written },
        groups: [...multiFile.merge.groups],
        findings: [...multiFile.merge.findings],
        commits: [...multiFile.merge.commits],
      }
      if ("phase" in config) {
        const entry: PlanningMergeRoundData = {
          ...commonMerge,
          phase: config.phase,
          settling: multiFile.merge.settling ?? "",
          phases: this.mergeEntryPhases(true),
          ...(mergeOwnsAnswer && config.pool !== undefined
            ? { pool: [...config.pool] }
            : {}),
          judge: mergeOwnsAnswer ? storedDecision : null,
        }
        entries.push(entry)
      } else if ("scope" in config) {
        const entry: ImplementationMergeRoundData = {
          ...commonMerge,
          scope: config.scope,
          judgedRepos: [...multiFile.merge.judgedRepos],
          phases: this.mergeEntryPhases(true),
          ...(mergeOwnsAnswer && config.pool !== undefined
            ? { pool: [...config.pool] }
            : {}),
          judge: mergeOwnsAnswer ? storedDecision : null,
        }
        entries.push(entry)
      } else if ("source" in config) {
        const entry: FileAuditMergeRoundData = {
          ...commonMerge,
          source: config.source,
          judgedRepos: [...multiFile.merge.judgedRepos],
          phases: this.mergeEntryPhases(false),
          judge: null,
        }
        entries.push(entry)
      } else {
        const entry: CommitMergeRoundData = {
          ...commonMerge,
          judgedRepos: [...multiFile.merge.judgedRepos],
          phases: this.mergeEntryPhases(true),
          ...(mergeOwnsAnswer && config.pool !== undefined
            ? { pool: [...config.pool] }
            : {}),
          judge: mergeOwnsAnswer ? storedDecision : null,
          ...(multiFile.merge.written && storedWatch !== null
            ? { watch: storedWatch }
            : {}),
        }
        entries.push(entry)
      }
    }
    writeRoundEntries(config.path, entries)
    if ("scope" in config && status === "finished" && storedDecision !== null) {
      const implementationEntries = entries.filter(
        (entry): entry is ImplementationRoundEntry => "scope" in entry,
      )
      if (implementationEntries.length === entries.length)
        this.finishedImplementationRound = {
          path: config.path,
          entries: implementationEntries,
        }
    }
  }

  private mergeEntryPhases(includeWatch: true): PlanningMergeRoundData["phases"]
  private mergeEntryPhases(
    includeWatch: false,
  ): FileAuditMergeRoundData["phases"]
  private mergeEntryPhases(
    includeWatch: boolean,
  ): PlanningMergeRoundData["phases"] {
    return [...this.ran].flatMap(
      ([key, ran]): PlanningMergeRoundData["phases"] => {
        if (ran.spent === null) return []
        if (key === "merge" || key === "fix")
          return [{ phase: key, ...this.phaseMeasurement(key, ran) }]
        if (includeWatch && key === "watch")
          return [{ phase: key, ...this.phaseMeasurement(key, ran) }]
        return []
      },
    )
  }

  private writeRoundData(
    status: RoundData["status"],
    commits: readonly RoundData["commits"][number][],
    account: RoundAccount,
    decision: ComputedSeriesAnswer | SeriesAnswer | null,
    storedWatch: StoredWatchResult | null = null,
  ): void {
    this.finishedImplementationRound = null
    const data = this.run.data
    if (data === undefined) return
    const auditor = this.auditSelection() ?? data.auditor
    const storedDecision = storedSeriesAnswer(decision)
    const base = {
      target: data.target,
      round: data.round,
      tag: data.tag,
      started: data.started,
      status,
      settings: data.settings,
      auditor: {
        ...data.auditor,
        model: auditor.model,
        effort: auditor.effort,
      },
      phases: [...this.ran].flatMap(([key, ran]) => {
        const { phase, tag } = ran
        if (
          phase === "close" ||
          phase === "implement" ||
          phase === "design" ||
          phase === "pick" ||
          phase === "plan-design" ||
          phase === "plan-pick" ||
          phase === "try-report" ||
          ran.spent === null
        )
          return []
        return [
          {
            ...(phase === "vet" ? { phase, tag: tag as string } : { phase }),
            ...this.phaseMeasurement(key, ran),
          },
        ]
      }),
      commits: [...commits],
      findings: [...account.findings],
      ...(account.reports === undefined
        ? {}
        : { reports: { ...account.reports, vets: [...account.reports.vets] } }),
      ...(data.pool === undefined ? {} : { pool: [...data.pool] }),
      judge: storedDecision,
    }
    if ("phase" in data) {
      writeRoundData(data.path, {
        ...base,
        phase: data.phase,
        settling: account.settling,
        ...(data.deferrals === undefined
          ? {}
          : { deferrals: [...data.deferrals] }),
        ...(data.openedSeriesScope === undefined
          ? {}
          : { openedSeriesScope: data.openedSeriesScope }),
      })
    } else if ("scope" in data) {
      const entry: SingleRoundData<ImplementationRoundData> = {
        ...base,
        scope: data.scope,
        judgedRepos: [...account.judgedRepos],
        ...(data.deferrals === undefined
          ? {}
          : { deferrals: [...data.deferrals] }),
      }
      writeRoundData(data.path, entry)
      if (status === "finished" && storedDecision !== null)
        this.finishedImplementationRound = { path: data.path, entries: [entry] }
    } else if ("source" in data) {
      writeRoundData(data.path, {
        ...base,
        source: data.source,
        judgedRepos: [...account.judgedRepos],
        ...(data.knownSeeds === undefined
          ? {}
          : { knownSeeds: [...data.knownSeeds] }),
      })
    } else {
      writeRoundData(data.path, {
        ...base,
        originalGroups: data.originalGroups.map(
          ({ repository, commits, startingHead }) => ({
            repository,
            commits: [...commits],
            startingHead,
          }),
        ),
        groups: data.groups.map((group) => ({
          repository: group.repository,
          commits: [...group.commits],
          startingHead: group.startingHead,
          ...(group.references === undefined
            ? {}
            : { references: [...group.references] }),
        })),
        judgedRepos: [...account.judgedRepos],
        ...(storedWatch === null ? {} : { watch: storedWatch }),
      })
    }
  }
}

function isAuditorArray(
  value: ComputedSeriesAnswer["answer"] | SeriesAnswer["answer"],
): value is readonly [Auditor, ...Auditor[]] | Auditor[] {
  return Array.isArray(value)
}

function storedSeriesAnswer(
  decision: ComputedSeriesAnswer | SeriesAnswer | null,
): SeriesAnswer | null {
  if (decision === null) return null
  return {
    answer: isAuditorArray(decision.answer)
      ? [...decision.answer]
      : decision.answer,
    reason: decision.reason,
  }
}

function fullerContext(current: Context | null, next: Context): Context {
  const measurement = { tokens: next.tokens, window: next.window }
  if (current === null || next.tokens > current.tokens) return measurement
  if (
    next.tokens === current.tokens &&
    current.window === null &&
    next.window !== null
  )
    return measurement
  return current
}

function changeSince(context: Context | null, baseline: number | null): string {
  return context === null ? "--" : contextChange(context, baseline)
}

function tokenSuffix(tokens: readonly ModelTokenUsage[]): string {
  const text = phaseTokenText(tokens)
  return text.length === 0 ? "" : `  tokens  ${text}`
}
