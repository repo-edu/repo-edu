import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { WorkflowClient } from "@repo-edu/application-contract"
import {
  defaultAppSettings,
  type PersistedAppSettings,
  splitAppSettings,
} from "@repo-edu/domain/settings"
import type { PersistedCourse } from "@repo-edu/domain/types"
import { createCourseStore } from "@repo-edu/host-node"
import { createChildProcessLifetimeController } from "@repo-edu/host-node/child-process-lifetime"
import {
  applyFixtureSourceOverlay,
  type FixtureSource,
  getFixture,
} from "@repo-edu/test-fixtures"
import { createProgram } from "../cli.js"
import { createCliWorkflowClient } from "../workflow-runtime.js"

export async function runCli(
  args: string[],
  options: { storageRoot: string } | { workflowClient: WorkflowClient },
): Promise<{
  exitCode: number
  stdout: string
  stderr: string
}> {
  // This caller owns the controller it passes and stops it below. The program
  // never composes a workflow client of its own, so the root and controller
  // reach the runtime only through this thunk.
  const childProcessLifetimeController = createChildProcessLifetimeController({
    diagnosticSink() {},
    warnUnconfirmedTree(error): never {
      throw error
    },
  })
  const result = { exitCode: 0, stdout: "", stderr: "" }
  const program = createProgram({
    output: {
      writeOut: (text) => {
        result.stdout += text
      },
      writeErr: (text) => {
        result.stderr += text
      },
      setExitCode: (code) => {
        result.exitCode = code
      },
    },
    createWorkflowClient: () =>
      "workflowClient" in options
        ? options.workflowClient
        : createCliWorkflowClient({
            childProcessLifetimeController,
            storageRoot: options.storageRoot,
          }),
  })
  program.exitOverride((error) => {
    result.exitCode = error.exitCode
    throw error
  })

  try {
    await program.parseAsync(["node", "redu", ...args])
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (typeof code !== "string" || !code.startsWith("commander.")) {
      throw error
    }
  } finally {
    await childProcessLifetimeController.stopAndConfirm()
  }

  return result
}

export function makeProfile(): PersistedCourse {
  return {
    kind: "repo-edu.course.v1",
    backing: "lms",
    revision: 0,
    id: "seed-course",
    displayName: "Seed Course",
    lmsConnectionId: null,
    organization: null,
    lmsCourseId: "course-1",
    idSequences: {
      nextGroupSeq: 3,
      nextGroupSetSeq: 2,
      nextMemberSeq: 2,
      nextAssignmentSeq: 2,
      nextTeamSeq: 1,
    },
    roster: {
      connection: null,
      students: [
        {
          id: "m_0001",
          name: "Ada Lovelace",
          email: "",
          studentNumber: "1001",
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
      ],
      staff: [],
      groups: [
        {
          id: "g_0001",
          name: "Alpha",
          memberIds: [],
          origin: "local",
          lmsGroupId: null,
        },
        {
          id: "g_0002",
          name: "Beta",
          memberIds: ["m_0001"],
          origin: "local",
          lmsGroupId: null,
        },
      ],
      groupSets: [
        {
          id: "gs_0001",
          name: "Projects",
          nameMode: "named",
          groupIds: ["g_0001", "g_0002"],
          connection: null,
          repoNameTemplate: null,
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [
        {
          id: "a1",
          name: "Project 1",
          groupSetId: "gs_0001",
          repositories: {},
        },
      ],
    },
    repositoryTemplate: null,
    searchFolder: null,
    analysisInputs: {},
    updatedAt: "2026-03-04T10:00:00Z",
  }
}

export function makeSettings(
  activeCourseId: string | null,
): PersistedAppSettings {
  return {
    ...defaultAppSettings,
    activeSurface:
      activeCourseId === null
        ? { kind: "home" }
        : { kind: "course", courseId: activeCourseId },
    activeTab: "roster",
  }
}

function cloneValue<TValue>(value: TValue): TValue {
  if (typeof structuredClone === "function") {
    return structuredClone(value)
  }
  return JSON.parse(JSON.stringify(value)) as TValue
}

export function makeFixtureSeed(options?: {
  tier?: "small" | "medium"
  preset?: "shared-teams" | "task-groups"
  source?: FixtureSource
}): { course: PersistedCourse; settings: PersistedAppSettings } {
  const tier = options?.tier ?? "small"
  const preset = options?.preset ?? "shared-teams"
  const fixture = getFixture({ tier, preset })
  const course = cloneValue(fixture.course)
  const settings = cloneValue(fixture.settings)

  if (options?.source) {
    const courseId = course.lmsCourseId ?? `course-${tier}-${preset}`
    applyFixtureSourceOverlay(course, settings, options.source, courseId)
  }

  return { course, settings }
}

export async function seedCliDataDirectory(
  rootDirectory: string,
  options?: {
    course?: PersistedCourse
    settings?: PersistedAppSettings
  },
): Promise<void> {
  if (options?.course) {
    await createCourseStore(rootDirectory).saveCourse({
      ...options.course,
      revision: 0,
    })
  }

  if (options?.settings) {
    const settingsDirectory = join(rootDirectory, "settings")
    const sections = splitAppSettings(options.settings)
    await mkdir(settingsDirectory, { recursive: true })
    await writeFile(
      join(settingsDirectory, "credentials.json"),
      JSON.stringify(sections.credentials, null, 2),
      "utf8",
    )
    await writeFile(
      join(settingsDirectory, "preferences.json"),
      JSON.stringify(sections.preferences, null, 2),
      "utf8",
    )
  }
}

export async function withTempCliDataDirectory(
  run: (rootDirectory: string) => Promise<void>,
): Promise<void> {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "repo-edu-cli-"))

  try {
    await run(temporaryRoot)
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true })
  }
}
