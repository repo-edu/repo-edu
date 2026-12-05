import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import path from "node:path"

export type Totals = {
  files: number
  lines: number
}

export type SortMode = "alphabetical" | "size"

export type LineCount = {
  name: string
  files: number
  lines: number
}

export type FileLineCount = {
  name: string
  lines: number
}

export type ScopedLineCount = LineCount & {
  fileEntries: FileLineCount[]
  subdirs: ScopedLineCount[]
}

function listFilesWithFd(dirPath: string, includeLock: boolean): string[] {
  const output = execFileSync(
    "fd",
    ["--type", "f", ".", dirPath, "--hidden", "--absolute-path", "--print0"],
    {
      encoding: "buffer",
    },
  )

  return output
    .toString("utf8")
    .split("\u0000")
    .filter((candidate) => candidate.length > 0)
    .filter((filePath) => {
      const basename = path.basename(filePath)
      if (basename === ".gitignore") return false
      if (basename === "pnpm-lock.yaml" && !includeLock) return false
      return true
    })
}

function getExtension(filePath: string): string {
  const extension = path.extname(filePath)
  return extension === "" ? "(no-ext)" : extension
}

function getSubdirBuckets(
  rootDirPath: string,
  filePath: string,
  subdirLevel: number,
): string[] {
  const relativePath = path.relative(rootDirPath, filePath)
  const segments = relativePath
    .split(path.sep)
    .filter((segment) => segment !== "")
  if (segments.length <= 1) return []

  const dirSegments = segments.slice(0, -1)
  const maxDepth = Math.min(subdirLevel, dirSegments.length)
  const buckets: string[] = []
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    buckets.push(dirSegments.slice(0, depth).join("/"))
  }
  return buckets
}

function compareBySortMode(
  left: LineCount,
  right: LineCount,
  sortMode: SortMode,
): number {
  if (sortMode === "size") {
    const lineDiff = right.lines - left.lines
    if (lineDiff !== 0) return lineDiff
    const fileDiff = right.files - left.files
    if (fileDiff !== 0) return fileDiff
  }

  return left.name.localeCompare(right.name)
}

export function countLinesForDir(
  dirPath: string,
  label: string,
  includeLock: boolean,
  extensionTotals: Map<string, Totals>,
  subdirLevel: number,
  sortMode: SortMode,
): ScopedLineCount {
  const files = listFilesWithFd(dirPath, includeLock)
  const subdirTotals = new Map<string, Totals>()
  const fileEntries: FileLineCount[] = []
  let lines = 0

  for (const filePath of files) {
    const lineCount = countLines(filePath)
    lines += lineCount
    const relativePath = path
      .relative(dirPath, filePath)
      .split(path.sep)
      .join("/")
    fileEntries.push({ name: relativePath, lines: lineCount })

    const extension = getExtension(filePath)
    const totals = extensionTotals.get(extension) ?? { files: 0, lines: 0 }
    extensionTotals.set(extension, {
      files: totals.files + 1,
      lines: totals.lines + lineCount,
    })

    if (subdirLevel > 0) {
      const subdirBuckets = getSubdirBuckets(dirPath, filePath, subdirLevel)
      for (const subdirBucket of subdirBuckets) {
        const bucketTotals = subdirTotals.get(subdirBucket) ?? {
          files: 0,
          lines: 0,
        }
        subdirTotals.set(subdirBucket, {
          files: bucketTotals.files + 1,
          lines: bucketTotals.lines + lineCount,
        })
      }
    }
  }

  fileEntries.sort((left, right) => {
    if (sortMode === "size") {
      const lineDiff = right.lines - left.lines
      if (lineDiff !== 0) return lineDiff
    }
    return left.name.localeCompare(right.name)
  })

  const subdirsList =
    subdirLevel === 0
      ? []
      : [...subdirTotals.entries()]
          .map(([name, totals]) => ({
            name,
            files: totals.files,
            lines: totals.lines,
            fileEntries: [] as FileLineCount[],
            subdirs: [] as ScopedLineCount[],
          }))
          .sort((left, right) => compareBySortMode(left, right, sortMode))

  return {
    name: label,
    files: files.length,
    lines,
    fileEntries,
    subdirs: subdirsList,
  }
}

function isProbablyBinary(content: Buffer): boolean {
  const sampleSize = Math.min(content.length, 1024)
  for (let i = 0; i < sampleSize; i += 1) {
    if (content[i] === 0) return true
  }
  return false
}

function countLines(filePath: string): number {
  const content = fs.readFileSync(filePath)
  if (content.length === 0 || isProbablyBinary(content)) return 0

  let lines = 0
  for (const byte of content) {
    if (byte === 10) lines += 1
  }

  if (content[content.length - 1] !== 10) lines += 1
  return lines
}
