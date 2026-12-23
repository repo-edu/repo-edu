import type { ModelReleases } from "./feedback.js"
import { phaseSelection } from "./output-format.js"
import { auditPhase } from "./phase-runs.js"
import {
  type Assistant,
  type AuditorOption,
  type AuditorSeat,
  parseAuditor,
  type SelectionOption,
} from "./selection.js"
import type { Auditor, RoundSettings } from "./settings.js"

/** One selection as written, so rerun commands keep the user's spelling. */
export type AuditorEntry<Option extends SelectionOption = AuditorOption> =
  AuditorSeat<Option> & { readonly text: string }

/**
 * One entry grammar for positional lists and command options.
 * Entries may be separated by commas or whitespace.
 */
export function splitEntries(text: string): string[] {
  return text.split(/[\s,]+/).filter((entry) => entry.length > 0)
}

/**
 * The exact auditor an entry asks the current runner invocation to use. The
 * model reads as the release its assistant resolved at startup, the name the round
 * data stores, so the automatic series auditor list compares with recorded rounds
 * by that one name.
 */
export function auditorSetting(
  entry: AuditorSeat,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
): Auditor {
  const audit = auditPhase(entry, settings)
  return {
    assistant: entry.assistant,
    ...phaseSelection(audit.model, releases[entry.assistant]),
  }
}

/** The role an entry fills, as a refused entry's message names it. */
export type EntryRole = "Auditor" | "Designer" | "Picker"

/**
 * Names or tags in the order written, separated by commas, spaces or line
 * breaks. `--auditor` and a split call's `--models` and `--model` share this
 * grammar.
 */
export function parseEntries<Option extends SelectionOption>(
  text: string,
  option: Option,
  role: EntryRole,
): AuditorEntry<Option>[] {
  const entries = splitEntries(text).map((entry, index) => {
    const seat = parseAuditor(entry, option)
    if (seat === null)
      throw new Error(
        `${role} entry ${index + 1} (${entry}): expected claude, codex, gemini or a capability tag, such as o, at or gbx.`,
      )
    return { ...seat, text: entry }
  })
  return entries
}
