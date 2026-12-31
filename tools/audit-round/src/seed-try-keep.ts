import { stat } from "node:fs/promises"
import { resolve } from "node:path"
import { execa } from "execa"
import { join as shellJoin } from "shellwords"
import type { ExecutionContext } from "./context.js"
import { errorMessage } from "./feedback.js"
import { readSeriesRoundData } from "./round-data-files.js"
import { seedTryName } from "./round-paths.js"
import {
  archiveNotice,
  archiveSeedTry,
  fetchSeedTryCommit,
  removeArchivedCopies,
  seedTryCheckout,
} from "./seed-try-archive.js"
import { seriesFixCommits } from "./seed-try-chain.js"
import {
  isContinuingSeedTry,
  keptChainOf,
  readCurrentSeedTry,
  type SeedTryChain,
  type SeedTryRecord,
  writeSeedTryRecord,
} from "./seed-try-records.js"

const positiveIntegerPattern = /^[1-9]\d*$/
const partialTagPattern = /^([aog])([btu])?([lmhx])?$/
const checkoutWarning = "The Repo Edu checkout may have changed."

export type KeptCommit = {
  readonly sha: string
  readonly subject: string
}

export type CherryPickResult =
  | {
      readonly ok: true
      readonly headBefore: string
    }
  | {
      readonly ok: false
      readonly gitMessage: string
    }

export type KeepSeedTryInput = {
  readonly context: Pick<ExecutionContext, "repoEduRoot" | "evidenceRoot"> &
    Partial<Pick<ExecutionContext, "roundRoot">>
  readonly seedName: string
  readonly coder: string
  readonly env?: NodeJS.ProcessEnv
}

export type KeepSeedTryDependencies = {
  readonly readTry?: typeof readCurrentSeedTry
  readonly writeTry?: typeof writeSeedTryRecord
  readonly cherryPick?: (
    repoEduRoot: string,
    commits: readonly string[],
    env?: NodeJS.ProcessEnv,
  ) => Promise<CherryPickResult>
}

export type KeepSeedTryResult = {
  readonly tryFolder: string
  readonly record: SeedTryRecord
  readonly archive: string | null
} & (
  | {
      readonly status: "kept"
      readonly chain: SeedTryChain
      readonly commits: readonly KeptCommit[]
      readonly removedCopies: number
    }
  | {
      readonly status: "failed"
      readonly chain: SeedTryChain
      readonly gitMessage: string
    }
)

function chainSummary(chain: SeedTryChain): string {
  return `${chain.index} (${chain.coder.assistant} ${chain.release} ${chain.coder.effort}, ${chain.tag})`
}

/**
 * Resolve `<coder>` for `file-audit keep <seed> <coder>` to one chain of the
 * try: by 1-based build number, capability tag (full or partial), assistant
 * name, configured model, resolved release or full coder label.
 */
export function resolveKeepChain(
  record: SeedTryRecord,
  selector: string,
): SeedTryChain {
  const trimmed = selector.trim()
  const available = record.chains.map(chainSummary).join("; ")
  if (positiveIntegerPattern.test(trimmed)) {
    const index = Number(trimmed)
    const match = record.chains.find((chain) => chain.index === index)
    if (match === undefined)
      throw new Error(
        `No build ${index} in try of ${record.seed.name}. Available chains: ${available}.`,
      )
    return match
  }

  const tagMatch = partialTagPattern.exec(trimmed)
  const matches = record.chains.filter((chain) => {
    if (
      chain.tag === trimmed ||
      chain.coder.assistant === trimmed ||
      chain.coder.model === trimmed ||
      chain.release === trimmed ||
      `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}` ===
        trimmed ||
      `${chain.coder.assistant} ${chain.coder.model} ${chain.coder.effort}` ===
        trimmed ||
      `${chain.release} ${chain.coder.effort}` === trimmed ||
      `${chain.coder.model} ${chain.coder.effort}` === trimmed
    )
      return true
    if (tagMatch === null) return false
    const [, vendor, tier, effort] = tagMatch
    return (
      chain.tag[0] === vendor &&
      (tier === undefined || chain.tag[1] === tier) &&
      (effort === undefined || chain.tag[2] === effort)
    )
  })

  if (matches.length === 0)
    throw new Error(
      `No chain matching "${trimmed}" in try of ${record.seed.name}. Available chains: ${available}.`,
    )
  if (matches.length > 1)
    throw new Error(
      `"${trimmed}" matches ${matches.length} chains in try of ${record.seed.name}: ${matches.map(chainSummary).join("; ")}. Name the chain by its build number.`,
    )
  return matches[0]
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

async function gitPath(cwd: string, name: string): Promise<string> {
  const { stdout } = await execa("git", ["rev-parse", "--git-path", name], {
    cwd,
  })
  return resolve(cwd, stdout)
}

/**
 * Cherry-pick a chain's commits onto Repo Edu's `HEAD` in order, keeping their
 * exact messages. If Git refuses a commit, report whether it could undo
 * the earlier commits and include Git's message.
 */
export async function cherryPickChainCommits(
  repoEduRoot: string,
  commits: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<CherryPickResult> {
  const headBefore = (
    await execa("git", ["rev-parse", "HEAD"], { cwd: repoEduRoot })
  ).stdout
  const cherryPickHeadPath = await gitPath(repoEduRoot, "CHERRY_PICK_HEAD")
  const sequencerPath = await gitPath(repoEduRoot, "sequencer")
  const hadCherryPickState =
    (await pathExists(cherryPickHeadPath)) || (await pathExists(sequencerPath))

  const pick = await execa("git", ["cherry-pick", ...commits], {
    cwd: repoEduRoot,
    reject: false,
    env: {
      ...(env ?? process.env),
      COMMIT_AUDITOR: "",
      COMMIT_PHASES: "",
      COMMIT_FORM: "",
      COMMIT_OPEN_CONTESTS: "",
    },
  })

  if (pick.exitCode !== 0) {
    const gitMessage =
      [pick.stderr, pick.stdout]
        .map((part) => part.trim())
        .filter(Boolean)
        .join("\n") || "git cherry-pick failed"
    const unchanged = `Nothing landed and local changes remain.\n${gitMessage}`
    if (!hadCherryPickState) {
      const headNow = (
        await execa("git", ["rev-parse", "HEAD"], { cwd: repoEduRoot })
      ).stdout
      const hasCherryPickHead = await pathExists(cherryPickHeadPath)
      const hasSequencer = await pathExists(sequencerPath)
      if (headNow !== headBefore || hasCherryPickHead) {
        const aborted = await execa("git", ["cherry-pick", "--abort"], {
          cwd: repoEduRoot,
          reject: false,
        })
        if (aborted.exitCode !== 0) {
          const abortDetail = [aborted.stderr, aborted.stdout]
            .map((part) => part.trim())
            .filter(Boolean)
            .join("\n")
          return {
            ok: false,
            gitMessage: `${checkoutWarning}\n${gitMessage}\ngit cherry-pick --abort failed: ${abortDetail}`,
          }
        }
      } else if (hasSequencer) {
        // Git refused before changing HEAD or the working tree (e.g. staged
        // changes); `--quit` clears the sequencer without resetting the index.
        const quit = await execa("git", ["cherry-pick", "--quit"], {
          cwd: repoEduRoot,
          reject: false,
        })
        if (quit.exitCode !== 0) {
          const quitDetail = [quit.stderr, quit.stdout]
            .map((part) => part.trim())
            .filter(Boolean)
            .join("\n")
          return {
            ok: false,
            gitMessage: `${unchanged}\ngit cherry-pick --quit failed: ${quitDetail}`,
          }
        }
      }
    }
    return { ok: false, gitMessage: unchanged }
  }

  return { ok: true, headBefore }
}

/**
 * Land the chosen chain's build and fix commits on Repo Edu's `HEAD` in order,
 * persist the landed commit IDs in `try.json` and finish the archive before
 * removing any copy. A saved keep can only finish outstanding work.
 *
 * Any chain with a landed build can be kept once the try's run has stopped,
 * whether its series finished or stopped early. A running try is refused
 * because keeping removes the copies its sessions work in.
 */
export async function keepSeedTry(
  input: KeepSeedTryInput,
  dependencies: KeepSeedTryDependencies = {},
): Promise<KeepSeedTryResult> {
  const readTry = dependencies.readTry ?? readCurrentSeedTry
  const writeTry = dependencies.writeTry ?? writeSeedTryRecord
  const cherryPick = dependencies.cherryPick ?? cherryPickChainCommits

  const current = await readTry(input.context.evidenceRoot, input.seedName)
  if (current === null)
    throw new Error(`No seed try recorded for ${input.seedName}.`)
  const { record, tryFolder } = current

  if (record.status === "in-progress")
    throw new Error(
      `Try of ${input.seedName} is still running. Keep a chain after its run has stopped. If no run is active, continue it with pnpm audit-round file-audit build ${input.seedName}.`,
    )

  const chain = resolveKeepChain(record, input.coder)
  const retry = seedTryKeepCommand(input.seedName, chain.index)
  const alreadyKept = keptChainOf(record)
  const triesRoot = await seedTryCheckout(
    input.context.repoEduRoot,
    current,
    retry,
  ).catch((error: unknown) => {
    if (!isContinuingSeedTry(record)) throw error
    throw new Error(
      `${errorMessage(error)}\n${archiveNotice(tryFolder, null)}`,
      {
        cause: error,
      },
    )
  })
  if (alreadyKept !== null) {
    const refusal = new Error(
      `Try of ${input.seedName} already kept chain ${alreadyKept.index}. Start a new try with pnpm audit-round file-audit build ${input.seedName} to try again.`,
    )
    if (chain !== alreadyKept) throw refusal
    const archive = await archiveSeedTry(triesRoot, current, retry)
    const { removedCopies, removedBranches } = await removeArchivedCopies(
      triesRoot,
      tryFolder,
      record,
      archive.sha,
      input.context,
      retry,
    )
    if (!archive.created && removedCopies === 0 && removedBranches === 0)
      throw refusal
    return {
      status: "kept",
      tryFolder,
      record,
      chain,
      commits: [],
      removedCopies,
      archive: archive.sha,
    }
  }
  if (chain.build.status !== "built" || chain.build.commit === null)
    throw new Error(
      `Chain ${chain.index} (${chain.coder.assistant} ${chain.release} ${chain.coder.effort}) of ${input.seedName} has not finished building (status: ${chain.build.status}).`,
    )

  // A finished or passed try may still need its archive entry. An early
  // keep ends a stopped try only once the kept IDs have been saved.
  const previous =
    record.status === "stopped"
      ? null
      : await archiveSeedTry(triesRoot, current, retry)

  let sourceCommits: readonly [string, ...string[]]
  try {
    const fixes = new Set(chain.series.commits)
    const { label } = chain.series
    if (record.status === "stopped" && label !== null) {
      // A round can save a fix before the next Git read stops the update to try.json.
      const rounds = await readSeriesRoundData({ roundRoot: tryFolder }, label)
      for (const sha of await seriesFixCommits(triesRoot, rounds))
        fixes.add(sha)
    }
    sourceCommits = [chain.build.commit, ...fixes]
    await fetchSeedTryCommit(
      triesRoot,
      input.context.repoEduRoot,
      sourceCommits[sourceCommits.length - 1],
    )
  } catch (error) {
    throw new Error(
      `Could not collect the chosen commits. Nothing landed in Repo Edu.\n${errorMessage(error)}\n${archiveNotice(tryFolder, previous?.sha ?? null)}`,
      { cause: error },
    )
  }
  let applied: CherryPickResult
  try {
    applied = await cherryPick(
      input.context.repoEduRoot,
      sourceCommits,
      input.env,
    )
  } catch (error) {
    // A Git read can fail before the pick or while checking whether to undo it.
    applied = {
      ok: false,
      gitMessage: `${checkoutWarning}\n${errorMessage(error)}`,
    }
  }
  if (!applied.ok) {
    return {
      status: "failed",
      tryFolder,
      record,
      chain,
      archive: previous?.sha ?? null,
      gitMessage: applied.gitMessage,
    }
  }
  // Once Git succeeds, even a failed read leaves an unrecorded pick.
  const range = `${applied.headBefore}..HEAD`
  const commits: KeptCommit[] = []
  let updatedRecord: SeedTryRecord
  let updatedChain: SeedTryChain
  try {
    const { stdout } = await execa(
      "git",
      [
        "log",
        "--reverse",
        "--no-show-signature",
        "--format=%H%x00%s",
        range,
        "--",
      ],
      { cwd: input.context.repoEduRoot },
    )
    for (const line of stdout.split("\n").filter(Boolean)) {
      const [sha, subject] = line.split("\0")
      commits.push({ sha, subject })
    }
    if (commits.length !== sourceCommits.length)
      throw new Error(
        `Expected ${sourceCommits.length} kept ${sourceCommits.length === 1 ? "commit" : "commits"} in Repo Edu HEAD, found ${commits.length}.`,
      )

    updatedChain = {
      ...chain,
      series: { ...chain.series, commits: sourceCommits.slice(1) },
      keptCommits: commits.map(({ sha }) => sha),
    }
    updatedRecord = {
      ...record,
      status: record.status === "passed" ? "finished" : record.status,
      chains: record.chains.map((candidate) =>
        candidate === chain ? updatedChain : candidate,
      ),
    }
    await writeTry(tryFolder, updatedRecord)
  } catch (error) {
    const landed = `Chain ${chain.index} of ${seedTryName(tryFolder)} landed in Repo Edu`
    const ids = commits.map(({ sha }) => sha).join(" ")
    throw new Error(
      [
        commits.length === sourceCommits.length
          ? `${landed}: ${ids}.`
          : `${landed}.${ids ? ` Git returned these IDs: ${ids}.` : ""} Inspect ${range} to identify the picked commits.`,
        `The try record was not saved: ${errorMessage(error)}`,
        archiveNotice(tryFolder, previous?.sha ?? null),
        "An archive retry cannot repair this. The working folders have not been removed.",
        ...(previous === null
          ? [
              "Do not run build before the repair. It would continue the stopped try.",
            ]
          : []),
        `Remove only those commits from Repo Edu. Leave other work in place. Once the record can be saved, run ${retry} again.`,
      ].join("\n"),
      { cause: error },
    )
  }
  const archive =
    previous ??
    (await archiveSeedTry(
      triesRoot,
      { tryFolder, record: updatedRecord },
      retry,
    ))
  const { removedCopies } = await removeArchivedCopies(
    triesRoot,
    tryFolder,
    updatedRecord,
    archive.sha,
    input.context,
    retry,
  )

  return {
    status: "kept",
    tryFolder,
    record: updatedRecord,
    chain: updatedChain,
    commits,
    removedCopies,
    archive: archive.sha,
  }
}

/** The command that keeps one chain of a try by its build number. */
export function seedTryKeepCommand(seedName: string, index: number): string {
  return shellJoin([
    "pnpm",
    "audit-round",
    "file-audit",
    "keep",
    seedName,
    String(index),
  ])
}
