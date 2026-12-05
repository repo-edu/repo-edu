import { readSourceInventory } from "../../architecture-check/src/inventory.js"
import type { SplitSelector } from "./command-grammar.js"
import type { ExecutionContext } from "./context.js"
import {
  type RecordedSplitResult,
  readSplitRecords,
  type SplitRecord,
} from "./split-records.js"
import { type Cure, resultWord } from "./split-result.js"
import { countSourceLines } from "./split-source.js"

/**
 * The recorded results that leave a file unsplit until something changes: the
 * cure a blocked record names or a clean working tree.
 */
const retryResults = [
  "blocked",
  "checks-failed",
] as const satisfies readonly RecordedSplitResult[]

type RetryResult = (typeof retryResults)[number]

/**
 * One file a selector can take, with its current line count. A file on the
 * retry list also carries the result that put it there, and a blocked file
 * the cure its record names.
 */
export type ListedSplitFile = {
  readonly path: string
  readonly lines: number
  readonly result?: RetryResult
  readonly cure?: Cure
}

export type SplitDueBounds = {
  readonly lineFloor: number
  readonly growthBound: number
}

type ListContext = Pick<ExecutionContext, "repoEduRoot" | "evidenceRoot">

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

/** Order a list as its selector takes it: biggest first, tie-broken by path. */
function biggestFirst(files: ListedSplitFile[]): ListedSplitFile[] {
  return files.sort(
    (left, right) =>
      right.lines - left.lines ||
      (left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
  )
}

/**
 * List the due files from the architecture check's source inventory, biggest
 * first and tie-broken by path. Paths in `exclude` are skipped without reading.
 */
export async function listDueSplitFiles(
  context: ListContext,
  bounds: SplitDueBounds,
  exclude?: ReadonlySet<string>,
): Promise<ListedSplitFile[]> {
  const inventory = readSourceInventory(context.repoEduRoot)
  const records = await readSplitRecords(context.evidenceRoot)
  const due: ListedSplitFile[] = []
  for (const path of inventory.files) {
    if (exclude?.has(path)) continue
    const lines = await countSourceLines(context.repoEduRoot, path)
    if (isDueForSplit(lines, records[path], bounds)) due.push({ path, lines })
  }
  return biggestFirst(due)
}

/**
 * List the files that wait for a retry: those whose split record says blocked
 * or checks-failed, biggest first by their current line count and tie-broken
 * by path. The record alone decides, so the due bounds play no part. A
 * recorded file that no longer exists is left out. Paths in `exclude` are
 * skipped without reading.
 */
export async function listRetrySplitFiles(
  context: ListContext,
  exclude?: ReadonlySet<string>,
): Promise<ListedSplitFile[]> {
  const records = await readSplitRecords(context.evidenceRoot)
  const waiting: ListedSplitFile[] = []
  for (const [path, record] of Object.entries(records)) {
    const result = retryResults.find((word) => word === record.result)
    if (result === undefined || exclude?.has(path)) continue
    try {
      waiting.push({
        path,
        lines: await countSourceLines(context.repoEduRoot, path),
        result,
        ...(record.result === "blocked" ? { cure: record.cure } : {}),
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }
  return biggestFirst(waiting)
}

/** The files a selector word takes, in the order it takes them. */
export function listSplitFiles(
  context: ListContext,
  selector: SplitSelector,
  bounds: SplitDueBounds,
  exclude?: ReadonlySet<string>,
): Promise<ListedSplitFile[]> {
  return selector === "next"
    ? listDueSplitFiles(context, bounds, exclude)
    : listRetrySplitFiles(context, exclude)
}

/** What a call says when its selector's list holds no file or no further file. */
export const splitListTexts: Readonly<
  Record<SplitSelector, { readonly empty: string; readonly exhausted: string }>
> = {
  next: {
    empty: "No source files are due for a split.",
    exhausted: "No more source files are due.",
  },
  "next-retry": {
    empty: "No source files wait for a retry.",
    exhausted: "No more source files wait for a retry.",
  },
}

/**
 * Format a selector's files for `split print`, or report that it has none.
 * A file on the retry list ends with the result that put it there, and a
 * blocked file with its cure too, as `blocked (lift)`.
 */
export function formatSplitFiles(
  files: readonly ListedSplitFile[],
  selector: SplitSelector,
): string {
  if (files.length === 0) return splitListTexts[selector].empty
  const pathWidth = Math.max(...files.map((file) => file.path.length))
  const lineWidth = Math.max(...files.map((file) => String(file.lines).length))
  return files
    .map(
      (file) =>
        `${file.path.padEnd(pathWidth)}  ${String(file.lines).padStart(lineWidth)} ${file.lines === 1 ? "line" : "lines"}${file.result === undefined ? "" : `  ${resultWord({ result: file.result, cure: file.cure })}`}`,
    )
    .join("\n")
}

/**
 * A report on the due list, followed by a line that counts the files waiting
 * for a retry while there are any. Those files are not due until they grow,
 * so without the line a report that nothing is due would leave them behind.
 * A report on the retry list stays as it is.
 */
export async function withRetryNotice(
  context: ListContext,
  selector: SplitSelector,
  report: string,
): Promise<string> {
  if (selector !== "next") return report
  const waiting = (await listRetrySplitFiles(context)).length
  if (waiting === 0) return report
  const count =
    waiting === 1 ? "1 source file waits" : `${waiting} source files wait`
  return `${report}\n${count} for a retry: split print next-retry`
}
