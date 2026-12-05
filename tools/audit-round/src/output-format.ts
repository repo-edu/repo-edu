import { split } from "shellwords"
import type { ModelReleases, ModelSelection } from "./feedback.js"
import { type Phase, recorded, type SessionContext } from "./phase.js"
import type { PinnedModel } from "./phase-runs.js"
import type { ModelTokenUsage } from "./round-data.js"
import {
  type Assistant,
  type Effort,
  efforts,
  selectionTag,
} from "./selection.js"
import type { RoundSettings } from "./settings.js"

export type Context = SessionContext

function effortText(effort: string | null): string {
  return effort === "xhigh" ? "extra high" : (effort ?? "effort unavailable")
}

export function modelText(selection: ModelSelection): string {
  return `${selection.model} ${effortText(selection.effort)}`
}

/**
 * What one phase runs on, and what named it. A phase whose fields came from
 * different places names both sources, model first.
 */
export function phaseText(
  pinned: PinnedModel,
  releases: ModelReleases,
): {
  readonly model: string
  readonly effort: string
  readonly source: string
} {
  const { model, effort } = phaseSelection(pinned, releases)
  const modelSource = pinned.model.source
  const effortSource = pinned.effort.source
  return {
    model,
    effort: effortText(effort),
    source:
      modelSource === effortSource
        ? modelSource
        : `${modelSource}/${effortSource}`,
  }
}

/**
 * The selection a phase's settings named, before the assistant resolved any
 * alias.
 */
export function pinnedSelection({
  model,
  effort,
}: PinnedModel): ModelSelection {
  return { model: model.value, effort: effort.value }
}

/**
 * What a phase requests before its own assistant reports the applied selection. A
 * named model reads as the release its assistant resolved it to at startup.
 */
export function phaseSelection(
  { model, effort }: PinnedModel,
  releases: ModelReleases,
): { readonly model: string; readonly effort: Effort } {
  return {
    model: releases.get(model.value) ?? model.value,
    effort: effort.value,
  }
}

/** One phase of a run, as the commit body and the settings header list it. */
export type RunEntry = {
  readonly phase: Phase
  readonly assistant: Assistant
  readonly model: PinnedModel
  /** Identifies the vetter or designer in the phase's slot key. */
  readonly tag?: string
}

/**
 * A slot key starts with the phase name. Vet slots add the vetter's tag.
 * Design slots add the designer's position in this call, starting at 1.
 */
export function slotKey(phase: Phase, tag?: string): string {
  return tag === undefined ? phase : `${phase} ${tag}`
}

/** One started phase: what it ran on and the assistant time it took. */
export type RanPhase = {
  readonly phase: Phase
  /** The vetter's tag or the designer's position in this call, starting at 1. */
  readonly tag?: string
  /** What the settings named for the phase; the round data keeps it. */
  readonly launched: ModelSelection
  readonly selection: ModelSelection
  /** The finished invocations' total; null until one finishes. */
  readonly spent: number | null
  /** Tokens attributed to this phase, grouped by the model that spent them. */
  readonly tokens: readonly ModelTokenUsage[]
  /** The fullest context observed across every invocation of this phase. */
  readonly peakContext: Context | null
  /** Compaction events observed across every invocation of this phase. */
  readonly compactions: number
}

/**
 * The commit body's leading lines: the phases that carried out the round,
 * grouped by what they ran on. Phases keep round order within a line and lines
 * keep the order of their first phase, so one reading runs top to bottom.
 */
export function commitPhaseLines(ran: Iterable<RanPhase>): string {
  const lines = new Map<string, Phase[]>()
  for (const { phase, selection } of ran) {
    if (!recorded(phase)) continue
    const { model, effort } = selection
    const runsOn = effort === null ? model : `${model} ${effort}`
    lines.set(runsOn, [...(lines.get(runsOn) ?? []), phase])
  }
  return [...lines]
    .map(([runsOn, phases]) => `${phases.join(", ")}: ${runsOn}`)
    .join("\n")
}

/** The phases whose time a round spends whatever it finds, with their prose names. */
const reviewPhases = [
  ["audit", "audit"],
  ["vet", "vet"],
  ["rebut", "rebuttal"],
] as const

/**
 * The line after the phase lines: how long the finished audit, vet and
 * rebuttal took, as `Audit, vet and rebuttal took 7 min.`. They take that time
 * whatever the round finds, so later model comparisons keep the round's cost.
 * The vet's time adds up every vetter of the panel, because each vetter's vet
 * is a session the round paid for. The fix commits while it runs, so its time is never known.
 */
export function reviewTimeLine(ran: Iterable<RanPhase>): string | null {
  const records = [...ran]
  const finished = reviewPhases.flatMap(([phase, name]) => {
    const spent = records
      .filter((record) => record.phase === phase && record.spent !== null)
      .map((record) => record.spent as number)
    return spent.length === 0
      ? []
      : [{ name, spent: spent.reduce((total, time) => total + time, 0) }]
  })
  if (finished.length === 0) return null
  const names = finished.map(({ name }) => name)
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
  const minutes = Math.round(
    finished.reduce((total, { spent }) => total + spent, 0) / 60_000,
  )
  return `${list[0].toUpperCase()}${list.slice(1)} took ${minutes} min.`
}

/**
 * A phase's capability tag: the assistant's letter, the strength's letter and
 * the effort's letter, each from its own alphabet so a character decodes
 * without its position. Every phase names one of the four efforts, so the tag
 * is always known before the phase starts.
 */
export function capabilityTag(
  entry: RunEntry,
  releases: ModelReleases,
  settings: RoundSettings,
): string {
  const { model, effort } = phaseSelection(entry.model, releases)
  return selectionTag(entry.assistant, model, effort, settings)
}

/**
 * The tag a reported selection reads as. An assistant may report an effort outside
 * the four the tag can spell, which is the one case with nothing to write;
 * the commit body carries the exact model either way.
 */
function reportedTag(
  assistant: Assistant,
  { model, effort }: ModelSelection,
  settings: RoundSettings,
): string | null {
  return effort !== null && efforts.includes(effort as Effort)
    ? selectionTag(assistant, model, effort as Effort, settings)
    : null
}

/**
 * What a round stamps into a commit its fix lands: the body's phase lines with
 * their time line, the auditor's subject mark and a commit round's series
 * label, null for a plan round. A run with no audit phase stamps none of them.
 */
export function commitStamps(
  entries: readonly RunEntry[],
  ran: ReadonlyMap<string, RanPhase>,
  settings: RoundSettings,
  series: string | null,
):
  | {
      readonly phases: string
      readonly auditor: string | null
      readonly series: string | null
    }
  | undefined {
  const audit = entries.find(({ phase }) => phase === "audit")
  const run = ran.get(slotKey("audit"))
  if (audit === undefined || run === undefined) return undefined
  const time = reviewTimeLine(ran.values())
  return {
    phases: [
      commitPhaseLines(ran.values()),
      ...(time === null ? [] : [time]),
    ].join("\n"),
    auditor: reportedTag(audit.assistant, run.selection, settings),
    series,
  }
}

export function tokenText(tokens: number, decimals = 0): string {
  const magnitude = Math.round(Math.abs(tokens) / (decimals === 0 ? 1000 : 100))
  const number = (magnitude / 10 ** decimals).toFixed(decimals)
  return `${tokens < 0 && magnitude > 0 ? "-" : ""}${number}k`
}

/** A phase's per-model token totals, compact enough to sit beside its time. */
export function phaseTokenText(tokens: readonly ModelTokenUsage[]): string {
  return tokens
    .map(
      (usage) =>
        `${usage.model}: input ${tokenText(usage.input, 1)}, cached ${tokenText(usage.cached, 1)}, output ${tokenText(usage.output, 1)}`,
    )
    .join("; ")
}

export function contextChange(
  context: Context,
  previous: number | null,
): string {
  if (previous === null) return "--"
  const change = tokenText(context.tokens - previous, 1)
  return change === "0.0k" ? "" : change
}

export function contextText(context: Context | null, change: string): string {
  if (context === null) return ""
  const percent =
    context.window === null
      ? ""
      : `  ${Math.round((context.tokens / context.window) * 100)}%`
  return `context  ${change}  ${tokenText(context.tokens)}${percent}`
}

/** `mm:ss`, with minutes counting on past the hour, so every reading has one shape. */
export function elapsedText(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
}

/**
 * A time under the unit of its leading field: `3:32 h` from the hour on,
 * `8:30 min` from the minute on and `42 s` below it. A total over many files
 * runs for hours, where minutes alone read badly.
 */
export function durationText(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  const second = (field: number) => String(field).padStart(2, "0")
  if (minutes >= 60)
    return `${Math.floor(minutes / 60)}:${second(minutes % 60)} h`
  if (minutes >= 1) return `${minutes}:${second(seconds % 60)} min`
  return `${seconds} s`
}

/** Decode only the recognised outer invocation. Shellwords never executes text. */
export function commandText(command: string): string {
  if (command.startsWith("/bin/zsh ") || command.startsWith("zsh ")) {
    try {
      const words = split(command)
      if (words.length === 3 && (words[1] === "-lc" || words[1] === "-c"))
        command = words[2]
    } catch {
      // Unrecognised display text remains intact in the record.
    }
  }
  return command.replace(/[\r\n\t]/g, " ")
}

/**
 * One logged tool invocation. It opens with the step's own time, the assistant
 * time since the previous tool line, followed by the round's and then the
 * invocation's total assistant time.
 */
export function toolText(
  invocation: string,
  elapsed: string,
  roundTotal: string,
  runTotal: string,
  context: Context | null,
  change: string,
): string {
  const total = context === null ? "--" : tokenText(context.tokens)
  const percent =
    context?.window == null
      ? "--"
      : `${Math.round((context.tokens / context.window) * 100)}%`
  return `  ${elapsed.padStart(5)}  ${roundTotal.padStart(5)}  ${runTotal.padStart(5)}  ${change.padStart(6)}  ${total.padStart(4)}  ${percent.padStart(4)}  ${invocation.replace(/[\r\n\t]/g, " ")}`
}

export function toolInputText(input: Record<string, unknown>): string {
  for (const key of [
    "command",
    "CommandLine",
    "file_path",
    "AbsolutePath",
    "TargetFile",
    "path",
    "Path",
    "DirectoryPath",
    "SearchPath",
    "SearchDirectory",
    "Query",
    "pattern",
    "Pattern",
    "skill",
    "description",
  ]) {
    const value = input[key]
    if (typeof value === "string")
      return key === "command" || key === "CommandLine"
        ? commandText(value)
        : value
  }
  return JSON.stringify(input)
}
