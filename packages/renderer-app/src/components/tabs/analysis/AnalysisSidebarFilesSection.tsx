import type { AnalysisInputs } from "@repo-edu/domain/types"
import {
  Button,
  Input,
  Text,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@repo-edu/ui"
import {
  ArrowDownAZ,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronUp,
  FileCode,
  FolderTree,
  List,
} from "@repo-edu/ui/components/icons"
import { useCallback, useMemo, useState } from "react"
import {
  useAnalysisBlameResult,
  useAnalysisFileView,
  useAnalysisResult,
  useAnalysisSelection,
} from "../../../analysis/analysis-contexts.js"
import { selectEffectiveFileSelection } from "../../../analysis/analysis-view-models.js"
import { useAnalysisContext } from "../../../hooks/use-analysis-context.js"
import { selectAnalysisSidebar } from "../../../session/selectors.js"
import {
  useSessionController,
  useSessionControllerSelector,
} from "../../../session/session-controller-context.js"
import {
  selectFileSelectionModeForScope,
  selectSelectedFilesForScope,
  useAnalysisStore,
} from "../../../stores/analysis-store.js"
import { CollapsibleSection } from "./AnalysisSidebarSection.js"
import { FileTreeProvider, FolderNode } from "./analysis-tree.js"
import {
  buildFileTree,
  collectAncestorFolderPaths,
  collectFolderPaths,
} from "./file-tree.js"
import { useEffectiveBlameFile } from "./use-effective-blame-file.js"

const EMPTY_FOLDER_OVERRIDES: ReadonlyMap<string, boolean> = new Map()
const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

export function AnalysisSidebarFilesSection({
  updateAnalysisInputs,
}: {
  updateAnalysisInputs: (patch: Partial<AnalysisInputs>) => void
}) {
  const controller = useSessionController()
  const fileViewMode = useSessionControllerSelector(
    (snapshot) => selectAnalysisSidebar(snapshot).fileViewMode,
  )
  const fileSortMode = useSessionControllerSelector(
    (snapshot) => selectAnalysisSidebar(snapshot).fileSortMode,
  )
  const { analysisScopeKey } = useAnalysisSelection()
  const { result } = useAnalysisResult()
  const { blameResult } = useAnalysisBlameResult()
  const { mergedFileStats } = useAnalysisFileView()
  const nFiles = useAnalysisContext().analysisInputs.nFiles

  const activeView = useAnalysisStore((s) => s.activeView)
  const effectiveBlameFile = useEffectiveBlameFile()
  const fileSelectionMode = useAnalysisStore((s) =>
    selectFileSelectionModeForScope(s, analysisScopeKey),
  )
  const selectedFiles = useAnalysisStore((s) =>
    selectSelectedFilesForScope(s, analysisScopeKey),
  )
  const openFileForBlame = useAnalysisStore((s) => s.openFileForBlame)

  const [folderOverridesByScope, setFolderOverridesByScope] = useState<
    Map<string, Map<string, boolean>>
  >(() => new Map())

  const sortedFilePaths = useMemo(
    () => mergedFileStats.map((f) => f.path).sort(),
    [mergedFileStats],
  )

  const listFilePaths = useMemo(() => {
    if (fileSortMode === "alpha") return sortedFilePaths
    const hasBlame = blameResult !== null
    const sized = mergedFileStats.map((f) => ({
      path: f.path,
      metric: hasBlame ? f.lines : f.bytes,
    }))
    sized.sort((a, b) => {
      const diff = b.metric - a.metric
      if (diff !== 0) return fileSortMode === "lines-desc" ? diff : -diff
      return a.path.localeCompare(b.path)
    })
    return sized.map((f) => f.path)
  }, [mergedFileStats, blameResult, fileSortMode, sortedFilePaths])

  const fileTree = useMemo(
    () => buildFileTree(sortedFilePaths),
    [sortedFilePaths],
  )

  const allFolderNames = useMemo(() => collectFolderPaths(fileTree), [fileTree])

  const effectiveFileSelection = useMemo(
    () =>
      selectEffectiveFileSelection({
        fileSelectionMode,
        selectedFiles,
        filePaths: sortedFilePaths,
      }),
    [fileSelectionMode, selectedFiles, sortedFilePaths],
  )

  const folderOverrides =
    analysisScopeKey === null
      ? EMPTY_FOLDER_OVERRIDES
      : (folderOverridesByScope.get(analysisScopeKey) ?? EMPTY_FOLDER_OVERRIDES)

  const defaultOpenFolders =
    activeView === "blame" && effectiveBlameFile !== null
      ? new Set(collectAncestorFolderPaths(fileTree, effectiveBlameFile))
      : EMPTY_STRING_SET

  const effectiveOpenFolders = new Set<string>()
  for (const folder of allFolderNames) {
    if (folderOverrides.get(folder) ?? defaultOpenFolders.has(folder)) {
      effectiveOpenFolders.add(folder)
    }
  }

  const toggleFolderOpen = (folder: string) => {
    if (analysisScopeKey === null) return
    const isDefaultOpen = defaultOpenFolders.has(folder)
    setFolderOverridesByScope((prev) => {
      const next = new Map(prev)
      const current = new Map(prev.get(analysisScopeKey))
      const wasOpen = current.get(folder) ?? isDefaultOpen
      current.set(folder, !wasOpen)
      next.set(analysisScopeKey, current)
      return next
    })
  }

  const expandAllFolders = useCallback(() => {
    if (analysisScopeKey === null) return
    setFolderOverridesByScope((prev) => {
      const next = new Map(prev)
      const expanded = new Map<string, boolean>()
      for (const folder of allFolderNames) {
        expanded.set(folder, true)
      }
      next.set(analysisScopeKey, expanded)
      return next
    })
  }, [analysisScopeKey, allFolderNames])

  const collapseAllFolders = useCallback(() => {
    if (analysisScopeKey === null) return
    setFolderOverridesByScope((prev) => {
      if (activeView !== "blame") {
        if (!prev.has(analysisScopeKey)) return prev
        const next = new Map(prev)
        next.delete(analysisScopeKey)
        return next
      }
      const next = new Map(prev)
      const collapsed = new Map<string, boolean>()
      for (const folder of allFolderNames) {
        collapsed.set(folder, false)
      }
      next.set(analysisScopeKey, collapsed)
      return next
    })
  }, [analysisScopeKey, activeView, allFolderNames])

  const handleFileClick = useCallback(
    (path: string) => {
      if (analysisScopeKey === null) return
      openFileForBlame(analysisScopeKey, path)
    },
    [analysisScopeKey, openFileForBlame],
  )

  return (
    <CollapsibleSection
      title="Files"
      sectionKey="files"
      showSeparator
      badge={
        <div className="ml-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span>
            {effectiveFileSelection.size === sortedFilePaths.length
              ? sortedFilePaths.length
              : `${effectiveFileSelection.size}/${sortedFilePaths.length}`}
          </span>
          <span>max</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                size="xs"
                className="w-10"
                value={nFiles ?? ""}
                onChange={(event) => {
                  const raw = event.target.value.trim()
                  if (raw === "") {
                    updateAnalysisInputs({ nFiles: undefined })
                    return
                  }
                  const parsed = Number(raw)
                  if (!Number.isFinite(parsed)) return
                  const value = Math.max(1, Math.trunc(parsed))
                  updateAnalysisInputs({ nFiles: value })
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur()
                }}
              />
            </TooltipTrigger>
            <TooltipContent side="bottom">N files</TooltipContent>
          </Tooltip>
        </div>
      }
      toolbar={
        sortedFilePaths.length > 0 && (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant={fileViewMode === "list" ? "secondary" : "ghost"}
                  size="icon"
                  className="size-6 shrink-0"
                  onClick={() =>
                    controller.setAnalysisSidebarFileViewMode("list")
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
                  variant={fileViewMode === "tree" ? "secondary" : "ghost"}
                  size="icon"
                  className="size-6 shrink-0"
                  onClick={() =>
                    controller.setAnalysisSidebarFileViewMode("tree")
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
                  disabled={fileViewMode !== "tree"}
                  onClick={expandAllFolders}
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
                  disabled={fileViewMode !== "tree"}
                  onClick={collapseAllFolders}
                >
                  <ChevronsDownUp className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Collapse all</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  disabled={fileViewMode !== "list"}
                  onClick={() =>
                    controller.setAnalysisSidebarFileSortMode(
                      fileSortMode === "lines-desc"
                        ? "lines-asc"
                        : fileSortMode === "lines-asc"
                          ? "alpha"
                          : "lines-desc",
                    )
                  }
                >
                  {fileSortMode === "lines-desc" ? (
                    <ChevronDown className="size-3.5" />
                  ) : fileSortMode === "lines-asc" ? (
                    <ChevronUp className="size-3.5" />
                  ) : (
                    <ArrowDownAZ className="size-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {fileSortMode === "lines-desc"
                  ? "Sort: lines (high to low)"
                  : fileSortMode === "lines-asc"
                    ? "Sort: lines (low to high)"
                    : "Sort: alphabetical"}
              </TooltipContent>
            </Tooltip>
          </>
        )
      }
    >
      {sortedFilePaths.length === 0 ? (
        <Text className="text-xs text-muted-foreground">
          {result !== null
            ? "No files in analysis result."
            : "Run analysis to see files."}
        </Text>
      ) : fileViewMode === "list" ? (
        <div className="flex flex-col gap-0.5">
          {listFilePaths.map((path) => {
            const slashIdx = path.lastIndexOf("/")
            const dir = slashIdx >= 0 ? `${path.slice(0, slashIdx)}/` : ""
            const file = slashIdx >= 0 ? path.slice(slashIdx + 1) : path
            return (
              <button
                key={path}
                type="button"
                className={`flex min-w-0 items-center gap-1.5 rounded px-2 py-1 text-xs text-left text-foreground transition-colors ${
                  activeView === "blame" && effectiveBlameFile === path
                    ? "bg-selection font-medium"
                    : "hover:bg-accent"
                }`}
                onClick={() => handleFileClick(path)}
                title={path}
              >
                <FileCode className="size-3 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0">
                  <span className="min-w-0 truncate text-muted-foreground">
                    {dir}
                  </span>
                  <span className="min-w-0 truncate font-medium">{file}</span>
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <FileTreeProvider
          value={{
            openFolders: effectiveOpenFolders,
            toggleFolderOpen,
            effectiveFileSelection,
            focusedFilePath: effectiveBlameFile,
            highlightFocused: activeView === "blame",
            onFileClick: handleFileClick,
          }}
        >
          <div className="flex flex-col gap-0.5">
            {fileTree.files.length > 0 ? (
              <FolderNode node={fileTree} />
            ) : (
              fileTree.children.map((child) => (
                <FolderNode key={child.path} node={child} />
              ))
            )}
          </div>
        </FileTreeProvider>
      )}
    </CollapsibleSection>
  )
}
