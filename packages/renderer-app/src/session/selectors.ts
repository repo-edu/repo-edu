import { activeCourseIdFromSurface } from "@repo-edu/domain/active-surface"
import {
  resolveActiveGitConnection,
  resolveActiveLlmConnection,
} from "@repo-edu/domain/connection"
import type { PersistedCourse } from "@repo-edu/domain/types"
import type { PersistenceSyncStatus } from "../persistence/create-persister.js"
import { surfaceTabBacking } from "../utils/course-navigation.js"
import type { SessionControllerSnapshot } from "./session-reducer.js"

export const selectBootstrapState = (snapshot: SessionControllerSnapshot) =>
  snapshot.bootstrap
export const selectLifecyclePhase = (snapshot: SessionControllerSnapshot) =>
  snapshot.lifecycle
export const selectPreferences = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences
export const selectCredentials = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.credentials
export const selectActiveSurface = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences.activeSurface
export const selectActiveTab = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences.activeTab
export const selectActiveCourseId = (snapshot: SessionControllerSnapshot) =>
  activeCourseIdFromSurface(snapshot.settings.preferences.activeSurface)
export const selectCourseLoadStatus = (snapshot: SessionControllerSnapshot) =>
  snapshot.courseLoadStatus
export const selectCourses = (snapshot: SessionControllerSnapshot) =>
  snapshot.courses

/** The tab backing of the active surface. A course surface takes the backing
 * of its loaded course: the surface commit that activates a course installs
 * that course before any reader is notified. */
export function selectActiveTabBacking(
  snapshot: SessionControllerSnapshot,
  loadedCourse: Pick<PersistedCourse, "id" | "backing"> | null,
): ReturnType<typeof surfaceTabBacking> {
  const surface = snapshot.settings.preferences.activeSurface
  const courseId = activeCourseIdFromSurface(surface)
  return surfaceTabBacking(
    surface,
    courseId !== null && loadedCourse?.id === courseId
      ? loadedCourse.backing
      : undefined,
  )
}

export function selectSettingsSyncState(
  snapshot: SessionControllerSnapshot,
): PersistenceSyncStatus["state"] {
  const credentials = snapshot.settings.credentialsSyncStatus
  const preferences = snapshot.settings.preferencesSyncStatus
  if (credentials.state === "error" || preferences.state === "error")
    return "error"
  if (credentials.state === "saving" || preferences.state === "saving")
    return "saving"
  return "idle"
}

export function selectSettingsSyncErrorMessage(
  snapshot: SessionControllerSnapshot,
): string | null {
  const credentials = snapshot.settings.credentialsSyncStatus
  const preferences = snapshot.settings.preferencesSyncStatus
  if (credentials.state === "error" && preferences.state === "error")
    return `${credentials.message} ${preferences.message}`
  if (credentials.state === "error") return credentials.message
  if (preferences.state === "error") return preferences.message
  return null
}

export const selectCourseSyncStatus = (snapshot: SessionControllerSnapshot) =>
  snapshot.courseSyncStatus
export const selectVisibleSyncScope = (
  snapshot: SessionControllerSnapshot,
): "settings" | "course" | null => {
  if (selectSettingsSyncState(snapshot) === "error") return "settings"
  if (snapshot.courseSyncStatus.state === "error") return "course"
  return null
}
export const selectCommandError = (snapshot: SessionControllerSnapshot) =>
  snapshot.commandError

export function selectOperationIsAdmitted(
  snapshot: SessionControllerSnapshot,
  operation: string | null,
): boolean {
  return [...snapshot.transactions.admitted.values()].some(
    (entry) =>
      (entry.kind === "operation" ||
        entry.kind === "command" ||
        entry.kind === "enter") &&
      entry.operation === operation,
  )
}

export const selectTheme = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences.appearance.theme
export const selectAppearance = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences.appearance
export const selectSyntaxTheme = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences.appearance.syntaxTheme
export const selectDefaultExtensions = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences.defaultExtensions
export const selectAnalysisConcurrency = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.analysisConcurrency
export const selectAnalysisSidebar = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences.analysisSidebar
export const selectAnalysisSidebarSearchDepth = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.analysisSidebar.searchDepth
export const selectAnalysisSidebarBlameConfig = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.analysisSidebar.blameConfig
export const selectFolderViewAnalysisInputs = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.folderViewAnalysisInputs
export const selectRecentAnalysisFolders = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.recentAnalysisFolders
export const selectRecentSubmissionFolders = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.recentSubmissionFolders
export const selectSubmissionSurfaceStates = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.submissionSurfaceStates
export const selectExaminationModelsByProvider = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.examinationModelsByProvider
export const selectRosterColumnVisibility = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.preferences.rosterColumnVisibility
export const selectRosterColumnSizing = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.preferences.rosterColumnSizing
export const selectLmsConnections = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.credentials.lmsConnections
export const selectGitConnections = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.credentials.gitConnections
export const selectActiveGitConnectionId = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.credentials.activeGitConnectionId
export const selectActiveGitConnection = (
  snapshot: SessionControllerSnapshot,
) =>
  resolveActiveGitConnection(
    snapshot.settings.credentials.gitConnections,
    snapshot.settings.credentials.activeGitConnectionId,
  )
export const selectLlmConnections = (snapshot: SessionControllerSnapshot) =>
  snapshot.settings.credentials.llmConnections
export const selectActiveLlmConnectionId = (
  snapshot: SessionControllerSnapshot,
) => snapshot.settings.credentials.activeLlmConnectionId
export const selectActiveLlmConnection = (
  snapshot: SessionControllerSnapshot,
) =>
  resolveActiveLlmConnection(
    snapshot.settings.credentials.llmConnections,
    snapshot.settings.credentials.activeLlmConnectionId,
  )
