import { shortSha } from "./episode-log.js"
import type { RoundData, SeriesAnswer } from "./round-data.js"
import {
  roundCommitKey,
  type SeriesCommit,
  type SeriesEvidence,
  timestamp,
} from "./series-evidence.js"
import type { Auditor } from "./settings.js"
import { planForm } from "./subject.js"

type CurrentRound = Pick<RoundData, "target" | "round">

function settled(entry: RoundData, current?: CurrentRound): boolean {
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
    ("originalGroups" in entry || "source" in entry) &&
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
 * threshold. On a file target, kept seeds settle with outcome `seed`, change
 * no code and are excluded here so earlier reads stay current.
 */
function realBugTier(entry: RoundData): "A" | "B" | null {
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
  entry: RoundData,
  tier: "A" | "B",
  target: string,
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
  const round =
    entry.target === target
      ? `round ${entry.round}`
      : `${entry.target} round ${entry.round}`
  return {
    time: Math.max(newest.time, timestamp(entry.started)),
    text: `${round}'s accepted ${tier} landed as ${shortSha(newest.sha)}`,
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

function initialPlanningPhase(commit: SeriesCommit): "widening" | "detailing" {
  const stem = planForm(commit.subject)?.stem
  return commit.files.some(
    (file) => file.split("/").at(-1) === `${stem}-widen.md`,
  )
    ? "widening"
    : "detailing"
}

/**
 * Events represented only by Git still invalidate older reads. Round-owned
 * audit commits are excluded because retained data dates them from the latest
 * landed record.
 */
function commitEvents(evidence: SeriesEvidence): ScopeEvent[] {
  let planningPhase: "widening" | "detailing" = "widening"
  const events: ScopeEvent[] = []
  for (const commit of evidence.commits) {
    const time = timestamp(commit.committed)
    const sha = shortSha(commit.sha)
    if (commit.ownStem && commit.role === "settle") {
      planningPhase = "detailing"
      events.push({ time, text: `the settle ${sha} landed` })
      continue
    }
    if (commit.ownStem && commit.role === "init") {
      planningPhase = initialPlanningPhase(commit)
      events.push({ time, text: `the init ${sha} landed` })
      continue
    }
    if (commit.ownStem && reopens(commit)) {
      planningPhase = "widening"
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
    // Only a widening round's real bug stops at A; every other audit's B is one.
    const bTier =
      commit.role?.startsWith("impl-audit-") === true ||
      planningPhase === "detailing"
    if (
      !recorded &&
      commit.ownStem &&
      isAuditRole(commit.role) &&
      (commit.acceptedTiers.includes("A") ||
        (bTier && commit.acceptedTiers.includes("B")))
    ) {
      events.push({
        time,
        text: `the audit ${sha} landed an accepted ${commit.acceptedTiers.includes("A") ? "A" : "B"}`,
      })
      continue
    }
    if (!recorded && !isAuditRole(commit.role) && commit.changesDocument)
      events.push({ time, text: `the plan edit ${sha} landed` })
  }
  return events
}

function currentRoundEntry(
  rounds: readonly RoundData[],
  current: CurrentRound,
): RoundData {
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

function wideningEnding(entry: RoundData): "settle" | "stop" {
  if (!("phase" in entry) || entry.phase !== "widening") return "stop"
  const match = /^(settle|keep open)\. \S.*$/.exec(entry.settling)
  if (match === null)
    throw new Error("The current widening round has no parsed settling line")
  return match[1] === "settle" ? "settle" : "stop"
}

/** Whether a round launched its audit on this listed auditor's selection. */
function readBy(entry: RoundData, auditor: Auditor): boolean {
  const seat = entry.auditor.seat ?? entry.auditor
  return (
    entry.auditor.assistant === auditor.assistant &&
    seat.model === auditor.model &&
    seat.effort === auditor.effort
  )
}

/** The listed auditor's newest settled read of the target, current or stale. */
function lastReadBy(
  entries: readonly RoundData[],
  auditor: Auditor,
): RoundData | undefined {
  return entries
    .filter((entry) => readBy(entry, auditor))
    .toSorted(
      (first, second) => timestamp(second.started) - timestamp(first.started),
    )[0]
}

/**
 * Rule 3's choice among the listed auditors without a current read: the one that
 * read the scope least recently, with list order breaking a never-read tie.
 */
function leastRecentEntry(
  missing: readonly Auditor[],
  entries: readonly RoundData[],
): Auditor {
  const latest = (candidate: Auditor): number => {
    const read = lastReadBy(entries, candidate)
    return read === undefined ? -Infinity : timestamp(read.started)
  }
  const selected = missing.toSorted(
    (first, second) => latest(first) - latest(second),
  )[0]
  if (selected === undefined)
    throw new Error("The series rules found no listed auditor without a read")
  return selected
}

/**
 * Rule 3's reason names what the chosen auditor's read lacks: either the
 * auditor has no read of the target, or its last read started before the
 * newest event, which the reason names.
 */
function rule3Reason(
  answer: Auditor,
  entries: readonly RoundData[],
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
 * Rule 1 over one target: its settled reads, the newest event that changed the
 * scope and the listed auditors with no read that started after that event.
 */
function currentReads(
  evidence: SeriesEvidence,
  target: string,
  pool: readonly Auditor[],
  current?: CurrentRound,
): {
  readonly entries: readonly RoundData[]
  readonly missing: readonly Auditor[]
  readonly latestEvent: ScopeEvent | undefined
} {
  if (pool.length === 0)
    throw new Error("The automatic series auditor list is empty")
  // A real bug on any of the stem's targets is an event; reads belong to this one.
  const settledEntries = evidence.roundData.rounds.filter((entry) =>
    settled(entry, current),
  )
  const entries = settledEntries.filter((entry) => entry.target === target)
  const latestEvent = [
    ...commitEvents(evidence),
    ...settledEntries.flatMap((entry) => {
      const tier = realBugTier(entry)
      return tier === null ? [] : [realBugEvent(evidence, entry, tier, target)]
    }),
  ].toSorted((first, second) => second.time - first.time)[0]
  const reads = entries.filter(
    (entry) =>
      latestEvent === undefined || timestamp(entry.started) > latestEvent.time,
  )
  return {
    entries,
    missing: pool.filter(
      (auditor) => !reads.some((entry) => readBy(entry, auditor)),
    ),
    latestEvent,
  }
}

/**
 * Rule 3 at a series' opening. When the retained data holds a current read by
 * one listed auditor and none by another, the series continues where it stood
 * and opens on a listed auditor without one. With no current read at all, or
 * one for every listed auditor, the configured default opens instead, because the rules give
 * that round no reader and the user asked for one.
 */
export function openingAuditor(
  evidence: SeriesEvidence,
  target: string,
  pool: readonly Auditor[],
): { readonly answer: Auditor; readonly reason: string } | null {
  const { entries, missing, latestEvent } = currentReads(evidence, target, pool)
  if (missing.length === 0 || missing.length === pool.length) return null
  const answer = leastRecentEntry(missing, entries)
  return { answer, reason: rule3Reason(answer, entries, latestEvent) }
}

/**
 * Apply the three automatic-series rules. A read is current only when it
 * started after the newest event that changed its scope. Every listed auditor
 * must have one current read before the phase can end.
 */
export function decideSeries(
  evidence: SeriesEvidence,
  currentRound: CurrentRound,
  pool: readonly Auditor[],
): SeriesAnswer {
  const current = currentRoundEntry(evidence.roundData.rounds, currentRound)
  const { entries, missing, latestEvent } = currentReads(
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

  const answer = leastRecentEntry(missing, entries)
  return { answer, reason: rule3Reason(answer, entries, latestEvent) }
}

/** One listed auditor as terminal messages and retained answers spell it. */
export function auditorText(auditor: Auditor): string {
  return `${auditor.assistant} ${auditor.model} ${auditor.effort}`
}
