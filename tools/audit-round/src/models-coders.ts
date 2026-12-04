import { mean } from "simple-statistics"
import {
  clearlyPreferred,
  coderFloor,
  type ReadingSample,
} from "./model-comparison.js"
import type { CoderRow } from "./model-evidence-coders.js"
import { modelKey, modelText } from "./model-evidence-records.js"
import {
  escapeCell,
  leaderFirst,
  numberText,
  sortedRows,
  titleCase,
  yieldText,
} from "./models-format.js"
import type { TierRange } from "./round-data-findings.js"
import type { RoundSettings } from "./settings.js"

function plural(count: number, singular: string): string {
  return `${count} ${singular}${count === 1 ? "" : "s"}`
}

/** A note line for a coder below the comparison floor, or null when it is compared. */
function shortageNote(row: CoderRow): string | null {
  const missing = coderFloor - row.samples.length
  if (missing <= 0) return null
  return `${modelText(row.identity)} needs ${plural(missing, "more plan")} before it is compared.`
}

/** The verdict paragraph followed by the notes as a bullet list, when any. */
function readingLines(verdict: string, notes: readonly string[]): string[] {
  return notes.length === 0
    ? [verdict]
    : [verdict, "", ...notes.map((note) => `- ${note}`)]
}

/**
 * Rows with an admitted plan. A model known only through excluded plans is
 * named in the excluded-plans section, which already carries that evidence.
 */
export function admittedCoders(
  rows: ReadonlyMap<string, CoderRow>,
): ReadonlyMap<string, CoderRow> {
  return new Map([...rows].filter(([, row]) => row.samples.length > 0))
}

/** The row's plans as comparison samples whose yield is the range's kept findings per step. */
function coderSamples(row: CoderRow, range: TierRange): ReadingSample[] {
  return row.samples.map((sample) => ({
    yield: sample.kept[range] / sample.steps,
    minutes: sample.minutes,
  }))
}

function coderRecommendation(
  rows: ReadonlyMap<string, CoderRow>,
  range: TierRange,
): string | null {
  const ranked = sortedRows(rows).filter(
    ([, row]) => row.samples.length >= coderFloor,
  )
  if (ranked.length < 2) return null
  const winners = ranked.filter(([candidateKey, candidate]) =>
    ranked.every(
      ([otherKey, other]) =>
        candidateKey === otherKey ||
        clearlyPreferred(
          coderSamples(candidate, range),
          coderSamples(other, range),
          false,
        ),
    ),
  )
  return winners.length === 1 ? winners[0][0] : null
}

export function coderReading(
  rows: ReadonlyMap<string, CoderRow>,
  settings: RoundSettings,
  range: TierRange,
): string[] {
  const entries = sortedRows(rows)
  if (entries.length === 0) return ["No coder records are available."]
  const notes = entries
    .map(([, row]) => shortageNote(row))
    .filter((note): note is string => note !== null)
  const recommendation = coderRecommendation(rows, range)
  if (recommendation === null)
    return readingLines("The records do not separate one coder clearly.", notes)
  const identity = rows.get(recommendation)?.identity ?? entries[0][1].identity
  const current = new Set(settings.coders.map((coder) => modelKey(coder)))
  return readingLines(
    `The records clearly support running ${modelText(identity)}.`,
    current.has(recommendation)
      ? notes
      : [`${modelText(identity)} is not in the current coder list.`, ...notes],
  )
}

export function coderTable(
  rows: ReadonlyMap<string, CoderRow>,
  range: TierRange,
): string[] {
  const readings = [...rows.values()].map((row) => {
    const steps = row.samples.reduce((total, sample) => total + sample.steps, 0)
    const totalMinutes = row.samples.reduce(
      (total, sample) => total + sample.minutes * sample.steps,
      0,
    )
    return {
      identity: row.identity,
      plans: row.samples.length,
      steps,
      kept: row.samples.reduce(
        (total, sample) => total + sample.kept[range],
        0,
      ),
      yield: mean(coderSamples(row, range).map((sample) => sample.yield)),
      minutes: totalMinutes / steps,
    }
  })
  return [
    `| Model | Plans | Steps | ${range} kept | ${range} per step | Minutes per step |`,
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...leaderFirst(readings, (reading) => [
      -reading.yield,
      -reading.minutes,
    ]).map(
      (reading) =>
        `| ${escapeCell(modelText(reading.identity))} | ${reading.plans} | ${reading.steps} | ${reading.kept} | ${yieldText(reading.yield)} | ${numberText(reading.minutes)} |`,
    ),
  ]
}

export function excludedSection(rows: ReadonlyMap<string, CoderRow>): string[] {
  const lines = ["## Excluded plans", ""]
  const reasons = new Map<string, Map<string, Set<string>>>()
  for (const [, row] of sortedRows(rows))
    for (const [stem, reason] of row.excluded) {
      const plans = reasons.get(reason) ?? new Map<string, Set<string>>()
      const models = plans.get(stem) ?? new Set<string>()
      models.add(modelText(row.identity))
      plans.set(stem, models)
      reasons.set(reason, plans)
    }
  if (reasons.size === 0) return [...lines, "No plans are excluded."]
  let first = true
  for (const [reason, plans] of [...reasons].sort(([first], [second]) =>
    first.localeCompare(second),
  )) {
    if (!first) lines.push("")
    first = false
    lines.push(`### ${titleCase(reason)}`, "")
    for (const [stem, models] of [...plans].sort(([first], [second]) =>
      first.localeCompare(second),
    ))
      lines.push(`- ${stem}: ${[...models].sort().join(", ")}`)
  }
  return lines
}
