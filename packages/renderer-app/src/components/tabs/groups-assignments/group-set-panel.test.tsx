import assert from "node:assert/strict"
import { it, type TestContext } from "node:test"
import type {
  RepositoryBatchInput,
  RepositoryCloneResult,
  WorkflowId,
} from "@repo-edu/application-contract"
import type { PersistedCourse } from "@repo-edu/domain/types"
import type { RendererHost } from "@repo-edu/renderer-host-contract"
import { TooltipProvider } from "@repo-edu/ui"
import { QueryClientProvider } from "@tanstack/react-query"
import { Window } from "happy-dom"
import { act } from "react"
import {
  makeCourse,
  makeSettings,
  resetStores,
  startController,
  workflowClient,
} from "../../../__tests__/session-controller.test-support.js"
import { createRendererQueryClient } from "../../../analysis/analysis-query-client.js"
import { RendererHostProvider } from "../../../contexts/renderer-host.js"
import { WorkflowClientProvider } from "../../../contexts/workflow-client.js"
import { SessionControllerProvider } from "../../../session/session-controller-context.js"
import { useCourseStore } from "../../../stores/course-store.js"
import { useGroupsViewStore } from "../../../stores/groups-view-store.js"

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function mountGroupSetPanel(
  t: TestContext,
  options: {
    course: PersistedCourse
    groupSetId: string
    onClone?: (input: RepositoryBatchInput) => RepositoryCloneResult
  },
) {
  resetStores()
  const window = new Window()
  const globals = {
    window,
    document: window.document,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    HTMLFormElement: window.HTMLFormElement,
    Node: window.Node,
    ResizeObserver: window.ResizeObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previousDescriptors = Object.fromEntries(
    Object.keys(globals).map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  }
  const { createRoot } = await import("react-dom/client")
  const { GroupSetPanel } = await import("./GroupSetPanel.js")
  const cloneInputs: RepositoryBatchInput[] = []
  const controller = startController({
    workflowClient: workflowClient(async (id: WorkflowId, input: unknown) => {
      if (id === "settings.loadApp") {
        return makeSettings({
          activeSurface: { kind: "course", courseId: options.course.id },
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
      }
      if (id === "course.list") return [options.course]
      if (id === "course.load") return options.course
      if (id === "course.save") {
        const course = input as PersistedCourse
        return {
          revision: course.revision + 1,
          updatedAt: "2026-09-12T00:00:00.000Z",
        }
      }
      if (id === "settings.savePreferences") return undefined
      if (id === "repo.clone") {
        const batch = input as RepositoryBatchInput
        cloneInputs.push(batch)
        return (
          options.onClone?.(batch) ?? {
            repositoriesPlanned: 1,
            repositoriesCloned: 1,
            repositoriesFailed: 0,
            recordedRepositories: {},
            completedAt: "2026-09-12T00:00:00.000Z",
          }
        )
      }
      assert.fail(id)
    }),
  })
  await controller.waitForIdle()
  const queryClient = createRendererQueryClient()
  const container = window.document.createElement(
    "div",
  ) as unknown as HTMLElement
  window.document.body.appendChild(container as never)
  const root = createRoot(container)
  const renderPanel = (groupSetId = options.groupSetId) =>
    root.render(
      <SessionControllerProvider controller={controller}>
        <WorkflowClientProvider value={controller.operations}>
          <RendererHostProvider value={{} as RendererHost}>
            <QueryClientProvider client={queryClient}>
              <TooltipProvider>
                <GroupSetPanel groupSetId={groupSetId} />
              </TooltipProvider>
            </QueryClientProvider>
          </RendererHostProvider>
        </WorkflowClientProvider>
      </SessionControllerProvider>,
    )
  t.after(async () => {
    await act(async () => root.unmount())
    controller.dispose()
    queryClient.clear()
    await window.happyDOM.close()
    for (const [key, descriptor] of Object.entries(previousDescriptors)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  await act(async () => {
    renderPanel()
    await flush()
  })
  return {
    container,
    controller,
    cloneInputs,
    renderPanel,
  }
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === text,
  )
  assert.ok(button, `Expected button with text "${text}"`)
  return button as HTMLButtonElement
}

function findButtons(
  container: HTMLElement,
  text: string,
): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll("button")).filter(
    (item) => item.textContent?.trim() === text,
  ) as HTMLButtonElement[]
}

it("keeps the selected assignment for operations when the template omits {assignment} and displays failed counts", async (t) => {
  const course = makeCourse("course-1")
  course.idSequences = {
    nextGroupSeq: 10,
    nextGroupSetSeq: 10,
    nextMemberSeq: 10,
    nextAssignmentSeq: 10,
    nextTeamSeq: 10,
  }
  course.organization = "school-org"
  course.repositoryCloneTargetDirectory = "/tmp/repos"
  course.roster.students = [
    {
      id: "m_0001",
      name: "Ada Lovelace",
      email: "ada@example.edu",
      studentNumber: null,
      gitUsername: "ada",
      gitUsernameStatus: "valid",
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
      id: "g_0001",
      name: "Team A",
      memberIds: ["m_0001"],
      origin: "local",
      lmsGroupId: null,
    },
  ]
  course.roster.groupSets = [
    {
      id: "gs_0001",
      name: "Labs",
      nameMode: "named",
      groupIds: ["g_0001"],
      connection: null,
      repoNameTemplate: "{assignment}-{group}",
      columnVisibility: {},
      columnSizing: {},
    },
  ]
  course.roster.assignments = [
    {
      id: "as_0001",
      name: "Lab 1",
      groupSetId: "gs_0001",
      repositories: {},
    },
    {
      id: "as_0002",
      name: "Lab 2",
      groupSetId: "gs_0001",
      repositories: {},
    },
  ]

  const { container, controller, cloneInputs } = await mountGroupSetPanel(t, {
    course,
    groupSetId: "gs_0001",
    onClone: () => ({
      repositoriesPlanned: 2,
      repositoriesCloned: 1,
      repositoriesFailed: 1,
      recordedRepositories: {},
      completedAt: "2026-09-12T12:00:00.000Z",
    }),
  })

  // Select the second assignment, then remove {assignment} from the template.
  await act(async () => {
    findButton(container, "Lab 2").click()
    await flush()
  })
  await act(async () => {
    findButton(container, "assignment").click()
    await flush()
  })
  assert.equal(
    useCourseStore.getState().course?.roster.groupSets[0]?.repoNameTemplate,
    "{group}",
  )

  // Open Clone Repos and run it; the second assignment must stay selected.
  await act(async () => {
    findButton(container, "Clone Repos").click()
    await flush()
  })
  const cloneButtons = findButtons(container, "Clone Repos")
  assert.equal(cloneButtons.length, 2)
  await act(async () => {
    cloneButtons[1].click()
    await flush()
  })
  await act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(cloneInputs.length, 1)
  assert.equal(cloneInputs[0]?.assignmentId, "as_0002")
  assert.match(container.textContent, /1 repository cloned \(1 failed\)/)

  // Switching selection while {assignment} is absent still updates the target.
  await act(async () => {
    findButton(container, "Lab 1").click()
    await flush()
  })
  await act(async () => {
    findButtons(container, "Clone Repos")[1].click()
    await flush()
  })
  await act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(cloneInputs.length, 2)
  assert.equal(cloneInputs[1]?.assignmentId, "as_0001")

  // A stale stored selection falls back to the first assignment.
  await act(async () => {
    useGroupsViewStore.getState().setSelectedAssignmentId("gs_0001", "stale_id")
    await flush()
  })
  await act(async () => {
    findButtons(container, "Clone Repos")[1].click()
    await flush()
  })
  await act(async () => {
    await controller.waitForIdle()
    await flush()
  })
  assert.equal(cloneInputs.length, 3)
  assert.equal(cloneInputs[2]?.assignmentId, "as_0001")
})

it("keeps operation controls and assignment controls visible when a group set has no groups", async (t) => {
  const course = makeCourse("course-empty")
  course.idSequences = {
    nextGroupSeq: 10,
    nextGroupSetSeq: 10,
    nextMemberSeq: 10,
    nextAssignmentSeq: 10,
    nextTeamSeq: 10,
  }
  course.organization = "school-org"
  course.roster.groupSets = [
    {
      id: "gs_editable",
      name: "Empty Local",
      nameMode: "named",
      groupIds: [],
      connection: null,
      repoNameTemplate: null,
      columnVisibility: {},
      columnSizing: {},
    },
    {
      id: "gs_staff",
      name: "Staff",
      nameMode: "named",
      groupIds: [],
      connection: { kind: "system", systemType: "staff" },
      repoNameTemplate: null,
      columnVisibility: {},
      columnSizing: {},
    },
    {
      id: "gs_unnamed",
      name: "RepoBee",
      nameMode: "unnamed",
      teams: [],
      connection: {
        kind: "import",
        sourceFilename: "teams.txt",
        sourcePath: null,
        lastUpdated: "2026-09-12T00:00:00.000Z",
      },
      repoNameTemplate: null,
      columnVisibility: {},
      columnSizing: {},
    },
  ]
  course.roster.assignments = [
    {
      id: "as_editable",
      name: "HW 1",
      groupSetId: "gs_editable",
      repositories: {},
    },
    {
      id: "as_staff",
      name: "Staff Task",
      groupSetId: "gs_staff",
      repositories: {},
    },
    {
      id: "as_unnamed",
      name: "Lab 1",
      groupSetId: "gs_unnamed",
      repositories: {},
    },
  ]

  const { container, renderPanel } = await mountGroupSetPanel(t, {
    course,
    groupSetId: "gs_editable",
  })

  // Editable empty set: keeps operation controls, template, assignment controls, and one Add Group button.
  assert.ok(findButton(container, "Create Repos"))
  assert.ok(findButton(container, "Update Repos"))
  assert.ok(findButton(container, "Clone Repos"))
  assert.ok(findButton(container, "Clone All"))
  assert.match(container.textContent, /Repo name:/)
  assert.match(container.textContent, /Assignments:/)
  assert.match(container.textContent, /HW 1/)
  assert.ok(
    container.querySelector('button[aria-label="Actions for HW 1"]'),
    "Expected assignment actions trigger to remain available",
  )
  assert.match(container.textContent, /No groups in this set\./)
  assert.equal(findButtons(container, "Add Group").length, 1)
  assert.equal(findButton(container, "Add Group").disabled, false)
  assert.equal(container.querySelector("table"), null)
  assert.equal(findButtons(container, "# Filter").length, 0)
  assert.equal(findButtons(container, "Columns").length, 0)

  // Add Group honours the disabled state during an active group set operation.
  await act(async () => {
    useGroupsViewStore
      .getState()
      .setGroupSetOperation({ kind: "sync", groupSetId: "gs_editable" })
    await flush()
  })
  assert.equal(findButton(container, "Add Group").disabled, true)
  await act(async () => {
    useGroupsViewStore.getState().setGroupSetOperation(null)
    await flush()
  })

  // Clone All remains accessible in an empty set.
  await act(async () => {
    findButton(container, "Clone All").click()
    await flush()
  })
  assert.match(container.textContent, /Press Search to list repositories/)

  // Read-only Staff set with no groups: keeps controls and assignment actions, omits Add Group.
  await act(async () => {
    renderPanel("gs_staff")
    await flush()
  })
  assert.ok(findButton(container, "Clone All"))
  assert.match(container.textContent, /Staff Task/)
  assert.ok(
    container.querySelector('button[aria-label="Actions for Staff Task"]'),
  )
  assert.match(container.textContent, /No groups in this set\./)
  assert.equal(findButtons(container, "Add Group").length, 0)

  // Empty unnamed set: keeps controls and assignment actions, shows teams empty message, omits Add Group.
  await act(async () => {
    renderPanel("gs_unnamed")
    await flush()
  })
  assert.ok(findButton(container, "Clone All"))
  assert.match(container.textContent, /Lab 1/)
  assert.ok(container.querySelector('button[aria-label="Actions for Lab 1"]'))
  assert.match(container.textContent, /No teams in this set\./)
  assert.equal(findButtons(container, "Add Group").length, 0)
})
