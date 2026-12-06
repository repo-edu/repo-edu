import type { SubmissionFolderRecent } from "@repo-edu/domain/active-surface"
import type {
  LlmProviderKind,
  PersistedGitConnection,
  PersistedLlmConnection,
  PersistedLmsConnection,
} from "@repo-edu/domain/connection"
import type {
  AnalysisSidebarFileSortMode,
  AnalysisSidebarFileViewMode,
  AnalysisSidebarRepoViewMode,
  AnalysisSidebarSectionKey,
  DateFormatPreference,
  PersistedAnalysisConcurrency,
  SubmissionSurfaceState,
  SyntaxThemeId,
  ThemePreference,
  TimeFormatPreference,
} from "@repo-edu/domain/settings"
import type { CourseBacking } from "@repo-edu/domain/types"
import { CourseMutationController } from "./course-mutation-controller.js"
import type { CredentialEvent } from "./credentials-reducer.js"
import type { PreferenceEvent } from "./preferences-reducer.js"

// Thin, behaviour-free delegation surface over preference and credential
// events. Every call funnels through `preference` or `credential`, whose
// concrete implementation (owned by SessionController) sends the event through
// the session reducer.
export abstract class SettingsMutationController extends CourseMutationController {
  protected abstract preference(event: PreferenceEvent): boolean
  protected abstract credential(event: CredentialEvent): boolean

  setLastUsedCourseBacking(backing: CourseBacking): void {
    this.preference({ type: "set-last-used-course-backing", backing })
  }
  pushRecentFolder(path: string): void {
    this.preference({ type: "push-recent-folder", path })
  }
  removeRecentFolder(path: string): void {
    this.preference({ type: "remove-recent-folder", path })
  }
  clearRecentFolders(): void {
    this.preference({ type: "clear-recent-folders" })
  }
  pushRecentSubmissionFolder(recent: SubmissionFolderRecent): void {
    this.preference({ type: "push-recent-submission", recent })
  }
  removeRecentSubmissionFolder(recent: SubmissionFolderRecent): void {
    this.preference({ type: "remove-recent-submission", recent })
  }
  setSubmissionSurfaceState(
    recent: SubmissionFolderRecent,
    state: SubmissionSurfaceState,
  ): void {
    this.preference({ type: "set-submission-state", recent, state })
  }
  clearSubmissionSurfaceState(recent: SubmissionFolderRecent): void {
    this.preference({ type: "clear-submission-state", recent })
  }
  setTheme(theme: ThemePreference): void {
    this.preference({ type: "set-theme", theme })
  }
  setDateFormat(dateFormat: DateFormatPreference): void {
    this.preference({ type: "set-date-format", dateFormat })
  }
  setTimeFormat(timeFormat: TimeFormatPreference): void {
    this.preference({ type: "set-time-format", timeFormat })
  }
  setSyntaxTheme(syntaxTheme: SyntaxThemeId): void {
    this.preference({ type: "set-syntax-theme", syntaxTheme })
  }
  setDefaultExtensions(extensions: string[]): void {
    this.preference({ type: "set-default-extensions", extensions })
  }
  setExaminationModelForProvider(
    provider: LlmProviderKind,
    code: string,
  ): void {
    this.preference({ type: "set-examination-model", provider, code })
  }
  setRosterColumnVisibility(visibility: Record<string, boolean>): void {
    this.preference({ type: "set-roster-column-visibility", visibility })
  }
  setRosterColumnSizing(sizing: Record<string, number>): void {
    this.preference({ type: "set-roster-column-sizing", sizing })
  }
  setGroupsSidebarSize(size: number): void {
    this.preference({ type: "set-groups-sidebar-size", size })
  }
  setAnalysisSidebarSize(size: number): void {
    this.preference({ type: "set-analysis-sidebar-size", size })
  }
  setAnalysisDetailListSize(size: number): void {
    this.preference({ type: "set-analysis-detail-list-size", size })
  }
  setExaminationSubmissionSidebarSize(size: number): void {
    this.preference({ type: "set-examination-submission-sidebar-size", size })
  }
  setAnalysisSidebarSearchDepth(depth: number): void {
    this.preference({ type: "set-analysis-sidebar-search-depth", depth })
  }
  setAnalysisSidebarSectionOpen(
    section: AnalysisSidebarSectionKey,
    open: boolean,
  ): void {
    this.preference({
      type: "set-analysis-sidebar-section-open",
      section,
      open,
    })
  }
  setAllAnalysisSidebarSectionsOpen(open: boolean): void {
    this.preference({
      type: "set-analysis-sidebar-all-sections-open",
      open,
    })
  }
  setAnalysisSidebarRepoViewMode(mode: AnalysisSidebarRepoViewMode): void {
    this.preference({ type: "set-analysis-sidebar-repo-view-mode", mode })
  }
  setAnalysisSidebarFileViewMode(mode: AnalysisSidebarFileViewMode): void {
    this.preference({ type: "set-analysis-sidebar-file-view-mode", mode })
  }
  setAnalysisSidebarFileSortMode(mode: AnalysisSidebarFileSortMode): void {
    this.preference({ type: "set-analysis-sidebar-file-sort-mode", mode })
  }
  setAnalysisSidebarBlameCopyMove(copyMove: number): void {
    this.preference({
      type: "set-analysis-sidebar-blame-copy-move",
      copyMove,
    })
  }
  setAnalysisConcurrency(concurrency: PersistedAnalysisConcurrency): void {
    this.preference({ type: "set-analysis-concurrency", concurrency })
  }

  setActiveGitConnectionId(id: string | null): void {
    this.credential({ type: "set-active-git-connection", id })
  }
  addLmsConnection(connection: PersistedLmsConnection): void {
    this.credential({ type: "add-lms-connection", connection })
  }
  updateLmsConnection(id: string, connection: PersistedLmsConnection): void {
    this.credential({ type: "update-lms-connection", id, connection })
  }
  removeLmsConnection(id: string): void {
    this.credential({ type: "remove-lms-connection", id })
  }
  addGitConnection(connection: PersistedGitConnection): void {
    this.credential({ type: "add-git-connection", connection })
  }
  updateGitConnection(id: string, connection: PersistedGitConnection): void {
    this.credential({ type: "update-git-connection", id, connection })
  }
  removeGitConnection(id: string): void {
    this.credential({ type: "remove-git-connection", id })
  }
  setActiveLlmConnectionId(id: string | null): void {
    this.credential({ type: "set-active-llm-connection", id })
  }
  addLlmConnection(connection: PersistedLlmConnection): void {
    this.credential({ type: "add-llm-connection", connection })
  }
  updateLlmConnection(id: string, connection: PersistedLlmConnection): void {
    this.credential({ type: "update-llm-connection", id, connection })
  }
  removeLlmConnection(id: string): void {
    this.credential({ type: "remove-llm-connection", id })
  }
}
