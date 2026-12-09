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
import type {
  ChoiceScope,
  ContestScope,
  FinishedReport,
  Phase,
  PhaseFailure,
  PhaseInput,
  PhaseResult,
  ReportPhase,
  SeedScope,
} from "./phase.js"
import {
  auditPhase,
  fileAuditMergerPhase,
  implementationPhase,
  type PhaseRun,
  panelPhases,
  type RoundFixer,
} from "./phase-runs.js"
import type { FindingIdentity } from "./report.js"
import {
  type FileAuditMergeRoundData,
  type FileAuditRoundData,
  type FileAuditRoundEntry,
  type LandedCommit,
  type RoundAccount,
  roundDataIdentity,
  stoppedEarly,
} from "./round-data.js"
import {
  readFileAuditRoundData,
  roundDataFilename,
} from "./round-data-files.js"
import {
  type FindingRebuttal,
  type KnownFileAuditSeed,
  type PanelVet,
  type RoundFinding,
  reviewedRoundFindings,
} from "./round-data-findings.js"
import { settleRoundFindings } from "./round-data-settlement.js"
import type {
  FixerSide,
  LandedRecord,
  RoundDependencies,
} from "./round-dependencies.js"
import {
  newestRound,
  phaseFilename,
  roundIdentity,
  targetLabel,
} from "./round-paths.js"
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
  storedAccount,
} from "./round-setup.js"
import type { RulingInput } from "./ruling-wait.js"
import {
  type Assistant,
  type Effort,
  efforts,
  listedSeat,
  noOverride,
} from "./selection.js"
import type { Auditor, RoundSettings } from "./settings.js"
import { parseSubject, type Repository, seriesLabel } from "./subject.js"
import { type RoundContext, reportTarget } from "./target.js"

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
  const entries = (
    await readFileAuditRoundData(context.evidenceRoot, context.source)
  ).filter((entry) => entry.target === label && entry.round === round)
  if (
    entries.length === 0 ||
    !entries.some(stoppedEarly) ||
    !entries.some(
      (entry) => !("entryKind" in entry) && entry.reports?.audit === true,
    )
  )
    return "none"
  const isMulti = entries.some(
    (entry) => "entryKind" in entry || entry.auditorIndex !== undefined,
  )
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
  entries: readonly FileAuditRoundEntry[],
  label: string,
  round: number,
  source: string,
): {
  readonly reports: readonly FileAuditRoundData[]
  readonly merge?: FileAuditMergeRoundData
} | null {
  const matching = entries.filter(
    (entry) => entry.target === label && entry.round === round,
  )
  if (matching.length === 0 || !matching.some(stoppedEarly)) return null
  const isMulti = matching.some(
    (entry) => "entryKind" in entry || entry.auditorIndex !== undefined,
  )
  if (!isMulti) return null
  const reports = matching
    .filter(
      (entry): entry is FileAuditRoundData =>
        !("entryKind" in entry) &&
        entry.auditorIndex !== undefined &&
        entry.source === source,
    )
    .toSorted(
      (left, right) => (left.auditorIndex ?? 0) - (right.auditorIndex ?? 0),
    )
  if (reports.length === 0) return null
  const merge = matching.find(
    (entry): entry is FileAuditMergeRoundData =>
      "entryKind" in entry && entry.source === source,
  )
  return { reports, ...(merge === undefined ? {} : { merge }) }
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
      if (keptIndices.size > 0) {
        continued = {
          round: latest,
          reports: found.reports,
          keptIndices,
          ...(found.merge === undefined ? {} : { merge: found.merge }),
        }
      }
    }
  }

  const { nameStart, title } = await roundIdentity(call, continued?.round)
  const previousModels = await readPreviousRoundModels(call)
  const vetRuns = panelPhases("file-audit", settings)
  const vetMeta = vetRuns.map((run) => {
    const tag = fileTag({ phase: "vet", ...run }, releases, settings)
    return { run, tag }
  })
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
  const startedIso = firstKept?.started ?? new Date(started).toISOString()
  const knownSeeds =
    firstKept?.knownSeeds !== undefined ? firstKept.knownSeeds : call.knownSeeds

  const slots: MultiFileAuditorSlot[] = []
  const runPhases: RunEntry[] = []
  const continuedSlots: ContinuedSlot[] = []
  const reportConfigs: MultiFileRoundDataConfig["reports"][number][] = []

  const reportSettingsData = {
    vetters: vetRuns.map((vet) => ({
      assistant: vet.assistant,
      ...resolvedRun(vet, releases),
    })),
    fix: {
      assistant: fixRun.assistant,
      ...resolvedRun(fixRun, releases),
    },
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
    const vets: PanelRun[] = vetMeta.map(({ run, tag }) => ({
      run,
      tag,
      report: join(folder, `${phaseFilename(nameStart, "vet", tag, index)}.md`),
    }))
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
      settings: reportSettingsData,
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
          status: firstKept?.status ?? continued.reports[0].status,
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

async function reportPhase<P extends ReportPhase>(
  invoke: () => Promise<PhaseFailure | FinishedReport<P>>,
): Promise<PhaseFailure | FinishedReport<P>> {
  try {
    return await invoke()
  } catch (error) {
    return {
      status: "failed",
      sessionId: null,
      reason: errorMessage(error),
    }
  }
}

function findingIdentities(account: RoundAccount): readonly FindingIdentity[] {
  return account.findings.flatMap(({ number, tier }) =>
    number === null ? [] : [{ number, tier }],
  )
}

function storedVet(stored: FileAuditRoundData, tag: string): PanelVet {
  return {
    vet: tag,
    reviews: stored.findings.flatMap(({ number, tier, reviews }) => {
      const saved = reviews.find(({ vet }) => vet === tag)
      if (number === null || saved === undefined) return []
      const { verdict, revisedTier } = saved
      return [
        {
          number,
          tier,
          verdict,
          ...(revisedTier === undefined ? {} : { revisedTier }),
        },
      ]
    }),
  }
}

function storedRebuttals(
  stored: FileAuditRoundData,
): readonly FindingRebuttal[] {
  return stored.findings.flatMap(({ number, tier, reviews }) =>
    number === null
      ? []
      : reviews.flatMap(({ vet, answer }) =>
          answer === null ? [] : [{ number, tier, vet, answer }],
        ),
  )
}

function restoreUserWinners(
  account: RoundAccount,
  saved: readonly RoundFinding[],
): RoundAccount {
  const rulings = new Map(saved.map(({ number, ruling }) => [number, ruling]))
  return {
    ...account,
    findings: account.findings.map((finding) => {
      const ruling = rulings.get(finding.number)
      return ruling?.namedBy === "user" ? { ...finding, ruling } : finding
    }),
  }
}

function samePhaseSelection(
  first: PhaseRun,
  second: PhaseRun,
  releases: Record<Assistant, ModelReleases>,
): boolean {
  if (first.assistant !== second.assistant) return false
  const one = phaseSelection(first.model, releases[first.assistant])
  const other = phaseSelection(second.model, releases[second.assistant])
  return one.model === other.model && one.effort === other.effort
}

function multiFixerSide(
  fixRun: PhaseRun,
  auditors: readonly PhaseRun[],
  panel: readonly PanelRun[],
  releases: Record<Assistant, ModelReleases>,
): FixerSide {
  const same = (run: PhaseRun) => samePhaseSelection(fixRun, run, releases)
  if (auditors.some(same)) return "auditor"
  const vet = panel.find(({ run }) => same(run))
  return vet === undefined ? "neither" : { vet: vet.tag }
}

type ReportReviewOutcome =
  | {
      readonly ok: true
      readonly slot: MultiFileAuditorSlot
      account: RoundAccount
      readonly twins: readonly string[]
      readonly keptReview: boolean
    }
  | {
      readonly ok: false
      readonly slot: MultiFileAuditorSlot
      readonly account: RoundAccount
      readonly failure: {
        readonly phase: Phase
        readonly run: PhaseRun
        readonly failure: PhaseFailure
      }
    }

async function reviewReportSlot(
  input: MultiFileRoundInput,
  slot: MultiFileAuditorSlot,
  head: string | null,
  seedScope: readonly SeedScope[],
  dependencies: RoundDependencies,
): Promise<ReportReviewOutcome> {
  const context = phaseContext(input)
  const { report, rebut } = slot.documents
  let account: RoundAccount = { settling: "", judgedRepos: [], findings: [] }

  if (slot.keptAudit && slot.stored !== undefined) {
    account = {
      ...storedAccount(slot.stored),
      findings: reviewedRoundFindings(slot.stored.findings),
    }
  } else {
    const audited = await reportPhase<"audit">(async () => {
      const auditHead = head ?? (await dependencies.readHead(input.repoEduRoot))
      return dependencies.runPhase.audit({
        phase: "audit",
        reportIndex: slot.auditorIndex,
        ...slot.audit,
        ...context,
        reportScope: {
          target: reportTarget(input),
          planPhase: null,
          fileAudit: true,
          heads: [{ repository: "repo-edu", head: auditHead }],
        },
        arguments: [report, input.source, ...seedScope],
        sessionId: null,
      })
    })
    if (audited.status === "failed") {
      return {
        ok: false,
        slot,
        account,
        failure: { phase: "audit", run: slot.audit, failure: audited },
      }
    }
    account = {
      settling: audited.report.settling,
      judgedRepos: audited.report.judgedRepos,
      findings: reviewedRoundFindings(audited.report.findings),
    }
  }

  account = {
    ...account,
    reports: { audit: true, vets: [], rebut: false, rule: false },
  }
  const findings = findingIdentities(account)
  if (findings.length === 0) {
    return { ok: true, slot, account, twins: [], keptReview: slot.keptAudit }
  }

  const keptVets = slot.keptAudit ? (slot.stored?.reports?.vets ?? []) : []
  const vetted = await Promise.all(
    slot.vets.map(async (vet) => {
      const kept =
        slot.keptAudit &&
        slot.stored !== undefined &&
        keptVets.includes(vet.tag) &&
        (await dependencies.fileExists(vet.report))
      const result = kept
        ? storedVet(slot.stored as FileAuditRoundData, vet.tag)
        : await reportPhase<"vet">(() =>
            dependencies.runPhase.vet({
              phase: "vet",
              reportIndex: slot.auditorIndex,
              ...vet.run,
              ...context,
              findings,
              arguments: [report, vet.report, ...seedScope],
              sessionId: null,
            }),
          )
      return { vet, kept, result }
    }),
  )
  const vets = vetted.flatMap(({ vet, result }) =>
    "reviews" in result ? [{ vet: vet.tag, reviews: result.reviews }] : [],
  )
  const savedVets = {
    audit: true as const,
    vets: vets.map(({ vet }) => vet),
    rebut: false,
    rule: false,
  }
  account = {
    ...account,
    reports: savedVets,
    findings: reviewedRoundFindings(account.findings, vets),
  }
  for (const { vet, result } of vetted) {
    if ("status" in result && result.status === "failed") {
      return {
        ok: false,
        slot,
        account,
        failure: { phase: "vet", run: vet.run, failure: result },
      }
    }
  }

  const twins = slot.vets.map((vet) => vet.report)
  const keptPanel =
    slot.keptAudit &&
    keptVets.length === slot.vets.length &&
    vetted.every(({ kept }) => kept)
  if (
    vets.every(({ reviews }) =>
      reviews.every(({ verdict }) => verdict === "accept"),
    )
  ) {
    return { ok: true, slot, account, twins, keptReview: keptPanel }
  }

  const keptRebut =
    keptPanel &&
    slot.stored?.reports?.rebut === true &&
    (await dependencies.fileExists(rebut))
  const rebutted = keptRebut
    ? { answers: storedRebuttals(slot.stored as FileAuditRoundData) }
    : await reportPhase<"rebut">(() =>
        dependencies.runPhase.rebut({
          phase: "rebut",
          reportIndex: slot.auditorIndex,
          ...slot.rebut,
          ...context,
          findings,
          reviews: vets,
          arguments: [report, ...twins, rebut],
          sessionId: null,
        }),
      )
  if ("status" in rebutted && rebutted.status === "failed") {
    return {
      ok: false,
      slot,
      account,
      failure: { phase: "rebut", run: slot.rebut, failure: rebutted },
    }
  }
  account = {
    ...account,
    reports: { ...savedVets, rebut: true },
    findings: reviewedRoundFindings(account.findings, vets, rebutted.answers),
  }
  if (keptRebut && slot.stored !== undefined) {
    account = restoreUserWinners(account, slot.stored.findings)
  }
  twins.push(rebut)
  return { ok: true, slot, account, twins, keptReview: keptRebut }
}

type FileFixOutcome =
  | {
      readonly status: "finished"
      readonly commits: readonly LandedCommit[]
      readonly findings: readonly RoundFinding[]
    }
  | {
      readonly status: "awaiting-ruling"
      readonly sessionId: string
      readonly commits: readonly LandedCommit[]
    }
  | {
      readonly status: "failed"
      readonly phase: "fix" | "ruling-input"
      readonly sessionId: string | null
      readonly reason: string
      readonly commits: readonly LandedCommit[]
    }

async function runFileFix(
  input: MultiFileRoundInput,
  fixRun: PhaseRun,
  options: {
    readonly reportArguments: readonly string[]
    readonly rulingReports: readonly string[]
    readonly fixerSide: FixerSide
    readonly panelTags: readonly string[]
    readonly contests: ContestScope | null
    readonly choices: ChoiceScope["choices"]
    readonly storedCommits: readonly LandedCommit[]
    readonly findingsToSettle: readonly RoundFinding[]
    readonly openContests: () => readonly number[]
  },
  dependencies: RoundDependencies,
): Promise<FileFixOutcome> {
  const context = phaseContext(input)
  const { repoEduRoot, planRoot } = context
  const repositories: readonly { root: string; repository: Repository }[] = [
    { root: repoEduRoot, repository: "repo-edu" },
    { root: planRoot, repository: "plan" },
  ]
  const label = targetLabel(input)
  const belongsToRound = (record: LandedRecord) =>
    seriesLabel(record.subject) === label

  let before: readonly string[]
  let landed: readonly (readonly LandedRecord[])[]
  try {
    before = await Promise.all(
      repositories.map(({ root }) => dependencies.readHead(root)),
    )
    const kept = await Promise.all(
      options.storedCommits.map(({ repository, sha }) =>
        dependencies.readRecord(
          repository === "repo-edu" ? repoEduRoot : planRoot,
          sha,
          repository,
        ),
      ),
    )
    landed = repositories.map(({ repository }) =>
      kept.filter((record) => record.repository === repository),
    )
  } catch (error) {
    return {
      status: "failed",
      phase: "fix",
      sessionId: null,
      reason: errorMessage(error),
      commits: options.storedCommits,
    }
  }

  let commits: readonly LandedCommit[] = landed
    .flat()
    .map(({ repository, sha }) => ({ repository, sha }))

  const collectFixRecords = async (): Promise<void> => {
    const found = (
      await Promise.all(
        repositories.map(({ root, repository }, index) =>
          dependencies.readRecords(root, before[index], repository),
        ),
      )
    ).map((records) => records.filter(belongsToRound))
    landed = landed.map((records, index) => {
      const joined = new Map(
        [...records, ...(found[index] ?? [])].map((record) => [
          record.sha,
          record,
        ]),
      )
      return [...joined.values()]
    })
    commits = landed.flat().map(({ repository, sha }) => ({ repository, sha }))
  }

  let fixInput: PhaseInput<"fix"> = {
    phase: "fix",
    fileAudit: true,
    ...fixRun,
    ...context,
    arguments: [
      options.reportArguments[0],
      ...options.reportArguments.slice(1),
      ...(options.contests === null ? [] : [options.contests]),
      ...(options.choices.length === 0 ? [] : [{ choices: options.choices }]),
    ],
    rulingFile: input.documents.ruling,
    sessionId: null,
  }

  let pendingRuling = false
  while (true) {
    if (pendingRuling) {
      const sessionId: string | null = fixInput.sessionId
      if (sessionId === null)
        throw new Error("A ruling has no fix session to resume")
      let answer: RulingInput | null
      try {
        answer = await dependencies.requestRuling({
          document: input.documents.ruling,
          reports: options.rulingReports,
          fixerSide: options.fixerSide,
          questions: [],
          panel: options.panelTags,
        })
      } catch (error) {
        return {
          status: "failed",
          phase: "ruling-input",
          sessionId,
          reason: errorMessage(error),
          commits,
        }
      }
      if (answer === null)
        return { status: "awaiting-ruling", sessionId, commits }
      fixInput = { ...fixInput, sessionId, rulingReply: answer.reply }
      pendingRuling = false
    }

    let fix: PhaseResult<"fix">
    try {
      fix = await dependencies.runPhase.fix(fixInput)
    } catch (error) {
      try {
        await collectFixRecords()
      } catch (recordError) {
        return {
          status: "failed",
          phase: "fix",
          sessionId: fixInput.sessionId,
          reason: errorMessage(recordError),
          commits,
        }
      }
      return {
        status: "failed",
        phase: "fix",
        sessionId: fixInput.sessionId,
        reason: errorMessage(error),
        commits,
      }
    }
    try {
      await collectFixRecords()
    } catch (error) {
      return {
        status: "failed",
        phase: "fix",
        sessionId: fix.sessionId,
        reason: errorMessage(error),
        commits,
      }
    }
    if (fix.status === "failed") {
      return {
        status: "failed",
        phase: "fix",
        sessionId: fix.sessionId,
        reason: fix.reason,
        commits,
      }
    }
    if (fix.status === "needs-ruling") {
      try {
        await dependencies.checkFile(input.documents.ruling)
      } catch (error) {
        return {
          status: "failed",
          phase: "fix",
          sessionId: fix.sessionId,
          reason: errorMessage(error),
          commits,
        }
      }
      fixInput = { ...fixInput, sessionId: fix.sessionId }
      pendingRuling = true
      continue
    }

    try {
      const unresolved = options.openContests()
      if (unresolved.length > 0)
        throw new Error(
          `The finished fix left serious contests or splits without winners: ${unresolved.map((number) => `finding ${number}`).join(", ")}`,
        )
      if (fix.settling !== null)
        throw new Error("Only a widening fix returns settling advice")
      for (const [index, records] of landed.entries()) {
        for (const { subject } of records) {
          parseSubject(subject, repositories[index].repository)
        }
      }
      if (fix.seeds === undefined)
        throw new Error(
          "A finished file-audit fix needs its settled seeds list",
        )
      const findings = settleRoundFindings(
        options.findingsToSettle,
        landed.flat(),
        fix.seeds,
      )
      return { status: "finished", commits, findings }
    } catch (error) {
      return {
        status: "failed",
        phase: "fix",
        sessionId: fix.sessionId,
        reason: errorMessage(error),
        commits,
      }
    }
  }
}

/**
 * Execute a multi-auditor file round: run every listed auditor's audit, vet
 * and rebuttal side by side, merge when two or more reports hold findings,
 * ask every derived question in one wait, then run one fix.
 */
export async function runMultiFileRound(
  input: MultiFileRoundInput,
  dependencies: RoundDependencies,
  releases: Record<Assistant, ModelReleases>,
): Promise<RoundResult> {
  const context = phaseContext(input)
  const fixRun = implementationPhase(input.fixer, input.fixerSource)
  const seedScope: readonly SeedScope[] =
    input.knownSeeds !== undefined && input.knownSeeds.length > 0
      ? [{ seeds: input.knownSeeds }]
      : []

  const needsFreshAudit = input.slots.some((slot) => !slot.keptAudit)
  let auditHead: string | null = null
  if (needsFreshAudit) {
    try {
      await dependencies.requireCommittedFile(input.repoEduRoot, input.source)
      auditHead = await dependencies.readHead(input.repoEduRoot)
    } catch (error) {
      const emptyReports: MultiFileRoundState["reports"] = input.slots.map(
        (slot) => ({
          auditorIndex: slot.auditorIndex,
          tag: slot.tag,
          account:
            slot.keptAudit && slot.stored !== undefined
              ? storedAccount(slot.stored)
              : { settling: "", judgedRepos: [], findings: [] },
          commits: slot.stored?.commits ?? [],
          ownsFix: false,
        }),
      )
      return {
        status: "failed",
        sessionId: null,
        phase: "audit",
        ...input.slots[0].audit,
        ...context,
        reason: errorMessage(error),
        commits: [],
        account: { settling: "", judgedRepos: [], findings: [] },
        multiFile: { reports: emptyReports, merge: null },
      }
    }
  }

  const reviewed = await Promise.all(
    input.slots.map((slot) =>
      reviewReportSlot(input, slot, auditHead, seedScope, dependencies),
    ),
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
          : [],
      ownsFix: overrides?.soleIndex === entry.slot.auditorIndex,
    }))

  const firstFailure = reviewed.find(
    (entry): entry is Extract<ReportReviewOutcome, { readonly ok: false }> =>
      !entry.ok,
  )
  if (firstFailure !== undefined) {
    return {
      ...firstFailure.failure.failure,
      phase: firstFailure.failure.phase,
      ...firstFailure.failure.run,
      ...context,
      commits: [],
      account: firstFailure.account,
      multiFile: { reports: reportEntries(), merge: null },
    }
  }

  const okReports = reviewed as Extract<
    ReportReviewOutcome,
    { readonly ok: true }
  >[]
  const nonEmpty = okReports.filter(
    (entry) => entry.account.findings.length > 0,
  )
  const panel = input.slots[0]?.vets ?? []
  const panelTags = panel.map((vet) => vet.tag)

  if (nonEmpty.length === 0) {
    return {
      status: "finished",
      report: input.slots[0].documents.report,
      cleanAudit: true,
      decision: null,
      watch: null,
      deferralChain: "none",
      commits: [],
      account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
      multiFile: { reports: reportEntries(), merge: null },
    }
  }

  if (nonEmpty.length === 1) {
    const sole = nonEmpty[0]
    const soleIndex = sole.slot.auditorIndex
    const soleReports = [sole.slot.documents.report, ...sole.twins]
    const storedCommits = sole.slot.stored?.commits ?? []
    const fixerSide = multiFixerSide(
      fixRun,
      [sole.slot.audit],
      sole.slot.vets,
      releases,
    )
    const questions = rulingQuestions(sole.account)
    let choices: ChoiceScope["choices"] = []
    if (questions.length > 0) {
      let answer: RulingInput | null
      try {
        answer = await dependencies.requestRuling({
          document: null,
          reports: soleReports,
          fixerSide,
          questions,
          panel: panelTags,
        })
      } catch (error) {
        return {
          status: "failed",
          phase: "ruling-input",
          ...fixRun,
          ...context,
          sessionId: null,
          reason: errorMessage(error),
          commits: storedCommits,
          account: sole.account,
          multiFile: {
            reports: reportEntries({ soleIndex, soleCommits: storedCommits }),
            merge: null,
          },
        }
      }
      if (answer === null) {
        return {
          status: "awaiting-ruling",
          report: sole.slot.documents.report,
          sessionId: null,
          commits: storedCommits,
          account: sole.account,
          multiFile: {
            reports: reportEntries({ soleIndex, soleCommits: storedCommits }),
            merge: null,
          },
        }
      }
      choices = answer.choices
      sole.account = recordWinners(
        sole.account,
        answer.rulings,
        "user",
        new Set(choices.map(({ finding }) => finding)),
      )
    }

    dependencies.setCommitCredit?.(slotKey("audit", String(soleIndex)))
    const fixed = await runFileFix(
      input,
      fixRun,
      {
        reportArguments: soleReports,
        rulingReports: soleReports,
        fixerSide,
        panelTags,
        contests: contestScope(
          sole.account.findings,
          disputedFindings(sole.account),
        ),
        choices,
        storedCommits,
        findingsToSettle: sole.account.findings,
        openContests: () =>
          openContests(sole.account, seriousFindings(sole.account)),
      },
      dependencies,
    )
    if (fixed.status === "failed") {
      const failure: FailedRound = {
        status: "failed",
        phase: fixed.phase,
        sessionId: fixed.sessionId,
        reason: fixed.reason,
        ...fixRun,
        ...context,
        commits: fixed.commits,
        account: sole.account,
        multiFile: {
          reports: reportEntries({ soleIndex, soleCommits: fixed.commits }),
          merge: null,
        },
      }
      return failure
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
  const canReuseMerge =
    input.storedMerge !== undefined &&
    input.storedMerge.reports.merge === true &&
    nonEmpty.every((entry) => entry.keptReview) &&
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
  const mergeReportsList = [
    input.documents.merge,
    ...nonEmpty.flatMap((entry) => [
      entry.slot.documents.report,
      ...entry.twins,
    ]),
  ]
  const fixerSide = multiFixerSide(
    fixRun,
    nonEmpty.map((entry) => entry.slot.audit),
    panel,
    releases,
  )
  const storedCommits = input.storedMerge?.commits ?? []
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

  const questions = mergedRulingQuestions(mergeReading.groups, reportsByIndex)
  let choices: ChoiceScope["choices"] = []
  if (questions.length > 0) {
    let answer: RulingInput | null
    try {
      answer = await dependencies.requestRuling({
        document: null,
        reports: mergeReportsList,
        fixerSide,
        questions,
        panel: panelTags,
      })
    } catch (error) {
      return {
        status: "failed",
        phase: "ruling-input",
        ...fixRun,
        ...context,
        sessionId: null,
        reason: errorMessage(error),
        commits: storedCommits,
        account: {
          settling: "",
          judgedRepos: ["repo-edu"],
          findings: mergeReading.findings,
        },
        multiFile: {
          reports: reportEntries(),
          merge: mergeState(storedCommits),
        },
      }
    }
    if (answer === null) {
      return {
        status: "awaiting-ruling",
        report: input.documents.merge,
        sessionId: null,
        commits: storedCommits,
        account: {
          settling: "",
          judgedRepos: ["repo-edu"],
          findings: mergeReading.findings,
        },
        multiFile: {
          reports: reportEntries(),
          merge: mergeState(storedCommits),
        },
      }
    }
    choices = answer.choices
    reportsByIndex = applyMergedWinners(
      mergeReading.groups,
      reportsByIndex,
      answer.rulings,
      new Set(choices.map(({ finding }) => finding)),
    )
    for (const entry of nonEmpty) {
      const updated = reportsByIndex.get(entry.slot.auditorIndex)
      if (updated !== undefined) {
        entry.account = { ...entry.account, findings: updated }
      }
    }
  }

  dependencies.setCommitCredit?.(slotKey("merge"))
  const fixed = await runFileFix(
    input,
    fixRun,
    {
      reportArguments: mergeReportsList,
      rulingReports: mergeReportsList,
      fixerSide,
      panelTags,
      contests: mergedContestScope(mergeReading.groups, reportsByIndex),
      choices,
      storedCommits,
      findingsToSettle: mergeReading.findings,
      openContests: () =>
        openMergedContests(mergeReading.groups, reportsByIndex),
    },
    dependencies,
  )
  if (fixed.status === "failed") {
    return {
      status: "failed",
      phase: fixed.phase,
      sessionId: fixed.sessionId,
      reason: fixed.reason,
      ...fixRun,
      ...context,
      commits: fixed.commits,
      account: {
        settling: "",
        judgedRepos: ["repo-edu"],
        findings: mergeReading.findings,
      },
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
      account: {
        settling: "",
        judgedRepos: ["repo-edu"],
        findings: mergeReading.findings,
      },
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
    account: {
      settling: "",
      judgedRepos: ["repo-edu"],
      findings: fixed.findings,
    },
    multiFile: {
      reports: reportEntries(),
      merge: mergeState(fixed.commits, fixed.findings),
    },
  }
}
