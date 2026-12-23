import assert from "node:assert/strict"
import { beforeEach, describe, it, type TestContext } from "node:test"
import type { WorkflowClient, WorkflowId } from "@repo-edu/application-contract"
import { QueryObserver, skipToken } from "@tanstack/react-query"
import { discoverRepositories } from "../analysis/analysis-query-bodies.js"
import { createRendererQueryClient } from "../analysis/analysis-query-client.js"
import {
  analysisQueryKeys,
  analysisSourceScopeKey,
  buildAnalysisQueryIdentity,
  buildBlameQueryIdentity,
} from "../analysis/analysis-query-keys.js"
import { AnalysisSourceRunner } from "../analysis/analysis-source-runner.js"
import {
  selectPendingRepoDiscoveryRequestForScope,
  useAnalysisStore,
} from "../stores/analysis-store.js"
import { useCourseStore } from "../stores/course-store.js"
import {
  makeBaseResult,
  makeBlameResult,
  makeFileStatsWithBreakdown,
} from "./analysis.test-support.js"
import {
  commitPreparation,
  deferred,
  makeCourse,
  makeSettings,
  resetStores,
  startController,
  testSessionStart,
} from "./session-controller.test-support.js"

const source = ["course", "course"] as const
const surface = { kind: "course", courseId: "course" } as const
const folder = "/repos/one/src"
const discoveryResult = { repos: [{ path: "/repos/one", name: "one" }] }
const analysis = buildAnalysisQueryIdentity({
  source,
  repoPath: "/repos/one",
  snapshotCommitOid: "head",
  authorsChecksum: "checksum-1",
  config: {},
  rosterContext: undefined,
})
const identity = buildBlameQueryIdentity({
  source,
  repoPath: "/repos/one",
  analysis,
  config: {},
})
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

beforeEach(() => {
  resetStores()
  useAnalysisStore.getState().reset()
})

async function setup(
  t: TestContext,
  host: (id: WorkflowId, signal: AbortSignal) => Promise<unknown>,
) {
  const course = makeCourse("course")
  course.searchFolder = folder
  const controller = startController({
    workflowClient: {
      async run(
        id: WorkflowId,
        _input: unknown,
        options?: { signal?: AbortSignal },
      ) {
        if (id === "settings.loadApp")
          return makeSettings({ activeSurface: surface })
        if (id === "settings.savePreferences") return
        if (id === "course.load") return course
        if (id === "course.save")
          return { revision: 1, updatedAt: course.updatedAt }
        assert.ok(options?.signal)
        return await host(id, options.signal)
      },
    } as WorkflowClient,
  })
  await controller.waitForIdle()
  const client = createRendererQueryClient()
  t.after(() => {
    controller.dispose()
    client.clear()
  })
  return { controller, client }
}

describe("discovery and blame bodies", () => {
  it("stops a queued search before it starts and permits a later search", async (t) => {
    let calls = 0
    const { controller, client } = await setup(t, async () => {
      calls++
      return discoveryResult
    })
    const release = deferred<void>()
    t.after(() => release.resolve())
    const earlier = controller.operations.execute(
      testSessionStart("submissionRefresh"),
      "analysis.listFolderFiles",
      () => release.promise,
    )
    const running = controller.operations.execute(
      testSessionStart("analysisSearch"),
      "analysis.discoverRepos",
      (scope) =>
        discoverRepositories(scope, client, surface, { folder, depth: 5 }),
    )
    const stopped = assert.rejects(running)
    controller.operations.stop("analysis.discoverRepos")
    release.resolve()
    await Promise.all([earlier, stopped])
    assert.equal(calls, 0)
    await controller.operations.execute(
      testSessionStart("analysisSearch"),
      "analysis.discoverRepos",
      (scope) =>
        discoverRepositories(scope, client, surface, { folder, depth: 5 }),
    )
    assert.equal(calls, 1)
    assert.deepEqual(
      client.getQueryData(analysisQueryKeys.discovery(source, folder, 5)),
      discoveryResult,
    )
  })

  for (const previousSearch of ["absent", "empty"] as const) {
    it(`carries discovery to the enclosing folder before the next body when its previous search is ${previousSearch}`, async (t) => {
      const entered = deferred<void>()
      const release = deferred<void>()
      t.after(() => release.resolve())
      let calls = 0
      const { controller, client } = await setup(t, async () => {
        calls++
        entered.resolve()
        await release.promise
        return discoveryResult
      })
      const folderSurface = { kind: "folder", path: folder } as const
      const folderSource = ["folder", folder] as const
      const resolvedSource = ["folder", "/repos/one"] as const
      const resolvedScope = analysisSourceScopeKey(resolvedSource)
      const input = { folder, depth: 5 }
      await controller.activateSurface(
        testSessionStart("courseOpen"),
        folderSurface,
      )
      useAnalysisStore
        .getState()
        .setPendingRepoDiscoveryRequest(
          analysisSourceScopeKey(folderSource),
          input,
        )
      if (previousSearch === "empty") {
        useAnalysisStore
          .getState()
          .setPendingRepoDiscoveryRequest(resolvedScope, {
            folder: "/repos/one",
            depth: 1,
          })
        client.setQueryData(
          analysisQueryKeys.discovery(resolvedSource, "/repos/one", 1),
          { repos: [] },
        )
      }
      const running = controller.operations.execute(
        testSessionStart("analysisSearch"),
        "analysis.discoverRepos",
        (scope) => discoverRepositories(scope, client, folderSurface, input),
      )
      await entered.promise
      let followed = false
      const next = controller.operations.execute(
        testSessionStart("submissionRefresh"),
        "analysis.listFolderFiles",
        async () => {
          followed = true
          assert.deepEqual(
            controller.getSnapshot().settings.preferences.activeSurface,
            {
              kind: "folder",
              path: "/repos/one",
            },
          )
          const request = selectPendingRepoDiscoveryRequestForScope(
            useAnalysisStore.getState(),
            resolvedScope,
          )
          assert.deepEqual(request, input)
          assert.ok(request)
          assert.deepEqual(
            client.getQueryData(
              analysisQueryKeys.discovery(
                resolvedSource,
                request.folder,
                request.depth,
              ),
            ),
            discoveryResult,
          )
        },
      )
      await tick()
      assert.equal(followed, false)
      release.resolve()
      await Promise.all([running, next])
      assert.equal(followed, true)
      assert.equal(calls, 1)
    })
  }

  for (const kind of ["discovery", "blame"] as const) {
    for (const ending of ["key change", "observer removal"] as const) {
      it(`keeps ${kind} fetching through ${ending}`, async (t) => {
        const entered = deferred<AbortSignal>()
        const release = deferred<void>()
        const result =
          kind === "discovery" ? discoveryResult : makeBlameResult()
        const { controller, client } = await setup(t, async (id, signal) => {
          if (id === "analysis.resolveSnapshotHead") return "head"
          if (id === "analysis.readRepositoryAuthors")
            return {
              personDbBaseline: makeBaseResult().personDbBaseline,
              checksum: "checksum-1",
            }
          if (id === "analysis.run")
            return {
              ...makeBaseResult(),
              fileStats: makeFileStatsWithBreakdown(),
            }
          entered.resolve(signal)
          await release.promise
          signal.throwIfAborted()
          return result
        })
        const key =
          kind === "discovery"
            ? analysisQueryKeys.discovery(source, folder, 5)
            : analysisQueryKeys.blame(identity)
        const observer = new QueryObserver(client, {
          queryKey: key,
          enabled: false,
          queryFn: skipToken,
        })
        const unsubscribe = observer.subscribe(() => {})
        t.after(unsubscribe)
        const running =
          kind === "discovery"
            ? controller.operations.execute(
                testSessionStart("analysisSearch"),
                "analysis.discoverRepos",
                (scope) =>
                  discoverRepositories(scope, client, surface, {
                    folder,
                    depth: 5,
                  }),
              )
            : new AnalysisSourceRunner(controller.operations, client, {
                source,
                config: {},
                rosterContext: undefined,
                kind: "course",
                repoParallelism: 1,
              }).run(
                testSessionStart("analysisRun"),
                ["/repos/one"],
                "/repos/one",
                {},
              )
        const signal = await entered.promise
        if (ending === "key change")
          observer.setOptions({
            queryKey:
              kind === "discovery"
                ? analysisQueryKeys.discovery(source, "/another", 5)
                : analysisQueryKeys.blame({
                    ...identity,
                    repoPath: "/another",
                  }),
            enabled: false,
            queryFn: skipToken,
          })
        else unsubscribe()
        assert.equal(signal.aborted, false)
        // Both search and analysis retain their turn through publication.
        let followed = false
        const next = controller.operations.execute(
          testSessionStart("submissionRefresh"),
          "analysis.listFolderFiles",
          async () => {
            followed = true
            assert.deepEqual(client.getQueryData(key), result)
            if (kind === "discovery") {
              assert.equal(
                useCourseStore.getState().course?.searchFolder,
                "/repos/one",
              )
            }
          },
        )
        await tick()
        assert.equal(followed, false)
        assert.equal(signal.aborted, false)
        release.resolve()
        await Promise.all([running, next])
        assert.equal(followed, true)
        assert.deepEqual(client.getQueryData(key), result)
      })
    }
  }

  it("stops discovery explicitly and retains its host before close", async (t) => {
    const entered = deferred<AbortSignal>()
    const release = deferred<void>()
    const { controller, client } = await setup(t, async (_id, signal) => {
      entered.resolve(signal)
      await release.promise
      return discoveryResult
    })
    const running = controller.operations
      .execute(
        testSessionStart("analysisSearch"),
        "analysis.discoverRepos",
        (scope) =>
          discoverRepositories(scope, client, surface, { folder, depth: 5 }),
      )
      .catch(() => {})
    const signal = await entered.promise
    controller.operations.stop("analysis.discoverRepos")
    assert.equal(signal.aborted, true)
    let closed = false
    const closing = controller.requestClose(commitPreparation).then(() => {
      closed = true
    })
    await tick()
    assert.equal(closed, false)
    release.resolve()
    await Promise.all([running, closing])
    assert.equal(useCourseStore.getState().course?.searchFolder, folder)
    assert.equal(
      client.getQueryData(analysisQueryKeys.discovery(source, folder, 5)),
      undefined,
    )
  })
})
