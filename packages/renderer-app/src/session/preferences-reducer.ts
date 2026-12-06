import {
  normalizeAnalysisFolderPath,
  normalizeSubmissionFolderPath,
  type PersistedActiveSurface,
  type SubmissionFolderRecent,
  submissionSurfaceStateKey,
} from "@repo-edu/domain/active-surface"
import type { LlmProviderKind } from "@repo-edu/domain/connection"
import {
  type AnalysisSidebarFileSortMode,
  type AnalysisSidebarFileViewMode,
  type AnalysisSidebarRepoViewMode,
  type AnalysisSidebarSectionKey,
  type AnalysisSidebarSectionState,
  analysisSidebarSectionKeys,
  type DateFormatPreference,
  type ExaminationModelsByProvider,
  normalizeRecentAnalysisFolders,
  normalizeRecentSubmissionFolders,
  type PersistedAnalysisConcurrency,
  type PersistedAppPreferences,
  pruneSubmissionStateForRecents,
  type SubmissionSurfaceState,
  type SyntaxThemeId,
  type ThemePreference,
  type TimeFormatPreference,
} from "@repo-edu/domain/settings"
import type {
  AnalysisInputs,
  CourseBacking,
  CourseSummary,
} from "@repo-edu/domain/types"

export type PreferenceEvent =
  | {
      type: "set-navigation"
      surface: PersistedActiveSurface
      tab: PersistedAppPreferences["activeTab"]
    }
  | { type: "set-active-tab"; tab: PersistedAppPreferences["activeTab"] }
  | { type: "set-last-used-course-backing"; backing: CourseBacking }
  | { type: "set-folder-analysis-inputs"; inputs: AnalysisInputs }
  | { type: "push-recent-folder"; path: string }
  | { type: "remove-recent-folder"; path: string }
  | { type: "clear-recent-folders" }
  | { type: "push-recent-submission"; recent: SubmissionFolderRecent }
  | { type: "remove-recent-submission"; recent: SubmissionFolderRecent }
  | {
      type: "set-submission-state"
      recent: SubmissionFolderRecent
      state: SubmissionSurfaceState
    }
  | { type: "clear-submission-state"; recent: SubmissionFolderRecent }
  | {
      type: "prune-submissions-for-courses"
      courses: readonly Pick<CourseSummary, "id" | "backing">[]
    }
  | { type: "set-theme"; theme: ThemePreference }
  | { type: "set-date-format"; dateFormat: DateFormatPreference }
  | { type: "set-time-format"; timeFormat: TimeFormatPreference }
  | { type: "set-syntax-theme"; syntaxTheme: SyntaxThemeId }
  | { type: "set-default-extensions"; extensions: string[] }
  | { type: "set-examination-model"; provider: LlmProviderKind; code: string }
  | {
      type: "set-roster-column-visibility"
      visibility: Record<string, boolean>
    }
  | { type: "set-roster-column-sizing"; sizing: Record<string, number> }
  | { type: "set-groups-sidebar-size"; size: number }
  | { type: "set-analysis-sidebar-size"; size: number }
  | { type: "set-analysis-detail-list-size"; size: number }
  | { type: "set-examination-submission-sidebar-size"; size: number }
  | { type: "set-analysis-sidebar-search-depth"; depth: number }
  | {
      type: "set-analysis-sidebar-section-open"
      section: AnalysisSidebarSectionKey
      open: boolean
    }
  | { type: "set-analysis-sidebar-all-sections-open"; open: boolean }
  | {
      type: "set-analysis-sidebar-repo-view-mode"
      mode: AnalysisSidebarRepoViewMode
    }
  | {
      type: "set-analysis-sidebar-file-view-mode"
      mode: AnalysisSidebarFileViewMode
    }
  | {
      type: "set-analysis-sidebar-file-sort-mode"
      mode: AnalysisSidebarFileSortMode
    }
  | { type: "set-analysis-sidebar-blame-copy-move"; copyMove: number }
  | {
      type: "set-analysis-concurrency"
      concurrency: PersistedAnalysisConcurrency
    }

function submissionRecentsEqual(
  left: readonly SubmissionFolderRecent[],
  right: readonly SubmissionFolderRecent[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (recent, index) =>
        recent.path === right[index]?.path &&
        recent.courseId === right[index]?.courseId,
    )
  )
}

function submissionSurfaceStatesEqual(
  left: Record<string, SubmissionSurfaceState>,
  right: Record<string, SubmissionSurfaceState>,
): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => {
    const leftFiles = left[key]?.includedFiles
    const rightFiles = right[key]?.includedFiles
    if (leftFiles === undefined || rightFiles === undefined) return false
    if (leftFiles === null || rightFiles === null)
      return leftFiles === rightFiles
    return (
      leftFiles.length === rightFiles.length &&
      leftFiles.every((value, index) => value === rightFiles[index])
    )
  })
}

export function reducePreferences(
  preferences: PersistedAppPreferences,
  event: PreferenceEvent,
): PersistedAppPreferences {
  switch (event.type) {
    case "set-navigation":
      return {
        ...preferences,
        activeSurface: event.surface,
        activeTab: event.tab,
      }
    case "set-active-tab":
      return preferences.activeTab === event.tab
        ? preferences
        : { ...preferences, activeTab: event.tab }
    case "set-last-used-course-backing":
      return { ...preferences, lastUsedCourseBacking: event.backing }
    case "set-folder-analysis-inputs":
      // The controller admits the whole value before it dispatches.
      return { ...preferences, folderViewAnalysisInputs: event.inputs }
    case "push-recent-folder":
      return {
        ...preferences,
        recentAnalysisFolders: normalizeRecentAnalysisFolders([
          event.path,
          ...preferences.recentAnalysisFolders,
        ]),
      }
    case "remove-recent-folder": {
      const normalized = normalizeAnalysisFolderPath(event.path)
      return normalized === null
        ? preferences
        : {
            ...preferences,
            recentAnalysisFolders: preferences.recentAnalysisFolders.filter(
              (candidate) => candidate !== normalized,
            ),
          }
    }
    case "clear-recent-folders":
      return preferences.recentAnalysisFolders.length === 0
        ? preferences
        : { ...preferences, recentAnalysisFolders: [] }
    case "push-recent-submission": {
      const path = normalizeSubmissionFolderPath(event.recent.path)
      if (path === null) return preferences
      const recent =
        event.recent.courseId === undefined
          ? { path }
          : { path, courseId: event.recent.courseId }
      return {
        ...preferences,
        ...pruneSubmissionStateForRecents({
          recentSubmissionFolders: normalizeRecentSubmissionFolders([
            recent,
            ...preferences.recentSubmissionFolders,
          ]),
          submissionSurfaceStates: preferences.submissionSurfaceStates,
        }),
      }
    }
    case "remove-recent-submission": {
      const key = submissionSurfaceStateKey(event.recent)
      if (key === null) return preferences
      return {
        ...preferences,
        ...pruneSubmissionStateForRecents({
          recentSubmissionFolders: preferences.recentSubmissionFolders.filter(
            (candidate) => submissionSurfaceStateKey(candidate) !== key,
          ),
          submissionSurfaceStates: preferences.submissionSurfaceStates,
        }),
      }
    }
    case "set-submission-state": {
      const key = submissionSurfaceStateKey(event.recent)
      if (key === null) return preferences
      return {
        ...preferences,
        ...pruneSubmissionStateForRecents({
          recentSubmissionFolders: preferences.recentSubmissionFolders,
          submissionSurfaceStates: {
            ...preferences.submissionSurfaceStates,
            [key]: event.state,
          },
        }),
      }
    }
    case "clear-submission-state": {
      const key = submissionSurfaceStateKey(event.recent)
      if (
        key === null ||
        preferences.submissionSurfaceStates[key] === undefined
      )
        return preferences
      const submissionSurfaceStates = { ...preferences.submissionSurfaceStates }
      delete submissionSurfaceStates[key]
      return { ...preferences, submissionSurfaceStates }
    }
    case "prune-submissions-for-courses": {
      const rosterCapableCourseIds = new Set(
        event.courses
          .filter((course) => course.backing === "lms")
          .map((course) => course.id),
      )
      const recentSubmissionFolders =
        preferences.recentSubmissionFolders.filter(
          (recent) =>
            recent.courseId === undefined ||
            rosterCapableCourseIds.has(recent.courseId),
        )
      const pruned = pruneSubmissionStateForRecents({
        recentSubmissionFolders,
        submissionSurfaceStates: preferences.submissionSurfaceStates,
      })
      return submissionRecentsEqual(
        pruned.recentSubmissionFolders,
        preferences.recentSubmissionFolders,
      ) &&
        submissionSurfaceStatesEqual(
          pruned.submissionSurfaceStates,
          preferences.submissionSurfaceStates,
        )
        ? preferences
        : { ...preferences, ...pruned }
    }
    case "set-theme":
      return {
        ...preferences,
        appearance: { ...preferences.appearance, theme: event.theme },
      }
    case "set-date-format":
      return {
        ...preferences,
        appearance: { ...preferences.appearance, dateFormat: event.dateFormat },
      }
    case "set-time-format":
      return {
        ...preferences,
        appearance: { ...preferences.appearance, timeFormat: event.timeFormat },
      }
    case "set-syntax-theme":
      return {
        ...preferences,
        appearance: {
          ...preferences.appearance,
          syntaxTheme: event.syntaxTheme,
        },
      }
    case "set-default-extensions":
      return {
        ...preferences,
        defaultExtensions: [
          ...new Set(
            event.extensions
              .map((value) => value.trim().toLowerCase().replace(/^\./, ""))
              .filter(Boolean),
          ),
        ],
      }
    case "set-examination-model": {
      const examinationModelsByProvider: ExaminationModelsByProvider = {
        ...preferences.examinationModelsByProvider,
        [event.provider]: event.code,
      }
      return { ...preferences, examinationModelsByProvider }
    }
    case "set-roster-column-visibility":
      return { ...preferences, rosterColumnVisibility: event.visibility }
    case "set-roster-column-sizing":
      return { ...preferences, rosterColumnSizing: event.sizing }
    case "set-groups-sidebar-size":
      return { ...preferences, groupsSidebarSize: event.size }
    case "set-analysis-sidebar-size":
      return { ...preferences, analysisSidebarSize: event.size }
    case "set-analysis-detail-list-size":
      return { ...preferences, analysisDetailListSize: event.size }
    case "set-examination-submission-sidebar-size":
      return { ...preferences, examinationSubmissionSidebarSize: event.size }
    case "set-analysis-sidebar-search-depth": {
      if (!Number.isFinite(event.depth)) return preferences
      const searchDepth = Math.min(9, Math.max(1, Math.trunc(event.depth)))
      if (preferences.analysisSidebar.searchDepth === searchDepth)
        return preferences
      return {
        ...preferences,
        analysisSidebar: {
          ...preferences.analysisSidebar,
          searchDepth,
        },
      }
    }
    case "set-analysis-sidebar-section-open": {
      if (
        preferences.analysisSidebar.sectionState[event.section] === event.open
      )
        return preferences
      return {
        ...preferences,
        analysisSidebar: {
          ...preferences.analysisSidebar,
          sectionState: {
            ...preferences.analysisSidebar.sectionState,
            [event.section]: event.open,
          },
        },
      }
    }
    case "set-analysis-sidebar-all-sections-open": {
      if (
        analysisSidebarSectionKeys.every(
          (key) => preferences.analysisSidebar.sectionState[key] === event.open,
        )
      )
        return preferences
      const sectionState = Object.fromEntries(
        analysisSidebarSectionKeys.map((key) => [key, event.open]),
      ) as AnalysisSidebarSectionState
      return {
        ...preferences,
        analysisSidebar: {
          ...preferences.analysisSidebar,
          sectionState,
        },
      }
    }
    case "set-analysis-sidebar-repo-view-mode":
      if (preferences.analysisSidebar.repoViewMode === event.mode)
        return preferences
      return {
        ...preferences,
        analysisSidebar: {
          ...preferences.analysisSidebar,
          repoViewMode: event.mode,
        },
      }
    case "set-analysis-sidebar-file-view-mode":
      if (preferences.analysisSidebar.fileViewMode === event.mode)
        return preferences
      return {
        ...preferences,
        analysisSidebar: {
          ...preferences.analysisSidebar,
          fileViewMode: event.mode,
        },
      }
    case "set-analysis-sidebar-file-sort-mode":
      if (preferences.analysisSidebar.fileSortMode === event.mode)
        return preferences
      return {
        ...preferences,
        analysisSidebar: {
          ...preferences.analysisSidebar,
          fileSortMode: event.mode,
        },
      }
    case "set-analysis-sidebar-blame-copy-move": {
      if (!Number.isFinite(event.copyMove)) return preferences
      const copyMove = Math.min(4, Math.max(0, Math.trunc(event.copyMove)))
      if (preferences.analysisSidebar.blameConfig.copyMove === copyMove)
        return preferences
      return {
        ...preferences,
        analysisSidebar: {
          ...preferences.analysisSidebar,
          blameConfig: { copyMove },
        },
      }
    }
    case "set-analysis-concurrency":
      return { ...preferences, analysisConcurrency: event.concurrency }
  }
}
