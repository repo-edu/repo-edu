import { readFile, writeFile } from "node:fs/promises"
import { type ParseError, parse, printParseErrorCode } from "jsonc-parser"
import { z } from "zod"
import defaults from "../default-settings.json" with { type: "json" }
import { errorMessage } from "./feedback.js"
import { auditLevels } from "./phase-runs"
import { assistants, efforts, selectionTag } from "./selection"

export const densitySchema = z.enum(["normal", "coarse"])
export type Density = z.infer<typeof densitySchema>

const assistant = z.enum(assistants)
const model = z
  .string()
  .trim()
  .min(1)
  .regex(/^\S+$/, "Model names contain no spaces")
const effort = z.enum(efforts)
/**
 * A phase or list field either names its own value or says `default`, which
 * reads the assistant's default selection. Null is not a value: a field left
 * unset would be the assistant's choice, which the runner never consults.
 */
const defaulted = z.literal("default")
const selection = z.strictObject({
  model: z.union([model, defaulted]),
  effort: z.union([effort, defaulted]),
})
/** The selection a `default` reads names its model outright, so it defers nowhere else. */
const defaultSelection = z.strictObject({
  model: model.refine((value) => value !== defaulted.value, {
    message: "The defaults must name a model",
  }),
  effort,
})
const assistantDefaults = z.record(assistant, defaultSelection)
export type PhaseSelection = z.infer<typeof selection>
const assignedSelection = selection.extend({ assistant })
type AssignedSelection = z.infer<typeof assignedSelection>
export const coderSchema = z.strictObject({ assistant, model, effort })
export type Coder = z.infer<typeof coderSchema>
/** One auditor the series may run, in the coder's resolved shape. */
export type Auditor = Coder
const strengths = z.strictObject({ base: model, top: model.optional() })

/**
 * A listed entry's `default` resolves once, when the file loads, so every reader
 * sees the selection the entry runs. A ready marker therefore records that
 * selection, and a later change to `defaults` leaves it as it was.
 */
function resolveEntry(
  entry: AssignedSelection,
  defaults: z.infer<typeof assistantDefaults>,
): Coder {
  const own = defaults[entry.assistant]
  return {
    assistant: entry.assistant,
    model: entry.model === defaulted.value ? own.model : entry.model,
    effort: entry.effort === defaulted.value ? own.effort : entry.effort,
  }
}

export const settingsSchema = z
  .strictObject({
    /**
     * Selects an entry of `planningAudit.auditors` for a chained deferral
     * planning round. `random` picks one entry per chained round.
     */
    defaultAuditor: z.enum(["first", "random"]),
    defaults: assistantDefaults,
    /**
     * The next five fields follow a plan's life: designing an initial plan
     * from requirements, its planning audits, its implementation, its
     * implementation audits and then the close. Each audit level lists its
     * roles in the order a round runs them.
     */
    planDesign: z.strictObject({
      /** The ordered designer list for turning requirements into independent designs; repeated entries are allowed. */
      designers: z.array(assignedSelection).min(1),
      /** The fresh session that compares the designs, completes the plan and commits init. */
      picker: assignedSelection,
    }),
    planningAudit: z.strictObject({
      /** The ordered auditor list for planning work. */
      auditors: z.array(assignedSelection).min(1),
      /** The panel that vets every planning audit report, run in parallel. */
      vetters: z.array(assignedSelection).min(1),
      /** The one judge of every contest and split on a C or D planning finding. */
      ruler: assignedSelection,
      /** The fresh session that merges two or more non-empty reports into one list. */
      merger: assignedSelection,
      /** The one fixer of planning work. */
      fixer: assignedSelection,
      /** The one writer of the watch that follows a planning round. */
      watch: assignedSelection,
    }),
    /**
     * The coders `ready` assigns in turn. A plan's coder writes its steps and
     * fixes its implementation audits, so the list sits under neither workflow.
     * The first coder also fixes code work that has no ready assignment.
     */
    coders: z.array(assignedSelection).min(1),
    implementationAudit: z.strictObject({
      /** The ordered auditor list for implementation work. */
      auditors: z.array(assignedSelection).min(1),
      /** The panel that vets every implementation audit report, run in parallel. */
      vetters: z.array(assignedSelection).min(1),
      /** The one judge of every contest and split on a C or D implementation finding. */
      ruler: assignedSelection,
      /** The fresh session that merges two or more non-empty reports into one list. */
      merger: assignedSelection,
      /** The one writer of the watch that follows an implementation round. */
      watch: assignedSelection,
    }),
    /** Loop-close belongs to no round, so it sits under neither audit level. */
    close: assignedSelection,
    /**
     * A file split belongs to no plan, so its level follows the plan's fields.
     * It lists its roles in the order a split runs them and has no watch.
     */
    split: z.strictObject({
      designers: z
        .array(
          assignedSelection.extend({
            density: densitySchema.default("normal"),
          }),
        )
        .min(1),
      picker: assignedSelection,
      lineFloor: z.number().int().nonnegative(),
      growthBound: z.number().int().positive(),
    }),
    /**
     * A file audit runs on standing Repo Edu files with its own auditor list,
     * vetter panel, merger and nested `seedTry` block, no ruler (every audit
     * finding is tier A or B) and no watch.
     */
    fileAudit: z.strictObject({
      /** Area IDs or prefixes ending in * to skip when choosing the next file. */
      excludedAreas: z.array(z.string().trim().min(1)).default([]),
      /** The ordered auditor list for file audits; repeated entries are allowed. */
      auditors: z.array(assignedSelection).min(1),
      /** The panel that vets every file-audit report, run in parallel. */
      vetters: z.array(assignedSelection).min(1),
      /** The fresh session that merges two or more non-empty reports into one list. */
      merger: assignedSelection,
      /**
       * A seed try builds and audits a stored file-audit seed side by side with
       * its own coder, auditor and vetter lists in execution order, borrowing
       * `implementationAudit.ruler` for C or D contests,
       * `implementationAudit.merger` for multi-report merges and
       * `implementationAudit.watch` for its per-chain glance and watch.
       */
      seedTry: z.strictObject({
        /** The coders that build each seed try side by side; repeated entries are allowed. */
        coders: z.array(assignedSelection).min(1),
        /** The ordered auditor list for seed-try chains; its first entry runs the report session. */
        auditors: z.array(assignedSelection).min(1),
        /** The panel that vets every seed-try audit report, run in parallel. */
        vetters: z.array(assignedSelection).min(1),
      }),
    }),
    /**
     * Assistants excluded from vetting their own audits across all
     * implementation workflows (`implementationAudit`, `fileAudit` and
     * `fileAudit.seedTry`), removing every model of that assistant while
     * leaving `planningAudit` unchanged.
     */
    implementationSelfVetExclusions: z.array(assistant),
    /**
     * Models excluded from `pnpm audit-round models` by default alongside
     * non-`xhigh` efforts. Pass `--all-models` to include them.
     */
    modelReadOutExclusions: z.array(model),
    maximumAutomaticRounds: z.number().int().positive(),
    strengthModels: z.record(assistant, strengths),
  })
  .transform((settings) => {
    const resolve = (entry: AssignedSelection): Coder =>
      resolveEntry(entry, settings.defaults)
    return {
      ...settings,
      planDesign: {
        designers: settings.planDesign.designers.map(resolve),
        picker: resolve(settings.planDesign.picker),
      },
      planningAudit: {
        auditors: settings.planningAudit.auditors.map(resolve),
        vetters: settings.planningAudit.vetters.map(resolve),
        ruler: resolve(settings.planningAudit.ruler),
        merger: resolve(settings.planningAudit.merger),
        fixer: resolve(settings.planningAudit.fixer),
        watch: resolve(settings.planningAudit.watch),
      },
      coders: settings.coders.map(resolve),
      implementationAudit: {
        auditors: settings.implementationAudit.auditors.map(resolve),
        vetters: settings.implementationAudit.vetters.map(resolve),
        ruler: resolve(settings.implementationAudit.ruler),
        merger: resolve(settings.implementationAudit.merger),
        watch: resolve(settings.implementationAudit.watch),
      },
      split: {
        designers: settings.split.designers.map((entry) => ({
          ...resolve(entry),
          density: entry.density,
        })),
        picker: resolve(settings.split.picker),
        lineFloor: settings.split.lineFloor,
        growthBound: settings.split.growthBound,
      },
      fileAudit: {
        excludedAreas: settings.fileAudit.excludedAreas,
        auditors: settings.fileAudit.auditors.map(resolve),
        vetters: settings.fileAudit.vetters.map(resolve),
        merger: resolve(settings.fileAudit.merger),
        seedTry: {
          coders: settings.fileAudit.seedTry.coders.map(resolve),
          auditors: settings.fileAudit.seedTry.auditors.map(resolve),
          vetters: settings.fileAudit.seedTry.vetters.map(resolve),
        },
      },
    }
  })
  /**
   * Each vet report is named by its writer's tag, so two vetters of one list
   * with one tag would write one file and the round would lose a vetter's
   * verdicts. The good case this blocks is two models of one assistant on one
   * tier and effort; changing one effort lets both run.
   */
  .superRefine((settings, context) => {
    const panels: readonly {
      readonly label: string
      readonly path: readonly string[]
      readonly vetters: readonly Coder[]
    }[] = [
      ...Object.entries(auditLevels).map(([workClass, level]) => ({
        label: workClass,
        path: [level, "vetters"],
        vetters: settings[level].vetters,
      })),
      {
        label: "file audit",
        path: ["fileAudit", "vetters"],
        vetters: settings.fileAudit.vetters,
      },
      {
        label: "seed try",
        path: ["fileAudit", "seedTry", "vetters"],
        vetters: settings.fileAudit.seedTry.vetters,
      },
    ]
    for (const { label, path, vetters } of panels) {
      const tags = vetters.map(({ assistant, model, effort }) =>
        selectionTag(assistant, model, effort, settings),
      )
      const repeated = tags.find((tag, index) => tags.indexOf(tag) !== index)
      if (repeated !== undefined)
        context.addIssue({
          code: "custom",
          path: [...path],
          message: `Two ${label} vetters share the tag ${repeated}, so one vet report would overwrite the other; give one of them another model tier or effort`,
        })
    }
  })

export type RoundSettings = z.infer<typeof settingsSchema>

export const defaultSettings = settingsSchema.parse(defaults)

/** The one durable coder line a ready marker carries. */
export function coderRecord(coder: Coder): string {
  return `Coder: ${coder.assistant} ${coder.model} ${coder.effort}`
}

/** Parse a ready marker body, returning null for the older empty marker form. */
export function parseCoderRecord(body: string): Coder | null {
  const lines = body
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
  if (lines.length !== 1) return null
  const match = /^Coder: (\S+) (\S+) (\S+)$/.exec(lines[0])
  if (match === null) return null
  return (
    coderSchema.safeParse({
      assistant: match[1],
      model: match[2],
      effort: match[3],
    }).data ?? null
  )
}

/**
 * The file is JSON with comments and trailing commas, so an operator can keep
 * an alternative selection beside the live one without a second file. The
 * generated default copy stays plain JSON and keeps each `default` as written.
 */
function parseSettingsText(content: string): unknown {
  const errors: ParseError[] = []
  const value = parse(content, errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    const first = errors[0]
    throw new Error(
      `${printParseErrorCode(first.error)} at offset ${first.offset}`,
    )
  }
  return value
}

/** Both checkout entry points use the editable file beside this tool. */
export async function readSettings(
  path: string | URL = new URL("../settings.json", import.meta.url),
  mode: "create-if-missing" | "read-only" = "create-if-missing",
): Promise<RoundSettings> {
  let content: string
  try {
    content = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    if (mode === "read-only") return defaultSettings
    content = `${JSON.stringify(defaults, null, 2)}\n`
    await writeFile(path, content, { flag: "wx" })
  }
  try {
    return settingsSchema.parse(parseSettingsText(content))
  } catch (error) {
    throw new Error(
      `Invalid audit-round settings in ${path}: ${errorMessage(error)}`,
      { cause: error },
    )
  }
}
