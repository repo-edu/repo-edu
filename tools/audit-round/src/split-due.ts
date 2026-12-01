import { readSourceInventory } from "../../architecture-check/src/inventory.js"
import type { ExecutionContext } from "./context.js"
import { countSourceLines } from "./split.js"
import { readSplitRecords, type SplitRecord } from "./split-records.js"

export type DueSplitFile = {
  readonly path: string
  readonly lines: number
}

export type SplitDueBounds = {
  readonly lineFloor: number
  readonly growthBound: number
}

/**
 * A source file is due when it is longer than `lineFloor` and either has no
 * split record or has grown by at least `growthBound` lines since its recorded
 * count. Shrinking never makes a file due.
 */
export function isDueForSplit(
  lines: number,
  record: SplitRecord | undefined,
  bounds: SplitDueBounds,
): boolean {
  if (lines <= bounds.lineFloor) return false
  if (record === undefined) return true
  return lines >= record.lines + bounds.growthBound
}

/**
 * List the due files from the architecture check's source inventory, biggest
 * first and tie-broken by path. Paths in `exclude` are skipped without reading.
 */
export async function listDueSplitFiles(
  context: Pick<ExecutionContext, "repoEduRoot" | "evidenceRoot">,
  bounds: SplitDueBounds,
  exclude?: ReadonlySet<string>,
): Promise<DueSplitFile[]> {
  const inventory = readSourceInventory(context.repoEduRoot)
  const records = await readSplitRecords(context.evidenceRoot)
  const due: DueSplitFile[] = []
  for (const path of inventory.files) {
    if (exclude?.has(path)) continue
    const lines = await countSourceLines(context.repoEduRoot, path)
    if (isDueForSplit(lines, records[path], bounds)) due.push({ path, lines })
  }
  due.sort(
    (left, right) =>
      right.lines - left.lines ||
      (left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
  )
  return due
}

/** Format due files for `split print-next`, or report that none is due. */
export function formatDueSplitFiles(files: readonly DueSplitFile[]): string {
  if (files.length === 0) return "No source files are due for a split."
  const pathWidth = Math.max(...files.map((file) => file.path.length))
  const lineWidth = Math.max(...files.map((file) => String(file.lines).length))
  return files
    .map(
      (file) =>
        `${file.path.padEnd(pathWidth)}  ${String(file.lines).padStart(lineWidth)} ${file.lines === 1 ? "line" : "lines"}`,
    )
    .join("\n")
}
