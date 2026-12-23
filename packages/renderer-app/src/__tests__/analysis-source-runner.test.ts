import assert from "node:assert/strict"
import { beforeEach, describe, it, type TestContext } from "node:test"
import type {
  AnalysisReadRepositoryAuthorsResult,
  WorkflowClient,
  WorkflowId,
  WorkflowInput,
} from "@repo-edu/application-contract"
import type {
  AnalysisConfig,
  PersonDbSnapshot,
} from "@repo-edu/domain/analysis"
import { QueryObserver } from "@tanstack/react-query"
import { createRendererQueryClient } from "../analysis/analysis-query-client.js"
import {
  analysisQueryKeys,
  buildAnalysisQueryIdentity,
} from "../analysis/analysis-query-keys.js"
import { AnalysisSourceRunner } from "../analysis/analysis-source-runner.js"
import {
  makeBaseResult,
  makeBlameResult,
  makeFileStatsWithBreakdown,
} from "./analysis.test-support.js"
import {
  deferred,
  makeSettings,
  resetStores,
  startController,
  testSessionStart,
} from "./session-controller.test-support.js"

const source = ["folder", "/repos"] as const
const repos = ["/repos/first", "/repos/second", "/repos/third"]
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const defaultAuthors = (
  checksum = "checksum-1",
  personDbBaseline: PersonDbSnapshot = makeBaseResult().personDbBaseline,
): AnalysisReadRepositoryAuthorsResult => ({
  personDbBaseline,
  checksum,
})
const resultKey = (
  repoPath: string,
  snapshotCommitOid = "head",
  authorsChecksum = "checksum-1",
  config: AnalysisConfig = {},
) =>
  analysisQueryKeys.result(
    buildAnalysisQueryIdentity({
      source,
      repoPath,
      snapshotCommitOid,
      authorsChecksum,
      config,
      rosterContext: undefined,
    }),
  )

beforeEach(resetStores)

async function setup(
  t: TestContext,
  host: (
    id: WorkflowId,
    repoPath: string,
    signal: AbortSignal | undefined,
    input: unknown,
  ) => Promise<unknown>,
  repoParallelism = 2,
) {
  const controller = startController({
    workflowClient: {
      async run(
        id: WorkflowId,
        input: unknown,
        options?: { signal?: AbortSignal },
      ) {
        if (id === "settings.loadApp") return makeSettings()
        return await host(
          id,
          (input as { repositoryAbsolutePath: string }).repositoryAbsolutePath,
          options?.signal,
          input,
        )
      },
    } as WorkflowClient,
  })
  const client = createRendererQueryClient()
  t.after(() => {
    controller.dispose()
    client.clear()
  })
  await controller.waitForIdle()
  const createRunner = (config: AnalysisConfig = {}) =>
    new AnalysisSourceRunner(controller.operations, client, {
      source,
      config,
      rosterContext: undefined,
      kind: "folder",
      repoParallelism,
    })
  const runner = createRunner()
  return { controller, client, runner, createRunner }
}

describe("source analysis ownership", () => {
  it("starts the selected repository first and honours the parallel bound", {
    timeout: 2000,
  }, async (t) => {
    const entered = deferred<void>()
    const release = deferred<void>()
    const calls: string[] = []
    const result = makeBaseResult()
    const { runner, client } = await setup(t, async (id, path) => {
      if (id === "analysis.resolveSnapshotHead") return "head"
      if (id === "analysis.readRepositoryAuthors") return defaultAuthors()
      calls.push(path)
      if (calls.length === 2) entered.resolve()
      await release.promise
      return result
    })
    const running = runner.run(
      testSessionStart("analysisRun"),
      repos,
      repos[1],
      null,
    )
    await entered.promise
    assert.deepEqual(calls, [repos[1], repos[0]])
    release.resolve()
    await running
    assert.deepEqual(calls, [repos[1], repos[0], repos[2]])
    for (const path of repos)
      assert.deepEqual(client.getQueryData(resultKey(path)), result)
  })

  for (const operation of ["analysis.listFolderFiles", "repo.clone"] as const) {
    it(`keeps the pass's turn when ${operation} enters behind it`, {
      timeout: 2000,
    }, async (t) => {
      const entered = deferred<AbortSignal>()
      const release = deferred<void>()
      t.after(() => release.resolve())
      const result = makeBaseResult()
      const calls: string[] = []
      const { runner, client, controller } = await setup(
        t,
        async (id, path, signal) => {
          if (id === "analysis.resolveSnapshotHead") return "head"
          if (id === "analysis.readRepositoryAuthors") return defaultAuthors()
          calls.push(path)
          if (path === repos[0]) {
            assert.ok(signal)
            entered.resolve(signal)
            await release.promise
            signal.throwIfAborted()
          }
          return result
        },
        1,
      )
      const running = runner.run(
        testSessionStart("analysisRun"),
        repos,
        repos[0],
        null,
      )
      const signal = await entered.promise
      let followed = false
      const next = controller.operations.execute(
        testSessionStart("analysisRun"),
        operation,
        async () => {
          followed = true
          assert.deepEqual(calls, repos)
          for (const path of repos)
            assert.deepEqual(client.getQueryData(resultKey(path)), result)
        },
      )
      await tick()
      assert.equal(followed, false)
      assert.equal(signal.aborted, false)
      release.resolve()
      await Promise.all([running, next])
      assert.equal(followed, true)
      assert.equal(signal.aborted, false)
      // The completed pass remains cached for later explicit requests.
      await runner.run(testSessionStart("analysisRun"), repos, repos[0], null)
      assert.deepEqual(calls, repos)
    })
  }

  for (const stage of ["snapshot", "authors", "analysis"] as const) {
    it(`keeps the pending ${stage} when its last observer leaves`, {
      timeout: 2000,
    }, async (t) => {
      const entered = deferred<AbortSignal>()
      const release = deferred<void>()
      const result = makeBaseResult()
      const calls: WorkflowId[] = []
      const { runner, client } = await setup(t, async (id, _path, signal) => {
        calls.push(id)
        const targetId =
          stage === "snapshot"
            ? "analysis.resolveSnapshotHead"
            : stage === "authors"
              ? "analysis.readRepositoryAuthors"
              : "analysis.run"
        if (id === targetId) {
          assert.ok(signal)
          entered.resolve(signal)
          await release.promise
          signal.throwIfAborted()
        }
        if (id === "analysis.resolveSnapshotHead") return "head"
        if (id === "analysis.readRepositoryAuthors") return defaultAuthors()
        return result
      })
      const key =
        stage === "snapshot"
          ? analysisQueryKeys.snapshotHead({
              source,
              repoPath: repos[0],
              until: null,
            })
          : stage === "authors"
            ? analysisQueryKeys.repositoryAuthors({
                source,
                repoPath: repos[0],
              })
            : resultKey(repos[0])
      const selected = new QueryObserver(client, {
        queryKey: key,
        enabled: false,
      })
      const unsubscribe = selected.subscribe(() => {})
      t.after(unsubscribe)
      const running = runner.run(
        testSessionStart("analysisRun"),
        [repos[0]],
        repos[0],
        null,
      )
      const signal = await entered.promise
      unsubscribe()
      assert.equal(signal.aborted, false)
      assert.equal(client.getQueryState(key)?.fetchStatus, "fetching")
      release.resolve()
      await running
      assert.deepEqual(calls, [
        "analysis.resolveSnapshotHead",
        "analysis.readRepositoryAuthors",
        "analysis.run",
      ])
      assert.deepEqual(client.getQueryData(resultKey(repos[0])), result)
    })
  }

  it("reverts an observed fetch the Cancel control stops", {
    timeout: 2000,
  }, async (t) => {
    const entered = deferred<AbortSignal>()
    const release = deferred<void>()
    const calls: string[] = []
    const { runner, client, controller } = await setup(
      t,
      async (id, path, signal) => {
        if (id === "analysis.resolveSnapshotHead") return "head"
        if (id === "analysis.readRepositoryAuthors") return defaultAuthors()
        calls.push(path)
        if (calls.length === 1) {
          assert.ok(signal)
          entered.resolve(signal)
          await release.promise
        }
        return makeBaseResult()
      },
      1,
    )
    const selected = new QueryObserver(client, {
      queryKey: resultKey(repos[0]),
      enabled: false,
    })
    t.after(selected.subscribe(() => {}))
    const running = runner
      .run(testSessionStart("analysisRun"), repos, repos[0], null)
      .catch(() => {})
    const signal = await entered.promise
    controller.operations.stop("analysis.run")
    assert.equal(signal.aborted, true)
    assert.equal(selected.getCurrentResult().fetchStatus, "idle")
    assert.equal(selected.getCurrentResult().data, undefined)
    release.resolve()
    await running
    assert.deepEqual(calls, [repos[0]])
    await runner.run(testSessionStart("analysisRun"), repos, repos[0], null)
    assert.deepEqual(calls, [repos[0], ...repos])
    assert.ok(selected.getCurrentResult().data)
  })

  it("stops line authorship and pending repository work with the pass's one stop handle", {
    timeout: 2000,
  }, async (t) => {
    const releaseAnalysis = deferred<void>()
    const blameEntered = deferred<AbortSignal>()
    const releaseBlame = deferred<void>()
    t.after(() => {
      releaseAnalysis.resolve()
      releaseBlame.resolve()
    })
    const analysed: string[] = []
    const result = {
      ...makeBaseResult(),
      fileStats: makeFileStatsWithBreakdown(),
    }
    const signals: AbortSignal[] = []
    const { runner, controller } = await setup(
      t,
      async (id, path, signal) => {
        if (id === "analysis.resolveSnapshotHead") return "head"
        if (id === "analysis.readRepositoryAuthors") return defaultAuthors()
        assert.ok(signal)
        signals.push(signal)
        if (id === "analysis.blame") {
          assert.ok(signal)
          blameEntered.resolve(signal)
          await releaseBlame.promise
          return makeBlameResult()
        }
        assert.equal(id, "analysis.run")
        analysed.push(path)
        if (path !== repos[0]) await releaseAnalysis.promise
        return result
      },
      2,
    )
    const running = runner
      .run(testSessionStart("analysisRun"), repos, repos[0], {})
      .catch(() => {})
    const signal = await blameEntered.promise
    assert.deepEqual(analysed, [repos[0], repos[1]])
    assert.equal(signal.aborted, false)
    assert.ok(signals.every((entry) => entry === signal))
    controller.operations.stop("analysis.run")
    assert.equal(signal.aborted, true)
    let followed = false
    const next = controller.operations.execute(
      testSessionStart("repositoryClone"),
      "repo.clone",
      async () => {
        followed = true
      },
    )
    releaseBlame.resolve()
    await tick()
    assert.equal(followed, false)
    releaseAnalysis.resolve()
    await Promise.all([running, next])
    assert.equal(followed, true)
    assert.deepEqual(analysed, [repos[0], repos[1]])
  })

  it("refreshes requested heads and reuses results whose head is unchanged", {
    timeout: 2000,
  }, async (t) => {
    const headByRepo = new Map(repos.map((path) => [path, "head"]))
    const headCalls: string[] = []
    const analysisCalls: string[] = []
    const { runner, client } = await setup(t, async (id, path) => {
      if (id === "analysis.resolveSnapshotHead") {
        headCalls.push(path)
        return headByRepo.get(path)
      }
      if (id === "analysis.readRepositoryAuthors") return defaultAuthors()
      analysisCalls.push(path)
      return makeBaseResult()
    })
    await runner.run(
      testSessionStart("analysisRun"),
      repos.slice(0, 2),
      repos[0],
      null,
    )
    headByRepo.set(repos[0], "new-head")
    await runner.run(
      testSessionStart("analysisRun"),
      repos.slice(0, 2),
      repos[0],
      null,
    )
    assert.deepEqual(headCalls, [repos[0], repos[1], repos[0], repos[1]])
    assert.deepEqual(analysisCalls, [repos[0], repos[1], repos[0]])
    assert.ok(client.getQueryData(resultKey(repos[0], "new-head")))
    assert.ok(client.getQueryData(resultKey(repos[1])))
  })

  it("publishes one repository's error and completes the other repositories", {
    timeout: 2000,
  }, async (t) => {
    const { runner, client, controller } = await setup(t, async (id, path) => {
      if (id === "analysis.resolveSnapshotHead") return "head"
      if (id === "analysis.readRepositoryAuthors") return defaultAuthors()
      if (path === repos[0]) throw new Error("Analysis failed")
      return makeBaseResult()
    })
    await assert.rejects(
      runner.run(testSessionStart("analysisRun"), repos, repos[0], null),
      /Analysis failed/,
    )
    assert.equal(client.getQueryState(resultKey(repos[0]))?.status, "error")
    assert.equal(client.getQueryState(resultKey(repos[1]))?.status, "success")
    await controller.waitForIdle()
    assert.equal(controller.getSnapshot().transactions.admitted.size, 0)
  })

  it("reuses analysis and line history when the snapshot commit and author checksum are unchanged", {
    timeout: 2000,
  }, async (t) => {
    let headCalls = 0
    let authorCalls = 0
    let analysisCalls = 0
    let blameCalls = 0
    const { runner } = await setup(t, async (id, _path, _signal, input) => {
      if (id === "analysis.resolveSnapshotHead") {
        headCalls++
        return "head"
      }
      if (id === "analysis.readRepositoryAuthors") {
        authorCalls++
        return defaultAuthors("checksum-1")
      }
      if (id === "analysis.run") {
        analysisCalls++
        const runInput = input as WorkflowInput<"analysis.run">
        return {
          ...makeBaseResult(),
          fileStats: makeFileStatsWithBreakdown(),
          personDbBaseline: runInput.personDbBaseline,
        }
      }
      if (id === "analysis.blame") {
        blameCalls++
        return makeBlameResult()
      }
      assert.fail(`Unexpected workflow: ${id}`)
    })

    await runner.run(testSessionStart("analysisRun"), [repos[0]], repos[0], {})
    await runner.run(testSessionStart("analysisRun"), [repos[0]], repos[0], {})

    assert.equal(headCalls, 2)
    assert.equal(authorCalls, 2)
    assert.equal(analysisCalls, 1)
    assert.equal(blameCalls, 1)
  })

  it("fetches analysis and line history again with the new author list when the checksum changes", {
    timeout: 2000,
  }, async (t) => {
    const firstList: PersonDbSnapshot = {
      persons: [
        {
          id: "p_0000",
          canonicalName: "Alice",
          canonicalEmail: "alice@example.test",
          aliases: [],
          commitCount: 1,
        },
      ],
      identityIndex: new Map([["alice@example.test\0alice", "p_0000"]]),
    }
    const secondList: PersonDbSnapshot = {
      persons: [
        {
          id: "p_0000",
          canonicalName: "Alice Renamed",
          canonicalEmail: "alice@example.test",
          aliases: [],
          commitCount: 1,
        },
      ],
      identityIndex: new Map([["alice@example.test\0alice renamed", "p_0000"]]),
    }
    let currentAuthors = defaultAuthors("checksum-1", firstList)
    let analysisCalls = 0
    const blameBaselines: PersonDbSnapshot[] = []
    const { runner } = await setup(t, async (id, _path, _signal, input) => {
      if (id === "analysis.resolveSnapshotHead") return "head"
      if (id === "analysis.readRepositoryAuthors") return currentAuthors
      if (id === "analysis.run") {
        analysisCalls++
        const runInput = input as WorkflowInput<"analysis.run">
        return {
          ...makeBaseResult(),
          fileStats: makeFileStatsWithBreakdown(),
          personDbBaseline: runInput.personDbBaseline,
        }
      }
      if (id === "analysis.blame") {
        const blameInput = input as WorkflowInput<"analysis.blame">
        blameBaselines.push(blameInput.personDbBaseline)
        return makeBlameResult()
      }
      assert.fail(`Unexpected workflow: ${id}`)
    })

    await runner.run(testSessionStart("analysisRun"), [repos[0]], repos[0], {})
    currentAuthors = defaultAuthors("checksum-2", secondList)
    await runner.run(testSessionStart("analysisRun"), [repos[0]], repos[0], {})

    assert.equal(analysisCalls, 2)
    assert.equal(blameBaselines.length, 2)
    assert.deepEqual(blameBaselines[0], firstList)
    assert.deepEqual(blameBaselines[1], secondList)
  })

  it("fetches analysis again under the first end date after running under two end dates and changing the checksum", {
    timeout: 2000,
  }, async (t) => {
    const firstConfig: AnalysisConfig = { until: "2026-12-01" }
    const secondConfig: AnalysisConfig = { until: "2026-12-02" }
    let currentChecksum = "checksum-1"
    const analysisUntilCalls: (string | undefined)[] = []
    const { client, createRunner } = await setup(
      t,
      async (id, _path, _signal, input) => {
        if (id === "analysis.resolveSnapshotHead") {
          const headInput =
            input as WorkflowInput<"analysis.resolveSnapshotHead">
          return headInput.until === firstConfig.until ? "head-1" : "head-2"
        }
        if (id === "analysis.readRepositoryAuthors") {
          return defaultAuthors(currentChecksum)
        }
        if (id === "analysis.run") {
          const runInput = input as WorkflowInput<"analysis.run">
          analysisUntilCalls.push(runInput.config.until)
          return makeBaseResult()
        }
        assert.fail(`Unexpected workflow: ${id}`)
      },
    )

    await createRunner(firstConfig).run(
      testSessionStart("analysisRun"),
      [repos[0]],
      repos[0],
      null,
    )
    await createRunner(secondConfig).run(
      testSessionStart("analysisRun"),
      [repos[0]],
      repos[0],
      null,
    )
    assert.deepEqual(analysisUntilCalls, ["2026-12-01", "2026-12-02"])

    currentChecksum = "checksum-2"
    await createRunner(secondConfig).run(
      testSessionStart("analysisRun"),
      [repos[0]],
      repos[0],
      null,
    )
    assert.equal(
      client.getQueryData<AnalysisReadRepositoryAuthorsResult>(
        analysisQueryKeys.repositoryAuthors({ source, repoPath: repos[0] }),
      )?.checksum,
      "checksum-2",
    )
    assert.equal(
      client.getQueryData(
        resultKey(repos[0], "head-1", "checksum-2", firstConfig),
      ),
      undefined,
    )

    await createRunner(firstConfig).run(
      testSessionStart("analysisRun"),
      [repos[0]],
      repos[0],
      null,
    )
    assert.deepEqual(analysisUntilCalls, [
      "2026-12-01",
      "2026-12-02",
      "2026-12-02",
      "2026-12-01",
    ])
    assert.ok(
      client.getQueryData(
        resultKey(repos[0], "head-1", "checksum-2", firstConfig),
      ),
    )
  })
})
