import { stat } from "node:fs/promises"
import { join } from "node:path"
import { auditorSetting } from "./entries.js"
import { errorMessage, type ModelReleases } from "./feedback.js"
import {
  applyMergedWinners,
  type MergeReading,
  type MergeReportBundle,
  type MergeReportInput,
  mergedContestScope,
  mergedRulingQuestions,
  openMergedContests,
} from "./file-audit-merge.js"
import type { FileTarget } from "./file-target.js"
import { seriesOpeningLine } from "./judge.js"
import { readPreviousRoundModels } from "./model-change.js"
import type { OpenDeferral } from "./open-deferrals.js"
import type {
  ContinuedSlot,
  KeptAuditDescriptor,
  MultiFileRoundDataConfig,
  Run,
} from "./output.js"
import {
  capabilityTag,
  phaseSelection,
  type RanPhase,
  type RunEntry,
  slotKey,
} from "./output-format.js"
import {
  auditorLanesFromReports,
  chainedCall,
  chainedEntry,
  roundDataPath,
  roundStripLabel,
} from "./output-runs.js"
import type { Phase, SeedScope } from "./phase.js"
import { auditOutcomeSummary } from "./phase-outcome.js"
import {
  type AuditLevelKind,
  auditPhase,
  implementationPhase,
  mergerPhase,
  type PhaseRun,
  panelPhases,
  type RoundFixer,
  rulerPhase,
  targetAuditLevel,
  watchPhase,
} from "./phase-runs.js"
import {
  type CompletionInput,
  concludeClean,
  concludeFixed,
} from "./round-completion.js"
import {
  type LandedCommit,
  type MergeRoundData,
  type RoundAccount,
  type RoundData,
  roundDataIdentity,
  stoppedEarly,
} from "./round-data.js"
import { readStoredRound, type StoredRound } from "./round-data-files.js"
import type { KnownFileAuditSeed, RoundFinding } from "./round-data-findings.js"
import { settleMergedLaneFindings } from "./round-data-settlement.js"
import type { RoundDependencies } from "./round-dependencies.js"
import { type FixTargetInput, runFix, selectedFixerSide } from "./round-fix.js"
import {
  newestRound,
  phaseFilename,
  roundIdentity,
  roundRecordForm,
  stepScopeText,
  targetLabel,
  targetRoundFolder,
} from "./round-paths.js"
import { type Review, reportPhase, reviewRound } from "./round-review.js"
import {
  contestScope,
  disputedFindings,
  openContests,
  recordWinners,
  rulerFindings,
  rulingQuestions,
  seriousFindings,
} from "./round-rulings.js"
import {
  continuedSetup,
  type FailedRound,
  type MultiFileRoundState,
  type PanelRun,
  phaseContext,
  type RoundResult,
  storedAccount,
  type WatchTarget,
} from "./round-setup.js"
import {
  type Assistant,
  type Effort,
  efforts,
  listedSeat,
  noOverride,
} from "./selection.js"
import { type Auditor, coderSchema, type RoundSettings } from "./settings.js"
import type { Repository } from "./subject.js"
import {
  type AuditTarget,
  planPhase,
  planStem,
  type RoundContext,
  reportTarget,
} from "./target.js"

/** Setup for a multi-auditor round on a plan, commit or file target. */
export type MultiFileRoundSetup = RoundContext &
  AuditTarget &
  RoundFixer & {
    readonly auditors: readonly Auditor[]
    readonly fast?: boolean
    /** The auditor list the runner routes between, present only for an automatic series. */
    readonly pool?: readonly Auditor[]
    /** The open deferrals this round must inspect and settle. */
    readonly deferrals?: readonly OpenDeferral[]
    /** Stored seeds handed to a file round's audit and vet phases. */
    readonly knownSeeds?: readonly KnownFileAuditSeed[]
    /** The parent implementation scope when a chained deferral planning round runs. */
    readonly implementationSeriesScope?: string
  }

/** Phase document paths owned by one auditor position in a multi-auditor round. */
export type MultiFileAuditorDocuments = {
  readonly auditorIndex: number
  readonly tag: string
  readonly report: string
  readonly vets: readonly string[]
  readonly rebut: string
  readonly ruler: string | null
}

/** All phase document paths for a multi-auditor round. */
export type MultiFileRoundDocuments = {
  readonly reports: readonly MultiFileAuditorDocuments[]
  readonly merge: string
  readonly mergeTag: string
  readonly ruling: string
}

/** Resolved phase runs, documents and optional kept state for one auditor position. */
export type MultiFileAuditorSlot = {
  readonly auditorIndex: number
  readonly tag: string
  readonly audit: PhaseRun
  readonly rebut: PhaseRun
  readonly vets: readonly PanelRun[]
  readonly rule: PhaseRun | null
  readonly documents: MultiFileAuditorDocuments
  readonly stored?: RoundData
}

export type MultiFileRoundInput = RoundContext &
  AuditTarget &
  RoundFixer & {
    readonly slots: readonly MultiFileAuditorSlot[]
    readonly merger: PhaseRun
    readonly documents: MultiFileRoundDocuments
    readonly transcript: string
    readonly watch?: WatchTarget | null
    readonly pool?: readonly Auditor[]
    readonly deferrals?: readonly OpenDeferral[]
    readonly knownSeeds?: readonly KnownFileAuditSeed[]
    readonly stored?: StoredRound
    readonly storedMerge?: MergeRoundData
  }

export type StoppedFileRoundKind = "none" | "single" | "multi"

export type RoundRoute = "single" | "multi"

export type MultiFileRoundRun = Run & {
  readonly nameStart: string
  readonly watch: string | null
  readonly documents: MultiFileRoundDocuments
  readonly slots: readonly MultiFileAuditorSlot[]
  readonly merger: PhaseRun
  readonly setup: MultiFileRoundSetup
  readonly knownSeeds?: readonly KnownFileAuditSeed[]
  readonly stored?: StoredRound
  readonly storedMerge?: MergeRoundData
  readonly continuedSummary: {
    readonly round: number
    readonly status: RoundData["status"]
    readonly reports: number
  } | null
  readonly paths: { readonly claim: string | null; readonly markdown: string }
}

export type ParallelRoundRouting = {
  /** Series state used for `Opening round: …` and `Next round: …`; omit for file audits and `--auditor` rounds. */
  readonly series?: {
    readonly completed: number
    readonly maximumAutomaticRounds: number
    readonly decisionReason: string | null
  }
  /** Optional watch target builder when the run defines a watch file. */
  readonly watch?: (watchPath: string) => WatchTarget | null
}

export type PreparedParallelRound = {
  readonly run: MultiFileRoundRun
  /** `Continuing round …`, `Opening round: …` or `Next round: …`, or null when none applies. */
  readonly openingLine: string | null
  readonly runInput: MultiFileRoundInput
}

/**
 * Decide between a one-lane round and a parallel round from the newest stopped
 * round's kind and the due auditors.
 */
export function selectRoundRoute(
  stoppedKind: StoppedFileRoundKind,
  dueAuditors: readonly Auditor[],
): RoundRoute {
  if (stoppedKind === "multi") return "multi"
  if (stoppedKind === "none" && dueAuditors.length > 1) return "multi"
  return "single"
}

async function pathIsFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

function matchesRoundCall(
  stored: StoredRound,
  call: AuditTarget & { readonly deferrals?: readonly OpenDeferral[] },
): boolean {
  if ("source" in call) {
    return (
      stored.kind === "file" &&
      stored.lanes.every((lane) => lane.source === call.source) &&
      (stored.merge.kind === "none" ||
        stored.merge.entry.source === call.source)
    )
  }
  if ("groups" in call) return stored.kind === "commit"
  if (call.roundKind === "planning") {
    return (
      stored.kind === "planning" &&
      stored.lanes[0].phase === planPhase(call.plan) &&
      chainedEntry(stored.lanes[0]) === chainedCall(call)
    )
  }
  // Implementation rounds already matched the padded targetLabel (`3` and `3-3` share `03..03`).
  return stored.kind === "implementation"
}

/**
 * Whether a stopped multi-lane plan or commit round already completed its clean
 * record or fix and only needs to finish its watch, deferral chain or series
 * decision.
 */
export function settledMultiRound(stored: StoredRound): boolean {
  if (stored.kind === "file") return false
  if (stored.merge.kind === "failed" || stored.effectiveFindings === null)
    return false
  if (stored.effectiveFindings.length === 0) {
    return (
      stored.landedCommits.length > 0 &&
      stored.lanes.every((lane) => lane.commits.length > 0)
    )
  }
  if (stored.kind !== "commit" && stored.landedCommits.length === 0)
    return false
  return (
    stored.effectiveFindings.every((finding) => finding.outcome !== null) &&
    stored.lanes.every((lane) =>
      lane.findings.every((finding) => finding.outcome !== null),
    )
  )
}

/**
 * Inspect any target's newest round on disk to tell whether a stopped
 * single-auditor round or a stopped multi-auditor round waits to continue.
 */
export async function latestStoppedRoundKind(
  context: Pick<RoundContext, "activeRoot" | "evidenceRoot" | "roundRoot"> &
    AuditTarget & { readonly deferrals?: readonly OpenDeferral[] },
): Promise<StoppedFileRoundKind> {
  const dataPath = roundDataPath(context)
  if (dataPath === null) return "none"
  const label = targetLabel(context)
  const round = await newestRound(context, label)
  if (round === null) return "none"
  const stored = await readStoredRound(dataPath, label, round)
  if (
    stored === null ||
    !stoppedEarly(stored) ||
    !matchesRoundCall(stored, context)
  )
    return "none"
  const isMulti =
    stored.merge.kind !== "none" ||
    stored.lanes.some((lane) => lane.auditorIndex !== undefined)
  const folder = targetRoundFolder(context)
  const nameStart = `${label}-${String(round).padStart(2, "0")}`
  if (isMulti) {
    if (stored.landedCommits.length > 0) return "multi"
    for (const lane of stored.lanes) {
      if (lane.auditorIndex === undefined || lane.reports?.audit !== true)
        return "none"
      const reportPath = join(
        folder,
        `${phaseFilename(nameStart, "audit", lane.tag, lane.auditorIndex)}.md`,
      )
      if (!(await pathIsFile(reportPath))) return "none"
    }
    return "multi"
  }
  const lane = stored.lanes[0]
  if (lane.reports?.audit !== true) return "none"
  const reportPath = join(
    folder,
    `${phaseFilename(nameStart, "audit", lane.tag)}.md`,
  )
  return (await pathIsFile(reportPath)) ? "single" : "none"
}

/**
 * Inspect the source file's newest round on disk to tell whether a stopped
 * single-auditor round or a stopped multi-auditor round waits to continue.
 */
export async function latestStoppedFileRoundKind(
  context: Pick<RoundContext, "evidenceRoot" | "roundRoot"> & FileTarget,
): Promise<StoppedFileRoundKind> {
  return latestStoppedRoundKind({ ...context, activeRoot: "" })
}

function resolvedRun(
  run: PhaseRun,
  releases: Record<Assistant, ModelReleases>,
) {
  return phaseSelection(run.model, releases[run.assistant])
}

function fileTag(
  entry: RunEntry,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
): string {
  return capabilityTag(entry, releases[entry.assistant], settings)
}

function restoredRanPhase(
  phase: RoundData["phases"][number] | MergeRoundData["phases"][number],
  tag?: string,
): RanPhase {
  return {
    phase: phase.phase as Phase,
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
  }
}

function keptMergerRun(
  stored: MergeRoundData,
  level: AuditLevelKind,
): PhaseRun {
  const recorded = stored.phases.find((phase) => phase.phase === "merge")
  const selection = recorded?.launched ?? stored.merger
  if (
    selection.effort === null ||
    !efforts.includes(selection.effort as Effort)
  )
    throw new Error(
      `The stopped round ${stored.target} ${stored.round} recorded no supported merge effort`,
    )
  const source =
    level === "file-audit"
      ? "audit-round file-audit merger"
      : level === "planning"
        ? "audit-round planning merger"
        : "audit-round implementation merger"
  return implementationPhase(
    {
      assistant: stored.merger.assistant,
      model: selection.model,
      effort: selection.effort as Effort,
    },
    source,
  )
}

function formatCommitCount(count: number): string {
  return `${count} landed fix ${count === 1 ? "commit" : "commits"}`
}

function roundJudgedRepos(
  input: AuditTarget,
  accounts: readonly RoundAccount[],
): readonly Repository[] {
  const seen = new Set<Repository>(
    accounts.flatMap((account) => account.judgedRepos),
  )
  const ordered = (["plan", "repo-edu"] as const).filter((repository) =>
    seen.has(repository),
  )
  if (ordered.length > 0) return ordered
  return "plan" in input && input.roundKind === "planning"
    ? ["plan"]
    : ["repo-edu"]
}

type MissingLaneReview =
  | { readonly kind: "audit"; readonly path: string }
  | { readonly kind: "vet-panel" }
  | { readonly kind: "vet"; readonly path: string }
  | { readonly kind: "rebut"; readonly path: string }
  | { readonly kind: "ruler"; readonly path: string | null }

async function missingKeptLaneReview(
  slot: MultiFileAuditorSlot,
): Promise<MissingLaneReview | null> {
  const stored = slot.stored
  if (stored === undefined || stored.reports?.audit !== true) {
    return { kind: "audit", path: slot.documents.report }
  }
  if (!stored.findings.some((finding) => finding.number !== null)) return null
  const keptVets = stored.reports.vets
  if (
    keptVets.length !== slot.vets.length ||
    slot.vets.some((vet) => !keptVets.includes(vet.tag))
  ) {
    return { kind: "vet-panel" }
  }
  for (const vet of slot.vets) {
    if (!(await pathIsFile(vet.report))) {
      return { kind: "vet", path: vet.report }
    }
  }
  const needsRebut = stored.findings.some(
    (finding) =>
      finding.number !== null &&
      finding.reviews.some(
        (review) =>
          keptVets.includes(review.vet) && review.verdict !== "accept",
      ),
  )
  if (!needsRebut) return null
  if (
    stored.reports.rebut !== true ||
    !(await pathIsFile(slot.documents.rebut))
  ) {
    return { kind: "rebut", path: slot.documents.rebut }
  }
  const needsRule =
    slot.rule !== null && rulerFindings(storedAccount(stored)).length > 0
  if (!needsRule) return null
  if (
    stored.reports.rule !== true ||
    slot.documents.ruler === null ||
    !(await pathIsFile(slot.documents.ruler))
  ) {
    return { kind: "ruler", path: slot.documents.ruler }
  }
  return null
}

async function verifyKeptMergeForLandedCommits(
  storedMerge: MergeRoundData,
  storedMergePath: string,
  slots: readonly MultiFileAuditorSlot[],
): Promise<void> {
  const fail = (detail: string): never => {
    throw new Error(
      `Cannot continue ${storedMerge.target} round ${storedMerge.round}: ${detail}, while ${formatCommitCount(storedMerge.commits.length)} cite its merged finding numbers`,
    )
  }
  if (!(await pathIsFile(storedMergePath))) {
    fail(`saved merge report ${storedMergePath} is missing`)
  }
  for (const slot of slots) {
    const missing = await missingKeptLaneReview(slot)
    if (missing === null) continue
    switch (missing.kind) {
      case "audit":
        fail(`saved audit report ${missing.path} is missing`)
        break
      case "vet-panel":
        fail(
          `auditor ${slot.auditorIndex}'s vet panel no longer matches its saved reviews`,
        )
        break
      case "vet":
        fail(`saved vet report ${missing.path} is missing`)
        break
      case "rebut":
        fail(`saved rebuttal report ${missing.path} is missing`)
        break
      case "ruler":
        fail(`saved ruler report ${missing.path ?? "(none)"} is missing`)
        break
    }
  }
}

/**
 * Describe a multi-auditor round on a plan, commit or file target, continuing
 * a stopped multi-auditor round when every saved lane finished its audit and
 * kept its audit report on disk, or claiming a new round otherwise.
 */
export async function multiFileRoundRun(
  call: MultiFileRoundSetup,
  started: number,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
  rerun: string,
): Promise<MultiFileRoundRun> {
  const level = targetAuditLevel(call)
  const label = targetLabel(call)
  const folder = targetRoundFolder(call)
  const dataPath = roundDataPath(call)
  const latest = dataPath === null ? null : await newestRound(call, label)
  let continued: {
    readonly round: number
    readonly stored: StoredRound
    readonly reports: readonly RoundData[]
    readonly merge?: MergeRoundData
  } | null = null

  if (dataPath !== null && latest !== null) {
    const found = await readStoredRound(dataPath, label, latest)
    if (
      found !== null &&
      stoppedEarly(found) &&
      matchesRoundCall(found, call)
    ) {
      const isMulti =
        found.merge.kind !== "none" ||
        found.lanes.some((lane) => lane.auditorIndex !== undefined)
      if (isMulti) {
        const { nameStart } = await roundIdentity(call, latest)
        let allAuditsKept = true
        for (const report of found.lanes) {
          const reportPath = join(
            folder,
            `${phaseFilename(nameStart, "audit", report.tag, report.auditorIndex)}.md`,
          )
          const hasAudit =
            report.auditorIndex !== undefined &&
            report.reports?.audit === true &&
            (await pathIsFile(reportPath))
          if (!hasAudit) {
            if (found.landedCommits.length > 0) {
              throw new Error(
                `Cannot continue ${found.target} round ${found.round}: saved audit report ${reportPath} is missing, while ${formatCommitCount(found.landedCommits.length)} cite this round's finding numbers`,
              )
            }
            allAuditsKept = false
            break
          }
        }
        if (allAuditsKept) {
          continued = {
            round: latest,
            stored: found,
            reports: found.lanes,
            ...(found.merge.kind === "none"
              ? {}
              : { merge: found.merge.entry }),
          }
        }
      }
    }
  }

  const firstKept = continued?.reports[0]
  const restored = firstKept === undefined ? null : continuedSetup(firstKept)
  const restoredFields = {
    ...(restored?.deferrals !== undefined
      ? { deferrals: restored.deferrals }
      : {}),
    ...(restored?.knownSeeds !== undefined
      ? { knownSeeds: restored.knownSeeds }
      : {}),
  }
  const setup: MultiFileRoundSetup =
    "groups" in call &&
    restored?.originalGroups !== undefined &&
    restored.groups !== undefined
      ? {
          ...call,
          ...restoredFields,
          originalGroups: restored.originalGroups,
          groups: restored.groups,
        }
      : { ...call, ...restoredFields }

  const settled =
    continued !== null && settledMultiRound(continued.stored)
      ? continued.stored
      : undefined
  const { nameStart, title, phaseRound } = await roundIdentity(
    setup,
    continued?.round,
  )
  const identity = roundDataIdentity(nameStart)
  const previousModels = await readPreviousRoundModels(setup)
  const fixRun = implementationPhase(setup.fixer, setup.fixerSource)
  const fixTag = fileTag({ phase: "fix", ...fixRun }, releases, settings)
  const defaultRulerRun =
    level === "file-audit" ? null : rulerPhase(level, settings)
  const hasWatch =
    "plan" in setup || ("groups" in setup && setup.seedTry !== undefined)
  const watchRun =
    level === "file-audit" || !hasWatch ? null : watchPhase(level, settings)

  const slotSources: readonly (
    | { readonly index: number; readonly stored: RoundData }
    | { readonly index: number; readonly configured: Auditor }
  )[] =
    continued !== null
      ? continued.reports.map((stored) => ({
          index: stored.auditorIndex as number,
          stored,
        }))
      : setup.auditors.map((configured, position) => ({
          index: position + 1,
          configured,
        }))

  const startedIso =
    continued?.stored.started ?? new Date(started).toISOString()
  const knownSeeds = setup.knownSeeds

  const slots: MultiFileAuditorSlot[] = []
  const runPhases: RunEntry[] = []
  const continuedSlots: ContinuedSlot[] = []
  const keptAudits: KeptAuditDescriptor[] = []
  const reportConfigs: MultiFileRoundDataConfig["reports"][number][] = []

  const fixSettingsData = {
    assistant: fixRun.assistant,
    ...resolvedRun(fixRun, releases),
  }

  for (const source of slotSources) {
    const { index } = source
    let stored: RoundData | undefined
    let auditRun: PhaseRun
    if ("stored" in source) {
      stored = source.stored
      const restoredSlot = continuedSetup(stored)
      auditRun = auditPhase(
        {
          assistant: restoredSlot.auditor,
          override: restoredSlot.override ?? noOverride,
        },
        settings,
      )
    } else {
      auditRun = auditPhase(listedSeat(source.configured), settings)
    }
    const vetRuns =
      settled !== undefined && stored !== undefined
        ? stored.settings.vetters.map((vetter) =>
            implementationPhase(
              coderSchema.parse(vetter),
              "stored round panel",
            ),
          )
        : panelPhases(level, auditRun.assistant, settings, setup.fast)
    const auditEntry: RunEntry = {
      phase: "audit",
      tag: String(index),
      ...auditRun,
    }
    const auditTag =
      stored !== undefined
        ? stored.tag
        : fileTag(auditEntry, releases, settings)
    const reportPath = join(
      folder,
      `${phaseFilename(nameStart, "audit", auditTag, index)}.md`,
    )
    const vets: PanelRun[] = vetRuns.map((run, vetIndex) => {
      const tag =
        (settled !== undefined ? stored?.reports?.vets[vetIndex] : undefined) ??
        fileTag({ phase: "vet", ...run }, releases, settings)
      return {
        run,
        tag,
        report: join(
          folder,
          `${phaseFilename(nameStart, "vet", tag, index)}.md`,
        ),
      }
    })
    const rebutPath = join(
      folder,
      `${phaseFilename(nameStart, "rebut", auditTag, index)}.md`,
    )
    const slotRulerRun =
      defaultRulerRun === null
        ? null
        : settled !== undefined && stored?.settings.ruler !== undefined
          ? implementationPhase(
              coderSchema.parse(stored.settings.ruler),
              "stored round ruler",
            )
          : defaultRulerRun
    const rulerPath =
      slotRulerRun === null
        ? null
        : join(
            folder,
            `${phaseFilename(
              nameStart,
              "rule",
              fileTag({ phase: "rule", ...slotRulerRun }, releases, settings),
              index,
            )}.md`,
          )
    const documents: MultiFileAuditorDocuments = {
      auditorIndex: index,
      tag: auditTag,
      report: reportPath,
      vets: vets.map((vet) => vet.report),
      rebut: rebutPath,
      ruler: rulerPath,
    }

    slots.push({
      auditorIndex: index,
      tag: auditTag,
      audit: auditRun,
      rebut: auditRun,
      vets,
      rule: slotRulerRun,
      documents,
      ...(stored === undefined ? {} : { stored }),
    })

    runPhases.push(auditEntry)
    for (const vet of vets) {
      runPhases.push({
        phase: "vet",
        tag: `${index} ${vet.tag}`,
        ...vet.run,
      })
    }
    runPhases.push({ phase: "rebut", tag: String(index), ...auditRun })
    if (slotRulerRun !== null) {
      runPhases.push({ phase: "rule", tag: String(index), ...slotRulerRun })
    }

    reportConfigs.push({
      auditorIndex: index,
      tag: auditTag,
      settings:
        settled !== undefined && stored !== undefined
          ? stored.settings
          : {
              vetters: vetRuns.map((vet) => ({
                assistant: vet.assistant,
                ...resolvedRun(vet, releases),
              })),
              ...(slotRulerRun === null
                ? {}
                : {
                    ruler: {
                      assistant: slotRulerRun.assistant,
                      ...resolvedRun(slotRulerRun, releases),
                    },
                  }),
              fix: fixSettingsData,
            },
      auditor:
        stored !== undefined
          ? stored.auditor
          : {
              assistant: auditRun.assistant,
              ...resolvedRun(auditRun, releases),
              chosenBy: "settings",
              seat: resolvedRun(auditRun, releases),
            },
    })

    if (stored !== undefined) {
      keptAudits.push({
        auditorIndex: index,
        assistant: stored.auditor.assistant,
        model: stored.auditor.model,
        effort: stored.auditor.effort,
        tag: auditTag,
        reportPath,
        outcome: auditOutcomeSummary(stored.findings),
      })
      const currentVetTags = new Set(vets.map((vet) => vet.tag))
      for (const recordedPhase of stored.phases) {
        if (recordedPhase.phase === "audit") {
          continuedSlots.push({
            key: slotKey("audit", String(index)),
            phase: restoredRanPhase(recordedPhase, String(index)),
          })
        } else if (
          recordedPhase.phase === "vet" &&
          currentVetTags.has(recordedPhase.tag)
        ) {
          const vetKeyTag = `${index} ${recordedPhase.tag}`
          continuedSlots.push({
            key: slotKey("vet", vetKeyTag),
            phase: restoredRanPhase(recordedPhase, vetKeyTag),
          })
        } else if (recordedPhase.phase === "rebut") {
          continuedSlots.push({
            key: slotKey("rebut", String(index)),
            phase: restoredRanPhase(recordedPhase, String(index)),
          })
        } else if (recordedPhase.phase === "rule" && slotRulerRun !== null) {
          continuedSlots.push({
            key: slotKey("rule", String(index)),
            phase: restoredRanPhase(recordedPhase, String(index)),
          })
        } else if (
          settled !== undefined &&
          continued?.merge === undefined &&
          (recordedPhase.phase === "fix" ||
            (recordedPhase.phase === "watch" && watchRun !== null))
        ) {
          continuedSlots.push({
            key: slotKey(recordedPhase.phase),
            phase: restoredRanPhase(recordedPhase),
          })
        }
      }
    }
  }

  let storedMerge = continued?.merge
  let mergerRun = mergerPhase(level, settings)
  let mergeTag = fileTag({ phase: "merge", ...mergerRun }, releases, settings)
  if (storedMerge !== undefined && storedMerge.commits.length > 0) {
    const storedMergePath = join(
      folder,
      `${phaseFilename(nameStart, "merge", storedMerge.tag)}.md`,
    )
    await verifyKeptMergeForLandedCommits(storedMerge, storedMergePath, slots)
  }
  if (storedMerge?.reports.merge === true) {
    const storedMergePath = join(
      folder,
      `${phaseFilename(nameStart, "merge", storedMerge.tag)}.md`,
    )
    const canKeepMerge =
      settled !== undefined ||
      ((await pathIsFile(storedMergePath)) &&
        (await Promise.all(slots.map(missingKeptLaneReview))).every(
          (missing) => missing === null,
        ))
    if (canKeepMerge) {
      mergerRun = keptMergerRun(storedMerge, level)
      mergeTag = storedMerge.tag
      for (const recordedPhase of storedMerge.phases) {
        if (
          recordedPhase.phase === "merge" ||
          (settled !== undefined &&
            (recordedPhase.phase === "fix" ||
              (recordedPhase.phase === "watch" && watchRun !== null)))
        ) {
          continuedSlots.push({
            key: slotKey(recordedPhase.phase),
            phase: restoredRanPhase(recordedPhase),
          })
        }
      }
    } else {
      storedMerge = undefined
    }
  }

  runPhases.push({ phase: "merge", ...mergerRun })
  runPhases.push({ phase: "fix", ...fixRun })
  const watchPath =
    watchRun === null
      ? null
      : join(
          folder,
          `${phaseFilename(
            nameStart,
            "watch",
            fileTag({ phase: "watch", ...watchRun }, releases, settings),
          )}.md`,
        )
  if (watchRun !== null) {
    runPhases.push({ phase: "watch", ...watchRun })
  }

  const mergePath = join(
    folder,
    `${phaseFilename(nameStart, "merge", mergeTag)}.md`,
  )
  const rulingPath = join(
    folder,
    `${phaseFilename(nameStart, "ruling", fixTag)}.md`,
  )
  const roundBase = join(folder, phaseFilename(nameStart, "round", null))

  const mergeConfig = {
    tag: mergeTag,
    settings:
      settled !== undefined && storedMerge !== undefined
        ? storedMerge.settings
        : {
            merger: {
              assistant: mergerRun.assistant,
              ...resolvedRun(mergerRun, releases),
            },
            fix: fixSettingsData,
          },
    merger:
      settled !== undefined && storedMerge !== undefined
        ? storedMerge.merger
        : {
            assistant: mergerRun.assistant,
            ...resolvedRun(mergerRun, releases),
          },
  }
  const commonData =
    dataPath === null
      ? undefined
      : {
          path: dataPath,
          ...identity,
          started: startedIso,
          ...(setup.pool === undefined ? {} : { pool: setup.pool }),
          reports: reportConfigs,
          merge: mergeConfig,
        }
  const multiFileData: MultiFileRoundDataConfig | undefined =
    commonData === undefined
      ? undefined
      : "groups" in setup
        ? {
            ...commonData,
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
              ...commonData,
              source: setup.source,
              ...(knownSeeds === undefined ? {} : { knownSeeds }),
            }
          : setup.roundKind === "planning"
            ? {
                ...commonData,
                phase: planPhase(setup.plan),
                ...(setup.deferrals === undefined
                  ? {}
                  : { deferrals: setup.deferrals }),
              }
            : {
                ...commonData,
                scope: setup.scope,
                ...(setup.deferrals === undefined
                  ? {}
                  : { deferrals: setup.deferrals }),
              }

  const continuedSummary =
    continued === null
      ? null
      : {
          round: continued.round,
          status: continued.stored.status,
          reports: slots.length,
        }
  const correctionCount = setup.deferrals?.length

  return {
    nameStart,
    watch: watchPath,
    documents: {
      reports: slots.map((slot) => slot.documents),
      merge: mergePath,
      mergeTag,
      ruling: rulingPath,
    },
    slots,
    merger: mergerRun,
    setup,
    ...(knownSeeds === undefined ? {} : { knownSeeds }),
    ...(continued === null ? {} : { stored: continued.stored }),
    ...(storedMerge === undefined ? {} : { storedMerge }),
    continuedSummary,
    name: "Audit round",
    label: roundStripLabel(
      setup,
      identity.round,
      phaseRound,
      setup.implementationSeriesScope,
    ),
    target: "plan" in setup ? planStem(setup.plan) : label,
    ...("plan" in setup ? {} : { form: roundRecordForm(setup) }),
    title: continued === null ? title : `${title}, continued`,
    ...(setup.implementationSeriesScope !== undefined &&
    correctionCount !== undefined
      ? {
          openingNote: `The implementation audit series for ${stepScopeText(setup.implementationSeriesScope)} uses this round to review ${correctionCount} deferred plan correction${correctionCount === 1 ? "" : "s"}.`,
        }
      : {}),
    phases: runPhases,
    paths: {
      claim:
        continued === null ? join(folder, `${nameStart}-0-claim.md`) : null,
      log: `${roundBase}.log`,
      markdown: `${roundBase}.md`,
      mode: continued === null ? "wx" : "a",
    },
    previousModels,
    rerun,
    ...(continuedSlots.length === 0 ? {} : { continuedSlots }),
    ...(keptAudits.length === 0 ? {} : { keptAudits }),
    ...(multiFileData === undefined ? {} : { multiFileData }),
    auditorLanes: auditorLanesFromReports(reportConfigs),
    releases,
    settings,
    started,
  }
}

/**
 * Check whether a target should run through the parallel runner and, when it
 * should, build the run, its opening notice line and its `runMultiFileRound`
 * input from `run.setup`. Returns null when the round runs on one lane.
 */
export async function prepareParallelRound(
  setup: MultiFileRoundSetup,
  now: () => number,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
  rerun: string,
  routing: ParallelRoundRouting = {},
): Promise<PreparedParallelRound | null> {
  const stoppedKind = await latestStoppedRoundKind(setup)
  if (selectRoundRoute(stoppedKind, setup.auditors) === "single") return null
  const run = await multiFileRoundRun(setup, now(), releases, settings, rerun)
  let openingLine: string | null = null
  if (run.continuedSummary !== null) {
    const { round, status, reports } = run.continuedSummary
    openingLine = `Continuing round ${round}, which ended ${status}, with ${reports} kept audit ${reports === 1 ? "report" : "reports"}.`
  } else if (
    routing.series !== undefined &&
    routing.series.decisionReason !== null
  ) {
    openingLine = seriesOpeningLine(
      setup.auditors.map((auditor) =>
        auditorSetting(listedSeat(auditor), releases, settings),
      ),
      routing.series.completed,
      routing.series.maximumAutomaticRounds,
      routing.series.decisionReason,
    )
  }
  const watch =
    run.watch !== null && routing.watch !== undefined
      ? routing.watch(run.watch)
      : null
  const runInput: MultiFileRoundInput = {
    ...run.setup,
    slots: run.slots,
    merger: run.merger,
    documents: run.documents,
    transcript: run.paths.markdown,
    watch,
    ...(run.stored === undefined ? {} : { stored: run.stored }),
    ...(run.storedMerge === undefined ? {} : { storedMerge: run.storedMerge }),
  }
  return { run, openingLine, runInput }
}

/**
 * Execute a multi-auditor round on a plan, commit or file target: run every
 * listed auditor's lane (`Audit -> Vet -> Rebut -> Rule`) side by side through
 * `reviewRound`, merge when two or more reports hold findings, ask every
 * derived question in one wait, run one fix through `runFix` and end plan and
 * commit targets through `concludeClean` or `concludeFixed`.
 */
export async function runMultiFileRound(
  input: MultiFileRoundInput,
  dependencies: RoundDependencies,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
): Promise<RoundResult> {
  const context = phaseContext(input)
  const isFileAudit = "source" in input
  const targetBase: RoundContext & AuditTarget = isFileAudit
    ? { ...context, roundKind: "implementation", source: input.source }
    : "groups" in input
      ? {
          ...context,
          roundKind: input.roundKind,
          originalGroups: input.originalGroups,
          groups: input.groups,
          ...(input.seedTry === undefined ? {} : { seedTry: input.seedTry }),
        }
      : input.roundKind === "planning"
        ? { ...context, roundKind: "planning", plan: input.plan }
        : {
            ...context,
            roundKind: "implementation",
            plan: input.plan,
            scope: input.scope,
          }
  const fixRun = implementationPhase(input.fixer, input.fixerSource)
  const completionInput = (report: string): CompletionInput => ({
    ...targetBase,
    report,
    transcript: input.transcript,
    watch: input.watch ?? null,
    ...(input.pool === undefined ? {} : { pool: input.pool }),
  })
  const fixTargetInput: FixTargetInput = {
    ...targetBase,
    ...(input.deferrals === undefined ? {} : { deferrals: input.deferrals }),
  }

  // A continued plan or commit round whose clean record or fix already settled
  // skips straight to the watch, deferral chain and series decision.
  if (input.stored !== undefined && settledMultiRound(input.stored)) {
    for (const slot of input.slots) {
      dependencies.setAuditorLaneStatus?.(slot.auditorIndex, "finished")
    }
    const stored = input.stored
    if (stored.merge.kind === "finished") {
      const mergeEntry = stored.merge.entry
      const judgedRepos =
        "judgedRepos" in mergeEntry
          ? mergeEntry.judgedRepos
          : (["plan"] as const)
      const settling = "settling" in mergeEntry ? mergeEntry.settling : ""
      const multiFile: MultiFileRoundState = {
        reports: stored.lanes.map((lane) => ({
          auditorIndex: lane.auditorIndex ?? 1,
          tag: lane.tag,
          account: storedAccount(lane),
          commits: lane.commits,
          ownsFix: false,
        })),
        merge: {
          tag: mergeEntry.tag,
          written: true,
          groups: mergeEntry.groups,
          findings: mergeEntry.findings,
          commits: mergeEntry.commits,
          judgedRepos,
          ...("settling" in mergeEntry
            ? { settling: mergeEntry.settling }
            : {}),
        },
      }
      return concludeFixed(
        completionInput(input.documents.merge),
        { audit: input.slots[0].audit, fix: fixRun },
        mergeEntry.commits,
        { settling, judgedRepos, findings: mergeEntry.findings },
        dependencies,
        settings,
        multiFile,
        stored.kind === "commit" ? stored.watch : null,
      )
    }
    if (
      stored.effectiveFindings !== null &&
      stored.effectiveFindings.length === 0
    ) {
      const multiFile: MultiFileRoundState = {
        reports: stored.lanes.map((lane) => ({
          auditorIndex: lane.auditorIndex ?? 1,
          tag: lane.tag,
          account: storedAccount(lane),
          commits: lane.commits,
          ownsFix: false,
        })),
        merge: null,
      }
      return concludeClean(
        completionInput(input.slots[0].documents.report),
        { audit: input.slots[0].audit },
        stored.landedCommits,
        storedAccount(stored.lanes[0]),
        dependencies,
        settings,
        multiFile,
      )
    }
    const soleLane = stored.lanes.find((lane) => lane.findings.length > 0)
    if (soleLane === undefined)
      throw new Error(
        `Settled round ${stored.target} ${stored.round} has no non-empty lane`,
      )
    const soleSlot =
      input.slots.find(
        (slot) => slot.auditorIndex === (soleLane.auditorIndex ?? 1),
      ) ?? input.slots[0]
    const multiFile: MultiFileRoundState = {
      reports: stored.lanes.map((lane) => ({
        auditorIndex: lane.auditorIndex ?? 1,
        tag: lane.tag,
        account: storedAccount(lane),
        commits: lane.commits,
        ownsFix: lane === soleLane,
      })),
      merge: null,
    }
    return concludeFixed(
      completionInput(soleSlot.documents.report),
      { audit: soleSlot.audit, fix: fixRun },
      soleLane.commits,
      storedAccount(soleLane),
      dependencies,
      settings,
      multiFile,
      stored.kind === "commit" ? stored.watch : null,
    )
  }

  const seedScope: readonly SeedScope[] =
    isFileAudit && input.knownSeeds !== undefined && input.knownSeeds.length > 0
      ? [{ seeds: input.knownSeeds }]
      : []

  const reviewed = await Promise.all(
    input.slots.map(async (slot) => {
      const result = await reviewRound(
        {
          ...targetBase,
          ...(input.deferrals === undefined
            ? {}
            : { deferrals: input.deferrals }),
          ...(input.knownSeeds === undefined
            ? {}
            : { knownSeeds: input.knownSeeds }),
          documents: {
            report: slot.documents.report,
            rebut: slot.documents.rebut,
            ruler: slot.documents.ruler,
          },
          ...(slot.stored === undefined ? {} : { stored: slot.stored }),
          reportIndex: slot.auditorIndex,
        },
        { audit: slot.audit, rebut: slot.rebut, rule: slot.rule },
        slot.vets,
        dependencies,
      )
      dependencies.setAuditorLaneStatus?.(
        slot.auditorIndex,
        "status" in result ? "failed" : "finished",
      )
      return { slot, account: result.account, result }
    }),
  )

  const reportEntries = (overrides?: {
    readonly soleIndex?: number
    readonly soleCommits?: readonly LandedCommit[]
    readonly sharedCommits?: readonly LandedCommit[]
  }): MultiFileRoundState["reports"] =>
    reviewed.map((entry) => ({
      auditorIndex: entry.slot.auditorIndex,
      tag: entry.slot.tag,
      account: entry.account,
      commits:
        overrides?.sharedCommits !== undefined
          ? overrides.sharedCommits
          : overrides?.soleIndex === entry.slot.auditorIndex
            ? (overrides.soleCommits ?? [])
            : overrides === undefined
              ? (entry.slot.stored?.commits ?? [])
              : [],
      ownsFix: overrides?.soleIndex === entry.slot.auditorIndex,
    }))

  const firstFailure = reviewed.find(
    (entry): entry is typeof entry & { readonly result: FailedRound } =>
      "status" in entry.result,
  )
  if (firstFailure !== undefined) {
    const preservedCommits = reviewed.flatMap(
      (entry) => entry.slot.stored?.commits ?? [],
    )
    return {
      ...firstFailure.result,
      commits: preservedCommits,
      multiFile: { reports: reportEntries(), merge: null },
    }
  }

  const okReports = reviewed as {
    readonly slot: MultiFileAuditorSlot
    account: RoundAccount
    readonly result: Review
  }[]
  const nonEmpty = okReports.filter(
    (entry) => entry.account.findings.length > 0,
  )
  const judgedRepos = roundJudgedRepos(
    input,
    okReports.map((entry) => entry.account),
  )

  if (nonEmpty.length === 0) {
    const reports = input.slots.map((slot) => slot.documents.report)
    const account: RoundAccount = {
      settling: okReports[0]?.account.settling ?? "",
      judgedRepos,
      findings: [],
    }
    dependencies.setCommitCredit?.(
      slotKey("audit", String(input.slots[0].auditorIndex)),
    )
    let landedClean: readonly LandedCommit[]
    try {
      landedClean = (
        await dependencies.completeClean({
          ...targetBase,
          report: reports[0],
          reports,
          judgedRepos,
          ...(input.deferrals === undefined
            ? {}
            : { deferrals: input.deferrals }),
        })
      ).commits
    } catch (error) {
      return {
        status: "failed",
        sessionId: null,
        phase: "complete",
        ...input.slots[0].audit,
        ...context,
        reason: errorMessage(error),
        commits: [],
        account,
        multiFile: { reports: reportEntries(), merge: null },
      }
    }
    if (isFileAudit) {
      return {
        status: "finished",
        report: reports[0],
        decision: null,
        watch: null,
        deferralChain: "none",
        commits: [],
        account,
        multiFile: { reports: reportEntries(), merge: null },
      }
    }
    return concludeClean(
      completionInput(reports[0]),
      { audit: input.slots[0].audit },
      landedClean,
      account,
      dependencies,
      settings,
      {
        reports: reportEntries({ sharedCommits: landedClean }),
        merge: null,
      },
    )
  }

  if (nonEmpty.length === 1) {
    const sole = nonEmpty[0]
    const soleIndex = sole.slot.auditorIndex
    const soleReports: readonly [string, ...string[]] = [
      sole.slot.documents.report,
      ...sole.result.twins,
    ]
    dependencies.setCommitCredit?.(slotKey("audit", String(soleIndex)))
    const fixed = await runFix(
      fixTargetInput,
      {
        fixRun,
        rulingFile: input.documents.ruling,
        reports: soleReports,
        fixerSide: selectedFixerSide(
          fixRun,
          { kind: "single", run: sole.slot.audit },
          sole.slot.vets,
          releases,
        ),
        panelTags: sole.slot.vets.map((vet) => vet.tag),
        storedCommits: sole.slot.stored?.commits ?? [],
        questions: rulingQuestions(sole.account),
        applyAnswer: (rulings, chosen) => {
          sole.account = recordWinners(sole.account, rulings, "user", chosen)
        },
        contests: () =>
          contestScope(sole.account.findings, disputedFindings(sole.account)),
        openContests: () =>
          openContests(sole.account, seriousFindings(sole.account)),
        findingsToSettle: () => sole.account.findings,
      },
      dependencies,
    )
    if (fixed.status === "failed") {
      return {
        ...fixed,
        ...fixRun,
        ...context,
        account: sole.account,
        multiFile: {
          reports: reportEntries({ soleIndex, soleCommits: fixed.commits }),
          merge: null,
        },
      }
    }
    if (fixed.status === "awaiting-ruling") {
      return {
        status: "awaiting-ruling",
        report: sole.slot.documents.report,
        sessionId: fixed.sessionId,
        commits: fixed.commits,
        account: sole.account,
        multiFile: {
          reports: reportEntries({ soleIndex, soleCommits: fixed.commits }),
          merge: null,
        },
      }
    }
    sole.account = {
      ...sole.account,
      ...(fixed.settling === null ? {} : { settling: fixed.settling }),
      findings: fixed.findings,
    }
    if (isFileAudit) {
      return {
        status: "finished",
        report: sole.slot.documents.report,
        decision: null,
        watch: null,
        deferralChain: "none",
        commits: fixed.commits,
        account: sole.account,
        multiFile: {
          reports: reportEntries({ soleIndex, soleCommits: fixed.commits }),
          merge: null,
        },
      }
    }
    return concludeFixed(
      completionInput(sole.slot.documents.report),
      { audit: sole.slot.audit, fix: fixRun },
      fixed.commits,
      sole.account,
      dependencies,
      settings,
      {
        reports: reportEntries({ soleIndex, sharedCommits: fixed.commits }),
        merge: null,
      },
    )
  }

  // Two or more reports hold findings: run or reuse merge, ask derived questions once, then fix once.
  const priorLaneCommits = input.slots.flatMap(
    (slot) => slot.stored?.commits ?? [],
  )
  if (input.storedMerge === undefined && priorLaneCommits.length > 0) {
    throw new Error(
      `Cannot merge ${reportTarget(input)}: ${formatCommitCount(priorLaneCommits.length)} already cite a single-report finding numbering`,
    )
  }
  const canReuseMerge =
    input.storedMerge !== undefined &&
    input.storedMerge.reports.merge === true &&
    nonEmpty.every((entry) => entry.result.keptReview) &&
    (await dependencies.fileExists(input.documents.merge))

  let mergeReading: MergeReading
  if (canReuseMerge && input.storedMerge !== undefined) {
    mergeReading = {
      groups: input.storedMerge.groups,
      findings: input.storedMerge.findings,
    }
  } else {
    const bundles: MergeReportBundle[] = nonEmpty.map((entry) => ({
      auditor: entry.slot.auditorIndex,
      tag: entry.slot.tag,
      audit: entry.slot.documents.report,
      vets: entry.slot.documents.vets,
      rebut:
        entry.account.reports?.rebut === true
          ? entry.slot.documents.rebut
          : null,
      ...(isFileAudit
        ? {}
        : {
            rule:
              entry.account.reports?.rule === true
                ? entry.slot.documents.ruler
                : null,
          }),
    }))
    const reportInputs: MergeReportInput[] = nonEmpty.map((entry) => ({
      auditor: entry.slot.auditorIndex,
      tag: entry.slot.tag,
      findings: entry.account.findings,
    }))
    const mergeTarget = reportTarget(input)
    const merged = await reportPhase<"merge">(() =>
      dependencies.runPhase.merge({
        phase: "merge",
        ...(isFileAudit ? { fileAudit: true as const } : {}),
        ...input.merger,
        ...context,
        target: mergeTarget,
        reports: reportInputs,
        arguments: [mergeTarget, bundles, input.documents.merge, ...seedScope],
        sessionId: null,
      }),
    )
    if (merged.status === "failed") {
      return {
        ...merged,
        phase: "merge",
        ...input.merger,
        ...context,
        commits: [],
        account: { settling: "", judgedRepos, findings: [] },
        multiFile: {
          reports: reportEntries(),
          merge: {
            tag: input.documents.mergeTag,
            written: false,
            groups: [],
            findings: [],
            commits: [],
            judgedRepos,
            ...("plan" in input && input.roundKind === "planning"
              ? { settling: "" }
              : {}),
          },
        },
      }
    }
    mergeReading = merged.merge
  }

  let reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]> = new Map(
    nonEmpty.map((entry) => [entry.slot.auditorIndex, entry.account.findings]),
  )
  const mergeReportsList: readonly [string, ...string[]] = [
    input.documents.merge,
    ...nonEmpty.flatMap((entry) => [
      entry.slot.documents.report,
      ...entry.result.twins,
    ]),
  ]
  const mergeAccount = (
    findings: readonly RoundFinding[] = mergeReading.findings,
    settling = "",
  ): RoundAccount => ({
    settling,
    judgedRepos,
    findings,
  })
  const mergeState = (
    commits: readonly LandedCommit[],
    findings: readonly RoundFinding[] = mergeReading.findings,
    settling?: string,
  ): NonNullable<MultiFileRoundState["merge"]> => ({
    tag: input.documents.mergeTag,
    written: true,
    groups: mergeReading.groups,
    findings,
    commits,
    judgedRepos,
    ...(settling === undefined ? {} : { settling }),
  })

  const seenTags = new Set<string>()
  const mergedPanel = nonEmpty
    .flatMap((entry) => entry.slot.vets)
    .filter((vet) => {
      if (seenTags.has(vet.tag)) return false
      seenTags.add(vet.tag)
      return true
    })
  const mergedPanelTags = mergedPanel.map((vet) => vet.tag)

  dependencies.setCommitCredit?.(slotKey("merge"))
  const fixed = await runFix(
    fixTargetInput,
    {
      fixRun,
      rulingFile: input.documents.ruling,
      reports: mergeReportsList,
      fixerSide: selectedFixerSide(
        fixRun,
        {
          kind: "multi",
          slots: nonEmpty.map((entry) => ({
            auditor: entry.slot.auditorIndex,
            run: entry.slot.audit,
          })),
        },
        mergedPanel,
        releases,
      ),
      panelTags: mergedPanelTags,
      storedCommits: input.storedMerge?.commits ?? [],
      questions: mergedRulingQuestions(
        mergeReading.groups,
        reportsByIndex,
        mergedPanelTags,
      ),
      applyAnswer: (rulings, chosen) => {
        reportsByIndex = applyMergedWinners(
          mergeReading.groups,
          reportsByIndex,
          rulings,
          chosen,
        )
        for (const entry of nonEmpty) {
          const updated = reportsByIndex.get(entry.slot.auditorIndex)
          if (updated !== undefined) {
            entry.account = { ...entry.account, findings: updated }
          }
        }
      },
      contests: () => mergedContestScope(mergeReading.groups, reportsByIndex),
      openContests: () =>
        openMergedContests(mergeReading.groups, reportsByIndex),
      findingsToSettle: () => mergeReading.findings,
    },
    dependencies,
  )
  if (fixed.status === "failed") {
    return {
      ...fixed,
      ...fixRun,
      ...context,
      account: mergeAccount(),
      multiFile: {
        reports: reportEntries(),
        merge: mergeState(fixed.commits),
      },
    }
  }
  if (fixed.status === "awaiting-ruling") {
    return {
      status: "awaiting-ruling",
      report: input.documents.merge,
      sessionId: fixed.sessionId,
      commits: fixed.commits,
      account: mergeAccount(),
      multiFile: {
        reports: reportEntries(),
        merge: mergeState(fixed.commits),
      },
    }
  }
  if (isFileAudit) {
    return {
      status: "finished",
      report: input.documents.merge,
      decision: null,
      watch: null,
      deferralChain: "none",
      commits: fixed.commits,
      account: mergeAccount(fixed.findings),
      multiFile: {
        reports: reportEntries(),
        merge: mergeState(fixed.commits, fixed.findings),
      },
    }
  }
  const settledByLane = settleMergedLaneFindings(
    mergeReading.groups,
    fixed.findings,
    reportsByIndex,
  )
  for (const entry of nonEmpty) {
    const settledFindings = settledByLane.get(entry.slot.auditorIndex)
    if (settledFindings !== undefined) {
      entry.account = { ...entry.account, findings: settledFindings }
    }
  }
  const settling = fixed.settling ?? ""
  return concludeFixed(
    completionInput(input.documents.merge),
    { audit: input.slots[0].audit, fix: fixRun },
    fixed.commits,
    mergeAccount(fixed.findings, settling),
    dependencies,
    settings,
    {
      reports: reportEntries({ sharedCommits: fixed.commits }),
      merge: mergeState(
        fixed.commits,
        fixed.findings,
        "plan" in input && input.roundKind === "planning"
          ? settling
          : undefined,
      ),
    },
  )
}
