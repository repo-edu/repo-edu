import { relative } from "node:path"
import type { ExecutionContext } from "./context.js"
import { type CoderRow, coderRows } from "./model-evidence-coders.js"
import {
  auditorKey,
  type CoderRoundRecord,
  type FindingCounts,
  type ModelFilter,
  type ModelIdentity,
  modelIncluded,
  modelRoundComplete,
  type RoundFileRecord,
  type RoundRecord,
  selectionIdentity,
  type WorkClass,
} from "./model-evidence-records.js"
import {
  type DisprovedEvidence,
  type LaterRuling,
  type RuledFinding,
  type RulerWinner,
  readLaterRulings,
  ruledFindings,
  type VetPairSample,
  vetPairSamples,
} from "./model-evidence-rulings.js"
import type { RoundData } from "./round-data.js"
import {
  readAllPlanRoundData,
  type StoredPlanRound,
} from "./round-data-files.js"
import {
  type RoundFinding,
  type TierRange,
  tierWithin,
} from "./round-data-findings.js"

/** One complete round of an auditor, with its finding outcomes per tier range. */
export type AuditorSample = {
  readonly plan: string
  /** The round's start time, as its round data records it. */
  readonly started: string
  /** Whether it is the class's first complete round on the plan. */
  readonly first: boolean
  readonly workClass: WorkClass
  readonly minutes: number
  readonly counts: Record<TierRange, FindingCounts>
}

export type AuditorRow = {
  readonly identity: ModelIdentity
  readonly samples: AuditorSample[]
  /** One plan name per disproved finding whose original tier is unknown. */
  readonly detachedDisproved: Record<WorkClass, string[]>
}

export type VetterTimeRow = {
  readonly identity: ModelIdentity
  rounds: number
  ownRuns: number
  ownMilliseconds: number
  panelVetters: number
  panelRuns: number
  panelMilliseconds: number
}

export type ModelEvidenceOptions = {
  readonly from?: Date
  readonly allModels?: boolean
  readonly excludedModels?: readonly string[]
}

export type ModelEvidence = {
  readonly auditors: ReadonlyMap<string, AuditorRow>
  readonly coders: ReadonlyMap<string, CoderRow>
  readonly vetPairs: readonly VetPairSample[]
  readonly vetterTimes: Record<WorkClass, ReadonlyMap<string, VetterTimeRow>>
  /** The user's winners, newest round first, then in finding order. */
  readonly rulings: readonly RuledFinding[]
  /** The ruler's winners, in the same order. */
  readonly rulerWinners: readonly RulerWinner[]
  readonly disproved: readonly DisprovedEvidence[]
}

function emptyFindingCounts(): FindingCounts {
  return { kept: 0, dropped: 0, downgraded: 0, disproved: 0 }
}

/**
 * The outcomes of the findings the audit report graded within the range. A kept
 * finding counts as downgraded only when its final tier fell below the range.
 */
function findingCounts(
  findings: readonly RoundFinding[],
  rulings: ReadonlyMap<RoundFinding, LaterRuling>,
  range: TierRange,
): FindingCounts {
  const counts = { ...emptyFindingCounts() }
  for (const finding of findings) {
    if (!tierWithin(finding.tier, range)) continue
    const result = rulings.get(finding) ?? finding
    if (result.outcome === "dropped" || result.outcome === "disproved") {
      counts[result.outcome] += 1
      continue
    }
    if (result.outcome !== "kept") continue
    const finalTier = result.finalTier ?? finding.tier
    if (finalTier < finding.tier || tierWithin(finalTier, range))
      counts.kept += 1
    else counts.downgraded += 1
  }
  return counts
}

async function readRoundFiles(
  context: ExecutionContext,
): Promise<RoundFileRecord[]> {
  const files = await readAllPlanRoundData(context)
  return files.map((entry) => ({
    file: relative(context.planRoot, entry.file),
    stem: entry.stem,
    workClass: entry.kind,
    rounds: entry.rounds,
    disproved: entry.disproved,
  }))
}

function roundRecords(
  files: readonly RoundFileRecord[],
  rulings: ReadonlyMap<RoundFinding, LaterRuling>,
): RoundRecord[] {
  return files
    .flatMap((file) =>
      file.rounds.flatMap((round) =>
        round.lanes.map(
          (data): RoundRecord => ({
            file: file.file,
            stem: file.stem,
            workClass: file.workClass,
            round,
            data,
            counts: {
              "A/B": findingCounts(data.findings, rulings, "A/B"),
              C: findingCounts(data.findings, rulings, "C"),
            },
          }),
        ),
      ),
    )
    .sort(
      (first, second) =>
        first.data.started.localeCompare(second.data.started) ||
        first.file.localeCompare(second.file) ||
        first.data.round - second.data.round ||
        (first.data.auditorIndex ?? 1) - (second.data.auditorIndex ?? 1),
    )
}

function coderRoundRecords(
  files: readonly RoundFileRecord[],
  rulings: ReadonlyMap<RoundFinding, LaterRuling>,
): CoderRoundRecord[] {
  return files.flatMap((file) =>
    file.rounds.flatMap((round): CoderRoundRecord[] => {
      if (round.kind !== "implementation") return []
      return [
        {
          file: file.file,
          stem: file.stem,
          round,
          counts:
            round.effectiveFindings === null
              ? { "A/B": emptyFindingCounts(), C: emptyFindingCounts() }
              : {
                  "A/B": findingCounts(round.effectiveFindings, rulings, "A/B"),
                  C: findingCounts(round.effectiveFindings, rulings, "C"),
                },
        },
      ]
    }),
  )
}

/** Count each model's rounds and distinct participating vetters once while pooling all included vetter runs in those rounds. */
function vetterTimes(
  records: readonly RoundRecord[],
  filter: ModelFilter,
): ModelEvidence["vetterTimes"] {
  const rows = {
    planning: new Map<string, VetterTimeRow>(),
    implementation: new Map<string, VetterTimeRow>(),
  }
  for (const roundLanes of Map.groupBy(
    records,
    (record) => record.round,
  ).values()) {
    const workClass = roundLanes[0].workClass
    const panel = roundLanes.flatMap(({ data }) =>
      data.phases.filter(
        (phase) => phase.phase === "vet" && modelIncluded(phase, filter),
      ),
    )
    const panelMilliseconds = panel.reduce(
      (sum, vet) => sum + vet.milliseconds,
      0,
    )
    const byVetter = Map.groupBy(panel, auditorKey)
    for (const [key, runs] of byVetter) {
      const row = rows[workClass].get(key) ?? {
        identity: selectionIdentity(runs[0].assistant, runs[0]),
        rounds: 0,
        ownRuns: 0,
        ownMilliseconds: 0,
        panelVetters: 0,
        panelRuns: 0,
        panelMilliseconds: 0,
      }
      row.rounds += 1
      row.ownRuns += runs.length
      for (const run of runs) row.ownMilliseconds += run.milliseconds
      row.panelVetters += byVetter.size
      row.panelRuns += panel.length
      row.panelMilliseconds += panelMilliseconds
      rows[workClass].set(key, row)
    }
  }
  return rows
}

function auditorRows(
  records: readonly RoundRecord[],
  disproved: readonly DisprovedEvidence[],
  included: ReadonlySet<RoundData> | undefined,
): Map<string, AuditorRow> {
  const rows = new Map<string, AuditorRow>()
  const firstCompleteRounds = new Map<string, StoredPlanRound>()
  const ensureRow = (identity: ModelIdentity) => {
    const key = auditorKey(identity)
    const row: AuditorRow = rows.get(key) ?? {
      identity,
      samples: [],
      detachedDisproved: { planning: [], implementation: [] },
    }
    rows.set(key, row)
    return row
  }
  for (const record of records) {
    const complete =
      record.round.effectiveFindings !== null && modelRoundComplete(record.data)
    const planClass = `${record.workClass}:${record.stem}`
    if (complete && !firstCompleteRounds.has(planClass))
      firstCompleteRounds.set(planClass, record.round)
    const first = firstCompleteRounds.get(planClass) === record.round
    if (included !== undefined && !included.has(record.data)) continue
    const identity = selectionIdentity(
      record.data.auditor.assistant,
      record.data.auditor,
    )
    const row = ensureRow(identity)
    if (!complete) continue
    const owned = record.data.phases.filter(
      (phase) => phase.phase === "audit" || phase.phase === "rebut",
    )
    row.samples.push({
      plan: record.stem,
      started: record.data.started,
      first,
      workClass: record.workClass,
      minutes:
        owned.reduce((total, phase) => total + phase.milliseconds, 0) / 60_000,
      counts: record.counts,
    })
  }
  for (const entry of disproved)
    if (entry.kind === "detached")
      ensureRow(entry.auditor).detachedDisproved[entry.workClass].push(
        entry.stem,
      )
  return rows
}

/** Load the retained round data once, then join the two commit histories. */
export async function readModelEvidence(
  context: ExecutionContext,
  options: ModelEvidenceOptions = {},
): Promise<ModelEvidence> {
  const { from, allModels = false, excludedModels = [] } = options
  const filter: ModelFilter = {
    allModels,
    excludedModels: new Set(excludedModels),
  }
  const files = await readRoundFiles(context)
  const dateIncluded =
    from === undefined
      ? undefined
      : new Set<StoredPlanRound>(
          files.flatMap((file) =>
            file.rounds.filter(
              (round) => Date.parse(round.started) >= from.getTime(),
            ),
          ),
        )
  const included = allModels
    ? dateIncluded === undefined
      ? undefined
      : new Set<RoundData>(
          files.flatMap((file) =>
            file.rounds
              .filter((round) => dateIncluded.has(round))
              .flatMap<RoundData>((round) => round.lanes),
          ),
        )
    : new Set<RoundData>(
        files.flatMap((file) =>
          file.rounds
            .filter(
              (round) => dateIncluded === undefined || dateIncluded.has(round),
            )
            .flatMap((round) =>
              round.lanes.filter((lane) => modelIncluded(lane.auditor, filter)),
            ),
        ),
      )
  const { byFinding, entries } = readLaterRulings(
    files,
    dateIncluded,
    included,
    filter,
  )
  const allRecords = roundRecords(files, byFinding)
  const allCoderRecords = coderRoundRecords(files, byFinding)
  const records =
    included === undefined
      ? allRecords
      : allRecords.filter((record) => included.has(record.data))
  const winners = ruledFindings(records, byFinding)
  return {
    auditors: auditorRows(allRecords, entries, included),
    coders: await coderRows(context, allCoderRecords, entries, from, filter),
    vetPairs: vetPairSamples(records, byFinding, filter),
    vetterTimes: vetterTimes(records, filter),
    rulings: winners.user,
    rulerWinners: winners.ruler,
    disproved: entries,
  }
}
