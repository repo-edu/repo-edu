import assert from "node:assert/strict"
import { posix } from "node:path"
import { describe, it } from "node:test"
import type { WorkflowInput } from "@repo-edu/application-contract"
import type { PersistedActiveSurface } from "@repo-edu/domain/active-surface"
import React from "react"
import {
  analysisQueryKeys,
  analysisSourceKeyParts,
  analysisSourceScopeKey,
} from "../analysis/analysis-query-keys.js"
import { analysisSourceKeyFromSurface } from "../session/analysis-source-key.js"
import { sessionCancellationControl } from "../session/session-controller-context.js"
import type { SessionOperationReservation } from "../session/session-operations.js"
import { useAnalysisStore } from "../stores/analysis-store.js"
import { useCourseStore } from "../stores/course-store.js"
import { useToastStore } from "../stores/toast-store.js"
import {
  makeBaseResult,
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

function assertInputRefused(control: Element) {
  assert.ok(control.ownerDocument.querySelector("[data-session-input-frozen]"))
  const event = control.ownerDocument.createEvent("Event")
  event.initEvent("click", true, true)
  control.dispatchEvent(event)
  assert.equal(event.defaultPrevented, true, control.outerHTML)
}

describe("analysis sidebar admission", () => {
  const sidebarTestTimeoutMs = 15000

  // Happy DOM's :disabled selector checks only the element's own attribute.
  const isDisabled = (control: Element) =>
    control.matches(":disabled") ||
    control.closest("fieldset[disabled]") !== null

  it("chains Start's full pass before search retirement with separate Cancel targets", {
    timeout: sidebarTestTimeoutMs,
  }, async (t) => {
    const searchEntered = deferred<AbortSignal>()
    const analysisEntered = deferred<AbortSignal>()
    const releaseSearch = deferred<void>()
    const releaseAnalysis = deferred<void>()
    t.after(() => {
      releaseSearch.resolve()
      releaseAnalysis.resolve()
    })
    const analysed: string[] = []
    const { controller, container, read } = await mountCoordinator(
      t,
      async (signal, input) => {
        assert.ok(input.repositoryAbsolutePath)
        analysed.push(input.repositoryAbsolutePath)
        analysisEntered.resolve(signal)
        await releaseAnalysis.promise
        return makeBaseResult()
      },
      undefined,
      {
        sidebar: true,
        startDiscovery: false,
        discover: async (signal) => {
          searchEntered.resolve(signal)
          await releaseSearch.promise
          return { repos: repos.map((path) => ({ path, name: path })) }
        },
      },
    )
    let chained = false
    const unsubscribe = controller.subscribe(() => {
      const { admitted, runningTurnId } = controller.getSnapshot().transactions
      const running =
        runningTurnId === null ? null : admitted.get(runningTurnId)
      if (
        running?.kind !== "operation" ||
        running.operation !== "analysis.discoverRepos"
      )
        return
      chained ||= [...admitted.values()].some(
        (entry) =>
          entry.kind === "operation" && entry.operation === "analysis.run",
      )
    })
    t.after(unsubscribe)
    const start = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Start",
    )
    assert.ok(start)
    await React.act(async () => {
      start.click()
      await flushQueries()
    })
    const searchSignal = await searchEntered.promise
    assert.ok(
      container.querySelector(
        `[${sessionCancellationControl}="analysis.discoverRepos"]`,
      ),
    )
    assert.equal(
      container.querySelector(`[${sessionCancellationControl}="analysis.run"]`),
      null,
    )
    await React.act(async () => {
      releaseSearch.resolve()
      await flushQueries()
    })
    const analysisSignal = await analysisEntered.promise
    assert.equal(chained, true)
    assert.notEqual(searchSignal, analysisSignal)
    assert.equal(searchSignal.aborted, false)
    const cancel = container.querySelector(
      `[${sessionCancellationControl}="analysis.run"]`,
    )
    assert.ok(cancel)
    assert.equal(isDisabled(cancel), false)
    assert.equal(
      container.querySelector(
        `[${sessionCancellationControl}="analysis.discoverRepos"]`,
      ),
      null,
    )
    await React.act(async () => {
      read().cancelDiscovery()
      releaseAnalysis.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(analysisSignal.aborted, false)
    assert.deepEqual(analysed, repos)
  })

  it("refreshes every head and reuses unchanged results on Re-run Analysis", {
    timeout: sidebarTestTimeoutMs,
  }, async (t) => {
    const refreshEntered = deferred<void>()
    const releaseRefresh = deferred<string>()
    t.after(() => releaseRefresh.resolve("first-head-2"))
    const headCalls: string[] = []
    const analysed: string[] = []
    const { controller, container, read } = await mountCoordinator(
      t,
      async (_signal, input) => {
        assert.ok(input.repositoryAbsolutePath)
        analysed.push(input.repositoryAbsolutePath)
        return makeBaseResult()
      },
      undefined,
      {
        sidebar: true,
        requestAnalysis: false,
        resolveSnapshotHead: async (_signal, input) => {
          const path = input.repositoryAbsolutePath
          assert.ok(path)
          headCalls.push(path)
          if (path === repos[0] && headCalls.length > repos.length) {
            refreshEntered.resolve()
            return await releaseRefresh.promise
          }
          return path === repos[0] ? "first-head" : "second-head"
        },
      },
    )
    assert.equal(analysed.length, 0)
    const run = Array.from(container.querySelectorAll("button")).find(
      (entry) => entry.textContent?.trim() === "Run Analysis",
    )
    assert.ok(run)
    await React.act(async () => {
      run.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(headCalls, repos)
    assert.deepEqual(analysed, repos)
    assert.deepEqual(read().result, makeBaseResult())

    const rerun = Array.from(container.querySelectorAll("button")).find(
      (entry) => entry.textContent?.trim() === "Re-run Analysis",
    )
    assert.ok(rerun)
    await React.act(async () => {
      rerun.click()
      await refreshEntered.promise
      await flushQueries()
    })
    assert.deepEqual(read().result, makeBaseResult())
    await React.act(async () => {
      releaseRefresh.resolve("first-head-2")
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.deepEqual(headCalls, [...repos, ...repos])
    assert.deepEqual(analysed, [...repos, repos[0]])
    assert.deepEqual(read().result, makeBaseResult())
  })

  for (const singleRepo of [false, true]) {
    it(`requests the selected repository after a settings edit with ${singleRepo ? "a single repository" : "a repository list"}`, {
      timeout: sidebarTestTimeoutMs,
    }, async (t) => {
      const release = deferred<void>()
      t.after(() => release.resolve())
      const analysed: WorkflowInput<"analysis.run">[] = []
      const paths = singleRepo ? ["/repos"] : repos
      const { controller, container, read } = await mountCoordinator(
        t,
        async (_signal, input) => {
          analysed.push(input)
          await release.promise
          return makeBaseResult()
        },
        undefined,
        {
          sidebar: true,
          requestAnalysis: false,
          initialDiscovery: {
            repos: paths.map((path) => ({
              path,
              name: posix.basename(path),
            })),
          },
        },
      )
      assert.equal(read().selectedRepoPath, paths[0])
      await React.act(async () => {
        controller.setAnalysisInputs("course", { extensions: ["rs"] })
        await flushQueries()
      })
      assert.equal(analysed.length, 0)
      const row = container.querySelector<HTMLButtonElement>(
        `button[title="${singleRepo ? "repos" : "first"}"]`,
      )
      assert.ok(row)
      await React.act(async () => {
        row.click()
        await flushQueries()
      })
      assert.equal(analysed.length, 0)
      const analyse = Array.from(container.querySelectorAll("button")).find(
        (button) =>
          button.textContent?.trim() === "Analyse selected repository",
      )
      assert.ok(analyse)
      await React.act(async () => {
        analyse.click()
        await flushQueries()
      })
      assert.equal(analysed.length, 1)
      assert.equal(analysed[0].repositoryAbsolutePath, paths[0])
      assert.deepEqual(analysed[0].config.extensions, ["rs"])
      const cancel = container.querySelector<HTMLButtonElement>(
        `[${sessionCancellationControl}="analysis.run"]`,
      )
      assert.ok(cancel)
      assert.equal(isDisabled(cancel), false)
      await React.act(async () => {
        cancel.click()
        release.resolve()
        await controller.waitForIdle()
        await flushQueries()
      })
      assert.equal(analysed.length, 1)
    })
  }

  it("keeps Browse, Re-search and restored selection free of analysis starts", {
    timeout: sidebarTestTimeoutMs,
  }, async (t) => {
    let searches = 0
    const { controller, container, read } = await mountCoordinator(
      t,
      async () =>
        assert.fail("Discovery and restored selection must not start analysis"),
      undefined,
      {
        sidebar: true,
        startDiscovery: false,
        pickDirectory: async () => "/repos",
        discover: async () => {
          searches++
          return { repos: repos.map((path) => ({ path, name: path })) }
        },
      },
    )
    const browse = container
      .querySelector(".lucide-folder-open")
      ?.closest("button")
    assert.ok(browse)
    await React.act(async () => {
      browse.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(searches, 0)
    const research = container
      .querySelector(".lucide-refresh-cw")
      ?.closest("button")
    assert.ok(research)
    await React.act(async () => {
      research.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(searches, 1)
    await React.act(async () => {
      useAnalysisStore
        .getState()
        .setSelectedRepoPath(analysisSourceScopeKey(source), repos[1])
      await flushQueries()
    })
    assert.equal(read().selectedRepoPath, repos[1])
    assert.equal(read().result, null)
  })

  it("refuses Browse during a pass and permits a cancellable search after Cancel", {
    timeout: sidebarTestTimeoutMs,
  }, async (t) => {
    const analysisEntered = deferred<void>()
    const releaseAnalysis = deferred<void>()
    const searchEntered = deferred<AbortSignal>()
    const releaseSearch = deferred<void>()
    t.after(() => {
      releaseAnalysis.resolve()
      releaseSearch.resolve()
    })
    let analysisCalls = 0
    const { controller, queryClient, container, read } = await mountCoordinator(
      t,
      async () => {
        analysisCalls++
        analysisEntered.resolve()
        await releaseAnalysis.promise
        return makeBaseResult()
      },
      undefined,
      {
        sidebar: true,
        startDiscovery: false,
        pickDirectory: async () => "/picked",
        discover: async (signal) => {
          searchEntered.resolve(signal)
          await releaseSearch.promise
          signal.throwIfAborted()
          return { repos: [] }
        },
      },
    )
    await React.act(async () => {
      queryClient.setQueryData(
        analysisQueryKeys.discovery(source, "/repos", 5),
        {
          repos: repos.map((path) => ({ path, name: path })),
        },
      )
      await flushQueries()
    })
    await React.act(async () => {
      read().runAnalysis()
      await flushQueries()
    })
    await analysisEntered.promise
    await React.act(flushQueries)
    const cancelLabel = (label: string) =>
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === label,
      )
    const cancelSource = cancelLabel("Cancel")
    assert.ok(cancelSource)
    assert.equal(isDisabled(cancelSource), false)
    const browse = container
      .querySelector(".lucide-folder-open")
      ?.closest("button")
    assert.ok(browse)
    assertInputRefused(browse)
    await React.act(async () => {
      browse.click()
      await flushQueries()
    })
    assert.equal(controller.getSnapshot().transactions.admitted.size, 1)
    assert.equal(cancelLabel("Cancel Search"), undefined)
    await React.act(async () => {
      cancelSource.click()
      releaseAnalysis.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })
    await React.act(async () => {
      browse.click()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(useCourseStore.getState().course?.searchFolder, "/picked")
    assert.equal(cancelLabel("Cancel Search"), undefined)
    const search = container
      .querySelector(".lucide-refresh-cw")
      ?.closest("button")
    assert.ok(search)
    await React.act(async () => {
      search.click()
      await flushQueries()
    })
    const signal = await searchEntered.promise
    await React.act(flushQueries)
    // The pass retired before the new input was admitted.
    assert.equal(cancelLabel("Cancel"), undefined)
    const cancelSearch = cancelLabel("Cancel Search")
    assert.ok(cancelSearch)
    assert.equal(isDisabled(cancelSearch), false)
    await React.act(async () => {
      cancelSearch.click()
      await flushQueries()
    })
    assert.equal(signal.aborted, true)
    await React.act(async () => {
      releaseSearch.resolve()
      await controller.waitForIdle()
      await flushQueries()
    })
    assert.equal(analysisCalls, 1)
    assert.equal(read().discoveryError, null)
    assert.deepEqual(useToastStore.getState().toasts, [])
  })

  for (const kind of ["folder", "course"] as const) {
    for (const start of ["Start", "Search"] as const) {
      it(`chooses a ${kind} search folder without work until ${start} is pressed`, {
        timeout: sidebarTestTimeoutMs,
      }, async (t) => {
        const activeSurface: PersistedActiveSurface =
          kind === "folder"
            ? { kind, path: "/repos" }
            : { kind, courseId: "course" }
        const directory = "/picked"
        const searched: string[] = []
        const analysed: string[] = []
        const { controller, queryClient, container, read } =
          await mountCoordinator(
            t,
            async (_signal, input) => {
              assert.ok(input.repositoryAbsolutePath)
              analysed.push(input.repositoryAbsolutePath)
              return makeBaseResult()
            },
            undefined,
            {
              sidebar: true,
              activeSurface,
              startDiscovery: false,
              pickDirectory: async () => directory,
              discover: async (_signal, input) => {
                searched.push(input.searchFolder)
                return { repos: [{ name: "one", path: `${directory}/one` }] }
              },
            },
          )
        await React.act(async () => {
          queryClient.setQueryData(
            analysisQueryKeys.discovery(
              analysisSourceKeyParts(
                analysisSourceKeyFromSurface(activeSurface),
              ),
              "/repos",
              5,
            ),
            { repos: repos.map((path) => ({ path, name: path })) },
          )
          await flushQueries()
        })
        assert.equal(read().discoveryCompleted, true)
        const browse = container
          .querySelector(".lucide-folder-open")
          ?.closest("button")
        assert.ok(browse)
        await React.act(async () => {
          browse.click()
          await controller.waitForIdle()
          await flushQueries()
        })
        assert.deepEqual(searched, [])
        assert.deepEqual(analysed, [])
        assert.equal(read().discoveryCompleted, false)
        assert.deepEqual(
          controller.getSnapshot().settings.preferences.activeSurface,
          kind === "folder" ? { kind, path: directory } : activeSurface,
        )
        if (kind === "course") {
          assert.equal(
            useCourseStore.getState().course?.searchFolder,
            directory,
          )
        }
        const control =
          start === "Start"
            ? Array.from(container.querySelectorAll("button")).find(
                (button) => button.textContent?.trim() === "Start",
              )
            : container.querySelector(".lucide-refresh-cw")?.closest("button")
        assert.ok(control)
        await React.act(async () => {
          control.click()
          await controller.waitForIdle()
          await flushQueries()
        })
        assert.deepEqual(searched, [directory])
        assert.deepEqual(
          analysed,
          start === "Start" ? [`${directory}/one`] : [],
        )
      })
    }

    for (const pickedPath of [null, "/picked"]) {
      it(`settles ${pickedPath === null ? "a cancelled" : "an accepted"} folder choice on a ${kind} surface before a chained command without discovery`, {
        timeout: sidebarTestTimeoutMs,
      }, async (t) => {
        const opened = deferred<void>()
        const picked = deferred<string | null>()
        t.after(() => picked.resolve(null))
        const activeSurface: PersistedActiveSurface =
          kind === "folder"
            ? { kind, path: "/repos" }
            : { kind, courseId: "course" }
        const order: string[] = []
        const { controller, container } = await mountCoordinator(
          t,
          async () => assert.fail("Browse must not start analysis"),
          undefined,
          {
            sidebar: true,
            activeSurface,
            startDiscovery: false,
            pickDirectory: async () => {
              order.push("picker")
              opened.resolve()
              return picked.promise
            },
            discover: async () =>
              assert.fail("Browse must not start discovery"),
          },
        )
        const browse = container
          .querySelector(".lucide-folder-open")
          ?.closest("button")
        assert.ok(browse)
        await React.act(async () => {
          browse.click()
          await opened.promise
          await flushQueries()
        })
        assert.equal(
          container.querySelector(
            `[${sessionCancellationControl}="analysis.discoverRepos"]`,
          ),
          null,
        )
        let command: Promise<unknown> | undefined
        await React.act(async () => {
          command = controller.operations.execute(
            testSessionStart("repositoryClone"),
            "repo.clone",
            async () => {
              order.push("command")
              assert.deepEqual(
                controller.getSnapshot().settings.preferences.activeSurface,
                kind === "folder" && pickedPath !== null
                  ? { kind, path: pickedPath }
                  : activeSurface,
              )
              if (kind === "course") {
                assert.equal(
                  useCourseStore.getState().course?.searchFolder,
                  pickedPath ?? "/repos",
                )
              }
            },
          )
          await flushQueries()
        })
        assert.deepEqual(order, ["picker"])
        await React.act(async () => {
          picked.resolve(pickedPath)
          await command
          await controller.waitForIdle()
          await flushQueries()
        })
        assert.deepEqual(order, ["picker", "command"])
        assert.deepEqual(useToastStore.getState().toasts, [])
      })
    }
  }

  it("orders an internal surface switch after the search body", {
    timeout: sidebarTestTimeoutMs,
  }, async (t) => {
    const entered = deferred<AbortSignal>()
    const release = deferred<void>()
    t.after(() => release.resolve())
    const { controller, container } = await mountCoordinator(
      t,
      async () => assert.fail("An empty search must not start analysis"),
      undefined,
      {
        sidebar: true,
        discover: async (signal) => {
          entered.resolve(signal)
          await release.promise
          return { repos: [] }
        },
      },
    )
    const signal = await entered.promise
    assert.equal(container.querySelector('[role="status"]'), null)
    let transition: Promise<boolean> | undefined
    await React.act(async () => {
      transition = controller.activateSurface(testSessionStart("home"), {
        kind: "home",
      })
      await flushQueries()
    })
    assert.equal(signal.aborted, false)
    assert.deepEqual(
      controller.getSnapshot().settings.preferences.activeSurface,
      { kind: "course", courseId: "course" },
    )
    assert.equal(controller.getSnapshot().transactions.admitted.size, 2)
    await React.act(async () => {
      release.resolve()
      assert.equal(await transition, true)
      await flushQueries()
    })
    assert.deepEqual(
      controller.getSnapshot().settings.preferences.activeSurface,
      { kind: "home" },
    )
    assert.equal(container.querySelector('[role="status"]'), null)
  })

  for (const ending of ["completion", "cancellation"] as const) {
    it(`keeps search ${ending} reachable before a chained command body starts`, {
      timeout: sidebarTestTimeoutMs,
    }, async (t) => {
      const entered = deferred<AbortSignal>()
      const releaseSearch = deferred<void>()
      const releaseCommand = deferred<void>()
      t.after(() => {
        releaseSearch.resolve()
        releaseCommand.resolve()
      })
      let searchCalls = 0
      let commandStarted = false
      const { controller, container, read } = await mountCoordinator(
        t,
        async () => assert.fail("An empty search must not start analysis"),
        undefined,
        {
          sidebar: true,
          discover: async (signal) => {
            searchCalls++
            entered.resolve(signal)
            await releaseSearch.promise
            return { repos: [] }
          },
        },
      )
      const signal = await entered.promise
      assert.equal(container.querySelector('[role="status"]'), null)
      let reservation: SessionOperationReservation<void> | null | undefined
      await React.act(async () => {
        reservation = controller.operations.reserve<void>(
          testSessionStart("analysisRun"),
          "repo.bulkClone",
        )
        await flushQueries()
      })
      assert.ok(reservation)
      assert.equal(controller.getSnapshot().transactions.admitted.size, 2)
      assert.equal(signal.aborted, false)
      assert.equal(read().discoveryStatus, "loading")
      const button = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "Cancel Search",
      )
      assert.ok(button)
      assert.equal(isDisabled(button), false)
      for (const control of container.querySelectorAll(
        "button, input, select, textarea",
      )) {
        if (control !== button) assertInputRefused(control)
      }
      const command = reservation.run(async () => {
        commandStarted = true
        await releaseCommand.promise
      })
      if (ending === "cancellation") {
        // A marker for a body that is not admitted cannot pass the input gate.
        button.setAttribute(sessionCancellationControl, "analysis.blame")
        await React.act(async () => {
          button.click()
          await flushQueries()
        })
        assert.equal(signal.aborted, false)
        button.setAttribute(
          sessionCancellationControl,
          "analysis.discoverRepos",
        )
        await React.act(async () => {
          // Exercise the capture path when the event comes from a child icon.
          const icon = button.querySelector("svg")
          const view = container.ownerDocument.defaultView
          assert.ok(icon)
          assert.ok(view)
          icon.dispatchEvent(
            new view.MouseEvent("click", {
              bubbles: true,
            }),
          )
          await flushQueries()
        })
        assert.equal(signal.aborted, true)
      }
      assert.equal(commandStarted, false)
      assert.equal(controller.getSnapshot().transactions.admitted.size, 2)
      await React.act(async () => {
        releaseSearch.resolve()
        await flushQueries()
      })
      assert.equal(commandStarted, true)
      assert.equal(container.querySelector('[role="status"]'), null)
      assert.equal(
        container.querySelector(`[${sessionCancellationControl}]`),
        null,
      )
      for (const control of container.querySelectorAll(
        "button, input, select, textarea",
      )) {
        assertInputRefused(control)
      }
      await React.act(async () => {
        releaseCommand.resolve()
        await command
        await controller.waitForIdle()
        await flushQueries()
      })
      assert.equal(searchCalls, 1)
      assert.equal(read().discoveryCompleted, ending === "completion")
    })
  }

  const cases = [
    { name: "repository list", searchFolder: "/repos", repos },
    { name: "empty search", searchFolder: "/repos", repos: [] },
    {
      name: "single repository folder",
      searchFolder: "/repos",
      repos: ["/repos"],
    },
    { name: "no search folder", searchFolder: null, repos: [] },
  ] as const

  for (const entry of cases) {
    it(`freezes sidebar input during question generation with ${entry.name}`, {
      timeout: sidebarTestTimeoutMs,
    }, async (t) => {
      const { controller, container } = await mountCoordinator(
        t,
        async () => ({
          ...makeBaseResult(),
          fileStats: makeFileStatsWithBreakdown(),
        }),
        undefined,
        {
          sidebar: true,
          searchFolder: entry.searchFolder,
          initialDiscovery: {
            repos: entry.repos.map((path) => ({ path, name: path })),
          },
        },
      )
      await React.act(async () => {
        await controller.waitForIdle()
        await flushQueries()
      })
      const controls = Array.from(
        container.querySelectorAll("button, input, select, textarea"),
      )
      assert.ok(controls.length > 0)
      assert.ok(container.querySelector("input"))
      const wasDisabled = controls.map(isDisabled)
      const release = deferred<void>()
      t.after(() => release.resolve())
      let generation: Promise<unknown> | undefined
      await React.act(async () => {
        generation = controller.operations.execute(
          testSessionStart("questionsGenerate"),
          "examination.generateQuestions",
          () => release.promise,
        )
        await flushQueries()
      })
      for (const control of controls) {
        assertInputRefused(control)
      }
      await React.act(async () => {
        release.resolve()
        await generation
        await flushQueries()
      })
      assert.deepEqual(controls.map(isDisabled), wasDisabled)
      assert.equal(
        container.ownerDocument.querySelector("[data-session-input-frozen]"),
        null,
      )
    })
  }
})
