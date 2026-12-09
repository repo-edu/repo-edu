import type { ModelSelection } from "./feedback.js"
import { type RanPhase, type RunEntry, slotKey } from "./output-format.js"
import { recorded } from "./phase.js"
import {
  type Assistant,
  type Effort,
  efforts,
  selectionTag,
} from "./selection.js"
import type { RoundSettings } from "./settings.js"

const recordedOrder = {
  audit: 0,
  vet: 1,
  rebut: 2,
  fix: 3,
} as const satisfies Record<"audit" | "vet" | "rebut" | "fix", number>

/**
 * The commit body's leading lines: the phases that carried out the round,
 * grouped by what they ran on. Each recorded phase appears at most once per
 * line in round order, and lines keep the order of their first phase, so one
 * reading runs top to bottom even when several parallel reports ran.
 */
export function commitPhaseLines(ran: Iterable<RanPhase>): string {
  const lines = new Map<string, ("audit" | "vet" | "rebut" | "fix")[]>()
  for (const { phase, selection } of ran) {
    if (!recorded(phase)) continue
    const recordedPhase = phase as "audit" | "vet" | "rebut" | "fix"
    const { model, effort } = selection
    const runsOn = effort === null ? model : `${model} ${effort}`
    const existing = lines.get(runsOn) ?? []
    if (!existing.includes(recordedPhase))
      lines.set(
        runsOn,
        [...existing, recordedPhase].sort(
          (left, right) => recordedOrder[left] - recordedOrder[right],
        ),
      )
  }
  return [...lines]
    .map(([runsOn, phases]) => `${phases.join(", ")}: ${runsOn}`)
    .join("\n")
}

/** The phases whose time a round spends whatever it finds, with their prose names. */
const reviewPhases = [
  ["audit", "audit"],
  ["vet", "vet"],
  ["rebut", "rebuttal"],
] as const

/**
 * The line after the phase lines: how long the finished audit, vet and
 * rebuttal took, as `Audit, vet and rebuttal took 7 min.`. They take that time
 * whatever the round finds, so later model comparisons keep the round's cost.
 * The vet's time adds up every vetter of the panel, because each vetter's vet
 * is a session the round paid for. The fix commits while it runs, so its time is never known.
 */
export function reviewTimeLine(ran: Iterable<RanPhase>): string | null {
  const records = [...ran]
  const finished = reviewPhases.flatMap(([phase, name]) => {
    const spent = records
      .filter((record) => record.phase === phase && record.spent !== null)
      .map((record) => record.spent as number)
    return spent.length === 0
      ? []
      : [{ name, spent: spent.reduce((total, time) => total + time, 0) }]
  })
  if (finished.length === 0) return null
  const names = finished.map(({ name }) => name)
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
  const minutes = Math.round(
    finished.reduce((total, { spent }) => total + spent, 0) / 60000,
  )
  return `${list[0].toUpperCase()}${list.slice(1)} took ${minutes} min.`
}

/**
 * The tag a reported selection reads as. An assistant may report an effort outside
 * the four the tag can spell, which is the one case with nothing to write;
 * the commit body carries the exact model either way.
 */
function reportedTag(
  assistant: Assistant,
  { model, effort }: ModelSelection,
  settings: RoundSettings,
): string | null {
  return effort !== null && efforts.includes(effort as Effort)
    ? selectionTag(assistant, model, effort as Effort, settings)
    : null
}

/**
 * What a round stamps into a commit its fix lands: the body's phase lines with
 * their time line, the credited subject mark (the audit's tag on an ordinary
 * round, the sole non-empty report's audit tag or the merger's tag after a
 * merge) and a commit or file round's label, null for a plan round. A run
 * without the credited phase stamps none of them.
 */
export function commitStamps(
  entries: readonly RunEntry[],
  ran: ReadonlyMap<string, RanPhase>,
  settings: RoundSettings,
  series: string | null,
  creditKey = slotKey("audit"),
):
  | {
      readonly phases: string
      readonly auditor: string | null
      readonly series: string | null
    }
  | undefined {
  const credited = entries.find(
    (entry) => slotKey(entry.phase, entry.tag) === creditKey,
  )
  const run = ran.get(creditKey)
  if (credited === undefined || run === undefined) return undefined
  const time = reviewTimeLine(ran.values())
  return {
    phases: [
      commitPhaseLines(ran.values()),
      ...(time === null ? [] : [time]),
    ].join("\n"),
    auditor: reportedTag(credited.assistant, run.selection, settings),
    series,
  }
}
