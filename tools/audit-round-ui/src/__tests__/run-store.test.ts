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
): ViewerEvent {
  return {
    type: "run-started",
    runId,
    timestamp,
    command: `audit-round round ${target}`,
    commandKind: "round",
    target,
    title: `Audit round of ${target}`,
  }
}

function runFinished(
  runId: string,
  timestamp = 5_000,
  status:
    | "finished"
    | "failed"
    | "interrupted"
    | "awaiting-ruling" = "finished",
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
