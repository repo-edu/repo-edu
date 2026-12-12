import { shortSha } from "./episode-log.js"
import type { SeriesAnswer } from "./round-data.js"
import {
  roundCommitKey,
  type SeriesCommit,
  type SeriesEvidence,
  type SeriesRoundData,
  timestamp,
} from "./series-evidence.js"
import type { Auditor } from "./settings.js"

type CurrentRound = Pick<SeriesRoundData, "target" | "round">

function settled(entry: SeriesRoundData, current?: CurrentRound): boolean {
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
  return (
    statusSettled &&
    (entry.commits.length > 0 || emptyCommitSettled) &&
    entry.findings.every((finding) => finding.outcome !== null)
  )
}

/** One event that changed a scope, in the words the series reason names it by. */
type ScopeEvent = { readonly time: number; readonly text: string }

/**
 * The highest tier of a real bug this round found under its phase's settled
 * threshold.
 */
function realBugTier(entry: SeriesRoundData): "A" | "B" | null {
  const tiers: readonly ("A" | "B")[] =
    "phase" in entry && entry.phase === "widening" ? ["A"] : ["A", "B"]
  const accepted = entry.findings
    .filter(
      (finding) =>
        finding.outcome === "kept" || finding.outcome === "unmatched",
    )
    .map((finding) => finding.finalTier ?? finding.tier)
  return tiers.find((tier) => accepted.includes(tier)) ?? null
}

/** A real-bug round is an event when its latest record lands. */
function realBugEvent(
  evidence: SeriesEvidence,
  entry: SeriesRoundData,
  tier: "A" | "B",
): ScopeEvent {
  const newest = entry.commits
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

function currentRoundEntry(
  rounds: readonly SeriesRoundData[],
  current: CurrentRound,
): SeriesRoundData {
  const entry = rounds.find(
    (candidate) =>
      candidate.target === current.target && candidate.round === current.round,
  )
  if (entry === undefined)
    throw new Error(
      `Series data has no current round ${current.target} ${current.round}`,
    )
  return entry
}

function wideningEnding(entry: SeriesRoundData): "settle" | "stop" {
  if (!("phase" in entry) || entry.phase !== "widening") return "stop"
  const match = /^(settle|keep open)\. \S.*$/.exec(entry.settling)
  if (match === null)
    throw new Error("The current widening round has no parsed settling line")
  return match[1] === "settle" ? "settle" : "stop"
}

/** Whether a round launched its audit on this listed auditor's selection. */
function readBy(entry: SeriesRoundData, auditor: Auditor): boolean {
  const seat = entry.auditor.seat ?? entry.auditor
  return (
    entry.auditor.assistant === auditor.assistant &&
    seat.model === auditor.model &&
    seat.effort === auditor.effort
  )
}

/** The listed auditor's newest settled read of the target, current or stale. */
function lastReadBy(
  entries: readonly SeriesRoundData[],
  auditor: Auditor,
): SeriesRoundData | undefined {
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

/**
 * Keep the round's listed auditor when it found a real bug and still lacks a
 * current read after its fix landed.
 */
function stayingBugFinder(
  missing: readonly MissingAuditor[],
  entry: SeriesRoundData | undefined,
): MissingAuditor | undefined {
  if (entry === undefined || realBugTier(entry) === null) return undefined
  return missing.find((item) => readBy(entry, item.auditor))
}

/**
 * Rule 3's fallback among the remaining listed auditors without a current
 * read: the one that read the scope least recently, with list order breaking a
 * never-read tie.
 */
function leastRecentEntry(
  missing: readonly MissingAuditor[],
  entries: readonly SeriesRoundData[],
): MissingAuditor {
  const latest = (candidate: Auditor): number => {
    const read = lastReadBy(entries, candidate)
    return read === undefined ? -Infinity : timestamp(read.started)
  }
  const selected = missing.toSorted(
    (first, second) => latest(first.auditor) - latest(second.auditor),
  )[0]
  if (selected === undefined)
    throw new Error("The series rules found no listed auditor without a read")
  return selected
}

/**
 * Rule 3's reason names what the chosen auditor's read lacks: either the
 * auditor has no read of the target, or its last read started before the
 * newest event that made it stale, which the reason names.
 */
function rule3Reason(
  answer: Auditor,
  entries: readonly SeriesRoundData[],
  latestEvent: ScopeEvent | undefined,
): string {
  const last = lastReadBy(entries, answer)
  if (last === undefined)
    return `Rule 3: ${auditorText(answer)} has no read of this scope yet.`
  if (latestEvent === undefined)
    throw new Error(
      `The series rules found no event after the read in round ${last.round}`,
    )
  return `Rule 3: ${auditorText(answer)} last read in round ${last.round}, before ${latestEvent.text}, so it reads again.`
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
  readonly entries: readonly SeriesRoundData[]
  readonly missing: readonly MissingAuditor[]
  readonly sharedLatest: ScopeEvent | undefined
} {
  if (pool.length === 0)
    throw new Error("The automatic series auditor list is empty")
  const entries = evidence.roundData.rounds.filter(
    (entry) => settled(entry, current) && entry.target === target,
  )
  const sharedLatest = commitEvents(evidence).toSorted(
    (first, second) => second.time - first.time,
  )[0]
  const latestEventFor = (auditor: Auditor): ScopeEvent | undefined => {
    const ownBugs = entries
      .filter((entry) => readBy(entry, auditor))
      .flatMap((entry) => {
        const tier = realBugTier(entry)
        return tier === null ? [] : [realBugEvent(evidence, entry, tier)]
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
  return { entries, missing, sharedLatest }
}

/**
 * Rule 3 at a series' opening. Stays on a listed auditor whose newest settled
 * read after the last shared scope event found a real bug; otherwise opens on
 * a listed auditor without a current read when another has one. With no
 * current read at all, or one for every listed auditor, the configured default
 * opens instead, because the rules give that round no reader and the user
 * asked for one.
 */
export function openingAuditor(
  evidence: SeriesEvidence,
  target: string,
  pool: readonly Auditor[],
): { readonly answer: Auditor; readonly reason: string } | null {
  const { entries, missing, sharedLatest } = currentReads(
    evidence,
    target,
    pool,
  )
  if (missing.length === 0) return null
  const newestAfterShared = entries
    .filter(
      (entry) =>
        sharedLatest === undefined ||
        timestamp(entry.started) > sharedLatest.time,
    )
    .toSorted(
      (first, second) => timestamp(second.started) - timestamp(first.started),
    )[0]
  const staying = stayingBugFinder(missing, newestAfterShared)
  if (staying !== undefined)
    return {
      answer: staying.auditor,
      reason: rule3Reason(staying.auditor, entries, staying.latestEvent),
    }
  if (missing.length === pool.length) return null
  const chosen = leastRecentEntry(missing, entries)
  return {
    answer: chosen.auditor,
    reason: rule3Reason(chosen.auditor, entries, chosen.latestEvent),
  }
}

/**
 * Apply the three automatic-series rules. A listed auditor's read is current
 * only when it started after the latest shared scope event and after that
 * auditor's own latest real-bug fix on the target. Every listed auditor must
 * have one current read before the phase can end; on a real bug, Rule 3 stays
 * on that auditor until it has a read with no real bug.
 */
export function decideSeries(
  evidence: SeriesEvidence,
  currentRound: CurrentRound,
  pool: readonly Auditor[],
): SeriesAnswer {
  const current = currentRoundEntry(evidence.roundData.rounds, currentRound)
  const { entries, missing } = currentReads(
    evidence,
    current.target,
    pool,
    currentRound,
  )
  if (missing.length === 0) {
    const answer = wideningEnding(current)
    if (answer === "settle")
      return {
        answer,
        reason:
          "Rule 2: every listed auditor has a current read, and the widening recommendation is settle.",
      }
    if ("phase" in current && current.phase === "widening")
      return {
        answer,
        reason: `Rule 2: every listed auditor has a current read; ${current.settling}`,
      }
    const readyOpen =
      "phase" in current &&
      current.phase === "detailing" &&
      !evidence.commits.some(
        (commit) => commit.ownStem && commit.role === "ready",
      )
    return {
      answer: readyOpen ? "ready" : "stop",
      reason: `Rule 2: every listed auditor has a current read; the ${readyOpen ? "detailing plan is ready" : "series stops"}.`,
    }
  }

  const chosen =
    stayingBugFinder(missing, current) ?? leastRecentEntry(missing, entries)
  return {
    answer: chosen.auditor,
    reason: rule3Reason(chosen.auditor, entries, chosen.latestEvent),
  }
}

/** One listed auditor as terminal messages and retained answers spell it. */
export function auditorText(auditor: Auditor): string {
  return `${auditor.assistant} ${auditor.model} ${auditor.effort}`
}
