import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative, resolve } from "node:path"
import { execa } from "execa"
import { z } from "zod"
import type { ExecutionContext } from "./context.js"
import { type MoveList, moveListText, readMoveList } from "./move-list.js"
import { efforts } from "./phase.js"
import { capabilityTag } from "./round-data.js"
import {
  designFilename,
  designsFilename,
  readDesignFilename,
  readSplitFilename,
  splitFolder,
  splitLabel,
} from "./round-paths.js"
import { densitySchema } from "./settings.js"
import { numberedListPath, splitSource } from "./target.js"

const designRecord = z.strictObject({
  number: z.int().positive(),
  tag: capabilityTag,
  model: z.string().min(1),
  effort: z.enum(efforts),
  designer: z.int().positive().nullable(),
  density: densitySchema.nullable(),
})
export type DesignRecord = z.infer<typeof designRecord>
export type Writer = Pick<DesignRecord, "tag" | "model" | "effort">
export type NumberedDesign = ReturnType<typeof numberedDesign>

export function numberedDesign(
  list: MoveList,
  size: number,
  record: DesignRecord,
) {
  return { text: moveListText(list, size), list, record }
}

export async function nextSplitNumber(
  folder: string,
  label: string,
  kind: "design" | "pick",
) {
  let names: string[]
  try {
    names = await readdir(folder)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 1
    throw error
  }
  let last = 0
  for (const name of names) {
    const saved = readSplitFilename(name, kind)
    if (saved?.label === label) last = Math.max(last, saved.number)
  }
  return last + 1
}

async function designRecords(folder: string, label: string) {
  let text: string
  try {
    text = await readFile(join(folder, designsFilename(label)), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
  return z.array(designRecord).parse(JSON.parse(text))
}

export async function saveDesigns(
  folder: string,
  label: string,
  designs: readonly NumberedDesign[],
) {
  if (designs.length === 0) return
  await mkdir(folder, { recursive: true })
  const records = await designRecords(folder, label)
  for (const { text, record } of designs) {
    await writeFile(
      join(folder, designFilename(label, record.number, record.tag)),
      text,
    )
    records.push(record)
  }
  const path = join(folder, designsFilename(label))
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(records, null, 2)}\n`)
  await rename(temporary, path)
}

/** Read only the selected designs, in number order, using each saved writer's tag. */
export async function loadDesigns(
  folder: string,
  source: string,
  numbers: readonly number[],
): Promise<readonly NumberedDesign[]> {
  const label = splitLabel(source)
  const records = await designRecords(folder, label)
  const designs: NumberedDesign[] = []
  for (const number of [...new Set(numbers)].sort((a, b) => a - b)) {
    const record = records.find((entry) => entry.number === number)
    if (!record)
      throw new Error(`No matching writer record for design ${number}`)
    const path = join(folder, designFilename(label, number, record.tag))
    const text = await readFile(path, "utf8")
    const list = readMoveList(text)
    if (list.source !== source)
      throw new Error(`Design ${number}'s file name and source disagree`)
    designs.push({ text, list, record })
  }
  return designs
}

export type NamedDesign = {
  list: MoveList
  text: string
  number: number
  tag?: string
}

/** Read the exact file the user named. */
export async function namedDesign(
  context: ExecutionContext,
  cwd: string,
  value: string,
): Promise<NamedDesign> {
  const path = resolve(cwd, value)
  const saved = readDesignFilename(basename(path))
  if (saved !== null) {
    if (dirname(path) !== splitFolder(context.evidenceRoot, saved.label))
      throw new Error("Name a saved design in the evidence checkout")
    const text = await readFile(path, "utf8")
    const list = readMoveList(text)
    const source = await splitSource(context.repoEduRoot, list.source)
    if (splitLabel(source) !== saved.label)
      throw new Error("The design's file name and source disagree")
    return { list, text, number: saved.number, tag: saved.tag }
  }
  const file = value.startsWith("splits/")
    ? value
    : relative(context.planRoot, path)
  const number = /\.(\d{2,})\.mv\.md$/.exec(file)?.[1]
  if (!file.startsWith("splits/") || number === undefined)
    throw new Error("Name a numbered committed list or a saved design")
  const text = (
    await execa("git", ["show", `HEAD:${file}`], {
      cwd: context.planRoot,
      stripFinalNewline: false,
    })
  ).stdout
  const list = readMoveList(text)
  const source = await splitSource(context.repoEduRoot, list.source)
  if (file !== numberedListPath(source, Number(number)))
    throw new Error("The list's file name and source disagree")
  return { list, text, number: Number(number) }
}

export async function savedDesign(
  folder: string,
  label: string,
  named: NamedDesign,
) {
  const records = await designRecords(folder, label)
  const record = records.find((entry) => entry.number === named.number)
  if (
    !record ||
    (named.tag !== undefined &&
      (record.designer === null || record.tag !== named.tag))
  )
    throw new Error(`No matching writer record for design ${named.number}`)
  return { text: named.text, list: named.list, record }
}
