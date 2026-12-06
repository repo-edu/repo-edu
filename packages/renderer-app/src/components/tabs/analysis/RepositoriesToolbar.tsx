import {
  Button,
  Input,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@repo-edu/ui"
import {
  ChevronsDownUp,
  ChevronsUpDown,
  FolderTree,
  List,
  RefreshCw,
} from "@repo-edu/ui/components/icons"
import { useCallback, useState } from "react"
import { useAnalysisDiscovery } from "../../../analysis/analysis-contexts.js"
import {
  selectAnalysisSidebar,
  selectAnalysisSidebarSearchDepth,
} from "../../../session/selectors.js"
import {
  useSessionController,
  useSessionControllerSelector,
} from "../../../session/session-controller-context.js"

type RepositoriesToolbarProps = {
  expandAllRepoFolders: () => void
  collapseAllRepoFolders: () => void
  onSearchRepos: () => void
  searchReposDisabled: boolean
}

export function RepositoriesToolbar({
  expandAllRepoFolders,
  collapseAllRepoFolders,
  onSearchRepos,
  searchReposDisabled,
}: RepositoriesToolbarProps) {
  const controller = useSessionController()
  const searchDepth = useSessionControllerSelector(
    selectAnalysisSidebarSearchDepth,
  )
  const repoViewMode = useSessionControllerSelector(
    (snapshot) => selectAnalysisSidebar(snapshot).repoViewMode,
  )
  const { discoveredRepos } = useAnalysisDiscovery()

  const [depthDraft, setDepthDraft] = useState<string | null>(null)
  const commitDepthDraft = useCallback(() => {
    if (depthDraft === null) return
    const parsed = Number(depthDraft)
    const v = Number.isFinite(parsed)
      ? Math.min(9, Math.max(1, Math.trunc(parsed)))
      : 1
    controller.setAnalysisSidebarSearchDepth(v)
    setDepthDraft(null)
  }, [depthDraft, controller])

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 shrink-0"
            disabled={searchReposDisabled}
            onClick={onSearchRepos}
          >
            <RefreshCw className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Re-search repositories</TooltipContent>
      </Tooltip>
      {discoveredRepos.length > 0 && (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={repoViewMode === "list" ? "secondary" : "ghost"}
                size="icon"
                className="size-6 shrink-0"
                onClick={() =>
                  controller.setAnalysisSidebarRepoViewMode("list")
                }
              >
                <List className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">List view</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={repoViewMode === "tree" ? "secondary" : "ghost"}
                size="icon"
                className="size-6 shrink-0"
                onClick={() =>
                  controller.setAnalysisSidebarRepoViewMode("tree")
                }
              >
                <FolderTree className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Tree view</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-6 shrink-0"
                disabled={repoViewMode !== "tree"}
                onClick={expandAllRepoFolders}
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
                disabled={repoViewMode !== "tree"}
                onClick={collapseAllRepoFolders}
              >
                <ChevronsDownUp className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Collapse all</TooltipContent>
          </Tooltip>
        </>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Input
            type="number"
            min={1}
            max={9}
            step={1}
            size="xs"
            variant="borderless"
            className="w-12"
            value={depthDraft ?? String(searchDepth)}
            onChange={(e) => setDepthDraft(e.target.value)}
            onBlur={commitDepthDraft}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur()
            }}
          />
        </TooltipTrigger>
        <TooltipContent side="bottom">Search depth</TooltipContent>
      </Tooltip>
    </>
  )
}
