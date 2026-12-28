import { stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import { execa } from "execa"
import type { ExecutionContext } from "./context.js"
import { type MovedSeriesFiles, moveSeriesHandoffs } from "./evidence.js"
import {
  fetchSeedTryCommit,
  removeWorktreeCopy,
  seedTryCheckout,
} from "./seed-try.js"
import {
  keptChainOf,
  readCurrentSeedTry,
  type SeedTryChain,
  type SeedTryRecord,
  seedTryCopyPath,
  writeSeedTryRecord,
} from "./seed-try-records.js"

const positiveIntegerPattern = /^[1-9]\d*$/
const partialTagPattern = /^([aog])([btu])?([lmhx])?$/

export type KeptCommit = {
  readonly sha: string
  readonly subject: string
}

export type CherryPickResult =
  | {
      readonly ok: true
      readonly commits: readonly KeptCommit[]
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
  readonly removeCopy?: typeof removeWorktreeCopy
  readonly moveHandoffs?: (
    roundRoot: string,
    destination: string,
    label: string,
  ) => Promise<MovedSeriesFiles>
}

export type KeepSeedTryResult = {
  readonly tryFolder: string
  readonly record: SeedTryRecord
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
 * exact messages. When Git refuses any commit, restore `HEAD` without losing
 * local changes (staged or unstaged) and return Git's message.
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
      COMMIT_SERIES: "",
      COMMIT_OPEN_CONTESTS: "",
    },
  })

  if (pick.exitCode !== 0) {
    const gitMessage = [pick.stderr, pick.stdout]
      .map((part) => part.trim())
      .filter(Boolean)
      .join("\n")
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
            gitMessage: [
              gitMessage,
              `git cherry-pick --abort failed: ${abortDetail}`,
            ]
              .filter(Boolean)
              .join("\n"),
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
            gitMessage: [
              gitMessage,
              `git cherry-pick --quit failed: ${quitDetail}`,
            ]
              .filter(Boolean)
              .join("\n"),
          }
        }
      }
    }
    return {
      ok: false,
      gitMessage: gitMessage.length > 0 ? gitMessage : "git cherry-pick failed",
    }
  }

  const { stdout } = await execa(
    "git",
    ["rev-list", "--reverse", `${headBefore}..HEAD`],
    { cwd: repoEduRoot },
  )
  const landedShas = stdout.length === 0 ? [] : stdout.split("\n")
  const landed: KeptCommit[] = []
  for (const sha of landedShas) {
    const subject = (
      await execa("git", ["show", "-s", "--format=%s", sha], {
        cwd: repoEduRoot,
      })
    ).stdout
    landed.push({ sha, subject })
  }
  return { ok: true, commits: landed }
}

/**
 * Land the chosen chain's build and fix commits on Repo Edu's `HEAD` in order,
 * persist the landed commit SHAs in `try.json`, move any remaining handoffs of
 * the try's chains from `active/` into the try folder and remove every worktree
 * copy of the try. Leaves `HEAD`, local changes, `try.json`, handoffs and
 * copies untouched when Git refuses to apply the commits.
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
  const removeCopy = dependencies.removeCopy ?? removeWorktreeCopy
  const moveHandoffs = dependencies.moveHandoffs ?? moveSeriesHandoffs

  const current = await readTry(input.context.evidenceRoot, input.seedName)
  if (current === null)
    throw new Error(`No seed try recorded for ${input.seedName}.`)
  const { record, tryFolder } = current

  const alreadyKept = keptChainOf(record)
  if (alreadyKept !== null)
    throw new Error(
      `Try of ${input.seedName} already kept chain ${alreadyKept.index} (${alreadyKept.coder.assistant} ${alreadyKept.release} ${alreadyKept.coder.effort}). Start a new try with pnpm audit-round file-audit build ${input.seedName} to try again.`,
    )

  if (record.status === "in-progress")
    throw new Error(
      `Try of ${input.seedName} is still running. Keep a chain after its run has stopped. If no run is active, continue it with pnpm audit-round file-audit build ${input.seedName}.`,
    )

  const chain = resolveKeepChain(record, input.coder)
  if (chain.build.status !== "built" || chain.build.commit === null)
    throw new Error(
      `Chain ${chain.index} (${chain.coder.assistant} ${chain.release} ${chain.coder.effort}) of ${input.seedName} has not finished building (status: ${chain.build.status}).`,
    )

  const sourceCommits = [chain.build.commit, ...chain.series.commits]
  const triesRoot = await seedTryCheckout(input.context.repoEduRoot)
  // A clone may have no local branch for this build. The last recorded
  // commit brings the build and every earlier fix with it.
  const lastCommit = chain.series.commits.at(-1) ?? chain.build.commit
  await fetchSeedTryCommit(triesRoot, input.context.repoEduRoot, lastCommit)
  const applied = await cherryPick(
    input.context.repoEduRoot,
    sourceCommits,
    input.env,
  )
  if (!applied.ok) {
    return {
      status: "failed",
      tryFolder,
      record,
      chain,
      gitMessage: applied.gitMessage,
    }
  }
  if (applied.commits.length !== sourceCommits.length)
    throw new Error(
      `Expected ${sourceCommits.length} kept ${sourceCommits.length === 1 ? "commit" : "commits"} in Repo Edu HEAD, found ${applied.commits.length}.`,
    )

  const keptShas = applied.commits.map((commit) => commit.sha)
  const updatedChains = record.chains.map((candidate) =>
    candidate.index === chain.index
      ? { ...candidate, keptCommits: keptShas }
      : candidate,
  )
  const updatedRecord: SeedTryRecord = {
    ...record,
    status: record.status === "passed" ? "finished" : record.status,
    chains: updatedChains,
  }
  await writeTry(tryFolder, updatedRecord)

  const roundRoot =
    input.context.roundRoot ?? join(input.context.evidenceRoot, "active")
  let removedCopies = 0
  for (const entry of updatedRecord.chains) {
    if (entry.series.label !== null)
      await moveHandoffs(roundRoot, tryFolder, entry.series.label)
    await removeCopy(
      triesRoot,
      seedTryCopyPath(input.context.repoEduRoot, entry.copy),
    )
    removedCopies += 1
  }

  const updatedChain = updatedChains.find(
    (candidate) => candidate.index === chain.index,
  ) as SeedTryChain
  return {
    status: "kept",
    tryFolder,
    record: updatedRecord,
    chain: updatedChain,
    commits: applied.commits,
    removedCopies,
  }
}
