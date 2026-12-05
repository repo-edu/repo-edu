import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join, posix } from "node:path"
import { execa } from "execa"
import { lock } from "proper-lockfile"
import type { CommitStamps } from "./commit-msg.js"
import type { ExecutionContext } from "./context.js"
import { commitOnly, type LifecycleCommit } from "./lifecycle.js"
import { ownershipTableFile } from "./ownership-table.js"
import type { PhaseFailure } from "./phase.js"
import { designFilename, splitFolder, splitLabel } from "./round-paths.js"
import type { AuditorSeat, SplitOption } from "./selection.js"
import type { AttemptFile, AttemptReply } from "./split-attempt.js"
import {
  designSplit,
  type Moves,
  pickSplit,
  type SplitSessions,
} from "./split-design.js"
import { type SplitRecord, writeSplitRecords } from "./split-records.js"
import type { SplitResult, SplitResultWord } from "./split-result.js"
import { loadDesigns, type NumberedDesign } from "./split-saved-designs.js"
import { parseSubject } from "./subject.js"

/**
 * One split call. A design call may name its designers and a pick call its
 * picker, each in place of the settings' own. An apply call and a try call
 * each name one saved design of the source by its number.
 */
export type SplitCall =
  | { mode: "run"; source: string }
  | {
      mode: "design"
      source: string
      designers?: readonly AuditorSeat<SplitOption>[]
    }
  | {
      mode: "pick"
      source: string
      numbers: readonly number[]
      picker?: AuditorSeat<SplitOption>
    }
  | { mode: "apply"; source: string; number: number }
  | { mode: "try"; source: string; number: number }
type SavedDesignMode = { mode: "apply" | "try" }
export type SplitRequest =
  | Extract<SplitCall, SavedDesignMode>
  | (Exclude<SplitCall, SavedDesignMode> & { sessions: SplitSessions })

/** Whether a call names one saved design. Such a call starts no assistant. */
export function namesSavedDesign<C extends { mode: string }>(
  call: C,
): call is Extract<C, SavedDesignMode> {
  return call.mode === "apply" || call.mode === "try"
}

type EndedSplit = {
  status: "result"
  result: SplitResult
  /** The number of the design a pick chose, which its apply command names. */
  design?: number
}
/** How a try call ended: the move tool's word and, unless clean, its reason. */
type TriedSplit = {
  status: "tried"
  design: number
  outcome: AttemptReply["outcome"]
  message: string | null
}
type SplitOutcome =
  | EndedSplit
  | TriedSplit
  | { status: "designs-saved"; designs: readonly NumberedDesign[] }
  | (PhaseFailure & { pickNumbers?: readonly number[] })
/**
 * Runs one piece of the runner's own work and reports it: a start line, a
 * place in the live status line and an ending line with the time it took and
 * the outcome's word.
 */
export type SplitStep = <T>(
  name: string,
  work: () => Promise<T>,
  outcome: (value: T) => string,
) => Promise<T>
export type SplitDependencies = {
  attempt: (list: Moves) => Promise<AttemptReply>
  /** Run one pnpm command and return its output when it fails. */
  check: (args: readonly string[]) => Promise<string | null>
  /** Keep a failed command's output off the terminal and return the path that holds it. */
  keep: (text: string) => Promise<string>
  message: (text: string) => Promise<void>
  step: SplitStep
}

/** A commit whose environment carries no round's stamps, so its own record stands. */
const ownRecord: CommitStamps = { auditor: null, phases: null, series: null }

/**
 * Git's blob hash of the source as `git hash-object` prints it, after the
 * line-ending normalisation of the repository's attributes.
 */
async function blobHash(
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

async function sourceSnapshot(repoEduRoot: string, source: string) {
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
 * Hold the split lock while `work` runs. Two calls never change files at the
 * same time, so a second call waits for the lock. The lock lives in the Repo
 * Edu checkout's Git folder, beside the working tree it guards, and frees
 * itself 10 seconds after a killed holder stops refreshing it. A call that
 * finds the lock held hands its wait to `waiting`, so the caller can show it.
 */
export async function withSplitLock<T>(
  repoEduRoot: string,
  work: () => Promise<T>,
  waiting: (
    acquire: () => Promise<() => Promise<void>>,
  ) => Promise<() => Promise<void>> = (acquire) => acquire(),
): Promise<T> {
  const gitDir = (
    await execa("git", ["rev-parse", "--absolute-git-dir"], {
      cwd: repoEduRoot,
    })
  ).stdout.trim()
  const options = {
    lockfilePath: join(gitDir, "audit-round-split.lock"),
    realpath: false,
  }
  let release: () => Promise<void>
  try {
    release = await lock(gitDir, options)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ELOCKED") throw error
    release = await waiting(() =>
      lock(gitDir, {
        ...options,
        retries: { forever: true, minTimeout: 200, maxTimeout: 1000 },
      }),
    )
  }
  try {
    return await work()
  } finally {
    await release()
  }
}

/** Run one pnpm command in Repo Edu and return its output when it fails. */
export async function runCheck(
  repoEduRoot: string,
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string | null> {
  const run = await execa("pnpm", args, {
    cwd: repoEduRoot,
    all: true,
    reject: false,
    cancelSignal: signal,
  })
  if (signal?.aborted === true) throw signal.reason
  return run.exitCode === 0 ? null : run.all.trim()
}

/** The paths of the file set that Git shows with any change beside HEAD. */
async function uncommitted(
  root: string,
  paths: readonly string[],
): Promise<readonly string[]> {
  const { stdout } = await execa(
    "git",
    [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignored",
      "--",
      ...paths,
    ],
    { cwd: root },
  )
  return stdout
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.slice(3))
}

/** One file as the split found it: its text, or null when the split creates it. */
type Original = { readonly path: string; readonly text: string | null }

/** Put every file of the split back as it was: restore its text or remove it. */
async function restore(
  repoEduRoot: string,
  originals: readonly Original[],
): Promise<void> {
  for (const { path, text } of originals) {
    const file = join(repoEduRoot, path)
    if (text === null) await rm(file, { force: true })
    else await writeFile(file, text, "utf8")
  }
}

/** A target list in words, as `a`, `a and b` or `a, b and c`. */
function listed(names: readonly string[]): string {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

export async function runSplit(
  context: ExecutionContext,
  request: SplitRequest,
  dependencies: SplitDependencies,
): Promise<SplitOutcome> {
  const { repoEduRoot, evidenceRoot } = context
  const { source } = request
  const folder = splitFolder(evidenceRoot, source)
  const say = dependencies.message
  const { step } = dependencies
  // Every write and the one trial run under the split lock. A call that has
  // to wait for it shows the wait as a step.
  const exclusive = <T>(work: () => Promise<T>) =>
    withSplitLock(repoEduRoot, work, (acquire) =>
      step("lock wait", acquire, () => "acquired"),
    )
  const trial = (design: number, moves: Moves) =>
    step(
      `try ${design}`,
      () => dependencies.attempt(moves),
      ({ outcome }) => outcome,
    )
  // A try only asks the move tool, which compares the source's hash itself.
  if (request.mode === "try") {
    const [{ list, record }] = await loadDesigns(folder, source, [
      request.number,
    ])
    if (list.kind === "no-split")
      throw new Error(
        `Design ${record.number} of ${source} is a no-split design and holds no moves to try.`,
      )
    const reply = await exclusive(() => trial(record.number, list))
    return {
      status: "tried",
      design: record.number,
      outcome: reply.outcome,
      message: reply.outcome === "clean" ? null : reply.message,
    }
  }
  const snapshot = await sourceSnapshot(repoEduRoot, source)
  const { hash } = snapshot
  const ended = (
    result: Exclude<SplitResultWord, "blocked">,
    message: string,
  ): EndedSplit => ({
    status: "result",
    result: { result, message },
  })
  const stale = () =>
    ended("skipped", `${source} changed since the move list was designed.`)
  // A no-split result judges the file, so it ends the call and is recorded.
  const recordSource = async (
    judged:
      | { readonly result: "fine"; readonly message: string }
      | Extract<SplitResult, { result: "blocked" }>,
  ): Promise<EndedSplit> => {
    await exclusive(() =>
      writeSplitRecords(evidenceRoot, {
        [source]: { ...judged, lines: snapshot.size },
      }),
    )
    return { status: "result", result: judged }
  }
  let selected: NumberedDesign
  if (request.mode === "apply") {
    selected = (await loadDesigns(folder, source, [request.number]))[0]
    if (selected.list.hash !== hash) return stale()
  } else {
    const designed =
      request.mode === "pick"
        ? { designs: await loadDesigns(folder, source, request.numbers) }
        : await designSplit(
            snapshot,
            folder,
            request.sessions.designers,
            exclusive,
          )
    if ("status" in designed) return designed
    const { designs } = designed
    if (request.mode === "design") return { status: "designs-saved", designs }
    if (designs.some(({ list }) => list.hash !== hash)) return stale()
    const outcome = await pickSplit(
      snapshot,
      folder,
      designs,
      request.sessions.pick,
      exclusive,
      say,
    )
    if ("status" in outcome)
      return {
        ...outcome,
        pickNumbers: designs.map(({ record }) => record.number),
      }
    selected = outcome.selected
  }
  const { list, record } = selected
  // A pick tries nothing and a no-split design holds no moves to try, so only
  // the hash can show that the source changed while the sessions ran.
  if (
    request.mode !== "apply" &&
    (request.mode === "pick" || list.kind === "no-split") &&
    (await blobHash(repoEduRoot, source)) !== hash
  )
    return stale()
  // A pick only advises. The move tool tries a design in the call that carries
  // it out, and that call writes the file's record: a pick's result would
  // otherwise stand for a design the user never chose to carry out.
  if (request.mode === "pick")
    return {
      ...ended(
        "designed",
        join(folder, designFilename(record.number, record.tag)),
      ),
      design: record.number,
    }
  if (list.kind === "no-split")
    return recordSource(
      list.result === "fine"
        ? { result: "fine", message: list.reason }
        : { result: "blocked", cure: list.cure, message: list.reason },
    )
  const written = await exclusive(
    async (): Promise<
      | { ended: EndedSplit }
      | { refused: string }
      | { files: readonly AttemptFile[]; originals: readonly Original[] }
    > => {
      const reply = await trial(record.number, list)
      if (reply.outcome === "changed") return { ended: stale() }
      if (reply.outcome === "refused") return { refused: reply.message }
      // The package's ownership table is one more file of the split, so the
      // check for local edits, the restore and the commit cover it too.
      const table = await ownershipTableFile(
        repoEduRoot,
        sourcePackage(source),
        source,
        reply.files,
      )
      const files = table === null ? reply.files : [...reply.files, table]
      const dirty = await uncommitted(
        repoEduRoot,
        files.map((file) => file.path),
      )
      if (dirty.length)
        return {
          ended: ended(
            "skipped",
            `Files the split would write have uncommitted changes: ${dirty.join(", ")}.`,
          ),
        }
      const originals = await Promise.all(
        files.map(async (file) => ({
          path: file.path,
          text: file.isNew
            ? null
            : await readFile(join(repoEduRoot, file.path), "utf8"),
        })),
      )
      try {
        for (const file of files) {
          const path = join(repoEduRoot, file.path)
          await mkdir(dirname(path), { recursive: true })
          await writeFile(path, file.text)
        }
      } catch (error) {
        await restore(repoEduRoot, originals)
        throw error
      }
      return { files, originals }
    },
  )
  if ("ended" in written) return written.ended
  // The tool's refusal is the tool's own statement, so its cure is the tool.
  if ("refused" in written)
    return recordSource({
      result: "blocked",
      cure: "tool",
      message: written.refused,
    })
  const putBack = () => exclusive(() => restore(repoEduRoot, written.originals))
  // A failed command's output can run to thousands of lines, so the result
  // names the path that holds it.
  let failure: { readonly command: string; readonly kept: string } | null = null
  try {
    for (const args of [["check"], ["test", sourcePackage(source)]]) {
      const command = `pnpm ${args.join(" ")}`
      const output = await step(
        command,
        () => dependencies.check(args),
        (failed) => (failed === null ? "passed" : "failed"),
      )
      if (output === null) continue
      failure = { command, kept: await dependencies.keep(output) }
      break
    }
  } catch (error) {
    // An interrupted check proves nothing, so the split is not left half
    // judged on disk.
    await putBack()
    throw error
  }
  if (failure !== null) {
    const message = `${failure.command} failed. Output: ${failure.kept}`
    await exclusive(async () => {
      await restore(repoEduRoot, written.originals)
      await writeSplitRecords(evidenceRoot, {
        [source]: { result: "checks-failed", lines: snapshot.size, message },
      })
    })
    await say(`${failure.command} failed, so the split's files are restored.`)
    return ended("checks-failed", message)
  }
  const commit = await step(
    "commit",
    () =>
      commitSplit(
        context,
        selected,
        list,
        written.files.map((file) => file.path),
      ),
    ({ sha, subject }) => `${sha}: ${subject}`,
  )
  const targets = list.moves.map((move) => move.target)
  // The source's path already names the folder, so a target beside it reads
  // by its file name.
  const beside = (target: string) =>
    posix.dirname(target) === posix.dirname(source)
      ? posix.basename(target)
      : target
  const message = `${source} was split into ${listed(targets.map(beside))}, in commit ${commit.sha.slice(0, 6)}.`
  await exclusive(async () => {
    const updates: Record<string, SplitRecord> = {}
    for (const path of [source, ...targets]) {
      updates[path] = {
        result: "made",
        lines: await countSourceLines(repoEduRoot, path),
        message,
      }
    }
    await writeSplitRecords(evidenceRoot, updates)
  })
  return ended("made", message)
}

async function commitSplit(
  context: ExecutionContext,
  selected: NumberedDesign,
  list: Moves,
  paths: readonly string[],
): Promise<LifecycleCommit> {
  const { source } = list
  const { record } = selected
  const label = splitLabel(source)
  const names = list.moves.map((move) => posix.basename(move.target))
  const subject = `${label}/split ${record.tag} refactor(${list.area}): split ${posix.basename(source)} into ${listed(names)}`
  parseSubject(subject, "repo-edu")
  const body = [
    `${record.model} ${record.effort}`,
    "",
    `- Carries out design ${record.number} (\`${designFilename(record.number, record.tag)}\`) for \`${source}\`.`,
    ...list.moves.map((move) => `- \`${move.target}\`: ${move.responsibility}`),
  ].join("\n")
  return commitOnly({
    cwd: context.repoEduRoot,
    subject,
    body,
    paths,
    stamps: ownRecord,
  })
}
