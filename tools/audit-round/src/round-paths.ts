import type { Dirent } from "node:fs"
import { readdir } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { CommitGroup, CommitTarget } from "./commit-target.js"
import type { ExecutionContext } from "./context.js"
import {
  type FileTarget,
  fileAuditFolder,
  fileAuditLabel,
} from "./file-target.js"
import { roundDataFilename } from "./round-data-files.js"
import { tagPatternSource } from "./subject.js"
import {
  type AuditTarget,
  planPhase,
  planStem,
  type RoundKind,
} from "./target.js"

type NamingTarget = ExecutionContext & AuditTarget

/**
 * A plan round's target names its kind with the commit role its records use.
 * Step files keep the step role `impl-<n>`, so a sorted file list holds
 * implementation steps, implementation audits and plan audits in three groups.
 */
const planTargetRole = {
  planning: "plan-audit",
  implementation: "impl-audit",
} as const satisfies Record<RoundKind, string>

/** The round kind a plan's stored target names, or null for any other target. */
export function planTargetKind(stem: string, target: string): RoundKind | null {
  if (target === `${stem}-${planTargetRole.planning}`) return "planning"
  if (target.startsWith(`${stem}-${planTargetRole.implementation}-`))
    return "implementation"
  return null
}

const phaseOrder = {
  round: 1,
  audit: 2,
  vet: 3,
  rebut: 4,
  merge: 5,
  rule: 6,
  ruling: 7,
  glance: 8,
  watch: 9,
} as const

export type FileKind = Exclude<keyof typeof phaseOrder, "glance">

/** Tagless phase-change markers that take a round number so they sort among the rounds. */
export type MarkerKind = "settle" | "reopen"

export function phaseFilename(
  nameStart: string,
  kind: FileKind,
  tag: string | null,
  reportIndex?: number,
): string {
  if (
    reportIndex !== undefined &&
    kind !== "audit" &&
    kind !== "vet" &&
    kind !== "rebut" &&
    kind !== "rule"
  )
    throw new Error(`Phase ${kind} carries no report index`)
  if (tag === null && kind !== "round")
    throw new Error(`Phase ${kind} requires a capability tag`)
  const index = reportIndex === undefined ? "" : `-${reportIndex}`
  const suffix = tag === null ? "" : `.${tag}`
  return `${nameStart}-${phaseOrder[kind]}-${kind}${index}${suffix}`
}

function readPhaseFilename(name: string): {
  nameStart: string
  kind: FileKind
  reportIndex: number | null
  tag: string | null
  extension: "md" | "log"
} | null {
  const match = new RegExp(
    `^(.+-\\d{2,})-(\\d)-(round|audit|vet|rebut|merge|rule|ruling|watch)(?:-([1-9]\\d*))?(?:\\.(${tagPatternSource}))?\\.(md|log)$`,
  ).exec(name)
  if (match === null) return null
  const kind = match[3] as FileKind
  const reportIndex = match[4] === undefined ? null : Number(match[4])
  const tag = match[5] ?? null
  const extension = match[6] as "md" | "log"
  if (
    Number(match[2]) !== phaseOrder[kind] ||
    (extension === "log" && kind !== "round") ||
    (tag === null && kind !== "round") ||
    (reportIndex !== null &&
      kind !== "audit" &&
      kind !== "vet" &&
      kind !== "rebut" &&
      kind !== "rule")
  )
    return null
  return {
    nameStart: match[1],
    kind,
    reportIndex,
    tag,
    extension,
  }
}

/** The name shared by a step's log, transcript and ruling. */
export function stepOutputName(stem: string, step: number): string {
  return `${stem}-impl-${String(step).padStart(2, "0")}-implement`
}

/** The ruling one implementer writes for its step. */
export function stepRulingFilename(
  stem: string,
  step: number,
  tag: string,
): string {
  return `${stepOutputName(stem, step)}-ruling.${tag}.md`
}

/** The log one loop-close keeps. */
export function closeLogFilename(stem: string, tag: string): string {
  return `${stem}-close.${tag}.log`
}

/** Input file kinds written by contributing chats in the round folder. */
type PlanDesignInputKind = "requirements" | "statements"

function readPlanDesignInputFilename(name: string): {
  readonly stem: string
  readonly kind: PlanDesignInputKind
} | null {
  const match = /^(.+)\.(requirements|statements)\.[a-z0-9]+\.md$/.exec(name)
  if (match === null) return null
  return {
    stem: match[1],
    kind: match[2] as PlanDesignInputKind,
  }
}

/** The log one `init` call keeps in the round folder. */
export function planInitLogFilename(stem: string, call: number): string {
  return `${stem}-init-${String(call).padStart(2, "0")}.log`
}

/** One independent design saved by an `init` call in the round folder. */
export function planInitDesignFilename(
  stem: string,
  call: number,
  designer: number,
  tag: string,
): string {
  return `${stem}-init-${String(call).padStart(2, "0")}-design-${designer}.${tag}.md`
}

/** The call number carried by an `init` log or saved design of `stem`, or null. */
export function readPlanInitCallNumber(
  stem: string,
  name: string,
): number | null {
  const prefix = escapedPattern(stem)
  const match = new RegExp(
    `^${prefix}-init-(\\d{2,})(?:\\.log|-design-[1-9]\\d*\\.${tagPatternSource}\\.md)$`,
  ).exec(name)
  return match === null ? null : Number(match[1])
}

/**
 * The current requirements and picker-only original-statements files for one
 * topic in the round folder, sorted deterministically by filename.
 */
export async function planDesignInputs(
  roundRoot: string,
  stem: string,
): Promise<{
  readonly requirements: readonly string[]
  readonly statements: readonly string[]
}> {
  let entries: Dirent[]
  try {
    entries = await readdir(roundRoot, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { requirements: [], statements: [] }
    throw error
  }
  const requirements: string[] = []
  const statements: string[] = []
  const names = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
  for (const name of names) {
    const input = readPlanDesignInputFilename(name)
    if (input === null || input.stem !== stem) continue
    if (input.kind === "requirements") requirements.push(join(roundRoot, name))
    else statements.push(join(roundRoot, name))
  }
  return { requirements, statements }
}

function escapedPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Whether a file in the round folder belongs to one plan: a claim, marker or
 * phase file of its plan or implementation audits, a step log, transcript or
 * ruling, a close log, a handoff, a yield report, an init call log or saved
 * independent design, or a contributing chat's requirements or
 * original-statements file. Matching the complete suffix keeps files of a
 * longer stem with their own plan.
 * The plan's round data is no such file, because the close archives it beside
 * the plan.
 */
export function planRoundFile(stem: string, name: string): boolean {
  const input = readPlanDesignInputFilename(name)
  if (input !== null) return input.stem === stem
  const prefix = escapedPattern(stem)
  const target = `${prefix}-(?:${planTargetRole.planning}|${planTargetRole.implementation}-\\d{2,}\\.\\.\\d{2,})`
  const phase = readPhaseFilename(name)
  if (phase !== null)
    return new RegExp(`^${target}-\\d{2,}$`).test(phase.nameStart)
  return new RegExp(
    `^(?:${[
      `${target}-\\d{2,}-0-(?:claim|settle|reopen)\\.md`,
      `${prefix}-impl-\\d{2,}-implement(?:\\.(?:log|md)|-ruling\\.${tagPatternSource}\\.md)`,
      `${prefix}-close\\.${tagPatternSource}\\.log`,
      `${prefix}-handoff\\.[0-9a-f]{6,}\\.md`,
      `${prefix}-yield-(?:1-report|2-vet|3-rebut|4-final)\\.${tagPatternSource}\\.md`,
      `${prefix}-init-\\d{2,}\\.log`,
      `${prefix}-init-\\d{2,}-design-[1-9]\\d*\\.${tagPatternSource}\\.md`,
    ].join("|")})$`,
  ).test(name)
}

/**
 * Match a commit series' round files and round data by its full label.
 */
export function seriesFile(label: string, name: string): boolean {
  if (name === roundDataFilename(label, "series")) return true
  const prefix = escapedPattern(label)
  const phase = readPhaseFilename(name)
  if (phase !== null)
    return new RegExp(`^${prefix}-\\d{2,}$`).test(phase.nameStart)
  return new RegExp(
    `^${prefix}-(?:\\d{2,}-0-claim|handoff\\.[0-9a-f]{6,})\\.md$`,
  ).test(name)
}

/**
 * The evidence folder for completed commit series.
 */
export function seriesArchiveRoot(evidenceRoot: string): string {
  return join(evidenceRoot, "commits")
}

/** The folder that holds one finished commit series under its label. */
export function seriesArchiveFolder(
  evidenceRoot: string,
  label: string,
): string {
  return join(seriesArchiveRoot(evidenceRoot), label)
}

/** The bounded label that owns one commit series and its retained evidence. */
export function commitTargetLabel(target: CommitTarget): string {
  const groupLabel = (group: CommitGroup): string => {
    const first = group.commits[0].slice(0, 6)
    const last = group.commits.at(-1)?.slice(0, 6)
    return group.commits.length === 1 ? first : `${first}..${last}`
  }
  return `commit-${target.originalGroups.map(groupLabel).join("+")}`
}

/**
 * The folder in the evidence checkout that holds a target's round files and
 * round data: per-source under `file-audits/` for a file target, the try's
 * folder under `file-audits/tries/` for a seed-try chain and the shared
 * `active/` round folder for ordinary plan and commit targets.
 */
export function targetRoundFolder(
  target: Pick<ExecutionContext, "evidenceRoot" | "roundRoot"> & AuditTarget,
): string {
  if ("source" in target)
    return fileAuditFolder(target.evidenceRoot, target.source)
  if ("groups" in target && target.seedTry !== undefined)
    return target.seedTry.roundFolder
  return target.roundRoot
}

/** The bounded label that owns one target's round files and round data. */
export function targetLabel(target: AuditTarget): string {
  // Keep list filenames bounded; the title and phase arguments carry every reference.
  if ("groups" in target) return commitTargetLabel(target)
  if ("source" in target) return fileAuditLabel(target.source)
  const stem = planStem(target.plan)
  if (target.roundKind === "planning")
    return `${stem}-${planTargetRole.planning}`
  // Padded `first..last` scopes sort the same in `ls` and Finder and keep the
  // round and phase numbers aligned, since a single step is a one-step range.
  const [first, last = first] = target.scope
    .split("-")
    .map((step) => step.padStart(2, "0"))
  return `${stem}-${planTargetRole.implementation}-${first}..${last}`
}

async function targetDescription(target: NamingTarget): Promise<{
  label: string
  title: string
}> {
  return {
    label: targetLabel(target),
    title:
      "groups" in target
        ? `Commit audit of ${target.groups.flatMap((group) => group.references).join(" ")}`
        : "source" in target
          ? `File audit of ${target.source}`
          : roundSubject(target, target.plan),
  }
}

export function stepScopeText(scope: string): string {
  return `${scope.includes("-") ? "steps" : "step"} ${scope}`
}

/**
 * The round's kind and scope around one plan name. The transcript title names
 * the plan by its path and a series message by its stem, through this one
 * phrase so the two cannot drift.
 */
export function roundSubject(
  target: Extract<AuditTarget, { plan: unknown }>,
  plan: string,
): string {
  if (target.roundKind === "planning") return `Plan audit of ${plan}`
  return `Implementation audit of ${plan}, ${stepScopeText(target.scope)}`
}

/**
 * Every number a target's files in its round folder carry: a claim, a phase
 * file or a settle or reopen marker, which takes a number of its own.
 */
async function numberedFiles(
  folder: string,
  target: string,
): Promise<readonly { readonly number: number; readonly marker: boolean }[]> {
  let files: Dirent[]
  try {
    files = await readdir(folder, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
  return files
    .filter((file) => file.isFile())
    .map((file) => file.name)
    .filter((name) => name.startsWith(`${target}-`))
    .map((name) => {
      const suffix = name.slice(target.length + 1)
      const claim = /^(\d{2,})-0-(claim|settle|reopen)\.md$/.exec(suffix)
      if (claim !== null)
        return { number: Number(claim[1]), marker: claim[2] !== "claim" }
      const parsed = readPhaseFilename(name)
      const number = parsed?.nameStart.slice(target.length + 1)
      return {
        number:
          number !== undefined && /^\d{2,}$/.test(number) ? Number(number) : 0,
        marker: false,
      }
    })
}

function highestNumber(
  entries: readonly { readonly number: number }[],
): number {
  return Math.max(0, ...entries.map((entry) => entry.number))
}

/**
 * Read every retained numbered kind in the round folder; opening the run
 * claims the candidate round. The marker is the number the target's latest
 * settle or reopen marker took, or zero before its first one.
 */
async function nextRound(
  folder: string,
  target: string,
): Promise<{ round: number; marker: number }> {
  const numbered = await numberedFiles(folder, target)
  const round = highestNumber(numbered) + 1
  if (!Number.isSafeInteger(round))
    throw new Error(`Round number exhausted for ${target}`)
  return {
    round,
    marker: highestNumber(numbered.filter((entry) => entry.marker)),
  }
}

/**
 * The number of a target's newest round, or null before its first. A settle or
 * reopen marker takes a number but is no round.
 */
export async function newestRound(
  context:
    | Pick<ExecutionContext, "roundRoot">
    | (Pick<ExecutionContext, "evidenceRoot" | "roundRoot"> & AuditTarget),
  target: string,
): Promise<number | null> {
  const folder =
    "evidenceRoot" in context &&
    ("source" in context || "groups" in context || "plan" in context)
      ? targetRoundFolder(context)
      : context.roundRoot
  const newest = highestNumber(
    (await numberedFiles(folder, target)).filter((entry) => !entry.marker),
  )
  return newest === 0 ? null : newest
}

/**
 * How a title names its round. Every title carries the file number, because
 * the round's files, its round data and a later `disprove` are keyed by it. A
 * planning round first counts from the latest phase marker, which took a
 * number of its own, so the title says how far the plan's current phase is.
 */
function roundNumbers(
  target: AuditTarget,
  round: number,
  marker: number,
): string {
  return target.roundKind === "planning"
    ? `${planPhase(target.plan)} round ${round - marker}, file round ${round}`
    : `round ${round}`
}

/**
 * Both entry routes allocate through the same target and retained-file rules.
 * A continued round keeps the number it claimed, so its title counts from the
 * latest marker before it.
 */
export async function roundIdentity(
  setup: NamingTarget,
  kept?: number,
): Promise<{ nameStart: string; title: string; phaseRound: number }> {
  const target = await targetDescription(setup)
  const folder = targetRoundFolder(setup)
  const { round, marker } =
    kept === undefined
      ? await nextRound(folder, target.label)
      : {
          round: kept,
          marker: highestNumber(
            (await numberedFiles(folder, target.label)).filter(
              (entry) => entry.marker && entry.number < kept,
            ),
          ),
        }
  return {
    nameStart: `${target.label}-${String(round).padStart(2, "0")}`,
    title: `${target.title} (${roundNumbers(setup, round, marker)})`,
    phaseRound: round - marker,
  }
}

/**
 * A phase-change marker claims the plan target's next number, so the file list
 * shows where a settle or reopen fell among the rounds without opening a file.
 */
export async function markerPath(
  context: ExecutionContext,
  plan: string,
  kind: MarkerKind,
): Promise<string> {
  const { nameStart } = await roundIdentity({
    ...context,
    roundKind: "planning",
    plan,
  })
  return join(context.roundRoot, `${nameStart}-0-${kind}.md`)
}

/** The transcript's target and round number, which start every file of its round. */
export function transcriptNameStart(transcript: string): string {
  const parsed = readPhaseFilename(basename(transcript))
  if (parsed?.kind !== "round" || parsed.extension !== "md")
    throw new Error(
      "Name a round's *-1-round.<tag>.md transcript in the evidence checkout's active folder.",
    )
  return parsed.nameStart
}

/** The writer's tag a round document's name carries. */
export function documentTag(document: string): string {
  const parsed = readPhaseFilename(basename(document))
  if (parsed === null || parsed.tag === null)
    throw new Error(
      `A round document's name carries no writer tag: ${document}`,
    )
  return parsed.tag
}

/** The evidence folder gives the seed and try number, even after a later try starts. */
export function seedTryName(tryFolder: string): string {
  return `${basename(dirname(tryFolder))}/${basename(tryFolder)}`
}

export function seedBuildNames(tryFolder: string, index: number) {
  const name = seedTryName(tryFolder)
  const build = `build-${index}`
  const buildForm = `${name}-${build}`
  return {
    branch: `${name}/${build}`,
    buildForm,
    auditForm: `${buildForm}-audit`,
  }
}

/** The target decides the role. A seed name can start with file- too. */
export function roundRecordForm(target: CommitTarget | FileTarget): string {
  if ("source" in target) return `${targetLabel(target)}/file-audit`
  if (target.seedTry === undefined) return `${targetLabel(target)}/commit-audit`
  const { roundFolder, build } = target.seedTry
  return seedBuildNames(roundFolder, build).auditForm
}
