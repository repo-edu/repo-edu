import type {
  FileLineCount,
  LineCount,
  ScopedLineCount,
  SortMode,
  Totals,
} from "./line-counts.js"

export type ColumnWidths = {
  name: number
  lines: number
  files: number
}

export function printRow(entry: LineCount, widths: ColumnWidths): void {
  const name = entry.name.padEnd(widths.name, " ")
  const totalLn = String(entry.lines).padStart(widths.lines, " ")
  const totalFl = String(entry.files).padStart(widths.files, " ")
  console.log(`${name}  ${totalLn}  ${totalFl}`)
}

export function printHeader(
  widths: ColumnWidths,
  nameLabel: string = "Folder",
): void {
  const nameHeader = nameLabel.padEnd(widths.name, " ")
  const totalGroupWidth = widths.lines + 2 + widths.files
  const totalGroup = "── Total ──".padStart(Math.max(11, totalGroupWidth))
  console.log(`${nameHeader}  ${totalGroup}`)
  const subHeader = "".padEnd(widths.name, " ")
  const totalLnH = "Lines".padStart(widths.lines, " ")
  const totalFlH = "Files".padStart(widths.files, " ")
  console.log(`${subHeader}  ${totalLnH}  ${totalFlH}`)
}

function subdirDepth(name: string): number {
  return name.split("/").length
}

function parentOf(name: string): string {
  const index = name.lastIndexOf("/")
  return index === -1 ? "" : name.slice(0, index)
}

function withTrailingSlash(name: string): string {
  return name.endsWith("/") ? name : `${name}/`
}

function sortIntoTreeOrder(subdirs: ScopedLineCount[]): ScopedLineCount[] {
  const result: ScopedLineCount[] = []
  const byParent = new Map<string, ScopedLineCount[]>()

  for (const subdir of subdirs) {
    const parent = parentOf(subdir.name)
    const siblings = byParent.get(parent) ?? []
    siblings.push(subdir)
    byParent.set(parent, siblings)
  }

  function visit(parentName: string): void {
    const children = byParent.get(parentName)
    if (!children) return
    for (const child of children) {
      result.push(child)
      visit(child.name)
    }
  }

  visit("")
  return result
}

function buildTreePrefix(
  subdir: ScopedLineCount,
  index: number,
  ordered: ScopedLineCount[],
): string {
  const depth = subdirDepth(subdir.name)
  const parent = parentOf(subdir.name)

  const isLast = ordered
    .slice(index + 1)
    .every((s) => parentOf(s.name) !== parent)

  let prefix = isLast ? "└── " : "├── "

  const segments = subdir.name.split("/")
  for (let d = depth - 2; d >= 0; d -= 1) {
    const ancestorName = segments.slice(0, d + 1).join("/")
    const ancestorParent = parentOf(ancestorName)

    const ancestorIsLast = ordered.slice(index + 1).every((s) => {
      const sAncestor = s.name
        .split("/")
        .slice(0, d + 1)
        .join("/")
      return (
        sAncestor === ancestorName || parentOf(sAncestor) !== ancestorParent
      )
    })
    prefix = (ancestorIsLast ? "    " : "│   ") + prefix
  }

  return prefix
}

export function printCounts(
  counts: ScopedLineCount[],
  widths: ColumnWidths,
  subdirLevel: number,
): void {
  for (const entry of counts) {
    if (subdirLevel > 0) {
      console.log("")
    }
    printRow({ ...entry, name: withTrailingSlash(entry.name) }, widths)

    if (subdirLevel > 0) {
      const ordered = sortIntoTreeOrder(entry.subdirs)
      for (let i = 0; i < ordered.length; i += 1) {
        const subdir = ordered[i]
        const prefix = buildTreePrefix(subdir, i, ordered)
        const leaf = subdir.name.split("/").at(-1) ?? subdir.name
        printRow(
          { ...subdir, name: `${prefix}${withTrailingSlash(leaf)}` },
          widths,
        )
      }
    }
  }
}

export function printExtensionCounts(
  extensionTotalsMap: Map<string, Totals>,
  sortMode: SortMode,
): void {
  const extensionCounts = [...extensionTotalsMap.entries()]
    .map(([extension, totals]) => ({
      extension,
      files: totals.files,
      lines: totals.lines,
    }))
    .sort((left, right) => {
      if (sortMode === "size") {
        const lineDiff = right.lines - left.lines
        if (lineDiff !== 0) return lineDiff
        const fileDiff = right.files - left.files
        if (fileDiff !== 0) return fileDiff
      }
      return left.extension.localeCompare(right.extension)
    })
  if (extensionCounts.length === 0) {
    console.log("No extensions found.")
    return
  }

  const extensionWidth = Math.max(
    ...extensionCounts.map((entry) => entry.extension.length),
  )
  const lineWidth = Math.max(
    ...extensionCounts.map((entry) => String(entry.lines).length),
  )
  const fileWidth = Math.max(
    ...extensionCounts.map((entry) => String(entry.files).length),
  )

  const headerExtension = "Folder".padEnd(extensionWidth, " ")
  const headerLines = "Lines".padStart(lineWidth, " ")
  const headerFiles = "Files".padStart(fileWidth, " ")
  console.log(`${headerExtension}  ${headerLines}  ${headerFiles}`)

  for (const entry of extensionCounts) {
    const extension = entry.extension.padEnd(extensionWidth, " ")
    const lines = String(entry.lines).padStart(lineWidth, " ")
    const files = String(entry.files).padStart(fileWidth, " ")
    console.log(`${extension}  ${lines}  ${files}`)
  }
}

export function buildDisplayRows(
  counts: ScopedLineCount[],
  subdirLevel: number,
): LineCount[] {
  const rows: LineCount[] = counts.map((entry) => ({
    name: withTrailingSlash(entry.name),
    lines: entry.lines,
    files: entry.files,
  }))

  if (subdirLevel > 0) {
    for (const entry of counts) {
      const ordered = sortIntoTreeOrder(entry.subdirs)
      for (let i = 0; i < ordered.length; i += 1) {
        const subdir = ordered[i]
        const prefix = buildTreePrefix(subdir, i, ordered)
        const leaf = subdir.name.split("/").at(-1) ?? subdir.name
        rows.push({
          name: `${prefix}${withTrailingSlash(leaf)}`,
          lines: subdir.lines,
          files: subdir.files,
        })
      }
    }
  }

  return rows
}

function compareFileEntries(
  left: FileLineCount,
  right: FileLineCount,
  sortMode: SortMode,
): number {
  if (sortMode === "size") {
    const lineDiff = right.lines - left.lines
    if (lineDiff !== 0) return lineDiff
  }

  return left.name.localeCompare(right.name)
}

function buildDirectFilesByDir(
  entry: ScopedLineCount,
  subdirLevel: number,
  sortMode: SortMode,
): Map<string, FileLineCount[]> {
  const visibleDirs = new Set<string>([
    "",
    ...entry.subdirs.map((subdir) => subdir.name),
  ])
  const filesByDir = new Map<string, FileLineCount[]>()

  for (const fileEntry of entry.fileEntries) {
    const fileDepth = fileEntry.name.split("/").length
    if (fileDepth > subdirLevel) continue

    const parentDir = parentOf(fileEntry.name)
    if (!visibleDirs.has(parentDir)) continue
    const files = filesByDir.get(parentDir) ?? []
    files.push(fileEntry)
    filesByDir.set(parentDir, files)
  }

  for (const files of filesByDir.values()) {
    files.sort((left, right) => compareFileEntries(left, right, sortMode))
  }

  return filesByDir
}

export function buildDisplayRowsWithFiles(
  counts: ScopedLineCount[],
  subdirLevel: number,
  sortMode: SortMode,
): LineCount[][] {
  const sections: LineCount[][] = []

  for (const entry of counts) {
    const rows: LineCount[] = []
    const directFilesByDir = buildDirectFilesByDir(entry, subdirLevel, sortMode)
    const subdirsByParent = new Map<string, ScopedLineCount[]>()

    for (const subdir of entry.subdirs) {
      const parent = parentOf(subdir.name)
      const siblings = subdirsByParent.get(parent) ?? []
      siblings.push(subdir)
      subdirsByParent.set(parent, siblings)
    }

    rows.push({
      name: withTrailingSlash(entry.name),
      lines: entry.lines,
      files: entry.files,
    })

    function visit(parentDir: string, indentPrefix: string): void {
      const files = directFilesByDir.get(parentDir) ?? []
      const subdirs = subdirsByParent.get(parentDir) ?? []
      const totalChildren = files.length + subdirs.length
      let childIndex = 0

      for (const subdir of subdirs) {
        const isLast = childIndex === totalChildren - 1
        const leaf = subdir.name.split("/").at(-1) ?? subdir.name
        rows.push({
          name: `${indentPrefix}${isLast ? "└── " : "├── "}${withTrailingSlash(leaf)}`,
          lines: subdir.lines,
          files: subdir.files,
        })
        visit(subdir.name, `${indentPrefix}${isLast ? "    " : "│   "}`)
        childIndex += 1
      }

      for (const file of files) {
        const isLast = childIndex === totalChildren - 1
        const leaf = file.name.split("/").at(-1) ?? file.name
        rows.push({
          name: `${indentPrefix}${isLast ? "└── " : "├── "}${leaf}`,
          lines: file.lines,
          files: 1,
        })
        childIndex += 1
      }
    }

    visit("", "")
    sections.push(rows)
  }

  return sections
}
