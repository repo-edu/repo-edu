import { realpath, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
import { execa } from "execa"
import { moveSeriesHandoffs } from "./evidence.js"
import { errorMessage } from "./feedback.js"
import { readSeriesRoundData } from "./round-data-files.js"
import { seedBuildNames, seedTryName } from "./round-paths.js"
import {
  keptChainOf,
  type SeedTryRecord,
  seedTryCopyPath,
} from "./seed-try-records.js"

/** Only build and keep need the sibling checkout. */
export function seedTryCheckout(repoEduRoot: string): Promise<string> {
  return realpath(resolve(repoEduRoot, "../repo-edu-tries"))
}

/** Transfer the commit and its history without adding any refs in the receiving checkout. */
export async function fetchSeedTryCommit(
  from: string,
  to: string,
  commit: string,
  signal?: AbortSignal,
): Promise<void> {
  await execa(
    "git",
    ["fetch", "--no-tags", "--no-write-fetch-head", from, commit],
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

function buildLine(index: number, sha: string): string {
  return `Build ${index}: ${sha} `
}

/** A stopped round may have no commit. Earlier clean records still belong in the archive. */
async function lastAuditCommit(tryFolder: string, label: string | null) {
  if (label === null) return null
  const rounds = await readSeriesRoundData({ roundRoot: tryFolder }, label)
  return (
    rounds
      .toSorted((a, b) => a.round - b.round)
      .flatMap((round) => round.landedCommits)
      .findLast((commit) => commit.repository === "repo-edu")?.sha ?? null
  )
}

/** Only an ended try comes here. Its record cannot tell whether the Git write succeeded. */
export async function archiveSeedTry(
  cwd: string,
  tryFolder: string,
  record: SeedTryRecord,
  retry: string,
) {
  const name = seedTryName(tryFolder)
  const failure = (error: unknown, notice: string) =>
    new Error(
      `Could not archive ${name}: ${errorMessage(error)}\n${savedWork(record)} ${notice}\nRerun: ${retry}`,
      { cause: error },
    )
  const { head, sha } = await findArchiveEntry(cwd, name).catch((error) => {
    throw failure(
      error,
      `Could not tell whether main already includes ${name}.`,
    )
  })
  if (sha !== undefined) return { sha, created: false }

  try {
    const parents = ["-p", head]
    const lines = [`Start: ${record.startCommit}`]
    for (const chain of record.chains.toSorted((a, b) => a.index - b.index)) {
      const { branch } = seedBuildNames(tryFolder, chain.index)
      const { stdout: tip } = await execa(
        "git",
        ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`],
        { cwd },
      )
      // The working folder can leave its branch. The list for keep omits clean audits.
      const lastChange = chain.series.commits.at(-1) ?? chain.build.commit
      const lastAudit = await lastAuditCommit(tryFolder, chain.series.label)
      for (const recorded of new Set([lastChange, lastAudit])) {
        if (recorded === null || recorded === tip) continue
        const check = await execa(
          "git",
          ["merge-base", "--is-ancestor", recorded, tip],
          { cwd, reject: false },
        )
        if (check.exitCode !== 0)
          throw new Error(
            `Build ${chain.index}: could not confirm that ${branch} at ${tip} includes recorded commit ${recorded}.${check.stderr ? `\n${check.stderr}` : ""}`,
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
    throw failure(error, archiveNotice(tryFolder, null))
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
