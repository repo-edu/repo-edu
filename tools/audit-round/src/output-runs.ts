import { stat } from "node:fs/promises"
import { basename, join } from "node:path"
import type { ExecutionContext, RoundDataRoots } from "./context.js"
import type { ModelReleases } from "./feedback.js"
import { readPreviousRoundModels } from "./model-change.js"
import type { OpenDeferral } from "./open-deferrals.js"
import type {
  AuditorLaneDescriptor,
  MultiFileRoundDataConfig,
  Run,
} from "./output.js"
import {
  capabilityTag,
  phaseSelection,
  type RunEntry,
  slotKey,
} from "./output-format.js"
import type { RoundPhase } from "./phase.js"
import { auditOutcomeSummary } from "./phase-outcome.js"
import {
  closePhase,
  implementationPhase,
  type PhaseRun,
  type RoundPhases,
  roundPhases,
  targetAuditLevel,
} from "./phase-runs.js"
import {
  type RoundData,
  roundDataIdentity,
  stoppedEarly,
} from "./round-data.js"
import { readStoredRound, roundDataFilename } from "./round-data-files.js"
import {
  closeLogFilename,
  type FileKind,
  newestRound,
  phaseFilename,
  roundIdentity,
  roundRecordForm,
  stepScopeText,
  targetLabel,
  targetRoundFolder,
} from "./round-paths.js"
import {
  continuedSetup,
  type RoundSetup,
  settledAccount,
} from "./round-setup.js"
import { type Assistant, noOverride } from "./selection.js"
import { coderSchema, type RoundSettings } from "./settings.js"
import {
  type AuditTarget,
  isActivePlanPath,
  planPhase,
  planStem,
} from "./target.js"

export type RoundDocuments = {
  readonly report: string
  /** One vet report per vetter of the panel, in panel order. */
  readonly vets: readonly string[]
  readonly rebut: string
  /** The ruler report, which sorts after the rebuttal report; null for a file audit. */
  readonly ruler: string | null
  readonly ruling: string
}

function resolvedRun(
  run: PhaseRun,
  releases: Record<Assistant, ModelReleases>,
) {
  return phaseSelection(run.model, releases[run.assistant])
}

/** Settings recorded for the model read-out, resolved by the execution owner. */
function roundSettingsData(
  releases: Record<Assistant, ModelReleases>,
  phases: Pick<RoundPhases, "vet" | "rule" | "fix">,
): RoundData["settings"] {
  return {
    vetters: phases.vet.map((vet) => ({
      assistant: vet.assistant,
      ...resolvedRun(vet, releases),
    })),
    ...(phases.rule === null
      ? {}
      : {
          ruler: {
            assistant: phases.rule.assistant,
            ...resolvedRun(phases.rule, releases),
          },
        }),
    fix: {
      assistant: phases.fix.assistant,
      ...resolvedRun(phases.fix, releases),
    },
  }
}

/** The tag every file of a phase carries, known before any file reserves the round. */
function fileTag(
  entry: RunEntry,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
): string {
  return capabilityTag(entry, releases[entry.assistant], settings)
}

/** Where a round's entry is stored; a plan outside the active folder keeps none. */
export function roundDataPath(
  setup: Pick<ExecutionContext, "activeRoot" | "evidenceRoot" | "roundRoot"> &
    AuditTarget,
): string | null {
  if ("groups" in setup)
    return join(
      targetRoundFolder(setup),
      roundDataFilename(targetLabel(setup), "series"),
    )
  if ("source" in setup)
    return join(
      targetRoundFolder(setup),
      roundDataFilename(targetLabel(setup), "file"),
    )
  return isActivePlanPath(setup.activeRoot, setup.plan)
    ? join(
        setup.roundRoot,
        roundDataFilename(planStem(setup.plan), setup.roundKind),
      )
    : null
}

/**
 * A chained round is the planning round an implementation series adds for
 * open deferrals into the plan repo. A deferral list alone does not mark one,
 * because an implementation round also receives and stores the deferrals into
 * Repo Edu.
 */
export function chainedCall(
  setup: AuditTarget & { readonly deferrals?: readonly OpenDeferral[] },
): boolean {
  return setup.roundKind === "planning" && setup.deferrals !== undefined
}
export function chainedEntry(stored: RoundData): boolean {
  return "phase" in stored && stored.deferrals !== undefined
}

/**
 * Continue only the target's newest round. It must have stopped early, saved
 * its audit result and kept the audit report file. The chained kind must
 * match the call. For a planning round, the plan phase must match too.
 */
async function continuedRound(
  call: RoundSetup,
  data: string,
): Promise<{
  readonly stored: RoundData
  readonly setup: RoundSetup
} | null> {
  const label = targetLabel(call)
  const round = await newestRound(call, label)
  if (round === null) return null
  const grouped = await readStoredRound(data, label, round)
  if (
    grouped === null ||
    grouped.lanes.length !== 1 ||
    grouped.merge.kind !== "none" ||
    grouped.lanes[0].auditorIndex !== undefined
  )
    return null
  const stored = grouped.lanes[0]
  if (
    !stoppedEarly(grouped) ||
    stored.reports?.audit !== true ||
    ("phase" in stored &&
      (!("plan" in call) || stored.phase !== planPhase(call.plan))) ||
    "source" in stored !== "source" in call ||
    ("source" in stored && "source" in call && stored.source !== call.source) ||
    chainedEntry(stored) !== chainedCall(call)
  )
    return null
  const setup = { ...call, ...continuedSetup(stored) } as RoundSetup
  const { nameStart } = await roundIdentity(setup, round)
  const report = join(
    targetRoundFolder(call),
    `${phaseFilename(nameStart, "audit", stored.tag)}.md`,
  )
  try {
    if (!(await stat(report)).isFile()) return null
  } catch {
    return null
  }
  return { stored, setup }
}

/** Build Level-1 viewer lane descriptors (`auditor-1..auditor-n`) from multi-auditor report configs. */
export function auditorLanesFromReports(
  reports: MultiFileRoundDataConfig["reports"],
): readonly AuditorLaneDescriptor[] {
  return reports.map((report) => ({
    auditorIndex: report.auditorIndex,
    assistant: report.auditor.assistant,
    model: report.auditor.model,
    effort: report.auditor.effort,
  }))
}

/** Stage label for the viewer. Each step scope counts its own rounds. */
export function roundStripLabel(
  setup: AuditTarget & { readonly deferrals?: readonly OpenDeferral[] },
  round: number,
  phaseRound: number,
  implementationSeriesScope: string | undefined,
): string {
  if ("scope" in setup) {
    return `Audit S${setup.scope}${round === 1 ? "" : ` ·${round}`}`
  }
  if ("plan" in setup) {
    if (chainedCall(setup)) {
      return implementationSeriesScope === undefined
        ? "Defer"
        : `Defer S${implementationSeriesScope}`
    }
    const phase = planPhase(setup.plan) === "widening" ? "Widen" : "Detail"
    return `${phase} ${phaseRound}`
  }
  return `Round ${round}`
}

/**
 * Describe the round a call opens. A continued round keeps its number, files
 * and the selections fixed by the stored entry. Each other phase takes the
 * current settings. If no stopped round qualifies, claim the next number.
 */
export async function roundRun(
  call: RoundSetup & {
    readonly implementationSeriesScope?: string
    readonly openedSeriesScope?: string
  },
  started: number,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
  rerun: string,
): Promise<
  Run & {
    readonly nameStart: string
    readonly watch: string | null
    readonly documents: RoundDocuments
    readonly paths: { readonly claim: string | null; readonly markdown: string }
    /** What the round runs on: the call's setup, or the stopped round's. */
    readonly setup: RoundSetup
    /** The stored entry of the stopped round this run continues. */
    readonly stored?: RoundData
  }
> {
  const dataPath = roundDataPath(call)
  const continued =
    dataPath === null ? null : await continuedRound(call, dataPath)
  const setup = continued?.setup ?? call
  const correctionCount = setup.deferrals?.length
  const stored = continued?.stored
  const settled = stored && settledAccount(stored) ? stored : undefined
  const phases = roundPhases(
    setup.auditor,
    setup.override ?? noOverride,
    settings,
    setup,
    targetAuditLevel(setup),
    setup.fast,
  )
  const folder = targetRoundFolder(setup)
  const entry = (phase: SinglePhase): RunEntry => {
    const run = phases[phase]
    if (run === null) throw new Error(`Round has no ${phase} phase selection`)
    return { phase, ...run }
  }
  const tag = (phase: SinglePhase): string =>
    fileTag(entry(phase), releases, settings)
  // The close runs alone, so a round needs no close tag.
  for (const phase of singlePhases) {
    if (phase !== "close" && phases[phase] !== null) tag(phase)
  }
  // Saved report tags and panel settings both follow panel order.
  const panel = settled
    ? settled.settings.vetters.map((vetter) =>
        implementationPhase(coderSchema.parse(vetter), "stored round panel"),
      )
    : phases.vet
  const vets = panel.map((run, index) => {
    const vet = { phase: "vet", ...run } as const
    const tag =
      settled?.reports?.vets[index] ?? fileTag(vet, releases, settings)
    return { ...vet, tag }
  })
  const { nameStart, title, phaseRound } = await roundIdentity(
    setup,
    stored?.round,
  )
  const identity = roundDataIdentity(nameStart)
  const previousModels = await readPreviousRoundModels(setup)
  const named = (kind: FileKind, tag: string) =>
    join(folder, phaseFilename(nameStart, kind, tag))
  const path = (kind: FileKind, phase: SinglePhase) => named(kind, tag(phase))
  // The kept audit report fixes a continued round's audit tag, which names
  // the audit report, the transcript, the log and the stored entry.
  const auditTag = stored?.tag ?? tag("audit")
  const base = named("round", auditTag)
  const audit = entry("audit")
  const record =
    dataPath === null
      ? undefined
      : {
          path: dataPath,
          ...identity,
          tag: auditTag,
          settings: settled?.settings ?? roundSettingsData(releases, phases),
          auditor: stored?.auditor ?? {
            assistant: audit.assistant,
            ...resolvedRun(audit, releases),
            chosenBy: setup.auditorSelectionSource,
            seat: resolvedRun(audit, releases),
          },
          ...(setup.pool === undefined ? {} : { pool: setup.pool }),
          started: stored?.started ?? new Date(started).toISOString(),
        }
  const data =
    record === undefined
      ? undefined
      : "groups" in setup
        ? {
            ...record,
            originalGroups: setup.originalGroups.map(
              ({ repository, commits, startingHead }) => ({
                repository,
                commits,
                startingHead,
              }),
            ),
            groups: setup.groups.map(
              ({ repository, commits, startingHead, references }) => ({
                repository,
                commits,
                startingHead,
                references,
              }),
            ),
          }
        : "source" in setup
          ? {
              ...record,
              source: setup.source,
              ...(setup.knownSeeds === undefined
                ? {}
                : { knownSeeds: setup.knownSeeds }),
            }
          : setup.roundKind === "planning"
            ? {
                ...record,
                phase: planPhase(setup.plan),
                ...(setup.deferrals === undefined
                  ? {}
                  : { deferrals: setup.deferrals }),
                ...(call.openedSeriesScope === undefined
                  ? {}
                  : { openedSeriesScope: call.openedSeriesScope }),
              }
            : {
                ...record,
                scope: setup.scope,
                ...(setup.deferrals === undefined
                  ? {}
                  : { deferrals: setup.deferrals }),
              }
  const hasWatch =
    ("plan" in setup || ("groups" in setup && setup.seedTry !== undefined)) &&
    phases.watch !== null
  const runPhases: readonly RunEntry[] = [
    audit,
    ...vets,
    entry("rebut"),
    ...(phases.rule === null ? [] : [entry("rule")]),
    entry("fix"),
    ...(hasWatch ? [entry("watch")] : []),
  ]
  // Unfinished reviews keep only the measurements of the newly selected panel.
  const slots = new Set(
    runPhases.map((phase) => slotKey(phase.phase, phase.tag)),
  )
  return {
    nameStart,
    watch: phases.watch === null ? null : `${path("watch", "watch")}.md`,
    documents: {
      report: `${named("audit", auditTag)}.md`,
      vets: vets.map((vet) => `${named("vet", vet.tag)}.md`),
      rebut: `${path("rebut", "rebut")}.md`,
      ruler: phases.rule === null ? null : `${path("rule", "rule")}.md`,
      ruling: `${path("ruling", "fix")}.md`,
    },
    name: "Audit round",
    label: roundStripLabel(
      setup,
      identity.round,
      phaseRound,
      call.implementationSeriesScope,
    ),
    target: "plan" in setup ? planStem(setup.plan) : targetLabel(setup),
    ...("plan" in setup ? {} : { form: roundRecordForm(setup) }),
    title: stored === undefined ? title : `${title}, continued`,
    ...(call.implementationSeriesScope !== undefined &&
    correctionCount !== undefined
      ? {
          openingNote: `The implementation audit series for ${stepScopeText(call.implementationSeriesScope)} uses this round to review ${correctionCount} deferred plan correction${correctionCount === 1 ? "" : "s"}.`,
        }
      : {}),
    phases: runPhases,
    paths: {
      claim:
        stored === undefined ? join(folder, `${nameStart}-0-claim.md`) : null,
      log: `${base}.log`,
      markdown: `${base}.md`,
      mode: stored === undefined ? "wx" : "a",
    },
    previousModels,
    rerun,
    setup,
    ...(stored === undefined
      ? {}
      : {
          stored,
          keptAudits: [
            {
              assistant: stored.auditor.assistant,
              model: stored.auditor.model,
              effort: stored.auditor.effort,
              tag: auditTag,
              reportPath: `${named("audit", auditTag)}.md`,
              outcome: auditOutcomeSummary(stored.findings),
            },
          ],
          continued: stored.phases.filter(
            (phase) =>
              phase.phase !== "judge" &&
              slots.has(
                slotKey(
                  phase.phase,
                  phase.phase === "vet" ? phase.tag : undefined,
                ),
              ),
          ),
        }),
    ...(data === undefined ? {} : { data }),
    releases,
    settings,
    started,
  }
}

/** Every single-session phase of a standard round, excluding vet panels and merges. */
type SinglePhase = Exclude<RoundPhase, "vet" | "merge">
const singlePhases: readonly SinglePhase[] = [
  "audit",
  "rebut",
  "rule",
  "fix",
  "watch",
  "close",
]

/**
 * The capability tag and model record the close's commits carry, resolved
 * from the close selection alone so a close that starts no session can still
 * stamp the commit it writes.
 */
export function closeStamps(
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
): { readonly tag: string; readonly record: string } {
  const phase = { phase: "close", ...closePhase(settings) } as const
  const { model, effort } = phaseSelection(
    phase.model,
    releases[phase.assistant],
  )
  return {
    tag: fileTag(phase, releases, settings),
    record: `${model} ${effort}`,
  }
}

/**
 * A close logs in the round folder under the plan's stem and keeps no transcript.
 * Its session cannot tell its own capability, so the run hands it the tag and
 * model record its commits carry.
 */
export async function closeRun(
  plan: string,
  roots: RoundDataRoots,
  started: number,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
): Promise<Run & { readonly tag: string; readonly record: string }> {
  const phase = { phase: "close", ...closePhase(settings) } as const
  const { tag, record } = closeStamps(releases, settings)
  return {
    tag,
    record,
    name: "Close",
    label: "Close",
    title: `Close of plan ${basename(plan)}`,
    target: planStem(plan),
    phases: [phase],
    settings,
    releases,
    paths: {
      claim: null,
      log: join(roots.roundRoot, closeLogFilename(planStem(plan), tag)),
      markdown: null,
      mode: "w",
    },
    previousModels: await readPreviousRoundModels(roots),
    started,
  }
}
