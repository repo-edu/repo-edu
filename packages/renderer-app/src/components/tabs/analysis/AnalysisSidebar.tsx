import type { AnalysisInputs } from "@repo-edu/domain/types"
import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@repo-edu/ui"
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Play,
  RefreshCw,
  Square,
} from "@repo-edu/ui/components/icons"
import { useCallback, useState } from "react"
import {
  useAnalysisBlameStatus,
  useAnalysisDiscovery,
  useAnalysisResult,
  useAnalysisSelection,
} from "../../../analysis/analysis-contexts.js"
import { useAnalysisContext } from "../../../hooks/use-analysis-context.js"
import { selectOperationIsAdmitted } from "../../../session/selectors.js"
import {
  sessionCancellationControl,
  useSessionController,
  useSessionControllerSelector,
} from "../../../session/session-controller-context.js"
import { canAdmitSessionInput } from "../../../session/session-reducer.js"
import { AnalysisSidebarFilesSection } from "./AnalysisSidebarFilesSection.js"
import {
  type AnalysisInputIssues,
  AnalysisSidebarInputSections,
} from "./AnalysisSidebarInputSections.js"
import { ProgressDisplay } from "./AnalysisSidebarSection.js"
import { RepositoriesSection } from "./RepositoriesSection.js"

// ---------------------------------------------------------------------------
// Main sidebar
// ---------------------------------------------------------------------------

export function AnalysisSidebar() {
  const controller = useSessionController()
  const canStartQueries = useSessionControllerSelector(canAdmitSessionInput)
  const { startAnalysis, cancelDiscovery, discoveredRepos } =
    useAnalysisDiscovery()
  const {
    runAnalysis,
    analyseSelectedRepository,
    cancelAnalysis,
    selectedRepoPath,
  } = useAnalysisSelection()
  const { result, analysisProgress, analysisErrorMessage } = useAnalysisResult()
  const { blameErrorMessage } = useAnalysisBlameStatus()
  const { searchFolder, setAnalysisInputs } = useAnalysisContext()

  const expandAll = useCallback(
    () => controller.setAllAnalysisSidebarSectionsOpen(true),
    [controller],
  )
  const collapseAll = useCallback(
    () => controller.setAllAnalysisSidebarSectionsOpen(false),
    [controller],
  )

  const handleStart = useCallback(() => {
    if (searchFolder) startAnalysis(searchFolder)
  }, [searchFolder, startAnalysis])

  // Presentation only: the message for a refused edit stays beside the field
  // that carries the rejected text, until an admitted edit replaces it.
  const [inputIssues, setInputIssues] = useState<AnalysisInputIssues>({})
  const updateAnalysisInputs = useCallback(
    (patch: Partial<AnalysisInputs>) => {
      const issues = setAnalysisInputs(patch)
      setInputIssues((current) => {
        const next = { ...current }
        for (const key of Object.keys(patch) as (keyof AnalysisInputs)[]) {
          if (issues.length === 0) delete next[key]
          else next[key] = issues.map((issue) => issue.message).join(" ")
        }
        return next
      })
    },
    [setAnalysisInputs],
  )

  const canCancelSource = useSessionControllerSelector((snapshot) =>
    selectOperationIsAdmitted(snapshot, "analysis.run"),
  )
  const canCancelDiscovery = useSessionControllerSelector((snapshot) =>
    selectOperationIsAdmitted(snapshot, "analysis.discoverRepos"),
  )
  const hasDiscoveredRepos = discoveredRepos.length > 0

  return (
    <div className="flex h-full min-w-0 flex-col overflow-y-auto p-2 gap-3">
      {/* Run / Cancel + Expand / Collapse all */}
      <div className="space-y-2">
        <div className="flex items-center gap-1">
          {canCancelSource ? (
            <Button
              variant="destructive"
              {...{ [sessionCancellationControl]: "analysis.run" }}
              onClick={cancelAnalysis}
            >
              <Square className="mr-1 size-4" />
              Cancel
            </Button>
          ) : null}
          {canCancelDiscovery ? (
            <Button
              variant="destructive"
              {...{ [sessionCancellationControl]: "analysis.discoverRepos" }}
              onClick={cancelDiscovery}
            >
              <Square className="mr-1 size-4" />
              Cancel Search
            </Button>
          ) : null}
          <div className="flex flex-1 items-center gap-1">
            {!canCancelSource &&
              !canCancelDiscovery &&
              (hasDiscoveredRepos ? (
                result ? (
                  <Button
                    variant="outline"
                    disabled={!canStartQueries || !selectedRepoPath}
                    onClick={runAnalysis}
                  >
                    <RefreshCw className="mr-1 size-4" />
                    Re-run Analysis
                  </Button>
                ) : (
                  <Button
                    disabled={!canStartQueries || !selectedRepoPath}
                    onClick={runAnalysis}
                  >
                    <Play className="mr-1 size-4" />
                    Run Analysis
                  </Button>
                )
              ) : (
                <Button
                  disabled={!canStartQueries || !searchFolder}
                  onClick={handleStart}
                >
                  <Play className="mr-1 size-4" />
                  Start
                </Button>
              ))}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="ml-auto size-6 shrink-0"
                  onClick={expandAll}
                >
                  <ChevronsUpDown className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Expand all</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  onClick={collapseAll}
                >
                  <ChevronsDownUp className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Collapse all</TooltipContent>
            </Tooltip>
          </div>
        </div>
        <Button
          variant="outline"
          disabled={!canStartQueries || !selectedRepoPath}
          onClick={analyseSelectedRepository}
        >
          <Play className="mr-1 size-4" />
          Analyse selected repository
        </Button>
        {analysisProgress && <ProgressDisplay progress={analysisProgress} />}
        {analysisErrorMessage && (
          <div className="rounded border border-destructive/50 bg-destructive/10 p-2 text-xs text-destructive">
            {analysisErrorMessage}
          </div>
        )}
        {blameErrorMessage && (
          <div className="rounded border border-destructive/50 bg-destructive/10 p-2 text-xs text-destructive">
            {blameErrorMessage}
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        <RepositoriesSection />
        <AnalysisSidebarFilesSection
          updateAnalysisInputs={updateAnalysisInputs}
        />
        <AnalysisSidebarInputSections
          updateAnalysisInputs={updateAnalysisInputs}
          inputIssues={inputIssues}
        />
      </div>
    </div>
  )
}
