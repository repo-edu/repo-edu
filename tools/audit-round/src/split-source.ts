import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { execa } from "execa"

/**
 * Git's blob hash of the source as `git hash-object` prints it, after the
 * line-ending normalisation of the repository's attributes.
 */
export async function blobHash(
  repoEduRoot: string,
  source: string,
  contents?: Buffer,
): Promise<string> {
  return (
    await execa(
      "git",
      contents === undefined
        ? ["hash-object", "--", source]
        : ["hash-object", "--path", source, "--stdin"],
      { cwd: repoEduRoot, input: contents },
    )
  ).stdout.trim()
}

/**
 * Count the lines of a UTF-8 source text: every line including blank lines and
 * a final line without a newline counts, and an empty text has zero lines.
 */
export function countLines(text: string): number {
  return text.length === 0
    ? 0
    : text.split("\n").length - Number(text.endsWith("\n"))
}

/** Read one source file from disk and count its lines with `countLines`. */
export async function countSourceLines(
  repoEduRoot: string,
  source: string,
): Promise<number> {
  return countLines(await readFile(join(repoEduRoot, source), "utf8"))
}

export async function sourceSnapshot(repoEduRoot: string, source: string) {
  const contents = await readFile(join(repoEduRoot, source))
  return {
    source,
    hash: await blobHash(repoEduRoot, source, contents),
    size: countLines(contents.toString("utf8")),
  }
}

/** The workspace package a source belongs to, as `pnpm test` names it. */
export function sourcePackage(source: string): string {
  const [group, name] = source.split("/")
  return `${group}/${name}`
}
