import type {
  AppError,
  UserFileRef,
  VerifyGitDraftInput,
  VerifyLmsDraftInput,
} from "@repo-edu/application-contract"
import {
  CommandOutcomeError,
  createCancelledAppError,
  isAppError,
} from "@repo-edu/application-contract"
import {
  normalizeUserAgent,
  resolveActiveGitConnection,
} from "@repo-edu/domain/connection"
import {
  validatePersistedAppCredentials,
  validatePersistedCourse,
} from "@repo-edu/domain/schemas"
import type { PersistedAppCredentials } from "@repo-edu/domain/settings"
import { courseSupportsLms, type PersistedCourse } from "@repo-edu/domain/types"
import type { UserFileText } from "@repo-edu/host-runtime-contract"
import type {
  GitConnectionDraft,
  GitProviderClient,
} from "@repo-edu/integrations-git-contract"
import type { LmsConnectionDraft } from "@repo-edu/integrations-lms-contract"
import { isGitEffectFailure } from "./command-outcomes.js"
import { createValidationAppError } from "./core.js"

export function toCancelledAppError() {
  return createCancelledAppError()
}

export function isSharedAppError(value: unknown): value is AppError {
  return isAppError(value)
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw toCancelledAppError()
  }
}

export function validateLoadedCourse(course: PersistedCourse): PersistedCourse {
  const validation = validatePersistedCourse(course)
  if (!validation.ok) {
    throw createValidationAppError(
      "Loaded course validation failed.",
      validation.issues,
    )
  }

  return validation.value
}

export function resolveCourseSnapshot(
  course: PersistedCourse,
): PersistedCourse {
  return validateLoadedCourse(course)
}

export function resolveAppCredentialsSnapshot(
  credentials: PersistedAppCredentials,
): PersistedAppCredentials {
  const validation = validatePersistedAppCredentials(credentials)
  if (!validation.ok) {
    throw createValidationAppError(
      "App credentials validation failed.",
      validation.issues,
    )
  }
  return validation.value
}

export function resolveLmsDraft(
  course: PersistedCourse,
  settings: PersistedAppCredentials,
): LmsConnectionDraft {
  if (!courseSupportsLms(course)) {
    throw createValidationAppError("LMS workflow requires an LMS course.", [
      {
        path: "course.backing",
        message: "Non-LMS-backed courses do not support LMS workflows.",
      },
    ])
  }

  if (course.lmsConnectionId === null) {
    throw {
      type: "not-found",
      message: "Course does not reference an LMS connection.",
      resource: "connection",
    } satisfies AppError
  }

  const connection = settings.lmsConnections.find(
    (candidate) => candidate.id === course.lmsConnectionId,
  )
  if (connection === undefined) {
    throw {
      type: "not-found",
      message: `LMS connection '${course.lmsConnectionId}' was not found.`,
      resource: "connection",
    } satisfies AppError
  }

  return {
    provider: connection.provider,
    baseUrl: connection.baseUrl,
    token: connection.token,
    userAgent: normalizeUserAgent(connection.userAgent),
  }
}

export function resolveGitDraft(
  settings: PersistedAppCredentials,
): GitConnectionDraft | null {
  const connection = resolveActiveGitConnection(
    settings.gitConnections,
    settings.activeGitConnectionId,
  )
  if (connection === null) {
    return null
  }

  return {
    provider: connection.provider,
    baseUrl: connection.baseUrl,
    token: connection.token,
    userAgent: normalizeUserAgent(connection.userAgent),
  }
}

export function normalizeProviderError(
  error: unknown,
  provider:
    | VerifyLmsDraftInput["provider"]
    | VerifyGitDraftInput["provider"]
    | "git",
  operation: string,
): AppError {
  if (error instanceof CommandOutcomeError) throw error
  if (isSharedAppError(error)) {
    return error
  }

  if (
    (error instanceof DOMException && error.name === "AbortError") ||
    (isGitEffectFailure(error) && error.disposition === "stopped")
  ) {
    return toCancelledAppError()
  }

  return {
    type: "provider",
    message: error instanceof Error ? error.message : String(error),
    provider,
    operation,
    retryable: true,
  }
}

export type VerifyGitUsernamesOnlyClient = Pick<
  GitProviderClient,
  "verifyGitUsernames"
>

export type ReadWriteUserFilePort = {
  readText(reference: UserFileRef, signal?: AbortSignal): Promise<UserFileText>
  writeText(
    reference: UserFileRef,
    text: string,
    signal?: AbortSignal,
  ): Promise<{
    displayName: string
    mediaType: string
    byteLength: number
    savedAt: string
  }>
}
