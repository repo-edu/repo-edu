import assert from "node:assert/strict"
import { appendFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import {
  DEFAULT_LANE_ID,
  type ViewerEvent,
  viewerEventSchema,
} from "@repo-edu/audit-round/viewer-protocol"
import {
  runLogFilename,
  runLogPath,
  ViewerRunStore,
  viewerRunsDirectory,
} from "../server/run-store.js"

async function tempCacheRoot(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "audit-round-ui-store-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function runStarted(
  runId: string,
  timestamp = 1_000,
  target = "sample-plan",
  continues: readonly string[] = [],
): ViewerEvent {
  return {
    type: "run-started",
    runId,
    timestamp,
    command: `audit-round round ${target}`,
    commandKind: "round",
    target,
    title: `Audit round of ${target}`,
    continues,
  }
}

function roundStarted(
  runId: string,
  roundId: string,
  target: string,
  timestamp: number,
): ViewerEvent {
  return {
    type: "round-started",
    runId,
    timestamp,
    laneId: DEFAULT_LANE_ID,
    roundId,
    name: "detail R1",
    title: `Round 1 on ${target}`,
    label: "R1",
    target,
    spanLabel: "round",
    openingNote: null,
    logPath: `/tmp/${runId}-${roundId}.log`,
    markdownPath: null,
    phases: [],
    stopAfter: false,
  }
}

function runFinished(
  runId: string,
  timestamp = 5_000,
  status: "finished" | "failed" | "interrupted" = "finished",
): ViewerEvent {
  return {
    type: "run-finished",
    runId,
    timestamp,
    status,
    exitCode: status === "failed" ? 1 : 0,
    elapsedMs: Math.max(0, timestamp - 1_000),
  }
}

function rulingRequested(
  runId: string,
  target: string,
  roundId: string,
  laneId: string | null,
  timestamp: number,
): ViewerEvent {
  return {
    type: "ruling-requested",
    runId,
    timestamp,
    laneId,
    roundId,
    slotKey: "fix",
    ruling: {
      target,
      title: `Round on ${target}`,
      ruling: "/tmp/ruling.md",
      reports: ["/tmp/audit.md"],
      fixerSide: "auditor",
      questions: [{ finding: 1, needs: "winner" }],
      panel: ["abx"],
    },
    rulingText: "# Ruling\n\nChoose an option.",
  }
}

function rulingAnswered(
  runId: string,
  target: string,
  roundId: string,
  laneId: string | null,
  timestamp: number,
): ViewerEvent {
  return {
    type: "ruling-answered",
    runId,
    timestamp,
    laneId,
    roundId,
    target,
    answered: true,
    summary: "User picked report.",
  }
}

function noticeEvent(
  runId: string,
  text: string,
  timestamp: number,
): ViewerEvent {
  return {
    type: "notice",
    runId,
    timestamp,
    laneId: DEFAULT_LANE_ID,
    roundId: null,
    slotKey: null,
    level: "info",
    text,
  }
}

test("tracks parallel waiting rulings and returns to running only once all are answered", async (t) => {
  const cacheRoot = await tempCacheRoot(t)
  const store = new ViewerRunStore({ cacheRoot })
  await store.init()

  const snapshots: Array<readonly string[]> = []
  const unsubscribe = store.subscribeRunList((runs) => {
    snapshots.push(
      runs.map(
        (run) => `${run.runId}:${run.status}:${run.waitingRulings.length}`,
      ),
    )
  })
  t.after(unsubscribe)

  assert.equal(store.ingestEvent(runStarted("run-1", 1_000, "seed-a")), true)
  assert.equal(store.ingestEvent(noticeEvent("run-1", "hello", 1_100)), true)
  // Notice events do not trigger redundant run-list broadcasts.
  assert.equal(snapshots.length, 1)

  store.ingestEvent(
    rulingRequested("run-1", "seed-a-1", "round-1", "chain-1", 2_000),
  )
  store.ingestEvent(
    rulingRequested("run-1", "seed-a-2", "round-2", "chain-2", 2_100),
  )
  let [entry] = store.listRuns()
  assert.equal(entry.status, "awaiting-ruling")
  assert.equal(entry.waitingRulings.length, 2)

  // Answering only the first lane leaves the run awaiting the second ruling.
  store.ingestEvent(
    rulingAnswered("run-1", "seed-a-1", "round-1", "chain-1", 3_000),
  )
  ;[entry] = store.listRuns()
  assert.equal(entry.status, "awaiting-ruling")
  assert.deepEqual(
    entry.waitingRulings.map((item) => item.target),
    ["seed-a-2"],
  )

  // Answering the second lane returns the run to running.
  store.ingestEvent(
    rulingAnswered("run-1", "seed-a-2", "round-2", "chain-2", 3_500),
  )
  ;[entry] = store.listRuns()
  assert.equal(entry.status, "running")
  assert.equal(entry.waitingRulings.length, 0)

  store.ingestEvent(runFinished("run-1", 4_000, "finished"))
  ;[entry] = store.listRuns()
  assert.equal(entry.status, "finished")
  assert.equal(entry.endedAt, 4_000)

  await store.flushAll()
  const rawLog = await readFile(runLogPath(cacheRoot, "run-1"), "utf8")
  const lines = rawLog.trim().split("\n")
  assert.equal(lines.length, 7)
  for (const line of lines) {
    assert.doesNotThrow(() => viewerEventSchema.parse(JSON.parse(line)))
  }
})

test("reloads finished and interrupted logs across restarts and skips corrupt lines", async (t) => {
  const cacheRoot = await tempCacheRoot(t)
  const first = new ViewerRunStore({ cacheRoot, now: () => 9_000 })
  await first.init()

  first.ingestEvent(runStarted("finished-run", 1_000, "plan-a"))
  first.ingestEvent(runFinished("finished-run", 2_500, "failed"))

  first.ingestEvent(runStarted("killed-run", 3_000, "plan-b"))
  first.ingestEvent(
    rulingRequested("killed-run", "plan-b", "round-1", DEFAULT_LANE_ID, 3_500),
  )
  await first.flushAll()

  // Simulate a truncated trailing line from an abrupt crash.
  await appendFile(
    runLogPath(cacheRoot, "killed-run"),
    '{"type":"text","runId":"killed-run"\n',
    "utf8",
  )

  const reloaded = new ViewerRunStore({ cacheRoot })
  await reloaded.init()
  const runs = reloaded.listRuns()
  assert.equal(runs.length, 2)
  assert.deepEqual(
    runs.map((run) => ({
      runId: run.runId,
      status: run.status,
      endedAt: run.endedAt,
      waiting: run.waitingRulings.length,
    })),
    [
      {
        runId: "killed-run",
        status: "disconnected",
        endedAt: 3_500,
        waiting: 0,
      },
      { runId: "finished-run", status: "failed", endedAt: 2_500, waiting: 0 },
    ],
  )
})

test("prunes finished logs beyond the retention cap without ever deleting live run logs", async (t) => {
  const cacheRoot = await tempCacheRoot(t)
  const store = new ViewerRunStore({ cacheRoot, maxFinishedRuns: 3 })
  await store.init()

  // Start 4 live runs (> maxFinishedRuns): none may be pruned while live.
  for (let i = 1; i <= 4; i += 1) {
    store.ingestEvent(runStarted(`live-${i}`, i * 100, `live-target-${i}`))
  }
  // Complete 5 finished runs: only the 3 newest finished logs stay.
  for (let i = 1; i <= 5; i += 1) {
    const id = `done-${i}`
    store.ingestEvent(runStarted(id, 1_000 + i * 100, `done-target-${i}`))
    store.ingestEvent(runFinished(id, 2_000 + i * 100, "finished"))
  }
  await store.flushAll()

  const runs = store.listRuns()
  assert.deepEqual(
    runs.map((run) => run.runId),
    ["live-4", "live-3", "live-2", "live-1", "done-5", "done-4", "done-3"],
  )

  const files = (await readdir(viewerRunsDirectory(cacheRoot))).sort()
  assert.deepEqual(files, [
    "done-3.ndjson",
    "done-4.ndjson",
    "done-5.ndjson",
    "live-1.ndjson",
    "live-2.ndjson",
    "live-3.ndjson",
    "live-4.ndjson",
  ])
})

test("delivers events arriving during disk replay in exact order without gaps or duplicates", async (t) => {
  const cacheRoot = await tempCacheRoot(t)
  const store = new ViewerRunStore({ cacheRoot })
  await store.init()

  store.ingestEvent(runStarted("run-stream", 1_000))
  store.ingestEvent(noticeEvent("run-stream", "msg-1", 1_100))

  const subscription = store.subscribeRun("run-stream")
  assert.ok(subscription !== null)
  assert.equal(subscription.replayCutoff, 2)

  // Ingest more events and finish the run BEFORE activateLive runs.
  store.ingestEvent(noticeEvent("run-stream", "msg-2", 1_200))
  store.ingestEvent(runFinished("run-stream", 1_300, "finished"))

  await subscription.waitForFlushed()
  const delivered: number[] = []
  let replayCompleteStatus: string | null = null
  let endedStatus: string | null = null

  subscription.activateLive(
    (index) => {
      delivered.push(index)
    },
    (summary) => {
      replayCompleteStatus = summary.status
    },
    (summary) => {
      endedStatus = summary.status
    },
  )

  assert.deepEqual(delivered, [2, 3])
  assert.equal(replayCompleteStatus, "finished")
  assert.equal(endedStatus, "finished")
  await store.flushAll()
})

test("encodes unsafe run identifiers into flat path-safe NDJSON filenames", () => {
  for (const runId of ["../evil", "a/b\\c", ".", "..", "run 1\n"]) {
    const filename = runLogFilename(runId)
    assert.ok(filename.endsWith(".ndjson"))
    assert.equal(filename.includes("/"), false)
    assert.equal(filename.includes("\\"), false)
    assert.equal(filename.startsWith("."), false)
  }
  const longId = "x".repeat(300)
  assert.ok(runLogFilename(longId).length <= 200)
})

test("links restarted runs to earlier unfinished chains, skips finished and live runs and rebuilds on reload", async (t) => {
  const cacheRoot = await tempCacheRoot(t)
  const store = new ViewerRunStore({ cacheRoot, now: () => 1_500 })
  await store.init()

  // Run 1 disconnects without run-finished after opening round-1 on plan-a and round-other on plan-b.
  store.ingestEvent(runStarted("run-1", 1_000, "plan-a"))
  store.ingestEvent(roundStarted("run-1", "round-1", "plan-a", 1_100))
  store.ingestEvent(roundStarted("run-1", "round-other", "plan-b", 1_200))
  store.markDisconnected("run-1")

  // Run 2 continues plan-a, opens round-1 on plan-a and ends interrupted.
  store.ingestEvent(runStarted("run-2", 2_000, "plan-a", ["plan-a"]))
  store.ingestEvent(roundStarted("run-2", "round-1", "plan-a", 2_100))
  store.ingestEvent(runFinished("run-2", 2_500, "interrupted"))

  // Run 3 continues plan-a and stays live while a concurrent run starts on plan-live.
  store.ingestEvent(runStarted("run-3", 3_000, "plan-a", ["plan-a"]))
  store.ingestEvent(roundStarted("run-3", "round-1", "plan-a", 3_100))

  const sub3 = store.subscribeRun("run-3")
  assert.ok(sub3 !== null)
  assert.deepEqual(
    sub3.earlierRuns.map((entry) => ({
      runId: entry.runId,
      status: entry.status,
      rounds: [...entry.matchingRoundIds],
    })),
    [
      { runId: "run-1", status: "disconnected", rounds: ["round-1"] },
      { runId: "run-2", status: "interrupted", rounds: ["round-1"] },
    ],
  )
  sub3.unsubscribe()

  // includeEarlier: false skips earlier runs (used for Last-Event-ID reconnects).
  const sub3Reconnect = store.subscribeRun("run-3", { includeEarlier: false })
  assert.ok(sub3Reconnect !== null)
  assert.deepEqual(sub3Reconnect.earlierRuns, [])
  sub3Reconnect.unsubscribe()

  // A live run is never linked to, even when another run names its target.
  store.ingestEvent(runStarted("run-live-only", 3_200, "plan-live"))
  store.ingestEvent(
    roundStarted("run-live-only", "round-live", "plan-live", 3_300),
  )
  store.ingestEvent(
    runStarted("run-overlap", 3_400, "plan-live", ["plan-live"]),
  )
  const subOverlap = store.subscribeRun("run-overlap")
  assert.ok(subOverlap !== null)
  assert.deepEqual(subOverlap.earlierRuns, [])
  subOverlap.unsubscribe()
  store.ingestEvent(runFinished("run-overlap", 3_600, "interrupted"))
  store.ingestEvent(runFinished("run-live-only", 3_800, "interrupted"))

  // A run whose recorded invocation precedes an overlapping run's ending is not linked, even when it attaches after that run ends.
  store.ingestEvent(runStarted("run-ended-after-invoke", 3_250, "plan-delayed"))
  store.ingestEvent(
    roundStarted("run-ended-after-invoke", "round-1", "plan-delayed", 3_300),
  )
  store.ingestEvent(runFinished("run-ended-after-invoke", 3_500, "interrupted"))
  store.ingestEvent(
    runStarted("run-delayed-attach", 3_400, "plan-delayed", ["plan-delayed"]),
  )
  const subDelayedAttach = store.subscribeRun("run-delayed-attach")
  assert.ok(subDelayedAttach !== null)
  assert.deepEqual(subDelayedAttach.earlierRuns, [])
  subDelayedAttach.unsubscribe()
  store.ingestEvent(runFinished("run-delayed-attach", 3_550, "interrupted"))

  store.ingestEvent(
    runStarted("run-sequential-after-end", 3_600, "plan-delayed", [
      "plan-delayed",
    ]),
  )
  const subSequential = store.subscribeRun("run-sequential-after-end")
  assert.ok(subSequential !== null)
  assert.deepEqual(
    subSequential.earlierRuns.map((entry) => entry.runId),
    ["run-ended-after-invoke"],
  )
  subSequential.unsubscribe()
  store.ingestEvent(runFinished("run-sequential-after-end", 3_650, "finished"))

  // Finish run-3 cleanly: a subsequent run on plan-a starts no link.
  store.ingestEvent(runFinished("run-3", 4_000, "finished"))
  store.ingestEvent(runStarted("run-4", 5_000, "plan-a", ["plan-a"]))
  store.ingestEvent(roundStarted("run-4", "round-1", "plan-a", 5_100))
  store.ingestEvent(runFinished("run-4", 5_500, "interrupted"))

  await store.flushAll()

  // Reloading from disk rebuilds every link in start order and preserves live-overlap exclusion.
  const reloaded = new ViewerRunStore({ cacheRoot })
  await reloaded.init()

  const reloadedSub2 = reloaded.subscribeRun("run-2")
  assert.ok(reloadedSub2 !== null)
  assert.deepEqual(
    reloadedSub2.earlierRuns.map((entry) => [entry.runId, entry.status]),
    [["run-1", "disconnected"]],
  )
  reloadedSub2.unsubscribe()

  const reloadedSub3 = reloaded.subscribeRun("run-3")
  assert.ok(reloadedSub3 !== null)
  assert.deepEqual(
    reloadedSub3.earlierRuns.map((entry) => [entry.runId, entry.status]),
    [
      ["run-1", "disconnected"],
      ["run-2", "interrupted"],
    ],
  )
  reloadedSub3.unsubscribe()

  const reloadedSub4 = reloaded.subscribeRun("run-4")
  assert.ok(reloadedSub4 !== null)
  assert.deepEqual(reloadedSub4.earlierRuns, [])
  reloadedSub4.unsubscribe()

  const reloadedOverlap = reloaded.subscribeRun("run-overlap")
  assert.ok(reloadedOverlap !== null)
  assert.deepEqual(reloadedOverlap.earlierRuns, [])
  reloadedOverlap.unsubscribe()

  const reloadedDelayedAttach = reloaded.subscribeRun("run-delayed-attach")
  assert.ok(reloadedDelayedAttach !== null)
  assert.deepEqual(reloadedDelayedAttach.earlierRuns, [])
  reloadedDelayedAttach.unsubscribe()

  const reloadedSequential = reloaded.subscribeRun("run-sequential-after-end")
  assert.ok(reloadedSequential !== null)
  assert.deepEqual(
    reloadedSequential.earlierRuns.map((entry) => entry.runId),
    ["run-ended-after-invoke"],
  )
  reloadedSequential.unsubscribe()
})

test("guards linked earlier logs from unlinking while replaying without protecting them from pruning", async (t) => {
  const cacheRoot = await tempCacheRoot(t)
  const store = new ViewerRunStore({ cacheRoot, maxFinishedRuns: 2 })
  await store.init()

  store.ingestEvent(runStarted("run-1", 1_000, "plan-p"))
  store.ingestEvent(roundStarted("run-1", "round-1", "plan-p", 1_100))
  store.ingestEvent(runFinished("run-1", 1_500, "interrupted"))

  store.ingestEvent(runStarted("run-2", 2_000, "plan-p", ["plan-p"]))
  store.ingestEvent(roundStarted("run-2", "round-1", "plan-p", 2_100))
  await store.flushAll()

  const sub = store.subscribeRun("run-2")
  assert.ok(sub !== null)
  assert.equal(sub.earlierRuns.length, 1)

  // Finish two other runs so run-1 is pruned while sub still holds its reader guard.
  store.ingestEvent(runStarted("other-1", 2_200, "other-1"))
  store.ingestEvent(runFinished("other-1", 2_300, "finished"))
  store.ingestEvent(runStarted("other-2", 2_400, "other-2"))
  store.ingestEvent(runFinished("other-2", 2_500, "finished"))
  await store.flushAll()

  // The guarded earlier log remains on disk until released.
  const guardedContent = await readFile(sub.earlierRuns[0].logPath, "utf8")
  assert.ok(guardedContent.includes('"run-1"'))

  sub.unsubscribe()
  await store.flushAll()

  const remaining = (await readdir(viewerRunsDirectory(cacheRoot))).sort()
  assert.equal(remaining.includes(runLogFilename("run-1")), false)
})

test("reloads red-watch runs with red-watch status and links them to continuing runs", async (t) => {
  const cacheRoot = await tempCacheRoot(t)
  const store = new ViewerRunStore({ cacheRoot })
  await store.init()

  store.ingestEvent(runStarted("run-red", 1_000, "plan-r"))
  store.ingestEvent(roundStarted("run-red", "round-1", "plan-r", 1_100))
  store.ingestEvent({
    runId: "run-red",
    timestamp: 1_500,
    type: "run-finished",
    status: "red-watch",
    exitCode: 0,
    elapsedMs: 500,
  })
  await store.flushAll()

  const reloaded = new ViewerRunStore({ cacheRoot })
  await reloaded.init()
  const redEntry = reloaded
    .listRuns()
    .find((entry) => entry.runId === "run-red")
  assert.equal(redEntry?.status, "red-watch")

  reloaded.ingestEvent(runStarted("run-next", 2_000, "plan-r", ["plan-r"]))
  reloaded.ingestEvent(roundStarted("run-next", "round-1", "plan-r", 2_100))
  await reloaded.flushAll()

  const sub = reloaded.subscribeRun("run-next")
  assert.ok(sub !== null)
  assert.deepEqual(
    sub.earlierRuns.map((entry) => ({
      runId: entry.runId,
      status: entry.status,
    })),
    [{ runId: "run-red", status: "red-watch" }],
  )
  sub.unsubscribe()
})
