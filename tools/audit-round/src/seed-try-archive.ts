import { realpath, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import { execa } from "execa"
import { moveSeriesHandoffs } from "./evidence.js"
import { errorMessage } from "./feedback.js"
import { readSeriesRoundData } from "./round-data-files.js"
import { seedBuildNames, seedTryName } from "./round-paths.js"
import {
  isContinuingSeedTry,
  keptChainOf,
  type SeedTryChain,
  type SeedTryRecord,
  seedTryCopyPath,
} from "./seed-try-records.js"

export type SavedSeedTry = {
  readonly tryFolder: string
  readonly record: SeedTryRecord
}

/** Only build and keep need the sibling checkout. */
export async function seedTryCheckout(
  repoEduRoot: string,
  current: SavedSeedTry | null,
  retry: string,
): Promise<string> {
  try {
    return await realpath(resolve(repoEduRoot, "../repo-edu-tries"))
  } catch (error) {
    if (current === null || isContinuingSeedTry(current.record)) throw error
    throw archiveFailure(current, retry, error)
  }
}

/** Fetch the named commits together without adding refs in the receiving checkout. */
export async function fetchSeedTryCommits(
  from: string,
  to: string,
  commits: readonly [string, ...string[]],
  signal?: AbortSignal,
): Promise<void> {
  await execa(
    "git",
    ["fetch", "--no-tags", "--no-write-fetch-head", from, ...commits],
    {
      cwd: to,
      cancelSignal: signal,
    },
  )
}

/** Remove the working folder without touching its branch. */
export async function removeWorktreeCopy(
  triesRoot: string,
  copyPath: string,
  branch?: string,
): Promise<boolean> {
  if (await hasGitCheckout(copyPath)) {
    if (branch !== undefined) {
      const { stdout } = await execa("git", ["symbolic-ref", "HEAD"], {
        cwd: copyPath,
      })
      if (stdout !== `refs/heads/${branch}`)
        throw new Error(`${copyPath} is in use by ${stdout}.`)
    }
    await execa("git", ["worktree", "remove", "--force", copyPath], {
      cwd: triesRoot,
    })
    return true
  }
  await execa("git", ["worktree", "prune"], { cwd: triesRoot })
  return false
}

export async function discardFreshBranch(
  triesRoot: string,
  branch: string,
): Promise<void> {
  // Git can register the worktree before an interrupted checkout reports failure.
  // The intended folder alone may belong to someone else.
  const { stdout: worktree } = await execa(
    "git",
    ["for-each-ref", "--format=%(worktreepath)", `refs/heads/${branch}`],
    { cwd: triesRoot },
  )
  if (worktree !== "") await removeWorktreeCopy(triesRoot, worktree)
  await execa("git", ["branch", "-D", branch], { cwd: triesRoot })
}

export async function hasGitCheckout(copyPath: string): Promise<boolean> {
  try {
    await stat(join(copyPath, ".git"))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}

const main = "refs/heads/main"

/** Search the same history whose tip the conditional write will use. */
async function findArchiveEntry(cwd: string, name: string) {
  const { stdout } = await execa(
    "git",
    ["log", "--first-parent", "--format=%H%x00%s", main, "--"],
    { cwd },
  )
  const entries = stdout.split("\n")
  const entry = entries.find((line) => line.includes(`\0${name}:`))
  return { head: entries[0].split("\0")[0], sha: entry?.split("\0")[0] }
}

export async function requireFreshTryName(cwd: string, tryFolder: string) {
  const name = seedTryName(tryFolder)
  const { sha } = await findArchiveEntry(cwd, name)
  if (sha !== undefined)
    throw new Error(
      `main already holds ${name} at ${sha}. plan-evidence looks older than the archive. Bring plan-evidence up to date before starting a new try.`,
    )
}

export function archiveNotice(tryFolder: string, sha: string | null): string {
  const name = seedTryName(tryFolder)
  return sha === null
    ? `${name} stays local. Pushing main will not include these builds.`
    : `Archived ${name} at ${sha}. Push main in repo-edu-tries to include the archived builds.`
}

function savedWork(record: SeedTryRecord): string {
  const kept = keptChainOf(record)
  return [
    record.report === null ? "No report was saved." : "The report was saved.",
    kept === null
      ? "No chain was kept."
      : `Chain ${kept.index} is already in Repo Edu.`,
  ].join(" ")
}

/** Until the checkout and main are readable, the saved record alone cannot prove a push is safe. */
function archiveFailure(
  { tryFolder, record }: SavedSeedTry,
  retry: string,
  error: unknown,
  notice?: string,
): Error {
  const name = seedTryName(tryFolder)
  const status =
    notice ?? `Could not tell whether main already includes ${name}.`
  return new Error(
    `Could not archive ${name}: ${errorMessage(error)}\n${savedWork(record)} ${status}\nRerun: ${retry}`,
    { cause: error },
  )
}

function buildLine(index: number, sha: string): string {
  return `Build ${index}: ${sha} `
}

async function commitId(cwd: string, ref: string): Promise<string> {
  const { stdout } = await execa(
    "git",
    ["rev-parse", "--verify", `${ref}^{commit}`],
    { cwd },
  )
  return stdout
}

/** The branch can move between rounds, so a later fix need not include an earlier one. */
async function requiredBuildCommits(
  tryFolder: string,
  chain: SeedTryChain,
  repoEduRoot: string,
) {
  const required = new Set(chain.series.commits)
  if (chain.build.commit !== null) required.add(chain.build.commit)

  // The list for keep omits clean audits. A stopped round can also be ahead of try.json.
  const { label } = chain.series
  if (label !== null) {
    const rounds = await readSeriesRoundData({ roundRoot: tryFolder }, label)
    for (const { landedCommits } of rounds) {
      for (const { repository, sha } of landedCommits) {
        if (repository === "repo-edu") required.add(sha)
      }
    }
  }

  // A build or audit can stop after committing off the branch but before saving the ID.
  if (chain.series.status !== "finished") {
    const copy = seedTryCopyPath(repoEduRoot, chain.copy)
    if (await hasGitCheckout(copy)) required.add(await commitId(copy, "HEAD"))
  }
  return required
}

/** Only an ended try comes here. Its record cannot tell whether the Git write succeeded. */
export async function archiveSeedTry(
  cwd: string,
  current: SavedSeedTry,
  context: { repoEduRoot: string },
  retry: string,
) {
  const { tryFolder, record } = current
  const name = seedTryName(tryFolder)
  const { head, sha } = await findArchiveEntry(cwd, name).catch((error) => {
    throw archiveFailure(current, retry, error)
  })
  if (sha !== undefined) return { sha, created: false }

  try {
    const parents = ["-p", head]
    const lines = [`Start: ${record.startCommit}`]
    for (const chain of record.chains.toSorted((a, b) => a.index - b.index)) {
      const { branch } = seedBuildNames(tryFolder, chain.index)
      const tip = await commitId(cwd, `refs/heads/${branch}`)
      const required = await requiredBuildCommits(
        tryFolder,
        chain,
        context.repoEduRoot,
      )
      for (const commit of required) {
        if (commit === tip) continue
        const check = await execa(
          "git",
          ["merge-base", "--is-ancestor", commit, tip],
          { cwd, reject: false },
        )
        if (check.exitCode !== 0)
          throw new Error(
            `Build ${chain.index}: could not confirm that ${branch} at ${tip} includes commit ${commit}.${check.stderr ? `\n${check.stderr}` : ""}`,
          )
      }
      const empty = tip === record.startCommit
      if (!empty) parents.push("-p", tip)
      const coder = `${chain.coder.assistant} ${chain.release} ${chain.coder.effort}`
      lines.push(
        `${buildLine(chain.index, tip)}${coder}${empty ? " (no commit)" : ""}`,
      )
    }

    const { stdout: commit } = await execa(
      "git",
      [
        "commit-tree",
        `${head}^{tree}`,
        ...parents,
        "-m",
        `${name}: archive builds`,
        "-m",
        lines.join("\n"),
      ],
      { cwd },
    )
    await execa("git", ["update-ref", main, commit, head], { cwd })
    return { sha: commit, created: true }
  } catch (error) {
    throw archiveFailure(current, retry, error, archiveNotice(tryFolder, null))
  }
}

/** Leave every branch in place until the handoffs and all working folders are dealt with. */
export async function removeArchivedCopies(
  cwd: string,
  tryFolder: string,
  record: SeedTryRecord,
  archive: string,
  context: { repoEduRoot: string; evidenceRoot: string; roundRoot?: string },
  retry: string,
) {
  const remaining = record.chains.map(({ index, copy }) => ({
    index,
    copy,
    branch: seedBuildNames(tryFolder, index).branch,
  }))
  let removedCopies = 0
  let removedBranches = 0
  try {
    const { stdout: local } = await execa(
      "git",
      [
        "for-each-ref",
        "--format=%(refname)",
        `refs/heads/${seedTryName(tryFolder)}/`,
      ],
      { cwd },
    )
    // On a clone or after a completed keep there is nothing to retire.
    // In particular, do not move a later series' handoff with the same label.
    if (local === "") return { removedCopies, removedBranches }
    const { stdout: message } = await execa(
      "git",
      ["show", "-s", "--format=%b", archive],
      { cwd },
    )
    const lines = message.split("\n")
    if (keptChainOf(record) !== null) {
      const roundRoot =
        context.roundRoot ?? join(context.evidenceRoot, "active")
      for (const { series } of record.chains)
        if (series.label !== null)
          await moveSeriesHandoffs(roundRoot, tryFolder, series.label)
    }
    for (const { copy, branch } of remaining) {
      const path = seedTryCopyPath(context.repoEduRoot, copy)
      if (await removeWorktreeCopy(cwd, path, branch)) removedCopies++
    }
    while (remaining.length > 0) {
      const { index, branch } = remaining[0]
      const ref = `refs/heads/${branch}`
      const { stdout } = await execa(
        "git",
        ["for-each-ref", "--format=%(objectname)%00%(worktreepath)", ref],
        { cwd },
      )
      if (stdout !== "") {
        const [tip, worktree] = stdout.split("\0")
        if (worktree)
          throw new Error(`${branch} is still in use at ${worktree}.`)
        if (!lines.some((line) => line.startsWith(buildLine(index, tip))))
          throw new Error(
            `${branch} has moved since archiving. Kept it at ${tip}.`,
          )
        await execa("git", ["update-ref", "--no-deref", "-d", ref, tip], {
          cwd,
        })
        removedBranches++
      }
      remaining.shift()
    }
    return { removedCopies, removedBranches }
  } catch (error) {
    throw new Error(
      `Could not finish clean-up: ${errorMessage(error)}\n${savedWork(record)} ${archiveNotice(tryFolder, archive)}\nStill to check: ${remaining.map(({ branch }) => branch).join(", ")}.\nRerun: ${retry}`,
      { cause: error },
    )
  }
}
