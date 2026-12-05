import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import type {
  WorkflowClient,
  WorkflowId,
  WorkflowResult,
} from "@repo-edu/application-contract"
import type { PersistedAppCredentials } from "@repo-edu/domain/settings"
import type { RendererHost } from "@repo-edu/renderer-host-contract"
import { QueryClientProvider } from "@tanstack/react-query"
import { Window } from "happy-dom"
import React from "react"
import { createRendererQueryClient } from "../analysis/analysis-query-client.js"
import { CloneAllRepositoriesPanel } from "../components/tabs/groups-assignments/GroupSetGroupsTable/CloneAllRepositoriesPanel.js"
import type { RepoOperations } from "../components/tabs/groups-assignments/GroupSetGroupsTable/repository-operation-fields.js"
import { useCloneAllRepositories } from "../components/tabs/groups-assignments/GroupSetGroupsTable/use-clone-all-repositories.js"
import { RendererHostProvider } from "../contexts/renderer-host.js"
import { WorkflowClientProvider } from "../contexts/workflow-client.js"
import { selectCredentials } from "../session/selectors.js"
import {
  SessionControllerProvider,
  useSessionController,
} from "../session/session-controller-context.js"
import {
  deferred,
  makeSettings,
  resetStores,
  startController,
} from "./session-controller.test-support.js"

type CloneAllView = ReturnType<typeof useCloneAllRepositories>

function Panel({ onValue }: { onValue: (value: CloneAllView) => void }) {
  onValue(
    useCloneAllRepositories({
      activeConnectionId: "git",
      organization: "org",
      initialTargetDirectory: "/repos",
    }),
  )
  return null
}

function Controls({ initialNamespace }: { initialNamespace: string }) {
  const controller = useSessionController()
  const [organization, setOrganization] = React.useState<string | null>(
    initialNamespace,
  )
  const gitConnections = selectCredentials(
    controller.getSnapshot(),
  ).gitConnections
  return (
    <CloneAllRepositoriesPanel
      groupSetId="test"
      operations={
        {
          activeGitConnection: gitConnections[0],
          activeGitConnectionId: "git",
          gitConnections: [gitConnections[0]],
          organization,
          setOrganization: (next) => {
            controller.operations.change(() => setOrganization(next))
          },
          cloneTargetDirectory: "/repos",
        } as RepoOperations
      }
    />
  )
}

export const flush = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0))
export const typingPause = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 400))

/**
 * Starts a session with one Git connection and mounts the Clone All panel's
 * providers in Happy DOM. Nothing shows until the test calls `showHook` or
 * `showControls`. `listNamespace` answers each listing and gets the listing's
 * number, counted from 1, so the test chooses each result and can hold one
 * back. A clone waits until the test resolves `cloneRelease`.
 */
export async function mountCloneAll(
  t: TestContext,
  listNamespace: (
    call: number,
  ) => Promise<WorkflowResult<"repo.listNamespace">>,
) {
  resetStores()
  const window = new Window()
  const globals = {
    window,
    document: window.document,
    Element: window.Element,
    getComputedStyle: window.getComputedStyle.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  const { createRoot } = await import("react-dom/client")
  const cloneRelease = deferred<void>()
  const filters: unknown[] = []
  const namespaces: string[] = []
  const archived: boolean[] = []
  const cloneInputs: unknown[] = []
  const listingCredentials: PersistedAppCredentials[] = []
  const controller = startController({
    workflowClient: {
      async run(id: WorkflowId, input: unknown) {
        if (id === "settings.loadApp")
          return makeSettings({
            activeGitConnectionId: "git",
            gitConnections: [
              {
                id: "git",
                provider: "github",
                baseUrl: "https://github.com",
                token: "example-token",
              },
            ],
          })
        if (id === "settings.saveCredentials") return undefined
        if (id === "repo.listNamespace") {
          listingCredentials.push(
            (input as { credentials: PersistedAppCredentials }).credentials,
          )
          namespaces.push((input as { namespace: string }).namespace)
          filters.push((input as { filter?: string }).filter)
          archived.push((input as { includeArchived: boolean }).includeArchived)
          return await listNamespace(filters.length)
        }
        if (id === "repo.bulkClone") {
          cloneInputs.push(input)
          await cloneRelease.promise
          return {
            repositoriesPlanned: 1,
            repositoriesCloned: 1,
            repositoriesFailed: 0,
            recordedRepositories: {},
            completedAt: "2026-09-12T00:00:00Z",
          }
        }
        assert.fail(id)
      },
    } as WorkflowClient,
  })
  await controller.waitForIdle()
  const client = createRendererQueryClient()
  let view: CloneAllView | undefined
  const onValue = (next: CloneAllView) => {
    view = next
  }
  // Happy DOM implements the DOM the renderer expects, so the container is
  // typed as the DOM element it stands in for.
  const container = window.document.createElement(
    "div",
  ) as unknown as HTMLElement
  window.document.body.appendChild(container as never)
  const root = createRoot(container)
  const render = (content: React.ReactNode) =>
    root.render(
      <SessionControllerProvider controller={controller}>
        <WorkflowClientProvider value={controller.operations}>
          <RendererHostProvider value={{} as RendererHost}>
            <QueryClientProvider client={client}>{content}</QueryClientProvider>
          </RendererHostProvider>
        </WorkflowClientProvider>
      </SessionControllerProvider>,
    )
  t.after(async () => {
    cloneRelease.resolve()
    await React.act(async () => root.unmount())
    controller.dispose()
    client.clear()
    await window.happyDOM.close()
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key]
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  return {
    window,
    container,
    controller,
    client,
    filters,
    namespaces,
    archived,
    cloneInputs,
    listingCredentials,
    cloneRelease,
    /** Shows the hook alone. `read` returns its latest value. */
    showHook: () => render(<Panel onValue={onValue} />),
    /** Shows the panel's real controls with their own namespace field. */
    showControls: (initialNamespace = "org") =>
      render(<Controls initialNamespace={initialNamespace} />),
    /** Takes the hook or the controls away and keeps the providers. */
    hide: () => render(null),
    read: () => {
      assert.ok(view)
      return view
    },
  }
}
