import type { AnalysisSidebarRepoViewMode } from "@repo-edu/domain/settings"
import {
  ChevronDown,
  ChevronRight,
  FileCode,
  Folder,
  FolderOpen,
  GitBranch,
} from "@repo-edu/ui/components/icons"
import { type Context, createContext, type ReactNode, useContext } from "react"
import { countSelected, type FileTreeNode } from "./file-tree.js"

// ---------------------------------------------------------------------------
// Required tree context access
// ---------------------------------------------------------------------------

function useRequiredContext<T>(
  context: Context<T | null>,
  providerName: string,
): T {
  const value = useContext(context)
  if (!value) throw new Error(`Missing ${providerName}`)
  return value
}

// ---------------------------------------------------------------------------
// File tree context
// ---------------------------------------------------------------------------

type FileTreeContextValue = {
  openFolders: Set<string>
  toggleFolderOpen: (folder: string) => void
  effectiveFileSelection: ReadonlySet<string>
  effectiveBlameFile: string | null
  highlightEffectiveBlameFile: boolean
  onFileClick: (path: string) => void
}

const FileTreeContext = createContext<FileTreeContextValue | null>(null)

export function FileTreeProvider({
  value,
  children,
}: {
  value: FileTreeContextValue
  children: ReactNode
}) {
  return (
    <FileTreeContext.Provider value={value}>
      {children}
    </FileTreeContext.Provider>
  )
}

function useFileTreeContext(): FileTreeContextValue {
  return useRequiredContext(FileTreeContext, "FileTreeProvider")
}

// ---------------------------------------------------------------------------
// Recursive folder node component
// ---------------------------------------------------------------------------

export function FolderNode({ node }: { node: FileTreeNode }) {
  const {
    openFolders,
    toggleFolderOpen,
    effectiveFileSelection,
    effectiveBlameFile,
    highlightEffectiveBlameFile,
    onFileClick,
  } = useFileTreeContext()
  const isOpen = openFolders.has(node.path)
  const { selected, total } = countSelected(node, effectiveFileSelection)

  return (
    <div>
      <button
        type="button"
        className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-xs text-left text-foreground transition-colors hover:bg-accent"
        onClick={() => toggleFolderOpen(node.path)}
      >
        {isOpen ? (
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
        )}
        {isOpen ? (
          <FolderOpen className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <Folder className="size-3 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate font-medium">{node.name}</span>
        <span className="shrink-0 text-muted-foreground">
          {selected === total ? total : `${selected}/${total}`}
        </span>
      </button>
      {isOpen && (
        <div className="ml-4 flex flex-col gap-0.5 pt-0.5">
          {node.children.map((child) => (
            <FolderNode key={child.path} node={child} />
          ))}
          {node.files.map((filePath) => {
            const basename = filePath.slice(filePath.lastIndexOf("/") + 1)
            return (
              <button
                key={filePath}
                type="button"
                className={`flex items-center gap-1.5 rounded px-2 py-1 text-xs text-left text-foreground transition-colors ${
                  effectiveBlameFile === filePath && highlightEffectiveBlameFile
                    ? "bg-selection font-medium"
                    : "hover:bg-accent"
                }`}
                onClick={() => onFileClick(filePath)}
              >
                <FileCode className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate" title={filePath}>
                  {basename}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Repo tree context
// ---------------------------------------------------------------------------

type RepoTreeContextValue = {
  openFolders: Set<string>
  toggleFolderOpen: (folder: string) => void
  selectedRepoPath: string | null
  repoPathByRelative: Map<string, string>
  onRepoClick: (absolutePath: string) => void
  viewMode: AnalysisSidebarRepoViewMode
}

const RepoTreeContext = createContext<RepoTreeContextValue | null>(null)

export function RepoTreeProvider({
  value,
  children,
}: {
  value: RepoTreeContextValue
  children: ReactNode
}) {
  return (
    <RepoTreeContext.Provider value={value}>
      {children}
    </RepoTreeContext.Provider>
  )
}

function useRepoTreeContext(): RepoTreeContextValue {
  return useRequiredContext(RepoTreeContext, "RepoTreeProvider")
}

// ---------------------------------------------------------------------------
// Repo leaf button (single repo entry in the tree)
// ---------------------------------------------------------------------------

export function RepoLeafButton({ relativePath }: { relativePath: string }) {
  const { selectedRepoPath, repoPathByRelative, onRepoClick, viewMode } =
    useRepoTreeContext()
  const absolutePath = repoPathByRelative.get(relativePath)
  if (!absolutePath) throw new Error(`Unknown repo path: ${relativePath}`)
  const selected = selectedRepoPath === absolutePath
  const slashIdx = relativePath.lastIndexOf("/")
  const dir = slashIdx >= 0 ? `${relativePath.slice(0, slashIdx)}/` : ""
  const basename =
    slashIdx >= 0 ? relativePath.slice(slashIdx + 1) : relativePath

  return (
    <button
      type="button"
      className={`flex min-w-0 items-center gap-1.5 rounded px-2 py-1 text-xs text-left text-foreground transition-colors ${
        selected ? "bg-selection font-medium" : "hover:bg-accent"
      }`}
      onClick={() => onRepoClick(absolutePath)}
      title={relativePath}
    >
      <GitBranch className="size-3 shrink-0 text-muted-foreground" />
      {viewMode === "list" && dir ? (
        <span className="flex min-w-0">
          <span className="min-w-0 truncate text-muted-foreground">{dir}</span>
          <span className="min-w-0 truncate">{basename}</span>
        </span>
      ) : (
        <span className="truncate">{basename}</span>
      )}
    </button>
  )
}

// ---------------------------------------------------------------------------
// Recursive repo folder node component
// ---------------------------------------------------------------------------

export function RepoFolderNode({ node }: { node: FileTreeNode }) {
  const { openFolders, toggleFolderOpen } = useRepoTreeContext()
  const isOpen = openFolders.has(node.path)

  return (
    <div>
      <button
        type="button"
        className="flex w-full items-center gap-1.5 rounded px-2 py-1 text-xs text-left text-foreground transition-colors hover:bg-accent"
        onClick={() => toggleFolderOpen(node.path)}
      >
        {isOpen ? (
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
        )}
        {isOpen ? (
          <FolderOpen className="size-3 shrink-0 text-muted-foreground" />
        ) : (
          <Folder className="size-3 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate font-medium">{node.name}</span>
      </button>
      {isOpen && (
        <div className="ml-4 flex flex-col gap-0.5 pt-0.5">
          {node.children.map((child) => (
            <RepoFolderNode key={child.path} node={child} />
          ))}
          {node.files.map((relativePath) => (
            <RepoLeafButton key={relativePath} relativePath={relativePath} />
          ))}
        </div>
      )}
    </div>
  )
}
