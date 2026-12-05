import {
  type AnalysisDiscoverReposResult,
  isAppError,
  type WorkflowClient,
} from "@repo-edu/application-contract"
import {
  type ActiveTab,
  activeCourseIdFromSurface,
  activeSurfaceEquals,
  activeSurfaceRecentSubmission,
  type PersistedActiveSurface,
} from "@repo-edu/domain/active-surface"
import { ensureSystemGroupSets } from "@repo-edu/domain/group-set"
import {
  type CourseSummary,
  courseHasRoster,
  type PersistedCourse,
} from "@repo-edu/domain/types"
import { useCourseStore } from "../stores/course-store.js"
import {
  resolveSupportedActiveTab,
  surfaceTabBacking,
} from "../utils/course-navigation.js"
import { getErrorMessage } from "../utils/error-message.js"
import type { PreferenceEvent } from "./preferences-reducer.js"
import type { SessionPersistence } from "./session-persistence.js"
import {
  type CourseLoadStatus,
  emptyCourseLoadStatus,
  type SessionControllerSnapshot,
  type SessionReducerEvent,
} from "./session-reducer.js"
import type { SessionTransactionScope } from "./session-surface-transactions.js"
import type { ControllerWorkflowId } from "./workflow-types.js"

type PreparedSurfaceCommit = {
  surface: PersistedActiveSurface
  tab: ActiveTab
  courseLoadStatus: CourseLoadStatus
  courseId: string | null
  loadedCourse: PersistedCourse | null
}

type EnterSurfaceOptions = {
  preferredTab?: ActiveTab
  preloadedCourse?: PersistedCourse
}

type SurfaceCommitOptions = {
  preferenceEvents?: readonly PreferenceEvent[]
  courses?: readonly CourseSummary[]
  effect?: () => void
}

/** What a surface or course body reads and changes in the session whose turn
 * it runs in. SessionController supplies it and keeps the snapshot. */
export type SessionBodyContext = {
  getSnapshot: () => SessionControllerSnapshot
  dispatch: (event: SessionReducerEvent, effect?: () => void) => boolean
  persistence: SessionPersistence
  workflowClient: WorkflowClient<ControllerWorkflowId>
}

function runningTurnId(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
): number {
  const turnId = context.getSnapshot().transactions.runningTurnId
  if (!scope.canContinue() || turnId === null) {
    throw new Error("The session transaction is no longer running.")
  }
  return turnId
}

export function failCommand(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  error: unknown,
  fallback: string,
  courseLoadStatus?: CourseLoadStatus,
): void {
  context.dispatch({
    type: "command-failed",
    turnId: runningTurnId(context, scope),
    message: getErrorMessage(error, fallback),
    courseLoadStatus,
  })
}

export async function reconcileDiscovery(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  surface: PersistedActiveSurface,
  folder: string,
  result: AnalysisDiscoverReposResult,
): Promise<PersistedActiveSurface | null> {
  if (!scope.canContinue()) return null
  if (
    !activeSurfaceEquals(
      surface,
      context.getSnapshot().settings.preferences.activeSurface,
    )
  )
    return null
  const path = result.repos[0]?.path
  if (result.repos.length !== 1 || path === undefined) return null
  if (
    !folder.replaceAll("\\", "/").startsWith(`${path.replaceAll("\\", "/")}/`)
  )
    return null
  if (surface.kind === "folder") {
    if (surface.path !== folder) return null
    const target = { kind: "folder", path } as const
    return (await enterSurface(context, scope, target)) ? target : null
  }
  const courseId = activeCourseIdFromSurface(surface)
  const state = useCourseStore.getState()
  if (
    courseId !== null &&
    state.course?.id === courseId &&
    state.course.searchFolder === folder
  )
    state.setSearchFolder(path)
  return null
}

export async function enterSurface(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  surface: PersistedActiveSurface,
  options: EnterSurfaceOptions = {},
): Promise<boolean> {
  const currentSurface =
    context.getSnapshot().settings.preferences.activeSurface
  if (activeSurfaceEquals(currentSurface, surface)) return true
  const previous = context.getSnapshot().courseLoadStatus
  try {
    if (
      !context.dispatch({
        type: "surface-start",
        turnId: runningTurnId(context, scope),
        surface,
      })
    )
      throw new Error(
        "The current operation cannot start a surface transition.",
      )
    const currentCourseId = activeCourseIdFromSurface(
      context.getSnapshot().settings.preferences.activeSurface,
    )
    const nextCourseId = activeCourseIdFromSurface(surface)
    if (currentCourseId !== null && currentCourseId !== nextCourseId)
      await context.persistence.flushActive(scope)
    const commit = await prepareSurfaceCommit(context, scope, surface, options)
    return commitSurface(context, scope, commit, {
      preferenceEvents: recentContributions(commit.surface),
    })
  } catch (error) {
    failCommand(context, scope, error, "Could not activate surface.", previous)
    return false
  }
}

export async function prepareSurfaceCommit(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  surface: PersistedActiveSurface,
  options: EnterSurfaceOptions = {},
): Promise<PreparedSurfaceCommit> {
  const courseId = activeCourseIdFromSurface(surface)
  if (courseId === null) {
    return {
      surface,
      tab: resolveSupportedActiveTab(
        options.preferredTab ??
          context.getSnapshot().settings.preferences.activeTab,
        surfaceTabBacking(surface, undefined),
      ),
      courseLoadStatus: emptyCourseLoadStatus,
      courseId: null,
      loadedCourse: null,
    }
  }
  const existingCourse = useCourseStore.getState().course
  let backing = existingCourse?.id === courseId ? existingCourse.backing : null
  let loadedCourse: PersistedCourse | null = null
  if (existingCourse?.id !== courseId) {
    if (options.preloadedCourse?.id === courseId) {
      loadedCourse = normalizeLoadedCourse(options.preloadedCourse)
    } else {
      context.dispatch({
        type: "set-course-load-status",
        turnId: runningTurnId(context, scope),
        status: { state: "loading", message: null },
      })
      loadedCourse = normalizeLoadedCourse(
        await context.persistence.loadCourse(courseId),
      )
    }
    backing = loadedCourse.backing
  }
  if (!scope.canContinue())
    throw new Error("The surface transaction can no longer continue.")
  return {
    surface,
    tab: resolveSupportedActiveTab(
      options.preferredTab ??
        context.getSnapshot().settings.preferences.activeTab,
      surfaceTabBacking(surface, backing ?? undefined),
    ),
    courseLoadStatus: { state: "loaded", message: null },
    courseId,
    loadedCourse,
  }
}

export async function prepareBootstrapSurfaceCommit(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  surface: PersistedActiveSurface,
  preferredTab: ActiveTab,
): Promise<PreparedSurfaceCommit> {
  try {
    return await prepareSurfaceCommit(context, scope, surface, {
      preferredTab,
    })
  } catch (error) {
    if (
      activeCourseIdFromSurface(surface) !== null &&
      isMissingCourseError(error)
    ) {
      return await prepareSurfaceCommit(
        context,
        scope,
        { kind: "home" },
        { preferredTab },
      )
    }
    throw error
  }
}

export async function prepareDeletedCourseFallback(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  fallbackSurface: PersistedActiveSurface,
): Promise<PreparedSurfaceCommit> {
  try {
    return await prepareSurfaceCommit(context, scope, fallbackSurface)
  } catch {
    return await prepareSurfaceCommit(context, scope, { kind: "home" })
  }
}

export function commitSurface(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  commit: PreparedSurfaceCommit,
  { preferenceEvents = [], courses, effect }: SurfaceCommitOptions = {},
): boolean {
  const turnId = runningTurnId(context, scope)
  return context.dispatch(
    {
      type: "surface-commit",
      turnId,
      surface: commit.surface,
      tab: commit.tab,
      courseLoadStatus: commit.courseLoadStatus,
      preferenceEvents,
      courses,
    },
    () => {
      if (commit.courseId === null) context.persistence.clearCourse()
      else
        context.persistence.installCourse(commit.courseId, commit.loadedCourse)
      effect?.()
    },
  )
}

function recentContributions(
  surface: PersistedActiveSurface,
): PreferenceEvent[] {
  if (surface.kind === "folder")
    return [{ type: "push-recent-folder", path: surface.path }]
  if (surface.kind !== "submission") return []
  const recent = activeSurfaceRecentSubmission(surface)
  return recent === null ? [] : [{ type: "push-recent-submission", recent }]
}

function normalizeLoadedCourse(course: PersistedCourse): PersistedCourse {
  if (!courseHasRoster(course)) return course
  const normalized = structuredClone(course) as PersistedCourse
  const result = ensureSystemGroupSets(
    normalized.roster,
    normalized.idSequences,
  )
  return { ...normalized, idSequences: result.idSequences }
}

function isMissingCourseError(error: unknown): boolean {
  return (
    isAppError(error) &&
    error.type === "not-found" &&
    error.resource === "course"
  )
}
