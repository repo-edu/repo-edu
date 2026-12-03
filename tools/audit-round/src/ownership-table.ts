import { readFile } from "node:fs/promises"
import { join, posix } from "node:path"
import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmTableFromMarkdown } from "mdast-util-gfm-table"
import { gfmTable } from "micromark-extension-gfm-table"
import type { AttemptFile } from "./split-attempt.js"

/**
 * Add file names to the row of an ownership table that names `source` in its
 * first column, directly after that name. A split moves part of what the
 * source owned into each file it creates. The row's files then still own
 * together what the row says, and the sections it names still describe them,
 * so the row stays true without new wording. A table with no row for the
 * source comes back unchanged. Every other byte stays as it was.
 */
export function addToSourceRow(
  table: string,
  source: string,
  added: readonly string[],
): string {
  const tree = fromMarkdown(table, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  })
  for (const node of tree.children) {
    if (node.type !== "table") continue
    for (const row of node.children) {
      const end = row.children[0]?.children.find(
        (child) => child.type === "inlineCode" && child.value === source,
      )?.position?.end.offset
      if (end === undefined) continue
      const names = added.map((name) => `, \`${name}\``).join("")
      return `${table.slice(0, end)}${names}${table.slice(end)}`
    }
  }
  return table
}

/**
 * The ownership table of the source's package as a split leaves it, as one
 * more file for the split to write. A package may keep such a table at
 * `references/ownership.md`, with a row for each file directly under its
 * `src/`. Every file the split creates beside such a source joins the
 * source's row. Null when the split changes no table: the source or every
 * created file stands elsewhere, the package keeps no table or the table has
 * no row for the source.
 */
export async function ownershipTableFile(
  repoEduRoot: string,
  packageRoot: string,
  source: string,
  files: readonly AttemptFile[],
): Promise<AttemptFile | null> {
  const folder = posix.dirname(source)
  if (folder !== `${packageRoot}/src`) return null
  const created = files
    .filter((file) => file.isNew && posix.dirname(file.path) === folder)
    .map((file) => posix.basename(file.path))
  if (created.length === 0) return null
  const path = `${packageRoot}/references/ownership.md`
  let table: string
  try {
    table = await readFile(join(repoEduRoot, path), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
  const text = addToSourceRow(table, posix.basename(source), created)
  return text === table ? null : { path, text, isNew: false }
}
