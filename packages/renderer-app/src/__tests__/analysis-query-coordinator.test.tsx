import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { WorkflowInput } from "@repo-edu/application-contract"
import type { PersistedActiveSurface } from "@repo-edu/domain/active-surface"
import React from "react"
import {
  analysisSourceKeyParts,
  analysisSourceScopeKey,
} from "../analysis/analysis-query-keys.js"
import { analysisSourceKeyFromSurface } from "../session/analysis-source-key.js"
import { useAnalysisStore } from "../stores/analysis-store.js"
import {
  makeBaseResult,
  makeBlameResult,
  makeFileStatsWithBreakdown,
} from "./analysis.test-support.js"
import {
  flushQueries,
  mountCoordinator,
  repos,
  source,
} from "./analysis-query-coordinator.test-support.js"
import {
  deferred,
  testSessionStart,
} from "./session-controller.test-support.js"

const repoResults = (repoPath: string) =>
  ["analysis", "source", source, "repo", repoPath, "result"] as const
describe("analysis runner lifetime in React", () => {
  it("starts no work on mount or settings edits and displays matching cached results", {
    timeout: 3000,
  }, async (t) => {
    const inputs: WorkflowInput<"analysis.run">[] = []
    const { controller, read } = await mountCoordinator(
      t,
      async (_signal, input) => {
        inputs.push(input)
        return makeBaseResult()
      },
      undefined,
      { requestAnalysis: false, strictEffects: true },
    )
    const execute = t.mock.method(controller.operations, "execute")
    assert.equal(inputs.length, 0)
    await React.act(async () => {
      read().selectRepository(repos[1])
      await flushQueries()
    })
    assert.equal(read().selectedRepoPath, repos[1])
    assert.equal(read().result, null)
    assert.equal(inputs.length, 0)
    await React.act(async () => {
      read().selectRepository(repos[0])
      await flushQueries()
    })
    assert.equal(inputs.length, 0)
    assert.equal(execute.mock.callCount(), 0)
    await React.act(async () => {
      read().analyseSelectedRepository()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(inputs.length, 1)
    assert.deepEqual(read().result, makeBaseResult())
    await React.act(async () => {
      controller.setAnalysisInputs("course", { whitespace: true })
      await flushQueries()
    })
    assert.equal(read().result, null)
    await React.act(async () => {
      controller.setAnalysisSidebarBlameCopyMove(4)
      await flushQueries()
    })
    await React.act(async () => {
      controller.setDefaultExtensions(["rs"])
      await flushQueries()
    })
    assert.equal(inputs.length, 1)
    assert.equal(execute.mock.callCount(), 1)
    assert.equal(controller.getSnapshot().transactions.admitted.size, 0)
    await React.act(async () => {
      read().analyseSelectedRepository()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(inputs.length, 2)
    assert.equal(inputs[1].repositoryAbsolutePath, repos[0])
    assert.deepEqual(inputs[1].config.extensions, ["rs"])
    assert.equal(inputs[1].config.whitespace, true)
    await React.act(async () => {
      controller.setAnalysisInputs("course", { whitespace: undefined })
      controller.setDefaultExtensions(inputs[0].config.extensions ?? [])
      await flushQueries()
    })
    assert.equal(inputs.length, 2)
    assert.deepEqual(read().result, makeBaseResult())
    await React.act(async () => {
      read().selectRepository(repos[1])
      await flushQueries()
    })
    assert.equal(read().result, null)
    await React.act(async () => {
      read().selectRepository(repos[0])
      await flushQueries()
    })
    assert.deepEqual(read().result, makeBaseResult())
    assert.equal(execute.mock.callCount(), 2)
  })

  for (const kind of ["course", "folder"] as const) {
    it(`returns to a ${kind} with unfinished analysis without starting a pass`, {
      timeout: 3000,
    }, async (t) => {
      const activeSurface: PersistedActiveSurface =
        kind === "course"
          ? { kind, courseId: "course" }
          : { kind, path: "/repos" }
      const analysed: string[] = []
      const { controller, read } = await mountCoordinator(
        t,
        async (_signal, input) => {
          assert.ok(input.repositoryAbsolutePath)
          analysed.push(input.repositoryAbsolutePath)
          return makeBaseResult()
        },
        undefined,
        { activeSurface, requestAnalysis: false },
      )
      await React.act(async () => {
        read().analyseSelectedRepository()
        await controller.waitForIdle()
        await flushQueries()
      })
      assert.deepEqual(analysed, [repos[0]])
      assert.deepEqual(read().result, makeBaseResult())
      await React.act(async () => {
        await controller.activateSurface(testSessionStart("home"), {
          kind: "home",
        })
        await flushQueries()
      })
      await React.act(async () => {
        await controller.activateSurface(
          testSessionStart("courseOpen"),
          activeSurface,
        )
        await flushQueries()
      })
      assert.deepEqual(analysed, [repos[0]])
      assert.deepEqual(read().result, makeBaseResult())
      await React.act(async () => {
        useAnalysisStore
          .getState()
          .setSelectedRepoPath(
            analysisSourceScopeKey(
              analysisSourceKeyParts(
                analysisSourceKeyFromSurface(activeSurface),
              ),
            ),
            repos[1],
          )
        await flushQueries()
      })
      assert.equal(read().result, null)
      assert.deepEqual(analysed, [repos[0]])
    })
  }

  it("keeps the completed search visible after opening the enclosing repository", {
    timeout: 3000,
  }, async (t) => {
    const folder = "/repos/first/src"
    const discoveredRepos = [{ name: "first", path: "/repos/first" }]
    let searchCalls = 0
    const { controller, read } = await mountCoordinator(
      t,
      async () => makeBaseResult(),
      undefined,
      {
        activeSurface: { kind: "folder", path: folder },
        searchFolder: folder,
        discover: async () => {
          searchCalls++
          return { repos: discoveredRepos }
        },
      },
    )
    await React.act(async () => {
      await flushQueries()
      await controller.waitForIdle()
      await flushQueries()
    })

    assert.equal(searchCalls, 1)
    assert.equal(read().discoveryError, null)
    assert.deepEqual(
      controller.getSnapshot().settings.preferences.activeSurface,
      {
        kind: "folder",
        path: "/repos/first",
      },
    )
    assert.equal(read().discoveryCompleted, true)
    assert.deepEqual(read().discoveredRepos, discoveredRepos)
    assert.equal(read().selectedRepoPath, "/repos/first")
    assert.deepEqual(read().result, makeBaseResult())
  })

  it("runs an explicit request after React repeats effect setup and cleanup", {
    timeout: 3000,
  }, async (t) => {
    const { controller, read } = await mountCoordinator(
      t,
      async () => makeBaseResult(),
      undefined,
      { strictEffects: true },
    )
    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(read().analysisStatus, "idle")
    assert.deepEqual(read().result, makeBaseResult())
  })

  it("finishes line authorship without stopping the pending repositories", {
    timeout: 3000,
  }, async (t) => {
    const blameEntered = deferred<AbortSignal>()
    const release = deferred<void>()
    t.after(() => release.resolve())
    const paths = [...repos, "/repos/third"]
    const analysed: string[] = []
    const signals: AbortSignal[] = []
    const result = {
      ...makeBaseResult(),
      fileStats: makeFileStatsWithBreakdown(),
    }
    const { controller, queryClient, read } = await mountCoordinator(
      t,
      async (signal, input) => {
        const path = input.repositoryAbsolutePath
        assert.ok(path)
        analysed.push(path)
        signals.push(signal)
        if (path !== paths[0]) await release.promise
        return result
      },
      async (signal, input) => {
        assert.equal(input.repositoryAbsolutePath, paths[0])
        assert.deepEqual(input.personDbBaseline, result.personDbBaseline)
        assert.deepEqual(
          input.files,
          result.fileStats.map((file) => file.path).sort(),
        )
        assert.equal(input.snapshotCommitOid, "head")
        blameEntered.resolve(signal)
        return makeBlameResult()
      },
      {
        repoParallelism: 2,
        sidebar: false,
        initialDiscovery: {
          repos: paths.map((path) => ({ path, name: path })),
        },
      },
    )
    const signal = await blameEntered.promise
    await React.act(flushQueries)
    assert.equal(signal.aborted, false)
    assert.ok(signals.every((entry) => entry === signal))
    assert.deepEqual(analysed, paths)
    assert.deepEqual(read().blameResult, makeBlameResult())
    await React.act(async () => {
      release.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })
    for (const path of paths) {
      assert.deepEqual(
        queryClient.getQueryCache().findAll({ queryKey: repoResults(path) })[0]
          ?.state.data,
        result,
      )
    }
  })

  for (const ending of ["completion", "cancel"] as const) {
    it(`runs a queued command after analysis ${ending} without restarting the pass`, {
      timeout: 3000,
    }, async (t) => {
      const entered = deferred<AbortSignal>()
      const release = deferred<void>()
      t.after(() => release.resolve())
      let calls = 0
      const { controller, read } = await mountCoordinator(t, async (signal) => {
        calls++
        entered.resolve(signal)
        await release.promise
        return makeBaseResult()
      })
      const signal = await entered.promise
      if (ending === "cancel") {
        await React.act(async () => {
          read().cancelAnalysis()
          await flushQueries()
        })
      }
      let command: Promise<unknown> | undefined
      await React.act(async () => {
        command = controller.operations.execute(
          testSessionStart("groupSetExport"),
          "groupSet.export",
          async () => {
            assert.equal(calls, ending === "cancel" ? 1 : repos.length)
          },
        )
        await flushQueries()
      })
      assert.equal(signal.aborted, ending === "cancel")
      assert.equal(calls, 1)
      await React.act(async () => {
        release.resolve()
        await command
        await flushQueries()
      })
      // Command retirement and unrelated edits do not start another pass.
      await React.act(async () => {
        await controller.waitForIdle()
        controller.setDisplayName("course", "Renamed")
        await flushQueries()
      })
      assert.equal(calls, ending === "cancel" ? 1 : repos.length)
      assert.deepEqual(
        read().result,
        ending === "cancel" ? null : makeBaseResult(),
      )
      await React.act(async () => {
        read().runAnalysis()
        await controller.waitForIdle()
        await flushQueries()
      })
      assert.equal(calls, ending === "cancel" ? repos.length + 1 : repos.length)
      assert.deepEqual(read().result, makeBaseResult())
    })
  }

  it("keeps a cancelled search stopped after commands and completes an explicit new search", {
    timeout: 3000,
  }, async (t) => {
    const entered = deferred<AbortSignal>()
    const release = deferred<void>()
    t.after(() => release.resolve())
    let calls = 0
    const { controller, read } = await mountCoordinator(
      t,
      async () => assert.fail("A cancelled search must not start analysis"),
      undefined,
      {
        discover: async (signal) => {
          calls++
          entered.resolve(signal)
          await release.promise
          return { repos: [] }
        },
      },
    )
    const signal = await entered.promise
    await React.act(async () => {
      read().cancelDiscovery()
      await flushQueries()
    })
    assert.equal(signal.aborted, true)
    let command: Promise<unknown> | undefined
    await React.act(async () => {
      command = controller.operations.execute(
        testSessionStart("groupSetExport"),
        "groupSet.export",
        async () => {},
      )
      await flushQueries()
    })
    await React.act(async () => {
      release.resolve()
      await command
      await flushQueries()
    })
    assert.equal(calls, 1)
    assert.equal(read().discoveryCompleted, false)
    await React.act(async () => {
      read().runRepoDiscovery("/repos")
      await flushQueries()
    })
    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(calls, 2)
    assert.equal(read().discoveryCompleted, true)
    assert.deepEqual(read().discoveredRepos, [])
  })

  for (const outcome of ["success", "error"] as const) {
    it(`does not reserve blame again after unrelated course edits with a ${outcome} result`, {
      timeout: 3000,
    }, async (t) => {
      let blameCalls = 0
      const { controller, container, read } = await mountCoordinator(
        t,
        async () => ({
          ...makeBaseResult(),
          fileStats: makeFileStatsWithBreakdown(),
        }),
        async () => {
          blameCalls++
          if (outcome === "error") throw new Error("Blame failed")
          return makeBlameResult()
        },
        { sidebar: true },
      )
      // The body includes line authorship, so its retirement settles both results.
      await React.act(async () => {
        await flushQueries()
        await controller.waitForIdle()
        await flushQueries()
      })
      assert.equal(blameCalls, 1)
      assert.equal(read().blameStatus, outcome === "error" ? "error" : "idle")
      if (outcome === "error") {
        assert.match(container.textContent ?? "", /Blame failed/)
      } else {
        assert.doesNotMatch(container.textContent ?? "", /Blame failed/)
      }
      const execute = t.mock.method(controller.operations, "execute")
      const identity = read().analysisIdentity
      await React.act(async () => {
        controller.setDisplayName("course", "Renamed")
        controller.updateGroup("course", "group", { name: "Renamed group" })
        controller.updateMember("course", "student", { studentNumber: "123" })
        await flushQueries()
      })
      assert.equal(read().analysisIdentity, identity)
      assert.equal(blameCalls, 1)
      assert.equal(
        execute.mock.calls.filter(
          ({ arguments: args }) => args[1] === "analysis.blame",
        ).length,
        0,
      )
    })
  }

  it("keeps a pending analysis through course and group edits", {
    timeout: 3000,
  }, async (t) => {
    const entered = deferred<AbortSignal>()
    const release = deferred<void>()
    t.after(() => release.resolve())
    let calls = 0
    const result = makeBaseResult()
    const { controller, read } = await mountCoordinator(t, async (signal) => {
      calls++
      entered.resolve(signal)
      await release.promise
      return result
    })
    const signal = await entered.promise
    await React.act(async () => {
      controller.setDisplayName("course", "Renamed")
      controller.updateGroup("course", "group", { name: "Renamed group" })
      controller.updateMember("course", "student", { studentNumber: "123" })
      await flushQueries()
    })
    assert.equal(signal.aborted, false)
    assert.equal(read().analysisStatus, "running")
    await React.act(async () => {
      release.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(calls, repos.length)
    assert.deepEqual(read().result, result)
  })

  it("leaves new analysis inputs idle until an explicit request", {
    timeout: 3000,
  }, async (t) => {
    const entered = deferred<AbortSignal>()
    const release = deferred<void>()
    t.after(() => release.resolve())
    const { controller, read } = await mountCoordinator(t, async (signal) => {
      entered.resolve(signal)
      await release.promise
      return makeBaseResult()
    })
    const signal = await entered.promise
    await React.act(async () => {
      controller.updateMember("course", "student", { email: "new@example.edu" })
      await flushQueries()
    })
    assert.equal(signal.aborted, false)
    await React.act(async () => {
      release.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(read().analysisIdentity?.roster[0]?.email, "new@example.edu")
    assert.equal(read().result, null)
    await React.act(async () => {
      read().analyseSelectedRepository()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.ok(read().result)
  })

  it("keeps cached analysis after cancelling a repeated search", {
    timeout: 3000,
  }, async (t) => {
    const entered = deferred<AbortSignal>()
    const release = deferred<void>()
    t.after(() => release.resolve())
    const result = makeBaseResult()
    const discoveredRepos = repos.map((path) => ({ path, name: path }))
    let searches = 0
    const { controller, read } = await mountCoordinator(
      t,
      async () => result,
      undefined,
      {
        discover: async (signal) => {
          searches++
          if (searches > 1) {
            entered.resolve(signal)
            await release.promise
          }
          return { repos: discoveredRepos }
        },
      },
    )
    // Let cache notifications reach the disabled observers.
    async function waitForResult() {
      while (read().result === null) {
        t.signal.throwIfAborted()
        await React.act(flushQueries)
      }
      assert.deepEqual(read().result, result)
    }
    await waitForResult()
    await React.act(async () => {
      read().runRepoDiscovery("/repos")
      await flushQueries()
    })
    const signal = await entered.promise
    await React.act(flushQueries)
    assert.equal(read().discoveryStatus, "loading")
    assert.deepEqual(read().result, result)
    await React.act(async () => {
      read().cancelDiscovery()
      await flushQueries()
    })
    assert.equal(signal.aborted, true)
    await React.act(async () => {
      release.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(searches, 2)
    assert.equal(read().discoveryStatus, "idle")
    assert.deepEqual(read().discoveredRepos, discoveredRepos)
    assert.deepEqual(read().result, result)
  })

  for (const start of ["Start", "Run Analysis"] as const) {
    it(`refuses selection during ${start} and analyses only the selected repository after Cancel`, {
      timeout: 3000,
    }, async (t) => {
      const entered = deferred<AbortSignal>()
      const release = deferred<void>()
      t.after(() => release.resolve())
      const result = {
        ...makeBaseResult(),
        fileStats: makeFileStatsWithBreakdown(),
      }
      const paths = [...repos, "/repos/third"]
      const order: string[] = []
      const { controller, queryClient, read } = await mountCoordinator(
        t,
        async (signal, input) => {
          order.push(`analysis:${input.repositoryAbsolutePath}`)
          if (input.repositoryAbsolutePath === paths[0]) {
            entered.resolve(signal)
            await release.promise
          }
          return result
        },
        async (_signal, input) => {
          order.push(`blame:${input.repositoryAbsolutePath}`)
          return makeBlameResult()
        },
        {
          sidebar: false,
          discover:
            start === "Start"
              ? async () => ({
                  repos: paths.map((path) => ({ path, name: path })),
                })
              : undefined,
          initialDiscovery: {
            repos: paths.map((path) => ({ path, name: path })),
          },
        },
      )
      const signal = await entered.promise
      await React.act(async () => {
        read().selectRepository(paths[2])
        await flushQueries()
      })
      assert.equal(signal.aborted, false)
      assert.equal(read().selectedRepoPath, paths[0])
      assert.deepEqual(order, [`analysis:${paths[0]}`])
      await React.act(async () => {
        read().cancelAnalysis()
        release.resolve()
        await controller.waitForIdle()
        await flushQueries()
      })
      assert.equal(signal.aborted, true)
      await React.act(async () => {
        read().selectRepository(paths[2])
        await controller.waitForIdle()
        await flushQueries()
      })
      assert.equal(read().selectedRepoPath, paths[2])
      assert.equal(read().result, null)
      assert.deepEqual(order, [`analysis:${paths[0]}`])
      await React.act(async () => {
        read().analyseSelectedRepository()
        await controller.waitForIdle()
        await flushQueries()
      })
      assert.deepEqual(order, [
        `analysis:${paths[0]}`,
        `analysis:${paths[2]}`,
        `blame:${paths[2]}`,
      ])
      assert.equal(
        queryClient.getQueryCache().findAll({ queryKey: repoResults(paths[1]) })
          .length,
        0,
      )
      assert.deepEqual(read().blameResult, makeBlameResult())
    })
  }

  it("waits for the selected repository request after line-authorship edits and reuses cached analysis", {
    timeout: 3000,
  }, async (t) => {
    let analysisCalls = 0
    const blameConfigs: WorkflowInput<"analysis.blame">["config"][] = []
    const { controller, container, read } = await mountCoordinator(
      t,
      async () => {
        analysisCalls++
        return { ...makeBaseResult(), fileStats: makeFileStatsWithBreakdown() }
      },
      async (_signal, input) => {
        blameConfigs.push(input.config)
        return makeBlameResult()
      },
      { sidebar: false, blameFilePath: "src/missing.ts" },
    )
    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(container.textContent, "No blame data for this file.")
    await React.act(async () => {
      controller.setAnalysisSidebarBlameCopyMove(3)
      await flushQueries()
    })
    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(
      blameConfigs.map((config) => config.copyMove),
      [1],
    )
    assert.equal(read().blameResult, null)
    assert.equal(
      container.textContent,
      "No line authorship for the current settings. Press Analyse selected repository in the sidebar.",
    )
    await React.act(async () => {
      read().analyseSelectedRepository()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(
      blameConfigs.map((config) => config.copyMove),
      [1, 3],
    )
    assert.equal(container.textContent, "No blame data for this file.")
    await React.act(async () => {
      controller.setAnalysisInputs("course", { blameSkip: true })
      await flushQueries()
    })
    assert.equal(read().blameResult, null)
    await React.act(async () => {
      controller.setAnalysisInputs("course", { blameSkip: false })
      await flushQueries()
    })
    await React.act(async () => {
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(analysisCalls, repos.length)
    assert.equal(blameConfigs.length, 2)
    assert.deepEqual(read().blameResult, makeBlameResult())
  })

  it("reads searchDepth from session preferences without mounting the sidebar", {
    timeout: 3000,
  }, async (t) => {
    const depths: (number | undefined)[] = []
    const { controller, read } = await mountCoordinator(
      t,
      async () => makeBaseResult(),
      undefined,
      {
        sidebar: false,
        startDiscovery: false,
        discover: async (_signal, input) => {
          depths.push(input.maxDepth)
          return { repos: [] }
        },
      },
    )
    await React.act(async () => {
      controller.setAnalysisSidebarSearchDepth(7)
      await flushQueries()
    })
    await React.act(async () => {
      read().runRepoDiscovery("/repos")
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(depths, [7])
  })

  it("reports running and error states while reading the repository author list", {
    timeout: 3000,
  }, async (t) => {
    const entered = deferred<void>()
    const release = deferred<void>()
    t.after(() => release.resolve())
    const { controller, read } = await mountCoordinator(
      t,
      async () =>
        assert.fail("Analysis must not start after author-list error"),
      undefined,
      {
        requestAnalysis: false,
        readRepositoryAuthors: async () => {
          entered.resolve()
          await release.promise
          throw new Error("Author list read failed")
        },
      },
    )

    await React.act(async () => {
      read().analyseSelectedRepository()
      await entered.promise
      await flushQueries()
    })
    assert.equal(read().analysisStatus, "running")
    assert.equal(read().result, null)

    await React.act(async () => {
      release.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(read().analysisStatus, "error")
    assert.equal(read().analysisErrorMessage, "Author list read failed")
    assert.equal(read().result, null)
  })
})
