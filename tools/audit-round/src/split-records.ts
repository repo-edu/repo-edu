import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import { splitRecordsPath } from "./round-paths.js"
import { cures } from "./split-result.js"

/** Split results that judge a file and are kept in `plan-evidence/splits/records.json`. */
export const recordedSplitResults = [
  "made",
  "fine",
  "blocked",
  "checks-failed",
] as const

export type RecordedSplitResult = (typeof recordedSplitResults)[number]

const lines = z.int().nonnegative()
const message = z.string().regex(/\S/)

/** A blocked record also names the cure that would let the file be split. */
export const splitRecordSchema = z.discriminatedUnion("result", [
  z.strictObject({
    result: z.enum(recordedSplitResults).exclude(["blocked"]),
    lines,
    message,
  }),
  z.strictObject({
    result: z.literal("blocked"),
    cure: z.enum(cures),
    lines,
    message,
  }),
])

export const splitRecordsSchema = z.record(z.string().min(1), splitRecordSchema)

export type SplitRecord = z.infer<typeof splitRecordSchema>
export type SplitRecords = Record<string, SplitRecord>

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
