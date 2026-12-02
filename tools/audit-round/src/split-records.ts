import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { splitRecordsPath } from "./round-paths.js"

/** Split results that judge a file and are kept in `plan-evidence/splits/records.json`. */
export const recordedSplitResults = [
  "made",
  "fine",
  "needs-plan",
  "checks-failed",
] as const

export type RecordedSplitResult = (typeof recordedSplitResults)[number]

export const splitRecordSchema = z.strictObject({
  result: z.enum(recordedSplitResults),
  lines: z.int().nonnegative(),
  message: z.string().regex(/\S/),
})

export const splitRecordsSchema = z.record(z.string().min(1), splitRecordSchema)

export type SplitRecord = z.infer<typeof splitRecordSchema>
export type SplitRecords = Record<string, SplitRecord>

/**
 * Every recorded result keeps its full message except `checks-failed`,
 * which keeps only the first line naming the failed command while the
 * call's log keeps the whole check output.
 */
export function splitRecordMessage(
  result: RecordedSplitResult,
  message: string,
): string {
  return result === "checks-failed" ? message.split(/\r?\n/, 1)[0] : message
}

/** Read the shared split record file, or an empty object before the first record is written. */
export async function readSplitRecords(
  evidenceRoot: string,
): Promise<SplitRecords> {
  let text: string
  try {
    text = await readFile(splitRecordsPath(evidenceRoot), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}
    throw error
  }
  return splitRecordsSchema.parse(JSON.parse(text))
}

/**
 * Replace the records for the named source paths in `plan-evidence/splits/records.json`,
 * preserving other paths, sorting keys by path and publishing by rename. Callers hold
 * the split lock so concurrent split calls never lose an entry.
 */
export async function writeSplitRecords(
  evidenceRoot: string,
  updates: Readonly<Record<string, SplitRecord>>,
): Promise<void> {
  const validated = splitRecordsSchema.parse(updates)
  if (Object.keys(validated).length === 0) return
  const path = splitRecordsPath(evidenceRoot)
  const existing = await readSplitRecords(evidenceRoot)
  const merged: SplitRecords = { ...existing, ...validated }
  const sorted = Object.fromEntries(
    Object.entries(merged).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ),
  )
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(sorted, null, 2)}\n`, "utf8")
  await rename(temporary, path)
}
