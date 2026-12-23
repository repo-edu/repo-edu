import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { appendFile, mkdir, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { createInterface } from "node:readline"
import {
  type ViewerEvent,
  type ViewerRunEntry,
  type ViewerRunStatus,
  type ViewerWaitingRulingSummary,
  viewerEventSchema,
} from "@repo-edu/audit-round/viewer-protocol"
import type { ViewerEarlierRunStatus } from "../api-protocol.js"

export const DEFAULT_MAX_FINISHED_RUNS = 20

export type RunStoreOptions = {
  readonly cacheRoot: string
  readonly maxFinishedRuns?: number
  readonly now?: () => number
  readonly onError?: (message: string) => void
}

export type SubscribeRunOptions = {
  readonly includeEarlier?: boolean
}

export type EarlierRunReplay = {
  readonly runId: string
  readonly logPath: string
  readonly status: ViewerEarlierRunStatus
  readonly matchingRoundIds: ReadonlySet<string>
  readonly waitForFlushed: () => Promise<void>
  readonly release: () => void
}

export type RunStreamSubscription = {
  readonly runId: string
  readonly logPath: string
  readonly replayCutoff: number
  readonly earlierRuns: readonly EarlierRunReplay[]
  readonly waitForFlushed: () => Promise<void>
  readonly getCurrentSummary: () => ViewerRunEntry
  readonly isLive: () => boolean
  readonly activateLive: (
    onEvent: (index: number, rawLine: string) => void,
    onReplayComplete: (summary: ViewerRunEntry) => void,
    onEnd: (summary: ViewerRunEntry) => void,
  ) => void
  readonly unsubscribe: () => void
}

type RunSubscriber = {
  mode: "buffering" | "live" | "closed"
  readonly bufferedEvents: Array<{
    readonly index: number
    readonly rawLine: string
  }>
  pendingEnd: ViewerRunEntry | null
  onEvent: ((index: number, rawLine: string) => void) | null
  onEnd: ((summary: ViewerRunEntry) => void) | null
}

type StoredRun = {
  summary: ViewerRunEntry
  live: boolean
  readonly logPath: string
  readonly continues: readonly string[]
  readonly roundTargets: Map<string, string>
  linkedRunIds: readonly string[]
  totalEvents: number
  readonly pendingLines: string[]
  flushing: boolean
  writeChain: Promise<void>
  readonly subscribers: Set<RunSubscriber>
  activeReaders: number
  pendingUnlink: boolean
}

export function viewerRunsDirectory(cacheRoot: string): string {
  return join(cacheRoot, "viewer-runs")
}

/**
 * Deterministic, path-safe `.ndjson` filename for a `runId`. Characters outside
 * `[A-Za-z0-9_-]` are percent-encoded so names stay injective and never contain
 * path separators or dot-segments.
 */
export function runLogFilename(runId: string): string {
  const encoded = Array.from(Buffer.from(runId, "utf8"), (byte) => {
    const char = String.fromCharCode(byte)
    return /^[A-Za-z0-9_-]$/.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`
  }).join("")
  if (encoded.length <= 180) return `${encoded}.ndjson`
  const digest = createHash("sha256").update(runId).digest("hex").slice(0, 16)
  return `${encoded.slice(0, 160)}-${digest}.ndjson`
}

export function runLogPath(cacheRoot: string, runId: string): string {
  return join(viewerRunsDirectory(cacheRoot), runLogFilename(runId))
}

function createInitialSummary(
  event: Extract<ViewerEvent, { readonly type: "run-started" }>,
): ViewerRunEntry {
  return {
    runId: event.runId,
    command: event.command,
    commandKind: event.commandKind,
    target: event.target,
    title: event.title,
    status: "running",
    startedAt: event.timestamp,
    endedAt: null,
    waitingRulings: [],
  }
}

export function applyEventToSummary(
  summary: ViewerRunEntry,
  event: ViewerEvent,
): { readonly summary: ViewerRunEntry; readonly changed: boolean } {
  switch (event.type) {
    case "ruling-requested": {
      const entry: ViewerWaitingRulingSummary = {
        target: event.ruling.target,
        title: event.ruling.title,
        laneId: event.laneId,
        roundId: event.roundId,
        slotKey: event.slotKey,
      }
      const nextWaiting = [
        ...summary.waitingRulings.filter(
          (item) =>
            !(item.target === entry.target && item.roundId === entry.roundId),
        ),
        entry,
      ]
      return {
        summary: {
          ...summary,
          status: "awaiting-ruling",
          waitingRulings: nextWaiting,
        },
        changed: true,
      }
    }
    case "ruling-answered": {
      const byRound = summary.waitingRulings.filter(
        (item) =>
          !(item.target === event.target && item.roundId === event.roundId),
      )
      const nextWaiting =
        byRound.length < summary.waitingRulings.length
          ? byRound
          : summary.waitingRulings.filter(
              (item) => item.target !== event.target,
            )
      const nextStatus =
        nextWaiting.length === 0 && summary.status === "awaiting-ruling"
          ? "running"
          : summary.status
      const changed =
        nextWaiting.length !== summary.waitingRulings.length ||
        nextStatus !== summary.status
      return {
        summary: changed
          ? { ...summary, status: nextStatus, waitingRulings: nextWaiting }
          : summary,
        changed,
      }
    }
    case "run-finished":
      return {
        summary: {
          ...summary,
          status: event.status,
          endedAt: event.timestamp,
          waitingRulings: [],
        },
        changed: true,
      }
    default:
      return { summary, changed: false }
  }
}

function compareFinishedRuns(a: StoredRun, b: StoredRun): number {
  const aEnd = a.summary.endedAt ?? a.summary.startedAt
  const bEnd = b.summary.endedAt ?? b.summary.startedAt
  if (aEnd !== bEnd) return bEnd - aEnd
  if (a.summary.startedAt !== b.summary.startedAt) {
    return b.summary.startedAt - a.summary.startedAt
  }
  return a.summary.runId.localeCompare(b.summary.runId)
}

function compareLiveRuns(a: StoredRun, b: StoredRun): number {
  if (a.summary.startedAt !== b.summary.startedAt) {
    return b.summary.startedAt - a.summary.startedAt
  }
  return a.summary.runId.localeCompare(b.summary.runId)
}

function compareRunsByStartOrder(a: StoredRun, b: StoredRun): number {
  if (a.summary.startedAt !== b.summary.startedAt) {
    return a.summary.startedAt - b.summary.startedAt
  }
  const aEnd = a.summary.endedAt ?? a.summary.startedAt
  const bEnd = b.summary.endedAt ?? b.summary.startedAt
  if (aEnd !== bEnd) return aEnd - bEnd
  return a.summary.runId.localeCompare(b.summary.runId)
}

function toEarlierRunStatus(
  status: ViewerRunStatus,
): ViewerEarlierRunStatus | null {
  switch (status) {
    case "finished":
    case "red-watch":
    case "failed":
    case "interrupted":
    case "disconnected":
      return status
    case "running":
    case "awaiting-ruling":
      return null
  }
}

function hasMatchingTarget(
  roundTargets: ReadonlyMap<string, string>,
  targets: ReadonlySet<string>,
): boolean {
  for (const target of roundTargets.values()) {
    if (targets.has(target)) return true
  }
  return false
}

function resolveLinkedRunIds(
  candidates: Iterable<StoredRun>,
  continues: readonly string[],
  startedAt: number,
): readonly string[] {
  if (continues.length === 0) return []
  const targets = new Set(continues)
  let latest: StoredRun | null = null
  for (const candidate of candidates) {
    if (candidate.live) continue
    const candidateEndedAt =
      candidate.summary.endedAt ?? candidate.summary.startedAt
    if (candidateEndedAt > startedAt) continue
    if (!hasMatchingTarget(candidate.roundTargets, targets)) continue
    if (latest === null || compareFinishedRuns(candidate, latest) < 0) {
      latest = candidate
    }
  }
  if (latest === null || latest.summary.status === "finished") {
    return []
  }
  return [...latest.linkedRunIds, latest.summary.runId]
}

async function readRunLogSummary(logPath: string): Promise<{
  readonly summary: ViewerRunEntry
  readonly continues: readonly string[]
  readonly roundTargets: Map<string, string>
  readonly totalEvents: number
} | null> {
  let summary: ViewerRunEntry | null = null
  let continues: readonly string[] = []
  const roundTargets = new Map<string, string>()
  let totalEvents = 0
  let lastTimestamp = 0
  let finished = false

  const stream = createReadStream(logPath, { encoding: "utf8" })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const rawLine of lines) {
      const trimmed = rawLine.trim()
      if (trimmed.length === 0) continue
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(trimmed)
      } catch {
        continue
      }
      const checked = viewerEventSchema.safeParse(parsedJson)
      if (!checked.success) continue
      const event = checked.data
      totalEvents += 1
      lastTimestamp = Math.max(lastTimestamp, event.timestamp)
      if (event.type === "run-started") {
        if (summary === null) {
          summary = createInitialSummary(event)
          continues = event.continues
        }
        continue
      }
      if (summary === null) continue
      if (event.type === "round-started") {
        roundTargets.set(event.roundId, event.target)
      }
      const updated = applyEventToSummary(summary, event)
      summary = updated.summary
      if (event.type === "run-finished") {
        finished = true
      }
    }
  } finally {
    lines.close()
    stream.destroy()
  }

  if (summary === null) return null
  if (!finished) {
    summary = {
      ...summary,
      status: "disconnected",
      endedAt: Math.max(summary.startedAt, lastTimestamp),
      waitingRulings: [],
    }
  }
  return { summary, continues, roundTargets, totalEvents }
}

/**
 * Owns per-run NDJSON log persistence, startup reload, live `ViewerRunEntry`
 * summaries, replay-to-live subscription handoff and 20-newest finished-run
 * pruning. Holds no pane state or event prose in memory.
 */
export class ViewerRunStore {
  private readonly cacheRoot: string
  private readonly runsDir: string
  private readonly maxFinishedRuns: number
  private readonly now: () => number
  private readonly onError: (message: string) => void
  private readonly runs = new Map<string, StoredRun>()
  private readonly listListeners = new Set<
    (runs: readonly ViewerRunEntry[]) => void
  >()
  private pruneChain: Promise<void> = Promise.resolve()

  constructor(options: RunStoreOptions) {
    this.cacheRoot = options.cacheRoot
    this.runsDir = viewerRunsDirectory(options.cacheRoot)
    this.maxFinishedRuns = options.maxFinishedRuns ?? DEFAULT_MAX_FINISHED_RUNS
    this.now = options.now ?? Date.now
    this.onError = options.onError ?? (() => {})
  }

  /** Ensure `<cacheRoot>/viewer-runs` exists, reload logged finished runs and prune excess logs. */
  async init(): Promise<void> {
    await mkdir(this.runsDir, { recursive: true })
    let entries: string[]
    try {
      entries = await readdir(this.runsDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw error
    }
    const logFiles = entries.filter((name) => name.endsWith(".ndjson")).sort()
    for (const file of logFiles) {
      const fullPath = join(this.runsDir, file)
      try {
        const loaded = await readRunLogSummary(fullPath)
        if (loaded === null) continue
        const existing = this.runs.get(loaded.summary.runId)
        if (existing !== undefined) {
          const existingEnd =
            existing.summary.endedAt ?? existing.summary.startedAt
          const nextEnd = loaded.summary.endedAt ?? loaded.summary.startedAt
          if (nextEnd <= existingEnd) continue
        }
        this.runs.set(loaded.summary.runId, {
          summary: loaded.summary,
          live: false,
          logPath: fullPath,
          continues: loaded.continues,
          roundTargets: loaded.roundTargets,
          linkedRunIds: [],
          totalEvents: loaded.totalEvents,
          pendingLines: [],
          flushing: false,
          writeChain: Promise.resolve(),
          subscribers: new Set(),
          activeReaders: 0,
          pendingUnlink: false,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.onError(`Failed to read viewer run log ${fullPath}: ${message}`)
      }
    }
    this.pruneFinishedRuns()
    this.rebuildLinks()
    await this.pruneChain
  }

  /** Current runs for the switcher: active runs first, then newest finished runs. */
  listRuns(): readonly ViewerRunEntry[] {
    const live: StoredRun[] = []
    const finished: StoredRun[] = []
    for (const record of this.runs.values()) {
      if (record.live) live.push(record)
      else finished.push(record)
    }
    live.sort(compareLiveRuns)
    finished.sort(compareFinishedRuns)
    return [...live, ...finished].map((record) => record.summary)
  }

  /** Subscribe to run-list updates (`GET /api/events`). Returns an unsubscribe callback. */
  subscribeRunList(
    listener: (runs: readonly ViewerRunEntry[]) => void,
  ): () => void {
    this.listListeners.add(listener)
    return () => {
      this.listListeners.delete(listener)
    }
  }

  /**
   * Append one validated `ViewerEvent` to its run log, update the live summary
   * and forward to active per-run subscribers. Returns `false` if rejected
   * (unknown run, already finished or duplicate `run-started`).
   */
  ingestEvent(event: ViewerEvent): boolean {
    const rawLine = JSON.stringify(event)
    if (event.type === "run-started") {
      if (this.runs.has(event.runId)) {
        return false
      }
      const linkedRunIds = resolveLinkedRunIds(
        this.runs.values(),
        event.continues,
        event.timestamp,
      )
      const record: StoredRun = {
        summary: createInitialSummary(event),
        live: true,
        logPath: runLogPath(this.cacheRoot, event.runId),
        continues: event.continues,
        roundTargets: new Map(),
        linkedRunIds,
        totalEvents: 1,
        pendingLines: [`${rawLine}\n`],
        flushing: false,
        writeChain: Promise.resolve(),
        subscribers: new Set(),
        activeReaders: 0,
        pendingUnlink: false,
      }
      this.runs.set(event.runId, record)
      this.scheduleFlush(record)
      this.broadcastRunList()
      return true
    }

    const record = this.runs.get(event.runId)
    if (record === undefined || !record.live) {
      return false
    }

    const index = record.totalEvents
    record.totalEvents += 1
    if (event.type === "round-started") {
      record.roundTargets.set(event.roundId, event.target)
    }
    const updated = applyEventToSummary(record.summary, event)
    record.summary = updated.summary
    record.pendingLines.push(`${rawLine}\n`)
    this.scheduleFlush(record)

    for (const subscriber of [...record.subscribers]) {
      if (subscriber.mode === "buffering") {
        subscriber.bufferedEvents.push({ index, rawLine })
      } else if (subscriber.mode === "live") {
        subscriber.onEvent?.(index, rawLine)
      }
    }

    if (event.type === "run-finished") {
      record.live = false
      this.finishSubscribers(record)
      this.pruneFinishedRuns()
    }

    if (updated.changed) {
      this.broadcastRunList()
    }
    return true
  }

  /** Mark a still-live run as `disconnected` when its CLI socket closes without `run-finished`. */
  markDisconnected(runId: string): void {
    const record = this.runs.get(runId)
    if (record === undefined || !record.live) return
    record.live = false
    record.summary = {
      ...record.summary,
      status: "disconnected",
      endedAt: Math.max(record.summary.startedAt, Math.round(this.now())),
      waitingRulings: [],
    }
    this.finishSubscribers(record)
    this.pruneFinishedRuns()
    this.broadcastRunList()
  }

  /**
   * Open a gap-free replay-to-live subscription for one run (`GET /api/runs/:runId/events`).
   * Returns `null` when the run is unknown.
   */
  subscribeRun(
    runId: string,
    options?: SubscribeRunOptions,
  ): RunStreamSubscription | null {
    const record = this.runs.get(runId)
    if (record === undefined) return null
    const replayCutoff = record.totalEvents
    this.scheduleFlush(record)
    const flushPromise = record.writeChain
    record.activeReaders += 1

    const earlierRuns =
      options?.includeEarlier === false
        ? []
        : this.buildEarlierRunReplays(record)

    let readerReleased = false
    const releaseReader = () => {
      if (readerReleased) return
      readerReleased = true
      for (const earlier of earlierRuns) {
        earlier.release()
      }
      record.activeReaders = Math.max(0, record.activeReaders - 1)
      if (record.pendingUnlink && record.activeReaders === 0) {
        this.enqueueUnlink(record)
      }
    }

    const subscriber: RunSubscriber | null = record.live
      ? {
          mode: "buffering",
          bufferedEvents: [],
          pendingEnd: null,
          onEvent: null,
          onEnd: null,
        }
      : null
    if (subscriber !== null) {
      record.subscribers.add(subscriber)
    }

    let unsubscribed = false
    return {
      runId,
      logPath: record.logPath,
      replayCutoff,
      earlierRuns,
      waitForFlushed: () => flushPromise,
      getCurrentSummary: () => record.summary,
      isLive: () => record.live,
      activateLive: (onEvent, onReplayComplete, onEnd) => {
        releaseReader()
        if (unsubscribed) return
        if (subscriber === null) {
          onReplayComplete(record.summary)
          if (!unsubscribed) onEnd(record.summary)
          return
        }
        const isClosed = () => unsubscribed || subscriber.mode === "closed"
        if (isClosed()) return
        const pending = subscriber.bufferedEvents.splice(0)
        for (const item of pending) {
          if (isClosed()) return
          onEvent(item.index, item.rawLine)
        }
        if (isClosed()) return
        onReplayComplete(record.summary)
        if (isClosed()) return
        if (subscriber.pendingEnd !== null) {
          const finalSummary = subscriber.pendingEnd
          subscriber.mode = "closed"
          record.subscribers.delete(subscriber)
          onEnd(finalSummary)
          return
        }
        subscriber.onEvent = onEvent
        subscriber.onEnd = onEnd
        subscriber.mode = "live"
      },
      unsubscribe: () => {
        if (unsubscribed) return
        unsubscribed = true
        releaseReader()
        if (subscriber !== null) {
          subscriber.mode = "closed"
          subscriber.bufferedEvents.length = 0
          subscriber.onEvent = null
          subscriber.onEnd = null
          record.subscribers.delete(subscriber)
        }
      },
    }
  }

  /** Wait until all pending log appends and pruning deletes finish on disk. */
  async flushAll(): Promise<void> {
    const pendingWrites = [...this.runs.values()].map(
      (record) => record.writeChain,
    )
    await Promise.all(pendingWrites)
    await this.pruneChain
  }

  private rebuildLinks(): void {
    const ordered = [...this.runs.values()].sort(compareRunsByStartOrder)
    const seen: StoredRun[] = []
    for (const record of ordered) {
      record.linkedRunIds = resolveLinkedRunIds(
        seen,
        record.continues,
        record.summary.startedAt,
      )
      seen.push(record)
    }
  }

  private buildEarlierRunReplays(
    record: StoredRun,
  ): readonly EarlierRunReplay[] {
    if (record.continues.length === 0 || record.linkedRunIds.length === 0) {
      return []
    }
    const targetSet = new Set(record.continues)
    const replays: EarlierRunReplay[] = []
    for (const earlierRunId of record.linkedRunIds) {
      const earlier = this.runs.get(earlierRunId)
      if (earlier === undefined || earlier.live) continue
      const status = toEarlierRunStatus(earlier.summary.status)
      if (status === null) continue
      const matchingRoundIds = new Set<string>()
      for (const [roundId, target] of earlier.roundTargets) {
        if (targetSet.has(target)) {
          matchingRoundIds.add(roundId)
        }
      }
      if (matchingRoundIds.size === 0) continue
      this.scheduleFlush(earlier)
      const earlierFlush = earlier.writeChain
      earlier.activeReaders += 1
      let released = false
      const release = () => {
        if (released) return
        released = true
        earlier.activeReaders = Math.max(0, earlier.activeReaders - 1)
        if (earlier.pendingUnlink && earlier.activeReaders === 0) {
          this.enqueueUnlink(earlier)
        }
      }
      replays.push({
        runId: earlier.summary.runId,
        logPath: earlier.logPath,
        status,
        matchingRoundIds,
        waitForFlushed: () => earlierFlush,
        release,
      })
    }
    return replays
  }

  private finishSubscribers(record: StoredRun): void {
    for (const subscriber of [...record.subscribers]) {
      if (subscriber.mode === "buffering") {
        subscriber.pendingEnd = record.summary
      } else if (subscriber.mode === "live") {
        subscriber.mode = "closed"
        record.subscribers.delete(subscriber)
        subscriber.onEnd?.(record.summary)
      }
    }
  }

  private scheduleFlush(record: StoredRun): void {
    if (record.flushing || record.pendingLines.length === 0) return
    record.flushing = true
    record.writeChain = record.writeChain.then(async () => {
      try {
        while (record.pendingLines.length > 0) {
          const batch = record.pendingLines.splice(0).join("")
          await mkdir(this.runsDir, { recursive: true })
          await appendFile(record.logPath, batch, "utf8")
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.onError(
          `Failed to append viewer run log ${record.logPath}: ${message}`,
        )
      } finally {
        record.flushing = false
        if (record.pendingLines.length > 0) {
          this.scheduleFlush(record)
        }
      }
    })
  }

  private pruneFinishedRuns(): void {
    const finished: StoredRun[] = []
    for (const record of this.runs.values()) {
      if (!record.live) finished.push(record)
    }
    if (finished.length <= this.maxFinishedRuns) return
    finished.sort(compareFinishedRuns)
    const toRemove = finished.slice(this.maxFinishedRuns)
    for (const record of toRemove) {
      this.runs.delete(record.summary.runId)
      record.pendingUnlink = true
      if (record.activeReaders === 0) {
        this.enqueueUnlink(record)
      }
    }
  }

  private enqueueUnlink(record: StoredRun): void {
    this.pruneChain = this.pruneChain.then(async () => {
      await record.writeChain
      try {
        await rm(record.logPath, { force: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.onError(
          `Failed to remove pruned viewer run log ${record.logPath}: ${message}`,
        )
      }
    })
  }

  private broadcastRunList(): void {
    if (this.listListeners.size === 0) return
    const runs = this.listRuns()
    for (const listener of [...this.listListeners]) {
      listener(runs)
    }
  }
}
