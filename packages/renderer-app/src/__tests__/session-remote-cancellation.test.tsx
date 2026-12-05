import assert from "node:assert/strict"
import { it } from "node:test"
import type { WorkflowClient, WorkflowId } from "@repo-edu/application-contract"
import type { RendererHost } from "@repo-edu/renderer-host-contract"
import { QueryClientProvider } from "@tanstack/react-query"
import React from "react"
import { createRendererQueryClient } from "../analysis/analysis-query-client.js"
import type { RepoOperations } from "../components/tabs/groups-assignments/GroupSetGroupsTable/repository-operation-fields.js"
import { RendererHostProvider } from "../contexts/renderer-host.js"
import { WorkflowClientProvider } from "../contexts/workflow-client.js"
import {
  SessionControllerProvider,
  sessionCancellationControl,
} from "../session/session-controller-context.js"
import { useCourseStore } from "../stores/course-store.js"
import { useGroupsViewStore } from "../stores/groups-view-store.js"
import {
  deferred,
  makeCourse,
  makeSettings,
  resetStores,
  startController,
} from "./session-controller.test-support.js"
import {
  flush,
  installRemoteRequestDom,
} from "./session-remote-request.test-support.js"

const operations = [
  "roster.importFromLms",
  "groupSet.fetchAvailableFromLms",
  "groupSet.connectFromLms",
  "groupSet.syncFromLms",
  "repo.listNamespace",
] as const

for (const operation of operations) {
  for (const closeControl of operation === "repo.listNamespace"
    ? ["Cancel"]
    : ["Cancel", "Close"]) {
    it(`${operation} retains window-gate cancellation through ${closeControl}`, {
      timeout: 10000,
    }, async (t) => {
      const dom = await installRemoteRequestDom()
      const {
        window,
        createRoot,
        StudentSyncDialog,
        ConnectLmsGroupSetDialog,
        CloneAllRepositoriesPanel,
      } = dom
      resetStores()
      const course = makeCourse("course")
      course.lmsConnectionId = "lms"
      course.lmsCourseId = "remote-course"
      course.roster.groupSets = [
        {
          id: "connected",
          name: "Connected group set",
          nameMode: "named",
          groupIds: [],
          connection: {
            kind: "canvas",
            courseId: "remote-course",
            groupSetId: "connected-remote",
            lastUpdated: "2026-09-23T00:00:00Z",
          },
          repoNameTemplate: null,
          columnVisibility: {},
          columnSizing: {},
        },
      ]
      const git = {
        id: "git",
        provider: "github" as const,
        baseUrl: "https://github.com",
        token: "example",
      }
      const entered = deferred<AbortSignal>()
      const release = deferred<unknown>()
      const calls: WorkflowId[] = []
      const controller = startController({
        workflowClient: {
          async run(
            id: WorkflowId,
            _input: unknown,
            options?: { signal?: AbortSignal },
          ) {
            if (id === "settings.loadApp")
              return makeSettings({
                activeSurface: { kind: "course", courseId: course.id },
                lmsConnections: [
                  {
                    id: "lms",
                    name: "School",
                    provider: "canvas",
                    baseUrl: "https://canvas.example.edu",
                    token: "example",
                  },
                ],
                activeGitConnectionId: git.id,
                gitConnections: [git],
              })
            if (id === "course.load") return course
            calls.push(id)
            if (id === operation) {
              assert.ok(options?.signal)
              entered.resolve(options.signal)
              return release.promise
            }
            if (id === "groupSet.fetchAvailableFromLms")
              return [{ id: "remote-set", name: "New group set" }]
            assert.fail(id)
          },
        } as WorkflowClient,
      })
      await controller.waitForIdle()
      const originalCourse = useCourseStore.getState().course
      if (operation === "roster.importFromLms")
        useGroupsViewStore.getState().setRosterSyncDialogOpen(true)
      else if (operation === "groupSet.syncFromLms")
        useGroupsViewStore.getState().setSyncGroupSetTriggerId("connected")
      else if (operation !== "repo.listNamespace")
        useGroupsViewStore.getState().setConnectLmsGroupSetDialogOpen(true)
      const client = createRendererQueryClient()
      const container = window.document.createElement("div")
      window.document.body.appendChild(container)
      const root = createRoot(container as unknown as HTMLElement)
      t.after(async () => {
        await React.act(async () => {
          release.resolve(undefined)
          await controller.waitForIdle()
          root.unmount()
        })
        controller.dispose()
        client.clear()
        container.remove()
        await dom.uninstall()
      })
      let navigations = 0
      await React.act(async () => {
        root.render(
          <SessionControllerProvider controller={controller}>
            <WorkflowClientProvider value={controller.operations}>
              <RendererHostProvider value={{} as RendererHost}>
                <QueryClientProvider client={client}>
                  <nav>
                    <button type="button" onClick={() => navigations++}>
                      Home
                    </button>
                  </nav>
                  {operation === "repo.listNamespace" ? (
                    <CloneAllRepositoriesPanel
                      groupSetId="test"
                      operations={
                        {
                          activeGitConnection: git,
                          gitConnections: [git],
                          organization: "org",
                          cloneTargetDirectory: "/repos",
                        } as RepoOperations
                      }
                    />
                  ) : operation === "roster.importFromLms" ? (
                    <StudentSyncDialog />
                  ) : (
                    <ConnectLmsGroupSetDialog />
                  )}
                </QueryClientProvider>
              </RendererHostProvider>
            </WorkflowClientProvider>
          </SessionControllerProvider>,
        )
        await flush()
      })
      if (operation === "repo.listNamespace") {
        const search = [...window.document.querySelectorAll("button")].find(
          (button) => button.textContent === "Search",
        )
        assert.ok(search)
        await React.act(async () => {
          search.click()
          await flush()
        })
      }
      if (
        operation === "groupSet.fetchAvailableFromLms" ||
        operation === "groupSet.connectFromLms"
      ) {
        assert.equal(calls.includes("groupSet.fetchAvailableFromLms"), false)
        const load = [...window.document.querySelectorAll("button")].find(
          (button) => button.textContent === "Load group sets",
        )
        assert.ok(load)
        await React.act(async () => {
          load.click()
          await flush()
        })
      }
      if (
        operation !== "groupSet.fetchAvailableFromLms" &&
        operation !== "repo.listNamespace"
      ) {
        await React.act(async () => {
          await controller.waitForIdle()
          await flush()
        })
        const preview = [...window.document.querySelectorAll("button")].find(
          (button) => button.textContent === "Preview",
        )
        assert.ok(preview)
        assert.equal(preview.disabled, false)
        await React.act(async () => {
          preview.click()
          await flush()
        })
      }
      const signal = await entered.promise
      assert.equal(signal.aborted, false)
      const freeze = window.document.querySelector(
        "[data-session-input-frozen]",
      )
      assert.ok(freeze)
      if (operation !== "repo.listNamespace")
        assert.ok(window.document.querySelector('[role="dialog"]'))
      container
        .querySelector("nav button")
        ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
      assert.equal(navigations, 0)
      const cancel = [...window.document.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === closeControl,
      )
      assert.ok(cancel)
      assert.equal(cancel.getAttribute(sessionCancellationControl), operation)
      assert.equal(cancel.disabled, false)
      assert.equal(cancel.closest("fieldset[disabled]"), null)
      assert.equal(window.getComputedStyle(cancel).outlineWidth, "3px")
      for (const type of ["keydown", "keyup"]) {
        const event = new window.KeyboardEvent(type, {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
        cancel.dispatchEvent(event)
        assert.equal(event.defaultPrevented, false)
      }
      await React.act(async () => {
        cancel.click()
        await flush()
      })
      assert.equal(signal.aborted, true)
      assert.ok(window.document.querySelector("[data-session-input-frozen]"))
      assert.equal(window.document.querySelector('[role="dialog"]'), null)
      await React.act(async () => {
        release.reject(new Error("Request cancelled"))
        await controller.waitForIdle()
        await flush()
      })
      assert.equal(
        window.document.querySelector("[data-session-input-frozen]"),
        null,
      )
      assert.equal(controller.getSnapshot().transactions.admitted.size, 0)
      assert.equal(useCourseStore.getState().course, originalCourse)
      assert.equal(calls.filter((id) => id === operation).length, 1)
      if (operation === "repo.listNamespace") {
        assert.doesNotMatch(
          container.textContent,
          /Listing repositories|Request cancelled/,
        )
        assert.equal(
          container
            .querySelector("#clone-all-filter")
            ?.hasAttribute("disabled"),
          false,
        )
      } else {
        assert.equal(useGroupsViewStore.getState().rosterSyncDialogOpen, false)
        assert.equal(
          useGroupsViewStore.getState().connectLmsGroupSetDialogOpen,
          false,
        )
        assert.equal(useGroupsViewStore.getState().syncGroupSetTriggerId, null)
      }
      container
        .querySelector("nav button")
        ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }))
      assert.equal(navigations, 1)
    })
  }
}
