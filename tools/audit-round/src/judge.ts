import { shortSha } from "./episode-log.js"
import type { ComputedSeriesAnswer } from "./round-data.js"
import type { StoredSeriesRound } from "./round-data-files.js"
import type { RoundFinding } from "./round-data-findings.js"
import {
  roundCommitKey,
  type SeriesCommit,
  type SeriesEvidence,
  timestamp,
} from "./series-evidence.js"
import type { Auditor } from "./settings.js"

type SeriesReportEntry = StoredSeriesRound["lanes"][number]
type CurrentRound = Pick<StoredSeriesRound, "target" | "round">

function settled(
  round: StoredSeriesRound,
  entry: SeriesReportEntry,
  current?: CurrentRound,
): boolean {
  const currentInProgress =
    entry.status === "in-progress" &&
    entry.target === current?.target &&
    entry.round === current.round
  const statusSettled =
    entry.status === "finished" ||
    entry.status === "failed" ||
    entry.status === "interrupted" ||
    currentInProgress
  const emptyCommitSettled =
    "originalGroups" in entry &&
    (entry.status === "finished" || currentInProgress)
  const hasCommits = entry.commits.length > 0 || round.landedCommits.length > 0
  const findingsSettled =
    round.merge.kind === "finished"
      ? round.merge.entry.findings.every(
          (finding) => finding.outcome !== null,
        ) && entry.findings.every((finding) => finding.outcome !== null)
      : entry.findings.every((finding) => finding.outcome !== null)
  return statusSettled && (hasCommits || emptyCommitSettled) && findingsSettled
}

/** One event that changed a scope, in the words the series reason names it by. */
type ScopeEvent = { readonly time: number; readonly text: string }

/**
 * The highest tier of a real bug this lane found under its phase's settled
 * threshold. On a merged round, a kept merged entry of real-bug tier counts
 * for every auditor with a finding joined in it.
 */
function realBugTier(
  round: StoredSeriesRound,
  entry: SeriesReportEntry,
): "A" | "B" | null {
  const tiers: readonly ("A" | "B")[] =
    "phase" in entry && entry.phase === "widening" ? ["A"] : ["A", "B"]
  let findings: readonly RoundFinding[] = entry.findings
  if (round.merge.kind === "finished") {
    const mergeEntry = round.merge.entry
    findings = mergeEntry.groups.flatMap((group) => {
      if (
        !group.sources.some(
          (source) => source.auditor === (entry.auditorIndex ?? 1),
        )
      )
        return []
      const merged = mergeEntry.findings.find(
        (candidate) => candidate.number === group.number,
      )
      return merged === undefined ? [] : [merged]
    })
  }
  const accepted = findings
    .filter((finding) => finding.outcome === "kept")
    .map((finding) => finding.finalTier ?? finding.tier)
  return tiers.find((tier) => accepted.includes(tier)) ?? null
}

/** A real-bug round is an event when its latest record lands. */
function realBugEvent(
  evidence: SeriesEvidence,
  round: StoredSeriesRound,
  entry: SeriesReportEntry,
  tier: "A" | "B",
): ScopeEvent {
  const commits = entry.commits.length > 0 ? entry.commits : round.landedCommits
  const newest = commits
    .flatMap((commit) => {
      const time = evidence.roundCommitTimes.get(
        roundCommitKey(commit.repository, commit.sha),
      )
      return time === undefined ? [] : [{ time, sha: commit.sha }]
    })
    .toSorted((first, second) => second.time - first.time)[0]
  if (newest === undefined)
    throw new Error(
      `Real-bug round ${entry.target} ${entry.round} has no landed commit time`,
    )
  return {
    time: Math.max(newest.time, timestamp(entry.started)),
    text: `round ${entry.round}'s accepted ${tier} landed as ${shortSha(newest.sha)}`,
  }
}

function isAuditRole(role: string | null): boolean {
  return (
    role === "audit" ||
    role === "plan-audit" ||
    role?.startsWith("impl-audit-") === true
  )
}

function reopens(commit: SeriesCommit): boolean {
  return commit.renames.some(({ to }) => to.endsWith("-widen.md"))
}

/**
 * Shared events from Git that invalidate every listed auditor's earlier reads.
 * Round-owned commits and outside audits do not enter here.
 */
function commitEvents(evidence: SeriesEvidence): ScopeEvent[] {
  const events: ScopeEvent[] = []
  for (const commit of evidence.commits) {
    const time = timestamp(commit.committed)
    const sha = shortSha(commit.sha)
    if (commit.ownStem && commit.role === "settle") {
      events.push({ time, text: `the settle ${sha} landed` })
      continue
    }
    if (commit.ownStem && commit.role === "init") {
      events.push({ time, text: `the init ${sha} landed` })
      continue
    }
    if (commit.ownStem && reopens(commit)) {
      events.push({ time, text: `the reopen ${sha} landed` })
      continue
    }
    const step = commit.ownStem
      ? commit.role?.match(/^impl-(\d+)$/)?.[1]
      : undefined
    if (step !== undefined) {
      events.push({ time, text: `step ${step} landed as ${sha}` })
      continue
    }
    const recorded = evidence.roundCommits.has(commit.sha)
    if (!recorded && !isAuditRole(commit.role) && commit.changesDocument)
      events.push({ time, text: `the plan edit ${sha} landed` })
  }
  return events
}

function currentRound(
  rounds: readonly StoredSeriesRound[],
  current: CurrentRound,
): StoredSeriesRound {
  const round = rounds.find(
    (candidate) =>
      candidate.target === current.target && candidate.round === current.round,
  )
  if (round === undefined)
    throw new Error(
      `Series data has no current round ${current.target} ${current.round}`,
    )
  return round
}

function parseSettlingLine(line: string): "settle" | "keep open" {
  const match = /^(settle|keep open)\. \S.*$/.exec(line)
  if (match === null)
    throw new Error("The current widening round has no parsed settling line")
  return match[1] as "settle" | "keep open"
}

function wideningEnding(
  round: StoredSeriesRound,
):
  | { readonly answer: "settle" }
  | { readonly answer: "stop"; readonly keepOpen: string }
  | null {
  if (round.kind !== "planning" || round.lanes[0].phase !== "widening")
    return null
  const lines =
    round.settlingLines.kind === "fix"
      ? [round.settlingLines.line]
      : round.settlingLines.lines
  const keepOpenLines = lines.filter(
    (line) => parseSettlingLine(line) === "keep open",
  )
  if (keepOpenLines.length === 0) return { answer: "settle" }
  return { answer: "stop", keepOpen: keepOpenLines.join(" ") }
}

/** Whether a report lane launched its audit on this listed auditor's selection. */
function readBy(entry: SeriesReportEntry, auditor: Auditor): boolean {
  const seat = entry.auditor.seat ?? entry.auditor
  return (
    entry.auditor.assistant === auditor.assistant &&
    seat.model === auditor.model &&
    seat.effort === auditor.effort
  )
}

/** The listed auditor's newest settled read of the target, current or stale. */
function lastReadBy(
  entries: readonly SeriesReportEntry[],
  auditor: Auditor,
): SeriesReportEntry | undefined {
  return entries
    .filter((entry) => readBy(entry, auditor))
    .toSorted(
      (first, second) => timestamp(second.started) - timestamp(first.started),
    )[0]
}

type MissingAuditor = {
  readonly auditor: Auditor
  readonly latestEvent: ScopeEvent | undefined
}

function missingReasonPart(
  item: MissingAuditor,
  entries: readonly SeriesReportEntry[],
): string {
  const last = lastReadBy(entries, item.auditor)
  if (last === undefined)
    return `${auditorText(item.auditor)} has no read of this scope yet`
  if (item.latestEvent === undefined)
    throw new Error(
      `The series rules found no event after the read in round ${last.round}`,
    )
  return `${auditorText(item.auditor)} last read in round ${last.round}, before ${item.latestEvent.text}, so it reads again`
}

/**
 * Rule 3's reason names what each chosen auditor's read lacks: either the
 * auditor has no read of the target, or its last read started before the
 * newest event that made it stale, which the reason names.
 */
function rule3Reason(
  missing: readonly [MissingAuditor, ...MissingAuditor[]],
  entries: readonly SeriesReportEntry[],
): string {
  return `Rule 3: ${missing.map((item) => missingReasonPart(item, entries)).join("; ")}.`
}

type SettledLane = {
  readonly round: StoredSeriesRound
  readonly lane: SeriesReportEntry
}

/**
 * Rule 1 over one target: each listed auditor's read is current when it started
 * after the latest shared scope event and after that auditor's own latest
 * real-bug fix on the target.
 */
function currentReads(
  evidence: SeriesEvidence,
  target: string,
  pool: readonly Auditor[],
  current?: CurrentRound,
): {
  readonly entries: readonly SeriesReportEntry[]
  readonly missing: readonly MissingAuditor[]
} {
  if (pool.length === 0)
    throw new Error("The automatic series auditor list is empty")
  const settledLanes: SettledLane[] = []
  const entries: SeriesReportEntry[] = []
  for (const round of evidence.roundData.rounds) {
    if (round.target !== target || round.effectiveFindings === null) continue
    for (const lane of round.lanes) {
      if (!settled(round, lane, current)) continue
      settledLanes.push({ round, lane })
      entries.push(lane)
    }
  }
  const sharedLatest = commitEvents(evidence).toSorted(
    (first, second) => second.time - first.time,
  )[0]
  const latestEventFor = (auditor: Auditor): ScopeEvent | undefined => {
    const ownBugs = settledLanes
      .filter((item) => readBy(item.lane, auditor))
      .flatMap((item) => {
        const tier = realBugTier(item.round, item.lane)
        return tier === null
          ? []
          : [realBugEvent(evidence, item.round, item.lane, tier)]
      })
    return [
      ...(sharedLatest === undefined ? [] : [sharedLatest]),
      ...ownBugs,
    ].toSorted((first, second) => second.time - first.time)[0]
  }
  const missing: MissingAuditor[] = []
  for (const auditor of pool) {
    const latestEvent = latestEventFor(auditor)
    const hasCurrentRead = entries.some(
      (entry) =>
        readBy(entry, auditor) &&
        (latestEvent === undefined ||
          timestamp(entry.started) > latestEvent.time),
    )
    if (!hasCurrentRead) missing.push({ auditor, latestEvent })
  }
  return { entries, missing }
}

/**
 * Rule 3 at a series' opening. Opens with every listed auditor without a
 * current read, side by side, in list order. When every listed auditor already
 * has a current read, every listed auditor opens.
 */
export function openingAuditors(
  evidence: SeriesEvidence,
  target: string,
  pool: readonly Auditor[],
): {
  readonly answer: readonly [Auditor, ...Auditor[]]
  readonly reason: string | null
} {
  const { entries, missing } = currentReads(evidence, target, pool)
  if (missing.length === 0)
    return {
      answer: [pool[0], ...pool.slice(1)],
      reason: null,
    }
  const [firstMissing, ...restMissing] = missing
  const due: readonly [MissingAuditor, ...MissingAuditor[]] = [
    firstMissing,
    ...restMissing,
  ]
  return {
    answer: due.map((item) => item.auditor) as [Auditor, ...Auditor[]],
    reason: entries.length === 0 ? null : rule3Reason(due, entries),
  }
}

/**
 * Apply the three automatic-series rules. A listed auditor's read is current
 * only when it started after the latest shared scope event and after that
 * auditor's own latest real-bug fix on the target. Every listed auditor must
 * have one current read before the phase can end; otherwise Rule 3 sends every
 * listed auditor without a current read side by side in list order.
 */
export function decideSeries(
  evidence: SeriesEvidence,
  targetRound: CurrentRound,
  pool: readonly Auditor[],
): ComputedSeriesAnswer {
  const current = currentRound(evidence.roundData.rounds, targetRound)
  const { entries, missing } = currentReads(
    evidence,
    current.target,
    pool,
    targetRound,
  )
  if (missing.length === 0) {
    const widening = wideningEnding(current)
    if (widening !== null) {
      if (widening.answer === "settle")
        return {
          answer: "settle",
          reason:
            "Rule 2: every listed auditor has a current read, and the widening recommendation is settle.",
        }
      return {
        answer: "stop",
        reason: `Rule 2: every listed auditor has a current read; ${widening.keepOpen}`,
      }
    }
    const readyOpen =
      current.kind === "planning" &&
      current.lanes[0].phase === "detailing" &&
      !evidence.commits.some(
        (commit) => commit.ownStem && commit.role === "ready",
      )
    return {
      answer: readyOpen ? "ready" : "stop",
      reason: `Rule 2: every listed auditor has a current read; the ${readyOpen ? "detailing plan is ready" : "series stops"}.`,
    }
  }

  const [firstMissing, ...restMissing] = missing
  const due: readonly [MissingAuditor, ...MissingAuditor[]] = [
    firstMissing,
    ...restMissing,
  ]
  return {
    answer: due.map((item) => item.auditor) as [Auditor, ...Auditor[]],
    reason: rule3Reason(due, entries),
  }
}

/** One listed auditor as terminal messages and retained answers spell it. */
export function auditorText(auditor: Auditor): string {
  return `${auditor.assistant} ${auditor.model} ${auditor.effort}`
}

/**
 * Map resolved auditors chosen by the series rules back to their configured
 * launch selections in the same order. Throws when a chosen auditor does not
 * appear in the resolved pool.
 */
export function configuredAuditorsFor(
  chosen: readonly [Auditor, ...Auditor[]],
  pool: readonly Auditor[],
  configured: readonly Auditor[],
  listName = "the auditor list",
): readonly [Auditor, ...Auditor[]] {
  return chosen.map((auditor) => {
    const index = pool.findIndex(
      (candidate) => auditorText(candidate) === auditorText(auditor),
    )
    if (index === -1 || configured[index] === undefined)
      throw new Error(
        `The series rules chose ${auditorText(auditor)}, which ${listName} does not hold`,
      )
    return configured[index]
  }) as [Auditor, ...Auditor[]]
}
