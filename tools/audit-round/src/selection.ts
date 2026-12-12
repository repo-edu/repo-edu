import type { Auditor, RoundSettings } from "./settings.js"
import type { Tag } from "./subject.js"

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
 * the target's auditor list. An assistant name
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

/** The selection that runs a listed auditor of the target's auditor list. */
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

/**
 * The capability tag a reported selection reads as, or null when the
 * assistant reported no supported effort.
 */
export function reportedSelectionTag(
  assistant: Assistant,
  selection: { readonly model: string; readonly effort: string | null },
  config: Pick<RoundSettings, "strengthModels">,
): string | null {
  return selection.effort !== null &&
    efforts.includes(selection.effort as Effort)
    ? selectionTag(
        assistant,
        selection.model,
        selection.effort as Effort,
        config,
      )
    : null
}
