import { useCallback, useMemo, useState } from "react"
import { useAnalysisDiscovery } from "../../../analysis/analysis-contexts.js"
import { useAnalysisContext } from "../../../hooks/use-analysis-context.js"
import { buildFileTree, collectFolderPaths } from "./file-tree.js"

const EMPTY_FOLDER_OVERRIDES: ReadonlyMap<string, boolean> = new Map()

export type RepoTree = ReturnType<typeof useRepoTree>

export function useRepoTree() {
  const searchFolder = useAnalysisContext().searchFolder
  const { discoveredRepos } = useAnalysisDiscovery()

  const [folderOverridesBySearchFolder, setFolderOverridesBySearchFolder] =
    useState<Map<string, Map<string, boolean>>>(() => new Map())

  const { repoPathByRelative, searchFolderIsRepo } = useMemo(() => {
    if (!searchFolder) {
      return {
        repoPathByRelative: new Map<string, string>(),
        searchFolderIsRepo: false,
      }
    }
    const normalized = searchFolder.replaceAll("\\", "/")
    const base = normalized.endsWith("/") ? normalized.slice(0, -1) : normalized
    const prefix = `${base}/`
    const map = new Map<string, string>()
    let isRepo = false
    for (const repo of discoveredRepos) {
      const repoNormalized = repo.path.replaceAll("\\", "/")
      const isSelf = repoNormalized === base
      if (isSelf) isRepo = true
      const relative = isSelf
        ? repo.name
        : repoNormalized.startsWith(prefix)
          ? repoNormalized.slice(prefix.length)
          : repoNormalized
      map.set(relative, repo.path)
    }
    return {
      repoPathByRelative: map,
      searchFolderIsRepo: isRepo && discoveredRepos.length === 1,
    }
  }, [searchFolder, discoveredRepos])

  const repoTree = useMemo(
    () => buildFileTree([...repoPathByRelative.keys()]),
    [repoPathByRelative],
  )

  const allRepoFolderNames = useMemo(
    () => collectFolderPaths(repoTree),
    [repoTree],
  )

  const searchFolderName = useMemo(() => {
    const folder = searchFolder ?? ""
    return folder.slice(folder.lastIndexOf("/") + 1)
  }, [searchFolder])

  const folderOverrides =
    searchFolder === null
      ? EMPTY_FOLDER_OVERRIDES
      : (folderOverridesBySearchFolder.get(searchFolder) ??
        EMPTY_FOLDER_OVERRIDES)

  const openRepoFolders = useMemo(() => {
    const open = new Set<string>()
    for (const folder of allRepoFolderNames) {
      if (folderOverrides.get(folder) ?? true) {
        open.add(folder)
      }
    }
    return open
  }, [allRepoFolderNames, folderOverrides])

  const toggleRepoFolderOpen = useCallback(
    (folder: string) => {
      if (searchFolder === null) return
      setFolderOverridesBySearchFolder((prev) => {
        const next = new Map(prev)
        const current = new Map(prev.get(searchFolder))
        const wasOpen = current.get(folder) ?? true
        current.set(folder, !wasOpen)
        next.set(searchFolder, current)
        return next
      })
    },
    [searchFolder],
  )

  const expandAllRepoFolders = useCallback(() => {
    if (searchFolder === null) return
    setFolderOverridesBySearchFolder((prev) => {
      if (!prev.has(searchFolder)) return prev
      const next = new Map(prev)
      next.delete(searchFolder)
      return next
    })
  }, [searchFolder])

  const collapseAllRepoFolders = useCallback(() => {
    if (searchFolder === null) return
    setFolderOverridesBySearchFolder((prev) => {
      const next = new Map(prev)
      const collapsed = new Map<string, boolean>()
      for (const folder of allRepoFolderNames) {
        collapsed.set(folder, false)
      }
      next.set(searchFolder, collapsed)
      return next
    })
  }, [searchFolder, allRepoFolderNames])

  return {
    repoTree,
    repoPathByRelative,
    openRepoFolders,
    searchFolderName,
    searchFolderIsRepo,
    toggleRepoFolderOpen,
    expandAllRepoFolders,
    collapseAllRepoFolders,
  }
}
