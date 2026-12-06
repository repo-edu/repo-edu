import { split } from "shellwords"
import type { SessionContext } from "./phase.js"
import type { ModelTokenUsage } from "./round-data.js"

export type Context = SessionContext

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
