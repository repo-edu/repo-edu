import {
  type ActiveTab,
  activeCourseIdFromSurface,
  type PersistedActiveSurface,
} from "@repo-edu/domain/active-surface"
import {
  type CourseBacking,
  type CourseSummary,
  createBlankCourse,
  type PersistedCourse,
} from "@repo-edu/domain/types"
import { useCourseStore } from "../stores/course-store.js"
import { generateCourseId } from "../utils/nanoid.js"
import {
  courseSummary,
  patchCourseSummary,
  resolveActiveSurfaceRedirectForCourses,
  surfaceAfterDelete,
} from "./course-list.js"
import {
  commitSurface,
  failCommand,
  prepareDeletedCourseFallback,
  prepareSurfaceCommit,
  type SessionBodyContext,
} from "./session-surface-bodies.js"
import type { SessionTransactionScope } from "./session-surface-transactions.js"
import { publishCourseRemoval } from "./source-lifecycle-events.js"

export type CreateCourseInput = {
  backing: CourseBacking
  displayName: string
  lmsConnectionId?: string | null
  lmsCourseId?: string | null
}

function initialTabForBacking(backing: CourseBacking): ActiveTab {
  return backing === "lms" ? "roster" : "groups-assignments"
}

function listCourses(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
): Promise<readonly CourseSummary[]> {
  return scope.required(() =>
    context.workflowClient.run("course.list", undefined),
  )
}

export async function refreshCoursesBody(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
): Promise<void> {
  await context.persistence.flushActive(scope)
  const courses = await listCourses(context, scope)
  if (!scope.canContinue()) return
  const current = context.getSnapshot().settings.preferences.activeSurface
  const courseId = activeCourseIdFromSurface(current)
  const missing =
    courseId !== null && !courses.some((course) => course.id === courseId)
  const target =
    resolveActiveSurfaceRedirectForCourses(current, courses)?.surface ?? current
  const commit = missing
    ? await prepareDeletedCourseFallback(context, scope, target)
    : await prepareSurfaceCommit(context, scope, target)
  commitSurface(context, scope, commit, {
    courses,
    effect: missing ? () => publishCourseRemoval(courseId) : undefined,
  })
}

/** Lands the next course and the new listing in one commit. The next course
 * comes from the list the delete dialog read, because `course.list` may
 * order the courses differently. A failed listing still closes the deleted
 * course, so its worker cannot save it again. */
async function leaveDeletedActiveCourse(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  courseId: string,
): Promise<void> {
  const fallback = surfaceAfterDelete(context.getSnapshot().courses, courseId)
  let courses: readonly CourseSummary[] | undefined
  try {
    courses = await listCourses(context, scope)
  } finally {
    if (scope.canContinue())
      commitSurface(
        context,
        scope,
        await prepareDeletedCourseFallback(context, scope, fallback),
        { courses, effect: () => publishCourseRemoval(courseId) },
      )
  }
}

export async function createCourseBody(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  input: CreateCourseInput,
  targetSurface: PersistedActiveSurface & { kind: "course" },
): Promise<PersistedCourse> {
  const draft = createBlankCourse(
    targetSurface.courseId,
    new Date().toISOString(),
    {
      backing: input.backing,
      displayName: input.displayName,
      lmsConnectionId:
        input.backing === "lms" ? (input.lmsConnectionId ?? null) : null,
      lmsCourseId: input.backing === "lms" ? (input.lmsCourseId ?? null) : null,
    },
  )
  const previous = context.getSnapshot().courseLoadStatus
  try {
    if (
      activeCourseIdFromSurface(
        context.getSnapshot().settings.preferences.activeSurface,
      ) !== null
    ) {
      await context.persistence.flushActive(scope)
    }
    const stamp = await context.persistence.saveDetached(scope, draft)
    const stampedDraft = {
      ...draft,
      revision: stamp.revision,
      updatedAt: stamp.updatedAt,
    }
    const commit = await prepareSurfaceCommit(context, scope, targetSurface, {
      preferredTab: initialTabForBacking(stampedDraft.backing),
      preloadedCourse: stampedDraft,
    })
    if (
      !commitSurface(context, scope, commit, {
        preferenceEvents: [
          {
            type: "set-last-used-course-backing",
            backing: stampedDraft.backing,
          },
        ],
        courses: patchCourseSummary(
          context.getSnapshot().courses,
          courseSummary(stampedDraft),
        ),
      })
    )
      throw new Error(
        `Course "${stampedDraft.displayName}" was created but could not be opened.`,
      )
    return stampedDraft
  } catch (error) {
    failCommand(context, scope, error, "Could not create course.", previous)
    throw error
  }
}

export async function duplicateCourseBody(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  sourceId: string,
  displayName: string,
): Promise<PersistedCourse> {
  const source = await resolveDetachedCourseSource(context, scope, sourceId)
  const duplicate = createBlankCourse(
    generateCourseId(),
    new Date().toISOString(),
    {
      backing: source.backing,
      displayName,
      lmsConnectionId: source.lmsConnectionId,
      organization: source.organization,
      lmsCourseId: source.lmsCourseId,
      repositoryTemplate: source.repositoryTemplate,
      searchFolder: source.searchFolder,
      analysisInputs: { ...source.analysisInputs },
    },
  )
  await context.persistence.saveDetached(scope, duplicate)
  await refreshCoursesBody(context, scope)
  return duplicate
}

export async function renameCourseBody(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  courseId: string,
  displayName: string,
): Promise<void> {
  const trimmedDisplayName = displayName.trim()
  if (!trimmedDisplayName) return
  const activeCourse = useCourseStore.getState().course
  if (
    activeCourse?.id === courseId &&
    activeCourseIdFromSurface(
      context.getSnapshot().settings.preferences.activeSurface,
    ) === courseId
  ) {
    if (activeCourse.displayName === trimmedDisplayName) return
    useCourseStore.getState().setDisplayName(trimmedDisplayName)
  } else {
    const course = await context.persistence.loadCourse(courseId)
    await context.persistence.saveDetached(scope, {
      ...course,
      displayName: trimmedDisplayName,
    })
  }
  await refreshCoursesBody(context, scope)
}

export async function deleteCourseBody(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  courseId: string,
): Promise<void> {
  const deletesActiveCourse =
    activeCourseIdFromSurface(
      context.getSnapshot().settings.preferences.activeSurface,
    ) === courseId
  if (!deletesActiveCourse) {
    await context.persistence.deleteDetached(scope, courseId)
    publishCourseRemoval(courseId)
    await refreshCoursesBody(context, scope)
    return
  }
  try {
    await context.persistence.flushActive(scope)
    await context.persistence.deleteDetached(scope, courseId)
    await leaveDeletedActiveCourse(context, scope, courseId)
  } catch (error) {
    failCommand(context, scope, error, "Could not delete course.")
    throw error
  }
}

function resolveDetachedCourseSource(
  context: SessionBodyContext,
  scope: SessionTransactionScope,
  sourceId: string,
): Promise<PersistedCourse> {
  const activeCourse = useCourseStore.getState().course
  if (activeCourse?.id !== sourceId)
    return context.persistence.loadCourse(sourceId)
  return context.persistence.flushActive(scope).then(() => {
    const flushed = useCourseStore.getState().course
    return flushed?.id === sourceId
      ? flushed
      : context.persistence.loadCourse(sourceId)
  })
}
