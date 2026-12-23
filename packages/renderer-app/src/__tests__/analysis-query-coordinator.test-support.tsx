import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import type {
  AnalysisDiscoverReposResult,
  AnalysisReadRepositoryAuthorsResult,
  WorkflowClient,
  WorkflowId,
  WorkflowInput,
} from "@repo-edu/application-contract"
import type { PersistedActiveSurface } from "@repo-edu/domain/active-surface"
import type { RendererHost } from "@repo-edu/renderer-host-contract"
import { TooltipProvider } from "@repo-edu/ui"
import { QueryClientProvider } from "@tanstack/react-query"
import { Window } from "happy-dom"
import React from "react"
import {
  useAnalysisAuthorView,
  useAnalysisBlameProgress,
  useAnalysisBlameResult,
  useAnalysisBlameStatus,
  useAnalysisDiscovery,
  useAnalysisFileView,
  useAnalysisResult,
  useAnalysisSelection,
} from "../analysis/analysis-contexts.js"
import { createRendererQueryClient } from "../analysis/analysis-query-client.js"
import { AnalysisCoordinatorProvider } from "../analysis/analysis-query-coordinator.js"
import {
  analysisQueryKeys,
  analysisSourceKeyParts,
  analysisSourceScopeKey,
} from "../analysis/analysis-query-keys.js"
import { AnalysisSidebar } from "../components/tabs/analysis/AnalysisSidebar.js"
import { BlamePanel } from "../components/tabs/analysis/BlamePanel.js"
import { BlameTab } from "../components/tabs/analysis/BlameTab.js"
import { RendererHostProvider } from "../contexts/renderer-host.js"
import { WorkflowClientProvider } from "../contexts/workflow-client.js"
import { analysisSourceKeyFromSurface } from "../session/analysis-source-key.js"
import { SessionControllerProvider } from "../session/session-controller-context.js"
import { useAnalysisStore } from "../stores/analysis-store.js"
import { makeBaseResult } from "./analysis.test-support.js"
import {
  makeCourse,
  makeSettings,
  resetStores,
  startController,
} from "./session-controller.test-support.js"

export const repos = ["/repos/first", "/repos/second"]
export const source = ["course", "course"] as const
export const flushQueries = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))

function useAnalysisTestView() {
  return {
    ...useAnalysisDiscovery(),
    ...useAnalysisSelection(),
    ...useAnalysisResult(),
    ...useAnalysisBlameResult(),
    ...useAnalysisBlameStatus(),
    ...useAnalysisBlameProgress(),
    ...useAnalysisAuthorView(),
    ...useAnalysisFileView(),
  }
}

type AnalysisTestView = ReturnType<typeof useAnalysisTestView>

function ReadAnalysis({
  onView,
}: {
  onView: (view: AnalysisTestView) => void
}) {
  onView(useAnalysisTestView())
  return null
}

export async function mountCoordinator(
  t: TestContext,
  analyse: (
    signal: AbortSignal,
    input: WorkflowInput<"analysis.run">,
  ) => Promise<unknown>,
  blame?: (
    signal: AbortSignal,
    input: WorkflowInput<"analysis.blame">,
  ) => Promise<unknown>,
  options: {
    discover?: (
      signal: AbortSignal,
      input: WorkflowInput<"analysis.discoverRepos">,
    ) => Promise<AnalysisDiscoverReposResult>
    startDiscovery?: boolean
    requestAnalysis?: boolean
    pickDirectory?: RendererHost["pickDirectory"]
    initialDiscovery?: AnalysisDiscoverReposResult
    sidebar?: boolean
    blamePanel?: boolean
    blameFilePath?: string
    searchFolder?: string | null
    activeSurface?: PersistedActiveSurface
    strictEffects?: boolean
    repoParallelism?: number
    resolveSnapshotHead?: (
      signal: AbortSignal,
      input: WorkflowInput<"analysis.resolveSnapshotHead">,
    ) => Promise<string>
    readRepositoryAuthors?: (
      signal: AbortSignal,
      input: WorkflowInput<"analysis.readRepositoryAuthors">,
    ) => Promise<AnalysisReadRepositoryAuthorsResult>
  } = {},
) {
  const { discover, repoParallelism = 1 } = options
  resetStores()
  useAnalysisStore.getState().reset()
  const window = new Window()
  const globals = {
    window,
    document: window.document,
    Element: window.Element,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  }
  const { createRoot } = await import("react-dom/client")
  const course = makeCourse("course")
  course.searchFolder =
    options.searchFolder === undefined ? "/repos" : options.searchFolder
  const activeSurface = options.activeSurface ?? {
    kind: "course",
    courseId: course.id,
  }
  const mountedSource = analysisSourceKeyParts(
    analysisSourceKeyFromSurface(activeSurface),
  )
  course.analysisInputs = { blameSkip: blame === undefined }
  course.roster.students = [
    {
      id: "student",
      name: "Ada",
      email: "ada@example.edu",
      studentNumber: null,
      gitUsername: null,
      gitUsernameStatus: "unknown",
      status: "active",
      lmsStatus: null,
      lmsUserId: null,
      enrollmentType: "student",
      enrollmentDisplay: null,
      department: null,
      institution: null,
      source: "local",
    },
  ]
  course.roster.groups = [
    {
      id: "group",
      name: "Old",
      memberIds: [],
      origin: "local",
      lmsGroupId: null,
    },
  ]
  const controller = startController({
    workflowClient: {
      async run(
        id: WorkflowId,
        _input: unknown,
        runOptions?: { signal?: AbortSignal },
      ) {
        if (id === "settings.loadApp")
          return makeSettings({
            activeSurface,
            analysisConcurrency: {
              repoParallelism,
              filesPerRepo: 1,
            },
          })
        if (id === "settings.savePreferences") return
        if (id === "course.load") return course
        if (id === "course.list") return [course]
        if (id === "analysis.resolveSnapshotHead") {
          if (options.resolveSnapshotHead === undefined) return "head"
          assert.ok(runOptions?.signal)
          return await options.resolveSnapshotHead(
            runOptions.signal,
            _input as WorkflowInput<"analysis.resolveSnapshotHead">,
          )
        }
        if (id === "analysis.readRepositoryAuthors") {
          if (options.readRepositoryAuthors === undefined) {
            return {
              personDbBaseline: makeBaseResult().personDbBaseline,
              checksum: "authors-checksum",
            }
          }
          assert.ok(runOptions?.signal)
          return await options.readRepositoryAuthors(
            runOptions.signal,
            _input as WorkflowInput<"analysis.readRepositoryAuthors">,
          )
        }
        if (id === "analysis.discoverRepos") {
          assert.ok(runOptions?.signal)
          assert.ok(discover)
          return await discover(
            runOptions.signal,
            _input as WorkflowInput<"analysis.discoverRepos">,
          )
        }
        if (id === "analysis.run") {
          assert.ok(runOptions?.signal)
          return await analyse(
            runOptions.signal,
            _input as WorkflowInput<"analysis.run">,
          )
        }
        if (id === "analysis.blame") {
          assert.ok(runOptions?.signal)
          assert.ok(blame)
          return await blame(
            runOptions.signal,
            _input as WorkflowInput<"analysis.blame">,
          )
        }
        if (id === "course.save")
          return { revision: 1, updatedAt: course.updatedAt }
        assert.fail(`Unexpected workflow: ${id}`)
      },
    } as WorkflowClient,
  })
  await controller.waitForIdle()
  assert.equal(controller.getSnapshot().bootstrap.status, "ready")
  assert.equal(controller.getSnapshot().lifecycle.kind, "live")
  const queryClient = createRendererQueryClient()
  if (!discover) {
    queryClient.setQueryData(
      analysisQueryKeys.discovery(mountedSource, "/repos", 5),
      options.initialDiscovery ?? {
        repos: repos.map((path) => ({ path, name: path })),
      },
    )
  }
  if (course.searchFolder !== null) {
    useAnalysisStore
      .getState()
      .setPendingRepoDiscoveryRequest(analysisSourceScopeKey(mountedSource), {
        folder: course.searchFolder,
        depth: 5,
      })
  }
  let value: AnalysisTestView | undefined
  // Happy DOM implements the DOM the renderer expects, so the container is
  // typed as the DOM element it stands in for.
  const container = window.document.createElement(
    "div",
  ) as unknown as HTMLElement
  const root = createRoot(container)
  t.after(async () => {
    await React.act(async () => root.unmount())
    controller.dispose()
    queryClient.clear()
    await window.happyDOM.close()
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key]
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  // A search starts only from the click, so a test that supplies a search
  // presses Start once the tab is up.
  await React.act(async () => {
    const Mode = options.strictEffects ? React.StrictMode : React.Fragment
    root.render(
      <Mode>
        <SessionControllerProvider controller={controller}>
          <WorkflowClientProvider value={controller.operations}>
            <QueryClientProvider client={queryClient}>
              <AnalysisCoordinatorProvider>
                <ReadAnalysis
                  onView={(next) => {
                    value = next
                  }}
                />
                {options.blamePanel && <BlamePanel />}
                {options.blameFilePath !== undefined && (
                  <BlameTab filePath={options.blameFilePath} />
                )}
                {(options.sidebar ?? blame !== undefined) && (
                  <RendererHostProvider
                    value={
                      { pickDirectory: options.pickDirectory } as RendererHost
                    }
                  >
                    <TooltipProvider>
                      <AnalysisSidebar />
                    </TooltipProvider>
                  </RendererHostProvider>
                )}
              </AnalysisCoordinatorProvider>
            </QueryClientProvider>
          </WorkflowClientProvider>
        </SessionControllerProvider>
      </Mode>,
    )
    await flushQueries()
  })
  if (
    discover &&
    course.searchFolder !== null &&
    options.startDiscovery !== false
  ) {
    const folder = course.searchFolder
    await React.act(async () => {
      value?.startAnalysis(folder)
      await flushQueries()
    })
  } else if (!discover && options.requestAnalysis !== false) {
    await React.act(async () => {
      value?.runAnalysis()
      await flushQueries()
    })
  }
  return {
    controller,
    queryClient,
    container,
    read: () => {
      assert.ok(value)
      return value
    },
  }
}
