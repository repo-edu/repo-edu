import { format } from "date-fns"
import type { CloseResult } from "./close.js"
import { commitStamps } from "./commit-stamps.js"
import type {
  Feedback,
  ModelReleases,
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
  FileAuditMergeRoundData,
  FileAuditRoundData,
  FileAuditRoundEntry,
  ModelTokenUsage,
  RoundAccount,
  RoundData,
  SeriesAnswer,
} from "./round-data.js"
import {
  writeFileAuditRoundEntries,
  writeRoundData,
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
import type { Assistant } from "./selection.js"
import type { Auditor, RoundSettings } from "./settings.js"
import type { Terminal } from "./terminal.js"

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
}

/** Metadata needed to publish a multi-auditor file round's report and merge entries. */
export type MultiFileRoundDataConfig = {
  readonly path: string
  readonly target: string
  readonly round: number
  readonly source: string
  readonly started: string
  readonly knownSeeds?: readonly KnownFileAuditSeed[]
  readonly reports: readonly {
    readonly auditorIndex: number
    readonly tag: string
    readonly settings: RoundData["settings"]
    readonly auditor: RoundData["auditor"]
  }[]
  readonly merge: {
    readonly tag: string
    readonly settings: FileAuditMergeRoundData["settings"]
    readonly merger: FileAuditMergeRoundData["merger"]
  }
}

/** One restored phase slot for a continued multi-auditor file round. */
export type ContinuedSlot = {
  readonly key: string
  readonly phase: RanPhase
}

/** What one command run is called, which phases it runs and where it records. */
export type Run = {
  readonly settings: RoundSettings
  /** The run's kind, as the terminal names it when it ends. */
  readonly name: string
  readonly title: string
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
  /** Present for multi-auditor file rounds, which write one entry per report plus an optional merge entry. */
  readonly multiFileData?: MultiFileRoundDataConfig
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

/** Multi-auditor file rounds run each auditor's audit, vet and rebuttal side by side. */
function multiReportPhase(input: AssistantTurnInput): boolean {
  return (
    (input.phase === "audit" ||
      input.phase === "vet" ||
      input.phase === "rebut") &&
    input.reportIndex !== undefined
  )
}

/** Vetters, designers, seed builds and parallel file-audit readers run side by side. */
function sideBySide(input: AssistantTurnInput): boolean {
  return (
    input.phase === "vet" ||
    input.phase === "design" ||
    (input.phase === "implement" && input.seedBuild === true) ||
    multiReportPhase(input)
  )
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
  private readonly files: RunFiles
  private readonly clock: RunClock
  /** Where this round's reading counts from: the output's construction. */
  private readonly round: RunMark
  /** Running invocations by slot key. */
  private readonly active = new Map<string, ActiveSlot>()
  /** The runner's own running steps, which the live status line follows too. */
  private readonly steps = new Set<RunningStep>()
  private timer: ReturnType<typeof setInterval> | undefined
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

  constructor(
    private readonly run: R,
    private readonly options: OutputOptions,
  ) {
    this.clock = options.clock
    this.round = options.clock.mark()
    for (const phase of run.continued ?? []) {
      if (phase.phase === "judge") continue
      const tag = phase.phase === "vet" ? phase.tag : undefined
      this.ran.set(slotKey(phase.phase, tag), {
        phase: phase.phase,
        ...(tag === undefined ? {} : { tag }),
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
      if (run.phases.length > 0) this.models(run.releases)
    } catch (error) {
      this.files.close()
      throw error
    }
  }

  message = async (text: string): Promise<void> => {
    this.say(text)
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
  }

  watchDocument(document: string): void {
    this.transcribe(`## Watch\n\n${document}\n`)
    this.options.terminal.write(document, "markdown")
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
    this.watch()
    let ending = "did not finish"
    try {
      const value = await work()
      ending = outcome(value)
      return value
    } finally {
      this.steps.delete(step)
      this.say(
        `[${name}] ${elapsedText(this.clock.elapsed(step.started))}  ${ending}`,
      )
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
  }
  warning = async (text: string): Promise<void> => {
    this.say(`Warning: ${text}`)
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
    this.say(text)
    // Fenced, so the column alignment survives markdown rendering.
    this.transcribe(`\`\`\`text\n${text}\n\`\`\`\n`)
  }

  /** Select which slot key's reported tag credits landed fix commits. */
  setCommitCredit(key: string): void {
    this.commitCredit = key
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

  private say(text: string): void {
    this.files.log(text)
    this.options.terminal.write(text)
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
      (input.phase === "implement" && input.seedBuild === true)
        ? String(input.number)
        : input.phase === "vet"
          ? input.reportIndex !== undefined
            ? `${input.reportIndex} ${documentTag(input.arguments[1])}`
            : documentTag(input.arguments[1])
          : (input.phase === "audit" || input.phase === "rebut") &&
              input.reportIndex !== undefined
            ? String(input.reportIndex)
            : undefined
    const key = slotKey(input.phase, tag)
    const slot: ActiveSlot = {
      input,
      key,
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
    this.ran.set(key, {
      phase: input.phase,
      ...(tag === undefined ? {} : { tag }),
      launched: pinnedSelection(input.model),
      selection: phaseSelection(
        input.model,
        this.run.releases[input.assistant],
      ),
      spent: earlier?.spent ?? null,
      tokens: earlier?.tokens ?? [],
      peakContext: earlier?.peakContext ?? null,
      compactions: earlier?.compactions ?? 0,
    })
    const title =
      input.phase === this.run.phases[0]?.phase ? "" : `${this.run.title}\n`
    this.say(
      `\n${separator}\n${title}[${key}] starting ${input.assistant} (${this.mode(slot)})`,
    )
    this.files.log(`[${key}] prompt:\n${prompt}\n`)
    if (slot.held === null) this.heading(slot)
    this.watch()
    return {
      observe: async (feedback) => this.observe(slot, feedback),
      finish: async (result) => this.finishPhase(slot, result),
      release: () => this.releasePhase(slot),
    }
  }

  private mode(slot: ActiveSlot): string {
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
    this.say(this.report(slot))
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
    switch (feedback.type) {
      case "session":
        this.say(
          `${prefix} ${active.input.assistant} session ${feedback.sessionId}`,
        )
        break
      case "model": {
        const run = this.phaseRun(slot.key)
        this.ran.set(slot.key, {
          ...run,
          selection: feedback.selection,
        })
        this.say(
          `${prefix} ${active.input.assistant} ${modelText(feedback.selection)}`,
        )
        const notice = modelChangeNotice(
          this.run.previousModels,
          active.input.phase,
          active.input.assistant,
          run.launched,
          feedback.selection,
        )
        if (notice !== null) this.say(`Warning: ${notice}`)
        break
      }
      case "context": {
        const run = this.phaseRun(slot.key)
        active.context = feedback
        this.ran.set(slot.key, {
          ...run,
          peakContext: fullerContext(run.peakContext, feedback),
        })
        break
      }
      case "compaction": {
        const run = this.phaseRun(slot.key)
        this.ran.set(slot.key, {
          ...run,
          compactions: run.compactions + 1,
        })
        if (
          run.compactions === 0 &&
          ["audit", "vet", "rebut", "merge", "rule", "fix"].includes(
            active.input.phase,
          )
        )
          this.say(
            `Warning: The ${slot.key} phase compacted. Use a narrower scope instead of a larger context window.`,
          )
        break
      }
      case "tokens": {
        const run = this.phaseRun(slot.key)
        const totals: readonly ModelTokenUsage[] =
          feedback.update.kind === "selected-model"
            ? [{ model: run.selection.model, ...feedback.update.tokens }]
            : feedback.update.models
        this.ran.set(slot.key, { ...run, tokens: totals })
        break
      }
      case "text":
        if (feedback.text.length === 0) break
        if (slot.held !== null) {
          slot.held.push(feedback.text)
          break
        }
        this.say(this.report(slot))
        this.text(slot, feedback.text)
        break
      case "diagnostic":
        this.say(`${prefix} ${feedback.text}`)
        break
      case "structured-result":
        this.files.log(`${prefix} result: ${JSON.stringify(feedback.value)}\n`)
        break
      case "tool": {
        if (feedback.invocation !== null) {
          const line = `${sideBySide(slot.input) ? `${prefix} ` : ""}${toolText(
            feedback.invocation,
            elapsedText(this.clock.elapsed(active.previousToolMark)),
            elapsedText(this.clock.elapsed(this.round)),
            elapsedText(this.clock.elapsed(this.clock.invocation)),
            active.context,
            changeSince(active.context, active.previousToolTokens),
          )}`
          this.files.log(line)
          if (this.options.verbose) terminal?.write(line.slice(0, 160))
          active.previousToolMark = this.clock.mark()
          active.previousToolTokens = active.context?.tokens ?? null
        }
        break
      }
    }
    this.status()
  }

  private finishPhase(slot: ActiveSlot, result: PhaseControlResult): void {
    if (this.active.get(slot.key) !== slot || slot.ended !== null)
      throw new Error("A phase finished without starting")
    this.flush(slot)
    this.say(this.end(slot))
    this.active.delete(slot.key)
    // The run's finish line owns the failure reason, session and resume command.
    this.say(`[${slot.key}] ${result.status}`)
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
  private releasePhase(slot: ActiveSlot): void {
    if (this.active.get(slot.key) === slot && slot.ended === null)
      slot.ended = this.end(slot)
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
  beginRuling(ruling: WaitingRuling): void {
    this.release()
    this.say(
      `\n${separator}\n${waitingRulingText(ruling)}\n${rulingCommandsText(ruling.target)}\nThe run waits for that answer; Ctrl-C stops without one.`,
    )
    this.clock.active()
  }

  /** Say that the ruling dialog did not show; the notice already holds what the user needs. */
  dialogFailed(reason: string): void {
    this.say(`The ruling dialog did not show: ${reason}`)
  }

  /**
   * Record the user's answer. A choice is stored nowhere else, so the
   * transcript and the log keep it beside the winners and the reply.
   */
  endRuling(answer: RulingInput | null): void {
    this.clock.awaited()
    if (answer === null) return
    const text = rulingAnswerText(answer)
    this.files.log(`[ruling] User answer:\n${text}`)
    this.transcribe(`## User ruling\n\n${text}\n`)
  }

  /** Publish the settled account before the watch and series rules read this round. */
  writeSettledRound(
    commits: readonly RoundData["commits"][number][],
    account: RoundAccount,
  ): void {
    this.writeRoundData("in-progress", commits, account, null)
  }

  finish(result: RoundResult | CloseResult, signal?: AbortSignal): void {
    // An invocation that never finished keeps the time it spent; its texts
    // and closing stamp precede the run's final line.
    const unfinished = [...this.active.values()].map((slot) => ({
      slot,
      stamp: slot.ended ?? this.end(slot),
    }))
    this.active.clear()
    const roundStatus: RoundData["status"] =
      result.status === "finished"
        ? "finished"
        : result.status === "awaiting-ruling"
          ? "awaiting-ruling"
          : signal?.aborted === true &&
              signal.reason instanceof Error &&
              signal.reason.message === "Interrupted"
            ? "interrupted"
            : "failed"
    if (this.run.data !== undefined) {
      if (!("commits" in result))
        throw new Error("A round ended without its landed commit account")
      this.writeRoundData(
        roundStatus,
        result.commits,
        result.account,
        result.status === "finished" ? result.decision : null,
      )
    }
    if (this.run.multiFileData !== undefined) {
      if (!("multiFile" in result) || result.multiFile === undefined)
        throw new Error(
          "A multi-auditor file round ended without its multi-report account",
        )
      this.writeMultiFileRoundData(roundStatus, result.multiFile)
    }
    this.release()
    for (const { slot, stamp } of unfinished) {
      this.flush(slot)
      this.say(stamp)
    }
    if (result.status === "finished") this.say(`${this.run.name} finished.`)
    else {
      const failure =
        result.status === "failed"
          ? `\n[${result.phase}] failed: ${result.reason}`
          : null
      if (failure !== null) this.transcribe(`${failure}\n`)
      const outcome =
        failure ?? "Stopped without a ruling. The round files are retained."
      const session = `Session: ${result.sessionId ?? "unavailable"}`
      const recovery = this.recoveryText(result)
      this.say(
        [outcome, session, recovery].filter((line) => line !== null).join("\n"),
      )
    }
    // The closing rule pairs with the opening one, so the chain's messages
    // between rounds sit outside both boxes.
    this.say(runRule)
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
    if (entry === undefined)
      throw new Error(`Run data has no ${key} phase owner`)
    return {
      assistant: entry.assistant,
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
  ): void {
    const config = this.run.multiFileData
    if (config === undefined) return
    const entries: FileAuditRoundEntry[] = []
    for (const report of multiFile.reports) {
      const reportConfig = config.reports.find(
        (candidate) => candidate.auditorIndex === report.auditorIndex,
      )
      if (reportConfig === undefined)
        throw new Error(
          `Multi-auditor file round has no config for auditor ${report.auditorIndex}`,
        )
      const auditKey = slotKey("audit", String(report.auditorIndex))
      const vetPrefix = `vet ${report.auditorIndex} `
      const rebutKey = slotKey("rebut", String(report.auditorIndex))
      const auditor = this.ran.get(auditKey)?.selection ?? reportConfig.auditor
      const phases: FileAuditRoundData["phases"] = [...this.ran].flatMap(
        ([key, ran]): FileAuditRoundData["phases"] => {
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
          if (multiFile.merge === null && report.ownsFix && key === "fix")
            return [{ phase: "fix", ...this.phaseMeasurement(key, ran) }]
          return []
        },
      )
      entries.push({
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
        judge: null,
        source: config.source,
        judgedRepos: [...report.account.judgedRepos],
        auditorIndex: report.auditorIndex,
        ...(config.knownSeeds === undefined
          ? {}
          : { knownSeeds: [...config.knownSeeds] }),
      })
    }
    if (multiFile.merge !== null) {
      const merger = this.ran.get("merge")?.selection ?? config.merge.merger
      const mergePhases: FileAuditMergeRoundData["phases"] = [
        ...this.ran,
      ].flatMap(([key, ran]): FileAuditMergeRoundData["phases"] => {
        if (ran.spent === null) return []
        if (key === "merge")
          return [{ phase: "merge", ...this.phaseMeasurement(key, ran) }]
        if (key === "fix")
          return [{ phase: "fix", ...this.phaseMeasurement(key, ran) }]
        return []
      })
      entries.push({
        entryKind: "merge",
        target: config.target,
        round: config.round,
        tag: multiFile.merge.tag,
        started: config.started,
        status,
        source: config.source,
        judgedRepos: [...multiFile.merge.judgedRepos],
        settings: config.merge.settings,
        merger: {
          ...config.merge.merger,
          model: merger.model,
          effort: merger.effort,
        },
        phases: mergePhases,
        reports: { merge: multiFile.merge.written },
        groups: [...multiFile.merge.groups],
        findings: [...multiFile.merge.findings],
        commits: [...multiFile.merge.commits],
        judge: null,
      })
    }
    writeFileAuditRoundEntries(config.path, entries)
  }

  private writeRoundData(
    status: RoundData["status"],
    commits: readonly RoundData["commits"][number][],
    account: RoundAccount,
    decision: SeriesAnswer | null,
  ): void {
    const data = this.run.data
    if (data === undefined) return
    const auditor = this.ran.get("audit")?.selection ?? data.auditor
    writeRoundData(data.path, {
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
          phase === "try-report" ||
          ran.spent === null
        )
          return []
        const entry = this.run.phases.find(
          (candidate) => slotKey(candidate.phase, candidate.tag) === key,
        )
        if (entry === undefined)
          throw new Error(`Run data has no ${key} phase owner`)
        return [
          {
            ...(phase === "vet" ? { phase, tag: tag as string } : { phase }),
            assistant: entry.assistant,
            model: ran.selection.model,
            effort: ran.selection.effort,
            launched: ran.launched,
            milliseconds: Math.round(ran.spent),
            tokens: [...ran.tokens],
            peakContext: ran.peakContext,
            compactions: ran.compactions,
          },
        ]
      }),
      commits: [...commits],
      findings: [...account.findings],
      ...(account.reports === undefined
        ? {}
        : { reports: { ...account.reports, vets: [...account.reports.vets] } }),
      ...(data.pool === undefined ? {} : { pool: [...data.pool] }),
      judge: decision,
      ...("phase" in data
        ? {
            phase: data.phase,
            settling: account.settling,
            ...(data.deferrals === undefined
              ? {}
              : { deferrals: [...data.deferrals] }),
          }
        : "scope" in data
          ? {
              scope: data.scope,
              judgedRepos: [...account.judgedRepos],
              ...(data.deferrals === undefined
                ? {}
                : { deferrals: [...data.deferrals] }),
            }
          : "source" in data
            ? {
                source: data.source,
                judgedRepos: [...account.judgedRepos],
                ...(data.knownSeeds === undefined
                  ? {}
                  : { knownSeeds: [...data.knownSeeds] }),
              }
            : {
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
              }),
    })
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
