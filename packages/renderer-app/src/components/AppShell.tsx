import type { ActiveTab } from "@repo-edu/domain/active-surface"
import {
  Button,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@repo-edu/ui"
import { Home } from "@repo-edu/ui/components/icons"
import { useEffect } from "react"
import { useTheme } from "../hooks/use-theme.js"
import {
  selectActiveSurface,
  selectActiveTab,
  selectActiveTabBacking,
  selectCommandError,
  selectTheme,
} from "../session/selectors.js"
import {
  runSessionOperationBestEffort,
  useSessionController,
  useSessionControllerSelector,
} from "../session/session-controller-context.js"
import { bindSessionStart } from "../session/session-start.js"
import { useCourseStore } from "../stores/course-store.js"
import { useToastStore } from "../stores/toast-store.js"
import { resolveTabVisibility } from "../utils/course-navigation.js"
import {
  hasMacDesktopInset,
  MAC_TRAFFIC_LIGHT_INSET_PX,
} from "../utils/platform.js"
import { CourseSwitcher } from "./CourseSwitcher.js"
import { AddGroupDialog } from "./dialogs/AddGroupDialog.js"
import { ConnectLmsGroupSetDialog } from "./dialogs/ConnectLmsGroupSetDialog.js"
import { CopyGroupSetDialog } from "./dialogs/CopyGroupSetDialog.js"
import { DeleteCourseDialog } from "./dialogs/DeleteCourseDialog.js"
import { DeleteGroupDialog } from "./dialogs/DeleteGroupDialog.js"
import { DeleteGroupSetDialog } from "./dialogs/DeleteGroupSetDialog.js"
import { DuplicateCourseDialog } from "./dialogs/DuplicateCourseDialog.js"
import { ImportGitUsernamesDialog } from "./dialogs/ImportGitUsernamesDialog.js"
import { ImportGroupSetDialog } from "./dialogs/ImportGroupSetDialog.js"
import { ImportStudentsFromFileDialog } from "./dialogs/ImportStudentsFromFileDialog.js"
import { LmsImportConflictDialog } from "./dialogs/LmsImportConflictDialog.js"
import { NewAssignmentDialog } from "./dialogs/NewAssignmentDialog.js"
import { NewLocalGroupSetDialog } from "./dialogs/NewLocalGroupSetDialog.js"
import { RenameCourseDialog } from "./dialogs/RenameCourseDialog.js"
import { StudentSyncDialog } from "./dialogs/StudentSyncDialog.js"
import { UsernameVerificationDialog } from "./dialogs/UsernameVerificationDialog.js"
import { HistoryControls } from "./HistoryControls.js"
import { HomeView } from "./HomeView.js"
import { IssuesButton } from "./IssuesButton.js"
import { SyncErrorBanner } from "./SyncErrorBanner.js"
import { SettingsButton } from "./settings/SettingsButton.js"
import { SettingsSheet } from "./settings/SettingsSheet.js"
import { IssuesSheet } from "./sheets/IssuesSheet.js"
import { ToastStack } from "./ToastStack.js"
import { AnalysisTab } from "./tabs/AnalysisTab.js"
import { GroupsAssignmentsTab } from "./tabs/GroupsAssignmentsTab.js"
import { StudentsTab } from "./tabs/StudentsTab.js"

export function AppShell() {
  const controller = useSessionController()
  const activeTab = useSessionControllerSelector(selectActiveTab)
  const activeSurface = useSessionControllerSelector(selectActiveSurface)

  const theme = useSessionControllerSelector(selectTheme)

  const isHomeSurface = activeSurface.kind === "home"
  const loadedCourse = useCourseStore((s) => s.course)
  const leftInsetStyle = hasMacDesktopInset()
    ? { paddingLeft: `${MAC_TRAFFIC_LIGHT_INSET_PX}px` }
    : undefined
  const tabBacking = useSessionControllerSelector((snapshot) =>
    selectActiveTabBacking(snapshot, loadedCourse),
  )
  const tabVisibility = resolveTabVisibility(tabBacking)
  const canShowRosterTab = tabVisibility.roster
  const canShowGroupsTab = tabVisibility.groupsAssignments
  const canShowAnalysisTab = tabVisibility.analysis

  // Apply theme.
  useTheme(theme)

  const commandError = useSessionControllerSelector(selectCommandError)
  useEffect(() => {
    if (commandError === null) return
    useToastStore.getState().addToast(commandError, { tone: "error" })
    controller.clearCommandError()
  }, [commandError, controller])

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <Tabs
        value={activeTab}
        onValueChange={(v) => controller.setActiveTab(v as ActiveTab)}
        className="flex flex-1 min-h-0 flex-col overflow-hidden gap-0"
      >
        {/* Header bar */}
        <div className="app-drag flex min-h-11 items-center gap-2 border-b px-2">
          <div
            className="app-no-drag flex min-w-0 items-center gap-1"
            style={leftInsetStyle}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 w-8 p-0"
                  aria-pressed={isHomeSurface}
                  onClick={bindSessionStart("home", (start) => {
                    if (isHomeSurface) return
                    runSessionOperationBestEffort(
                      controller.activateSurface(start, { kind: "home" }),
                      "home activation",
                    )
                  })}
                >
                  <Home className="size-[18px]" />
                  <span className="sr-only">Home</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Home</TooltipContent>
            </Tooltip>
            <CourseSwitcher />
          </div>
          {canShowAnalysisTab && (
            <TabsList className="app-no-drag">
              {canShowRosterTab && (
                <TabsTrigger value="roster">Roster</TabsTrigger>
              )}
              {canShowGroupsTab && (
                <TabsTrigger value="groups-assignments">Groups</TabsTrigger>
              )}
              <TabsTrigger value="analysis">Analysis</TabsTrigger>
            </TabsList>
          )}
          <div className="flex-1" />
          <div className="app-no-drag flex items-center gap-1 pr-2">
            <HistoryControls />
            <IssuesButton />
            <SettingsButton />
          </div>
        </div>

        <SyncErrorBanner />

        {activeSurface.kind === "home" ? (
          <div className="flex-1 min-h-0 overflow-hidden">
            <HomeView />
          </div>
        ) : (
          <>
            <TabsContent
              value="roster"
              className="flex-1 min-h-0 overflow-hidden"
            >
              <StudentsTab />
            </TabsContent>
            <TabsContent
              value="groups-assignments"
              className="flex-1 min-h-0 overflow-hidden"
            >
              <GroupsAssignmentsTab />
            </TabsContent>
            <TabsContent
              value="analysis"
              className="flex-1 min-h-0 overflow-hidden"
            >
              <AnalysisTab />
            </TabsContent>
          </>
        )}
      </Tabs>

      {/* Course dialogs */}
      <RenameCourseDialog />
      <DuplicateCourseDialog />
      <DeleteCourseDialog />

      {/* Assignment and group dialogs */}
      <NewAssignmentDialog />
      <ConnectLmsGroupSetDialog />
      <NewLocalGroupSetDialog />
      <ImportGroupSetDialog />
      <CopyGroupSetDialog />
      <DeleteGroupSetDialog />
      <DeleteGroupDialog />
      <AddGroupDialog />

      {/* Document and roster dialogs */}
      <StudentSyncDialog />
      <ImportStudentsFromFileDialog />
      <ImportGitUsernamesDialog />
      <UsernameVerificationDialog />
      <LmsImportConflictDialog />

      {/* Sheets */}
      <IssuesSheet />
      <SettingsSheet />

      <ToastStack />
    </div>
  )
}
