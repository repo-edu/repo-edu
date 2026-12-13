import { stat } from "node:fs/promises"
import { join } from "node:path"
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
import {
  type FileTarget,
  fileAuditFolder,
  fileAuditLabel,
} from "./file-target.js"
import { readPreviousRoundModels } from "./model-change.js"
import type { ContinuedSlot, MultiFileRoundDataConfig, Run } from "./output.js"
import {
  capabilityTag,
  phaseSelection,
  type RanPhase,
  type RunEntry,
  slotKey,
} from "./output-format.js"
import type { Phase, SeedScope } from "./phase.js"
import {
  auditPhase,
  fileAuditMergerPhase,
  implementationPhase,
  type PhaseRun,
  panelPhases,
  type RoundFixer,
} from "./phase-runs.js"
import {
  type FileAuditMergeRoundData,
  type FileAuditRoundData,
  type LandedCommit,
  type RoundAccount,
  roundDataIdentity,
  stoppedEarly,
} from "./round-data.js"
import {
  readFileAuditRoundData,
  roundDataFilename,
  type StoredFileAuditRound,
} from "./round-data-files.js"
import type { KnownFileAuditSeed, RoundFinding } from "./round-data-findings.js"
import type { RoundDependencies } from "./round-dependencies.js"
import { runFix, selectedFixerSide } from "./round-fix.js"
import { newestRound, phaseFilename, roundIdentity } from "./round-paths.js"
import { type Review, reportPhase, reviewRound } from "./round-review.js"
import {
  contestScope,
  disputedFindings,
  openContests,
  recordWinners,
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
} from "./round-setup.js"
import {
  type Assistant,
  type Effort,
  efforts,
  listedSeat,
  noOverride,
} from "./selection.js"
import type { Auditor, RoundSettings } from "./settings.js"
import type { RoundContext } from "./target.js"

/** Setup for a multi-auditor file-audit round. */
export type MultiFileRoundSetup = RoundContext &
  FileTarget &
  RoundFixer & {
    readonly auditors: readonly Auditor[]
    readonly knownSeeds?: readonly KnownFileAuditSeed[]
  }

/** Phase document paths owned by one auditor position in a multi-auditor file round. */
export type MultiFileAuditorDocuments = {
  readonly auditorIndex: number
  readonly tag: string
  readonly report: string
  readonly vets: readonly string[]
  readonly rebut: string
}

/** All phase document paths for a multi-auditor file round. */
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
  readonly documents: MultiFileAuditorDocuments
  readonly stored?: FileAuditRoundData
  readonly keptAudit: boolean
}

export type MultiFileRoundInput = RoundContext &
  FileTarget &
  RoundFixer & {
    readonly slots: readonly MultiFileAuditorSlot[]
    readonly merger: PhaseRun
    readonly documents: MultiFileRoundDocuments
    readonly transcript: string
    readonly knownSeeds?: readonly KnownFileAuditSeed[]
    readonly storedMerge?: FileAuditMergeRoundData
  }

export type StoppedFileRoundKind = "none" | "single" | "multi"

async function pathIsFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/**
 * Inspect the source file's newest round on disk to tell whether a stopped
 * single-auditor round or a stopped multi-auditor round waits to continue.
 */
export async function latestStoppedFileRoundKind(
  context: Pick<RoundContext, "evidenceRoot" | "roundRoot"> & FileTarget,
): Promise<StoppedFileRoundKind> {
  const label = fileAuditLabel(context.source)
  const round = await newestRound(context, label)
  if (round === null) return "none"
  const stored = (
    await readFileAuditRoundData(context.evidenceRoot, context.source)
  ).find((entry) => entry.target === label && entry.round === round)
  if (
    stored === undefined ||
    !stoppedEarly(stored) ||
    !stored.lanes.some((lane) => lane.reports?.audit === true)
  )
    return "none"
  const isMulti =
    stored.merge.kind !== "none" ||
    stored.lanes.some((lane) => lane.auditorIndex !== undefined)
  return isMulti ? "multi" : "single"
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
  phase:
    | FileAuditRoundData["phases"][number]
    | FileAuditMergeRoundData["phases"][number],
  tag?: string,
): RanPhase {
  return {
    phase: phase.phase as Phase,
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
  }
}

function keptMergerRun(stored: FileAuditMergeRoundData): PhaseRun {
  const recorded = stored.phases.find((phase) => phase.phase === "merge")
  const selection = recorded?.launched ?? stored.merger
  if (
    selection.effort === null ||
    !efforts.includes(selection.effort as Effort)
  )
    throw new Error(
      `The stopped round ${stored.target} ${stored.round} recorded no supported merge effort`,
    )
  return implementationPhase(
    {
      assistant: stored.merger.assistant,
      model: selection.model,
      effort: selection.effort as Effort,
    },
    "audit-round file-audit merger",
  )
}

function continuedMultiFileRound(
  rounds: readonly StoredFileAuditRound[],
  label: string,
  round: number,
  source: string,
): {
  readonly stored: StoredFileAuditRound
  readonly reports: readonly FileAuditRoundData[]
  readonly merge?: FileAuditMergeRoundData
} | null {
  const stored = rounds.find(
    (entry) => entry.target === label && entry.round === round,
  )
  if (stored === undefined || !stoppedEarly(stored)) return null
  const isMulti =
    stored.merge.kind !== "none" ||
    stored.lanes.some((lane) => lane.auditorIndex !== undefined)
  if (!isMulti) return null
  const reports = stored.lanes.filter(
    (lane) => lane.auditorIndex !== undefined && lane.source === source,
  )
  if (reports.length === 0) return null
  const merge =
    stored.merge.kind !== "none" && stored.merge.entry.source === source
      ? stored.merge.entry
      : undefined
  return { stored, reports, ...(merge === undefined ? {} : { merge }) }
}

function formatCommitCount(count: number): string {
  return `${count} landed fix ${count === 1 ? "commit" : "commits"}`
}

async function verifyKeptMergeForLandedCommits(
  storedMerge: FileAuditMergeRoundData,
  storedMergePath: string,
  slots: readonly MultiFileAuditorSlot[],
  storedReportCount: number,
): Promise<void> {
  const landed = formatCommitCount(storedMerge.commits.length)
  if (storedMerge.reports.merge !== true) {
    throw new Error(
      `Cannot continue ${storedMerge.target} round ${storedMerge.round}: merge did not finish, while ${landed} cite its merged finding numbers`,
    )
  }
  if (!(await pathIsFile(storedMergePath))) {
    throw new Error(
      `Cannot continue ${storedMerge.target} round ${storedMerge.round}: saved merge report ${storedMergePath} is missing, while ${landed} cite its merged finding numbers`,
    )
  }
  if (slots.length !== storedReportCount) {
    throw new Error(
      `Cannot continue ${storedMerge.target} round ${storedMerge.round}: auditor count changed from ${storedReportCount} to ${slots.length}, while ${landed} cite its merged finding numbers`,
    )
  }
  for (const slot of slots) {
    const stored = slot.stored
    if (stored === undefined || !slot.keptAudit) {
      throw new Error(
        `Cannot continue ${storedMerge.target} round ${storedMerge.round}: saved audit report ${slot.documents.report} is missing, while ${landed} cite its merged finding numbers`,
      )
    }
    if (stored.findings.length === 0) continue
    const keptVets = stored.reports?.vets ?? []
    if (
      keptVets.length !== slot.vets.length ||
      slot.vets.some((vet) => !keptVets.includes(vet.tag))
    ) {
      throw new Error(
        `Cannot continue ${storedMerge.target} round ${storedMerge.round}: auditor ${slot.auditorIndex}'s vet panel no longer matches its saved reviews, while ${landed} cite its merged finding numbers`,
      )
    }
    for (const vet of slot.vets) {
      if (!(await pathIsFile(vet.report))) {
        throw new Error(
          `Cannot continue ${storedMerge.target} round ${storedMerge.round}: saved vet report ${vet.report} is missing, while ${landed} cite its merged finding numbers`,
        )
      }
    }
    const needsRebut = stored.findings.some((finding) =>
      finding.reviews.some((review) => review.verdict !== "accept"),
    )
    if (
      needsRebut &&
      (stored.reports?.rebut !== true ||
        !(await pathIsFile(slot.documents.rebut)))
    ) {
      throw new Error(
        `Cannot continue ${storedMerge.target} round ${storedMerge.round}: saved rebuttal report ${slot.documents.rebut} is missing, while ${landed} cite its merged finding numbers`,
      )
    }
  }
}

/**
 * Describe a multi-auditor file round, continuing a stopped multi-auditor
 * round when at least one finished audit report exists on disk, or claiming a
 * new round otherwise.
 */
export async function multiFileRoundRun(
  call: MultiFileRoundSetup,
  started: number,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
  rerun: string,
): Promise<
  Run & {
    readonly nameStart: string
    readonly documents: MultiFileRoundDocuments
    readonly slots: readonly MultiFileAuditorSlot[]
    readonly merger: PhaseRun
    readonly knownSeeds?: readonly KnownFileAuditSeed[]
    readonly storedMerge?: FileAuditMergeRoundData
    readonly continuedSummary: {
      readonly round: number
      readonly status: FileAuditRoundData["status"]
      readonly keptReports: number
      readonly totalReports: number
    } | null
    readonly paths: { readonly claim: string | null; readonly markdown: string }
  }
> {
  const label = fileAuditLabel(call.source)
  const folder = fileAuditFolder(call.evidenceRoot, call.source)
  const dataPath = join(folder, roundDataFilename(label, "file"))
  const latest = await newestRound(call, label)
  let continued: {
    readonly round: number
    readonly stored: StoredFileAuditRound
    readonly reports: readonly FileAuditRoundData[]
    readonly keptIndices: ReadonlySet<number>
    readonly merge?: FileAuditMergeRoundData
  } | null = null

  if (latest !== null) {
    const all = await readFileAuditRoundData(call.evidenceRoot, call.source)
    const found = continuedMultiFileRound(all, label, latest, call.source)
    if (found !== null) {
      const { nameStart } = await roundIdentity(call, latest)
      const keptIndices = new Set<number>()
      for (const report of found.reports) {
        if (report.reports?.audit !== true || report.auditorIndex === undefined)
          continue
        const reportPath = join(
          folder,
          `${phaseFilename(nameStart, "audit", report.tag, report.auditorIndex)}.md`,
        )
        if (await pathIsFile(reportPath)) keptIndices.add(report.auditorIndex)
      }
      if (found.stored.landedCommits.length > 0) {
        for (const report of found.reports) {
          if (report.auditorIndex === undefined) continue
          if (!keptIndices.has(report.auditorIndex)) {
            const reportPath = join(
              folder,
              `${phaseFilename(nameStart, "audit", report.tag, report.auditorIndex)}.md`,
            )
            throw new Error(
              `Cannot continue ${found.stored.target} round ${found.stored.round}: saved audit report ${reportPath} is missing, while ${formatCommitCount(found.stored.landedCommits.length)} cite this round's finding numbers`,
            )
          }
        }
      }
      if (keptIndices.size > 0) {
        continued = {
          round: latest,
          stored: found.stored,
          reports: found.reports,
          keptIndices,
          ...(found.merge === undefined ? {} : { merge: found.merge }),
        }
      }
    }
  }

  const { nameStart, title } = await roundIdentity(call, continued?.round)
  const previousModels = await readPreviousRoundModels(call)
  const fixRun = implementationPhase(call.fixer, call.fixerSource)
  const fixTag = fileTag({ phase: "fix", ...fixRun }, releases, settings)

  const slotCount =
    continued === null
      ? call.auditors.length
      : Math.max(
          call.auditors.length,
          ...continued.reports.map((report) => report.auditorIndex ?? 0),
        )

  const firstKept = continued?.reports.find(
    (report) =>
      report.auditorIndex !== undefined &&
      continued.keptIndices.has(report.auditorIndex),
  )
  const startedIso =
    continued?.stored.started ?? new Date(started).toISOString()
  const knownSeeds =
    firstKept?.knownSeeds !== undefined ? firstKept.knownSeeds : call.knownSeeds

  const slots: MultiFileAuditorSlot[] = []
  const runPhases: RunEntry[] = []
  const continuedSlots: ContinuedSlot[] = []
  const reportConfigs: MultiFileRoundDataConfig["reports"][number][] = []

  const fixSettingsData = {
    assistant: fixRun.assistant,
    ...resolvedRun(fixRun, releases),
  }

  for (let index = 1; index <= slotCount; index += 1) {
    const stored = continued?.reports.find(
      (report) => report.auditorIndex === index,
    )
    const keptAudit =
      continued?.keptIndices.has(index) === true && stored !== undefined
    let auditRun: PhaseRun
    if (keptAudit) {
      const restored = continuedSetup(stored)
      auditRun = auditPhase(
        {
          assistant: restored.auditor,
          override: restored.override ?? noOverride,
        },
        settings,
      )
    } else {
      const configured = call.auditors[index - 1]
      if (configured !== undefined) {
        auditRun = auditPhase(listedSeat(configured), settings)
      } else if (stored !== undefined) {
        const restored = continuedSetup(stored)
        auditRun = auditPhase(
          {
            assistant: restored.auditor,
            override: restored.override ?? noOverride,
          },
          settings,
        )
      } else {
        throw new Error(`No auditor configured for file-audit slot ${index}`)
      }
    }
    const vetRuns = panelPhases("file-audit", auditRun.assistant, settings)
    const auditEntry: RunEntry = {
      phase: "audit",
      tag: String(index),
      ...auditRun,
    }
    const auditTag = keptAudit
      ? stored.tag
      : fileTag(auditEntry, releases, settings)
    const reportPath = join(
      folder,
      `${phaseFilename(nameStart, "audit", auditTag, index)}.md`,
    )
    const vets: PanelRun[] = vetRuns.map((run) => {
      const tag = fileTag({ phase: "vet", ...run }, releases, settings)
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
    const documents: MultiFileAuditorDocuments = {
      auditorIndex: index,
      tag: auditTag,
      report: reportPath,
      vets: vets.map((vet) => vet.report),
      rebut: rebutPath,
    }

    slots.push({
      auditorIndex: index,
      tag: auditTag,
      audit: auditRun,
      rebut: auditRun,
      vets,
      documents,
      ...(stored === undefined ? {} : { stored }),
      keptAudit,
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

    reportConfigs.push({
      auditorIndex: index,
      tag: auditTag,
      settings: {
        vetters: vetRuns.map((vet) => ({
          assistant: vet.assistant,
          ...resolvedRun(vet, releases),
        })),
        fix: fixSettingsData,
      },
      auditor: keptAudit
        ? stored.auditor
        : {
            assistant: auditRun.assistant,
            ...resolvedRun(auditRun, releases),
            chosenBy: "settings",
            seat: resolvedRun(auditRun, releases),
          },
    })

    if (keptAudit) {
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
        }
      }
    }
  }

  let storedMerge = continued?.merge
  let mergerRun = fileAuditMergerPhase(settings)
  let mergeTag = fileTag({ phase: "merge", ...mergerRun }, releases, settings)
  if (storedMerge !== undefined && storedMerge.commits.length > 0) {
    const storedMergePath = join(
      folder,
      `${phaseFilename(nameStart, "merge", storedMerge.tag)}.md`,
    )
    await verifyKeptMergeForLandedCommits(
      storedMerge,
      storedMergePath,
      slots,
      continued?.reports.length ?? 0,
    )
  }
  if (storedMerge?.reports.merge === true) {
    const storedMergePath = join(
      folder,
      `${phaseFilename(nameStart, "merge", storedMerge.tag)}.md`,
    )
    if (await pathIsFile(storedMergePath)) {
      mergerRun = keptMergerRun(storedMerge)
      mergeTag = storedMerge.tag
      const mergePhase = storedMerge.phases.find(
        (phase) => phase.phase === "merge",
      )
      if (mergePhase !== undefined) {
        continuedSlots.push({
          key: slotKey("merge"),
          phase: restoredRanPhase(mergePhase),
        })
      }
    } else {
      storedMerge = undefined
    }
  }

  runPhases.push({ phase: "merge", ...mergerRun })
  runPhases.push({ phase: "fix", ...fixRun })

  const mergePath = join(
    folder,
    `${phaseFilename(nameStart, "merge", mergeTag)}.md`,
  )
  const rulingPath = join(
    folder,
    `${phaseFilename(nameStart, "ruling", fixTag)}.md`,
  )
  const roundBase = join(folder, phaseFilename(nameStart, "round", null))

  const multiFileData: MultiFileRoundDataConfig = {
    path: dataPath,
    ...roundDataIdentity(nameStart),
    source: call.source,
    started: startedIso,
    ...(knownSeeds === undefined ? {} : { knownSeeds }),
    reports: reportConfigs,
    merge: {
      tag: mergeTag,
      settings: {
        merger: {
          assistant: mergerRun.assistant,
          ...resolvedRun(mergerRun, releases),
        },
        fix: {
          assistant: fixRun.assistant,
          ...resolvedRun(fixRun, releases),
        },
      },
      merger: {
        assistant: mergerRun.assistant,
        ...resolvedRun(mergerRun, releases),
      },
    },
  }

  const continuedSummary =
    continued === null
      ? null
      : {
          round: continued.round,
          status: continued.stored.status,
          keptReports: continued.keptIndices.size,
          totalReports: slotCount,
        }

  return {
    nameStart,
    documents: {
      reports: slots.map((slot) => slot.documents),
      merge: mergePath,
      mergeTag,
      ruling: rulingPath,
    },
    slots,
    merger: mergerRun,
    ...(knownSeeds === undefined ? {} : { knownSeeds }),
    ...(storedMerge === undefined ? {} : { storedMerge }),
    continuedSummary,
    name: "Audit round",
    label: `R${multiFileData.round}`,
    target: label,
    series: label,
    title: continued === null ? title : `${title}, continued`,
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
    multiFileData,
    releases,
    settings,
    started,
  }
}

/**
 * Execute a multi-auditor file round: run every listed auditor's audit, vet
 * and rebuttal side by side through `reviewRound`, merge when two or more
 * reports hold findings, ask every derived question in one wait and run one
 * fix through `runFix`.
 */
export async function runMultiFileRound(
  input: MultiFileRoundInput,
  dependencies: RoundDependencies,
  releases: Record<Assistant, ModelReleases>,
): Promise<RoundResult> {
  const context = phaseContext(input)
  const fileContext = {
    ...context,
    roundKind: input.roundKind,
    source: input.source,
  }
  const fixRun = implementationPhase(input.fixer, input.fixerSource)
  const seedScope: readonly SeedScope[] =
    input.knownSeeds !== undefined && input.knownSeeds.length > 0
      ? [{ seeds: input.knownSeeds }]
      : []

  const reviewed = await Promise.all(
    input.slots.map(async (slot) => {
      const result = await reviewRound(
        {
          ...fileContext,
          ...(input.knownSeeds === undefined
            ? {}
            : { knownSeeds: input.knownSeeds }),
          documents: {
            report: slot.documents.report,
            rebut: slot.documents.rebut,
            ruler: null,
          },
          // Pass stored data only when the audit report file survived on disk,
          // so a stopped slot whose report is missing runs fresh.
          ...(slot.keptAudit && slot.stored !== undefined
            ? { stored: slot.stored }
            : {}),
          reportIndex: slot.auditorIndex,
        },
        { audit: slot.audit, rebut: slot.rebut, rule: null },
        slot.vets,
        dependencies,
      )
      return { slot, account: result.account, result }
    }),
  )

  const reportEntries = (overrides?: {
    readonly soleIndex?: number
    readonly soleCommits?: readonly LandedCommit[]
  }): MultiFileRoundState["reports"] =>
    reviewed.map((entry) => ({
      auditorIndex: entry.slot.auditorIndex,
      tag: entry.slot.tag,
      account: entry.account,
      commits:
        overrides?.soleIndex === entry.slot.auditorIndex
          ? (overrides.soleCommits ?? [])
          : overrides === undefined && entry.slot.keptAudit
            ? (entry.slot.stored?.commits ?? [])
            : [],
      ownsFix: overrides?.soleIndex === entry.slot.auditorIndex,
    }))

  const firstFailure = reviewed.find(
    (entry): entry is typeof entry & { readonly result: FailedRound } =>
      "status" in entry.result,
  )
  if (firstFailure !== undefined) {
    const mergeCommits = input.storedMerge?.commits.length ?? 0
    if (mergeCommits > 0) {
      throw new Error(
        `Cannot continue ${input.storedMerge?.target ?? input.source} round ${input.storedMerge?.round ?? 1}: a review phase failed, while ${formatCommitCount(mergeCommits)} cite its merged finding numbers`,
      )
    }
    const preservedCommits = reviewed.flatMap((entry) =>
      entry.slot.keptAudit ? (entry.slot.stored?.commits ?? []) : [],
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
  const storedMergeCommits = input.storedMerge?.commits ?? []
  if (storedMergeCommits.length > 0 && nonEmpty.length < 2) {
    throw new Error(
      `Cannot continue ${input.storedMerge?.target ?? input.source} round ${input.storedMerge?.round ?? 1}: fewer than two reports hold findings, while ${formatCommitCount(storedMergeCommits.length)} cite its merged finding numbers`,
    )
  }

  if (nonEmpty.length === 0) {
    const reports = input.slots.map((slot) => slot.documents.report)
    const account: RoundAccount = {
      settling: "",
      judgedRepos: ["repo-edu"],
      findings: [],
    }
    try {
      await dependencies.completeClean({
        ...fileContext,
        report: reports[0],
        reports,
        judgedRepos: account.judgedRepos,
      })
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
    return {
      status: "finished",
      report: reports[0],
      cleanAudit: true,
      decision: null,
      watch: null,
      deferralChain: "none",
      commits: [],
      account,
      multiFile: { reports: reportEntries(), merge: null },
    }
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
      input,
      {
        fixRun,
        rulingFile: input.documents.ruling,
        reports: soleReports,
        fixerSide: selectedFixerSide(
          fixRun,
          [sole.slot.audit],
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
    sole.account = { ...sole.account, findings: fixed.findings }
    return {
      status: "finished",
      report: sole.slot.documents.report,
      cleanAudit: false,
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

  // Two or more reports hold findings: run or reuse merge, ask derived questions once, then fix once.
  const priorLaneCommits = input.slots.flatMap(
    (slot) => slot.stored?.commits ?? [],
  )
  if (input.storedMerge === undefined && priorLaneCommits.length > 0) {
    throw new Error(
      `Cannot merge ${input.source}: ${formatCommitCount(priorLaneCommits.length)} already cite a single-report finding numbering`,
    )
  }
  const canReuseMerge =
    input.storedMerge !== undefined &&
    input.storedMerge.reports.merge === true &&
    nonEmpty.every((entry) => entry.result.keptReview) &&
    (await dependencies.fileExists(input.documents.merge))
  if (!canReuseMerge && storedMergeCommits.length > 0) {
    const mergeExists = await dependencies.fileExists(input.documents.merge)
    throw new Error(
      mergeExists
        ? `Cannot rerun merge for ${input.storedMerge?.target ?? input.source} round ${input.storedMerge?.round ?? 1}: saved review reports were not all kept, while ${formatCommitCount(storedMergeCommits.length)} cite the previous merged finding numbers`
        : `Cannot continue ${input.storedMerge?.target ?? input.source} round ${input.storedMerge?.round ?? 1}: saved merge report ${input.documents.merge} is missing, while ${formatCommitCount(storedMergeCommits.length)} cite its merged finding numbers`,
    )
  }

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
    }))
    const reportInputs: MergeReportInput[] = nonEmpty.map((entry) => ({
      auditor: entry.slot.auditorIndex,
      tag: entry.slot.tag,
      findings: entry.account.findings,
    }))
    const merged = await reportPhase<"merge">(() =>
      dependencies.runPhase.merge({
        phase: "merge",
        ...input.merger,
        ...context,
        source: input.source,
        reports: reportInputs,
        arguments: [input.source, bundles, input.documents.merge, ...seedScope],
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
        account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
        multiFile: {
          reports: reportEntries(),
          merge: {
            tag: input.documents.mergeTag,
            written: false,
            groups: [],
            findings: [],
            commits: [],
            judgedRepos: ["repo-edu"],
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
  ): RoundAccount => ({
    settling: "",
    judgedRepos: ["repo-edu"],
    findings,
  })
  const mergeState = (
    commits: readonly LandedCommit[],
    findings: readonly RoundFinding[] = mergeReading.findings,
  ): NonNullable<MultiFileRoundState["merge"]> => ({
    tag: input.documents.mergeTag,
    written: true,
    groups: mergeReading.groups,
    findings,
    commits,
    judgedRepos: ["repo-edu"],
  })

  const seenTags = new Set<string>()
  const mergedPanel = nonEmpty
    .flatMap((entry) => entry.slot.vets)
    .filter((vet) => {
      if (seenTags.has(vet.tag)) return false
      seenTags.add(vet.tag)
      return true
    })

  dependencies.setCommitCredit?.(slotKey("merge"))
  const fixed = await runFix(
    input,
    {
      fixRun,
      rulingFile: input.documents.ruling,
      reports: mergeReportsList,
      fixerSide: selectedFixerSide(
        fixRun,
        nonEmpty.map((entry) => entry.slot.audit),
        mergedPanel,
        releases,
      ),
      panelTags: mergedPanel.map((vet) => vet.tag),
      storedCommits: input.storedMerge?.commits ?? [],
      questions: mergedRulingQuestions(mergeReading.groups, reportsByIndex),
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
  return {
    status: "finished",
    report: input.documents.merge,
    cleanAudit: false,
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
