import type {
  AppSettingsLoadResult,
  WorkflowClient,
} from "@repo-edu/application-contract"
import { resolveActiveGitConnection } from "@repo-edu/domain/connection"
import type { PersistedAppCredentials } from "@repo-edu/domain/settings"
import type { Assignment, PersistedCourse } from "@repo-edu/domain/types"
import type { Command } from "commander"

export type CliOutput = {
  writeOut: (text: string) => void
  writeErr: (text: string) => void
  setExitCode: (code: number) => void
}

export function emitCommandError(output: CliOutput, message: string): void {
  output.writeErr(`${message}\n`)
  output.setExitCode(1)
}

export function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message
  }

  return String(error)
}

// The command line reads settings without repair, so its load result never
// carries recovery entries and nothing here reports them.
export function loadAppSettings(
  workflowClient: WorkflowClient,
): Promise<AppSettingsLoadResult> {
  return workflowClient.run("settings.loadApp", undefined)
}

export async function loadSelectedCourse(
  command: Command,
  workflowClient: WorkflowClient,
): Promise<{
  selectedCourseId: string
  settings: AppSettingsLoadResult
  course: PersistedCourse
}> {
  const options = command.optsWithGlobals() as { course?: unknown }
  if (typeof options.course !== "string" || options.course.length === 0) {
    throw new Error("This command requires --course <id>.")
  }
  const selectedCourseId = options.course
  const course = await workflowClient.run("course.load", {
    courseId: selectedCourseId,
  })
  const settings = await loadAppSettings(workflowClient)

  return {
    selectedCourseId,
    settings,
    course,
  }
}

export function resolveAssignmentFromCourse(
  course: PersistedCourse,
  assignmentKey: string,
): Assignment | null {
  const normalized = assignmentKey.trim().toLowerCase()
  const matches = course.roster.assignments.filter(
    (assignment) =>
      assignment.id.toLowerCase() === normalized ||
      assignment.name.toLowerCase() === normalized,
  )

  if (matches.length === 0) {
    return null
  }

  if (matches.length === 1) {
    return matches[0]
  }

  const matchedLabels = matches
    .map((assignment) => `'${assignment.name}' (${assignment.id})`)
    .join(", ")
  throw new Error(
    `Assignment '${assignmentKey}' is ambiguous in course '${course.id}': matches ${matchedLabels}.`,
  )
}

export function requireLmsConnection(
  course: PersistedCourse,
  credentials: PersistedAppCredentials,
) {
  if (course.lmsConnectionId === null) {
    throw new Error("Selected course does not reference an LMS connection.")
  }

  const connection = credentials.lmsConnections.find(
    (candidate) => candidate.id === course.lmsConnectionId,
  )

  if (!connection) {
    throw new Error(
      `LMS connection '${course.lmsConnectionId}' was not found in app settings.`,
    )
  }

  return connection
}

export function requireGitConnection(credentials: PersistedAppCredentials) {
  const connection = resolveActiveGitConnection(
    credentials.gitConnections,
    credentials.activeGitConnectionId,
  )
  if (connection === null) {
    throw new Error("No Git connection is configured in settings.")
  }
  return connection
}
