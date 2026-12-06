import { readFile, stat } from "node:fs/promises"
import { join, posix } from "node:path"
import { InvalidArgumentError } from "commander"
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

/**
 * The source a split call names, as a path relative to the Repo Edu root with
 * `/` separators. It must name a file inside one workspace package, because
 * that package's tests prove the split.
 */
export async function splitSource(
  repoEduRoot: string,
  value: string,
): Promise<string> {
  const source = posix.normalize(value)
  if (posix.isAbsolute(source) || source === ".." || source.startsWith("../"))
    throw new InvalidArgumentError(
      "Name the source file by its path relative to the Repo Edu root.",
    )
  if (!/^(?:apps|packages|tools)\/[^/]+\/./.test(source))
    throw new InvalidArgumentError(
      `${source} is outside the workspace packages under apps/, packages/ and tools/.`,
    )
  let file: Awaited<ReturnType<typeof stat>>
  try {
    file = await stat(join(repoEduRoot, source))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    throw new InvalidArgumentError(
      `No file ${source} in the Repo Edu checkout ${repoEduRoot}.`,
    )
  }
  if (!file.isFile()) throw new InvalidArgumentError(`${source} is not a file.`)
  return source
}
