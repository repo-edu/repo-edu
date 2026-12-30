import { mean } from "simple-statistics"
import {
  estimatePairedMissed,
  formatPairedMissedLine,
  type PairedRoundAuditorEntry,
} from "./file-audit-auditors.js"
import {
  type AuditorPlanComparison,
  type AuditorPlanSample,
  auditorFloor,
  compareAuditorPlans,
  hasUnevenOpeners,
} from "./model-comparison.js"
import type {
  AuditorRow,
  AuditorSample,
  PairedAuditorRound,
} from "./model-evidence.js"
import {
  auditorKey,
  type FindingCounts,
  type ModelIdentity,
  modelText,
  type WorkClass,
} from "./model-evidence-records.js"
import {
  escapeCell,
  leaderFirst,
  numberText,
  titleCase,
  yieldText,
} from "./models-format.js"
import type { TierRange } from "./round-data-findings.js"
import type { RoundSettings } from "./settings.js"

function yieldCell(value: number | null): string {
  return value === null ? "—" : yieldText(value)
}

function auditorSamples(
  row: AuditorRow,
  workClass: WorkClass,
): AuditorSample[] {
  return row.samples.filter((sample) => sample.workClass === workClass)
}

/** The row's rounds in the class as comparison samples whose yield counts the range. */
function planSamples(
  row: AuditorRow,
  workClass: WorkClass,
  range: TierRange,
): AuditorPlanSample[] {
  return auditorSamples(row, workClass).map((sample) => ({
    plan: sample.plan,
    first: sample.first,
    minutes: sample.minutes,
    yield: sample.counts[range].kept,
  }))
}

/**
 * Rows with a complete round in the class. A model whose rounds all fall in
 * the other class has nothing to show here, so it stays out of this class's
 * tables rather than printing a zero row.
 */
export function classRows(
  rows: ReadonlyMap<string, AuditorRow>,
  workClass: WorkClass,
): ReadonlyMap<string, AuditorRow> {
  return new Map(
    [...rows].filter(([, row]) => auditorSamples(row, workClass).length > 0),
  )
}

/** Whether a listed planning auditor runs the row's model and effort. */
function listedPlanningAuditor(
  identity: ModelIdentity,
  settings: RoundSettings,
): boolean {
  return settings.planningAudit.auditors.some(
    (auditor) =>
      identity.effort === auditor.effort &&
      (identity.model === auditor.model ||
        identity.model.includes(auditor.model)),
  )
}

function addCounts(first: FindingCounts, second: FindingCounts): FindingCounts {
  return {
    kept: first.kept + second.kept,
    dropped: first.dropped + second.dropped,
    downgraded: first.downgraded + second.downgraded,
    disproved: first.disproved + second.disproved,
  }
}

/** Only the historical A/B comparison includes disprovals without a recorded tier. */
function detachedDisprovedPlans(
  row: AuditorRow,
  workClass: WorkClass,
  range: TierRange,
): readonly string[] {
  return range === "A/B" ? row.detachedDisproved[workClass] : []
}

function auditorCounts(
  row: AuditorRow,
  workClass: WorkClass,
  range: TierRange,
): FindingCounts {
  return auditorSamples(row, workClass).reduce(
    (total, sample) => addCounts(total, sample.counts[range]),
    {
      kept: 0,
      dropped: 0,
      downgraded: 0,
      disproved: detachedDisprovedPlans(row, workClass, range).length,
    },
  )
}

function wrongClaims(counts: FindingCounts): string {
  const total =
    counts.kept + counts.dropped + counts.downgraded + counts.disproved
  if (total === 0) return "0%"
  return `${Math.round(((counts.dropped + counts.downgraded + counts.disproved) / total) * 100)}%`
}

function ratioCell(part: number, total: number): string {
  if (total === 0) return "—"
  return `${part}/${total} (${Math.round((part / total) * 100)}%)`
}

type PairedAuditorReading = {
  readonly identity: ModelIdentity
  reads: number
  alone: number
  shared: number
  missed: number
  counts: FindingCounts
  ruled: number
  rulingWins: number
  minutes: number
}

function pairedAuditorReadings(
  rounds: readonly PairedAuditorRound[],
  range: TierRange,
): PairedAuditorReading[] {
  const byAuditor = new Map<string, PairedAuditorReading>()
  for (const round of rounds) {
    for (const lane of round.lanes) {
      const key = auditorKey(lane.identity)
      const row = byAuditor.get(key) ?? {
        identity: lane.identity,
        reads: 0,
        alone: 0,
        shared: 0,
        missed: 0,
        counts: { kept: 0, dropped: 0, downgraded: 0, disproved: 0 },
        ruled: 0,
        rulingWins: 0,
        minutes: 0,
      }
      byAuditor.set(key, row)
      const rangeCounts = lane.ranges[range]
      row.reads += 1
      row.alone += rangeCounts.alone
      row.shared += rangeCounts.shared
      row.missed += rangeCounts.missed
      row.counts = addCounts(row.counts, rangeCounts.counts)
      row.ruled += rangeCounts.ruled
      row.rulingWins += rangeCounts.rulingWins
      row.minutes += lane.minutes
    }
  }
  return leaderFirst([...byAuditor.values()], (row) => [
    (row.alone - row.missed) / row.reads,
    -(row.minutes / row.reads),
  ])
}

type AuditorPair = {
  readonly first: string
  readonly second: string
  firstFound: number
  secondFound: number
  firstMore: number
  secondMore: number
  ties: number
}

function auditorPairTable(
  rounds: readonly (readonly PairedRoundAuditorEntry[])[],
  workClass: WorkClass,
): string[] {
  const pairs = new Map<string, AuditorPair>()
  for (const reads of rounds) {
    for (const first of reads) {
      for (const second of reads) {
        // Compare distinct auditors once in the same order across rounds.
        if (first.auditor >= second.auditor) continue
        const key = JSON.stringify([first.auditor, second.auditor])
        const pair = pairs.get(key) ?? {
          first: first.auditor,
          second: second.auditor,
          firstFound: 0,
          secondFound: 0,
          firstMore: 0,
          secondMore: 0,
          ties: 0,
        }
        const firstFound = first.alone + first.shared
        const secondFound = second.alone + second.shared
        pair.firstFound += firstFound
        pair.secondFound += secondFound
        if (firstFound > secondFound) pair.firstMore += 1
        else if (firstFound < secondFound) pair.secondMore += 1
        else pair.ties += 1
        pairs.set(key, pair)
      }
    }
  }
  if (pairs.size === 0)
    return [`No two distinct ${workClass} auditors have a shared read.`]
  const rows = [...pairs.values()].sort(
    (a, b) =>
      a.first.localeCompare(b.first) || a.second.localeCompare(b.second),
  )
  return [
    "| Auditor 1 | Auditor 2 | Shared reads | Found by 1 | Found by 2 | 1 found more | 2 found more | Ties |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...rows.map((row) => {
      const reads = row.firstMore + row.secondMore + row.ties
      return `| ${escapeCell(row.first)} | ${escapeCell(row.second)} | ${reads} | ${row.firstFound} | ${row.secondFound} | ${row.firstMore} | ${row.secondMore} | ${row.ties} |`
    }),
  ]
}

function pairedAuditorTable(
  classRounds: readonly PairedAuditorRound[],
  workClass: WorkClass,
  range: TierRange,
): string[] {
  if (classRounds.length === 0)
    return [`No ${workClass} rounds qualify for this paired comparison.`]
  const rows = pairedAuditorReadings(classRounds, range)
  return [
    "| Model | Reads | Alone | Shared | Missed | Vet survival | Ruling wins | Minutes per read |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...rows.map((row) => {
      const totalClaims =
        row.counts.kept +
        row.counts.dropped +
        row.counts.downgraded +
        row.counts.disproved
      return `| ${escapeCell(modelText(row.identity))} | ${row.reads} | ${row.alone} | ${row.shared} | ${row.missed} | ${ratioCell(row.counts.kept, totalClaims)} | ${ratioCell(row.rulingWins, row.ruled)} | ${numberText(row.minutes / row.reads)} |`
    }),
  ]
}

/** Show each auditor across all peers, then each pair on just their shared reads. */
export function pairedAuditorSection(
  rounds: readonly PairedAuditorRound[],
  workClass: WorkClass,
  range: TierRange,
): string[] {
  const classRounds = rounds.filter((round) => round.workClass === workClass)
  const pairInputs = classRounds.map((round) =>
    round.lanes.map((lane) => ({
      auditor: modelText(lane.identity),
      alone: lane.ranges[range].alone,
      shared: lane.ranges[range].shared,
    })),
  )
  return [
    ...pairedAuditorTable(classRounds, workClass, range),
    ...estimatePairedMissed(pairInputs).flatMap((estimate) => [
      "",
      formatPairedMissedLine(estimate, "round", "rounds"),
    ]),
    "",
    `## ${titleCase(workClass)} auditor pairs, ${range} findings`,
    "",
    ...auditorPairTable(pairInputs, workClass),
  ]
}

type AuditorReading = {
  readonly identity: ModelIdentity
  readonly comparison: AuditorPlanComparison
  readonly counts: FindingCounts
  readonly minutes: number
}

function auditorReadings(
  rows: ReadonlyMap<string, AuditorRow>,
  workClass: WorkClass,
  range: TierRange,
): AuditorReading[] {
  const classEntries = [...rows.values()].map((row) => ({
    row,
    samples: planSamples(row, workClass, range),
  }))
  return classEntries.map(({ row, samples }) => ({
    identity: row.identity,
    comparison: compareAuditorPlans(
      samples,
      classEntries
        .filter((entry) => entry.row !== row)
        .map((entry) => entry.samples),
    ),
    counts: auditorCounts(row, workClass, range),
    minutes: mean(samples.map((sample) => sample.minutes)),
  }))
}

function orderedAuditorReadings(readings: readonly AuditorReading[]) {
  return leaderFirst(readings, (reading) => [
    reading.comparison.ownPerRound === null ||
    reading.comparison.otherPerRound === null
      ? Number.NEGATIVE_INFINITY
      : reading.comparison.ownPerRound - reading.comparison.otherPerRound,
    -reading.minutes,
  ])
}

/** One correctable bullet per listed auditor whose opener share is uneven. */
function listedOpenerBullets(
  readings: readonly AuditorReading[],
  settings: RoundSettings,
): string[] {
  return readings
    .filter(
      (reading) =>
        hasUnevenOpeners(reading.comparison) &&
        listedPlanningAuditor(reading.identity, settings),
    )
    .map(
      (reading) =>
        `- \`${modelText(reading.identity)}\` opened ${reading.comparison.openedPlans} of ${reading.comparison.plans} plans.`,
    )
}

function auditorTable(readings: readonly AuditorReading[]): string[] {
  return [
    "| Model | Plans | Own findings in reads | Own per read | Others on same plans | Others per read | Minutes per read | Wrong claims |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...readings.map(
      (reading) =>
        `| ${escapeCell(modelText(reading.identity))} | ${reading.comparison.plans} | ${reading.comparison.ownFindings} in ${reading.comparison.ownRounds} | ${yieldCell(reading.comparison.ownPerRound)} | ${reading.comparison.otherFindings} in ${reading.comparison.otherRounds} | ${yieldCell(reading.comparison.otherPerRound)} | ${numberText(reading.minutes)} | ${wrongClaims(reading.counts)} |`,
    ),
  ]
}

type AuditorPlanReading = {
  readonly plan: string
  readonly identity: ModelIdentity
  reads: number
  counts: FindingCounts
  minutes: number
}

/**
 * One reading per plan and auditor. Plans run from the newest complete round
 * of the class to the oldest, so the plans in work open the table. A plan with
 * no such round, known only through a detached disproved finding, comes last
 * by name, because its rounds predate the retained data.
 */
export function auditorPlanReadings(
  rows: ReadonlyMap<string, AuditorRow>,
  workClass: WorkClass,
  range: TierRange,
): AuditorPlanReading[] {
  const readings = new Map<string, AuditorPlanReading>()
  const newestRound = new Map<string, string>()
  const ensureReading = (plan: string, identity: ModelIdentity) => {
    const key = `${plan}\u0000${auditorKey(identity)}`
    const reading = readings.get(key) ?? {
      plan,
      identity,
      reads: 0,
      counts: { kept: 0, dropped: 0, downgraded: 0, disproved: 0 },
      minutes: 0,
    }
    readings.set(key, reading)
    return reading
  }

  for (const row of rows.values()) {
    for (const sample of auditorSamples(row, workClass)) {
      const reading = ensureReading(sample.plan, row.identity)
      reading.reads += 1
      reading.counts = addCounts(reading.counts, sample.counts[range])
      reading.minutes += sample.minutes
      if ((newestRound.get(sample.plan) ?? "") < sample.started)
        newestRound.set(sample.plan, sample.started)
    }

    for (const plan of detachedDisprovedPlans(row, workClass, range)) {
      const reading = ensureReading(plan, row.identity)
      reading.counts = {
        ...reading.counts,
        disproved: reading.counts.disproved + 1,
      }
    }
  }

  const planTime = (plan: string) => newestRound.get(plan) ?? ""
  return [...readings.values()].sort(
    (first, second) =>
      planTime(second.plan).localeCompare(planTime(first.plan)) ||
      first.plan.localeCompare(second.plan) ||
      modelText(first.identity).localeCompare(modelText(second.identity)),
  )
}

export function auditorPlanTable(
  readings: readonly AuditorPlanReading[],
  range: TierRange,
): string[] {
  let previousPlan: string | null = null
  return [
    `| Plan | Model | Reads | ${range} kept | Dropped | Downgraded | Disproved | Minutes per read |`,
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...readings.map((reading) => {
      const plan = reading.plan === previousPlan ? "" : reading.plan
      previousPlan = reading.plan
      return `| ${escapeCell(plan)} | ${escapeCell(modelText(reading.identity))} | ${reading.reads} | ${reading.counts.kept} | ${reading.counts.dropped} | ${reading.counts.downgraded} | ${reading.counts.disproved} | ${reading.reads === 0 ? "—" : numberText(reading.minutes / reading.reads)} |`
    }),
  ]
}

function unlistedOpenerLine(
  readings: readonly AuditorReading[],
  settings: RoundSettings,
): string | null {
  const entries = readings.filter(
    (reading) =>
      hasUnevenOpeners(reading.comparison) &&
      !listedPlanningAuditor(reading.identity, settings),
  )
  if (entries.length === 0) return null
  return `Not in the current \`planningAudit.auditors\` list, opened an uneven share: ${entries
    .map(
      (reading) =>
        `\`${modelText(reading.identity)}\` ${reading.comparison.openedPlans} of ${reading.comparison.plans}`,
    )
    .join("; ")}.`
}

export function auditorSection(
  rows: ReadonlyMap<string, AuditorRow>,
  workClass: WorkClass,
  settings: RoundSettings,
  range: TierRange,
): string[] {
  if (rows.size === 0)
    return [
      `No ${workClass} auditor records are available.`,
      "",
      ...auditorTable([]),
    ]
  const readings = orderedAuditorReadings(
    auditorReadings(rows, workClass, range),
  )
  const compared = readings.filter(
    (reading) => reading.comparison.plans >= auditorFloor,
  )
  const thin = readings.filter(
    (reading) => reading.comparison.plans < auditorFloor,
  )
  const planning = workClass === "planning"
  const openers = planning ? listedOpenerBullets(readings, settings) : []
  const unlisted = planning ? unlistedOpenerLine(readings, settings) : null
  const blocks = [
    openers,
    compared.length === 0 ? [] : auditorTable(compared),
    thin.length === 0
      ? []
      : [`Fewer than ${auditorFloor} shared plans:`, "", ...auditorTable(thin)],
    unlisted === null ? [] : [unlisted],
  ].filter((block) => block.length > 0)
  return blocks.flatMap((block, index) =>
    index === 0 ? block : ["", ...block],
  )
}
