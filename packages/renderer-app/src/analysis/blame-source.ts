import type { BlameResult } from "@repo-edu/domain/analysis"

export type BlameFile = BlameResult["fileBlames"][number]

// Excluded lines can open or close a comment around an included line.
// Only local tokenisation uses this complete source.
export function orderedBlameLines(file: BlameFile) {
  return [...file.lines, ...file.excludedLines].sort(
    (a, b) => a.lineNumber - b.lineNumber,
  )
}
