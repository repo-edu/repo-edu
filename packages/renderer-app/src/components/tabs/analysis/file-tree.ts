// ---------------------------------------------------------------------------
// File tree data structure
// ---------------------------------------------------------------------------

const ROOT_FOLDER = "(root)"

export type FileTreeNode = {
  name: string
  path: string
  files: string[]
  children: FileTreeNode[]
}

export function buildFileTree(paths: string[]): FileTreeNode {
  const root: FileTreeNode = {
    name: ROOT_FOLDER,
    path: ROOT_FOLDER,
    files: [],
    children: [],
  }
  for (const filePath of paths) {
    const segments = filePath.split("/")
    segments.pop()
    let current = root
    let currentPath = ""
    for (const segment of segments) {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment
      let child = current.children.find((c) => c.name === segment)
      if (!child) {
        child = { name: segment, path: currentPath, files: [], children: [] }
        current.children.push(child)
      }
      current = child
    }
    current.files.push(filePath)
  }
  const sortNode = (node: FileTreeNode) => {
    node.children.sort((a, b) => a.name.localeCompare(b.name))
    node.files.sort()
    for (const child of node.children) sortNode(child)
  }
  sortNode(root)
  const compact = (node: FileTreeNode) => {
    for (const child of node.children) compact(child)
    while (
      node.children.length === 1 &&
      node.files.length === 0 &&
      node.path !== ROOT_FOLDER
    ) {
      const only = node.children[0]
      node.name = `${node.name}/${only.name}`
      node.path = only.path
      node.files = only.files
      node.children = only.children
    }
  }
  compact(root)
  return root
}

export function collectFolderPaths(node: FileTreeNode): string[] {
  const result: string[] = []
  if (node.files.length > 0) result.push(node.path)
  for (const child of node.children) {
    result.push(child.path)
    result.push(...collectFolderPaths(child))
  }
  return result
}

export function collectAncestorFolderPaths(
  root: FileTreeNode,
  targetFilePath: string,
): string[] {
  const walk = (node: FileTreeNode, isRoot: boolean): string[] | null => {
    if (node.files.includes(targetFilePath)) {
      return [node.path]
    }
    for (const child of node.children) {
      const found = walk(child, false)
      if (found !== null) {
        return isRoot && node.files.length === 0 ? found : [node.path, ...found]
      }
    }
    return null
  }
  return walk(root, true) ?? []
}

export function countSelected(
  node: FileTreeNode,
  selection: ReadonlySet<string>,
): { selected: number; total: number } {
  let selected = 0
  let total = node.files.length
  for (const f of node.files) {
    if (selection.has(f)) selected++
  }
  for (const child of node.children) {
    const c = countSelected(child, selection)
    selected += c.selected
    total += c.total
  }
  return { selected, total }
}
