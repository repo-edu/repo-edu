import { rename, stat } from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import { execa } from "execa"
import type { ExecutionContext } from "./context.js"
import { commitOnly, type LifecycleCommit } from "./git-commit.js"
import { roundDataFilename } from "./round-data-files.js"
import type { Repository } from "./subject.js"
import { archivedPlans, planStem } from "./target.js"

/** A lifecycle marker records only a plan version already committed at HEAD. */
export async function requireCommittedPlan(planRoot: string, plan: string) {
  const states = await uncommittedStates(planRoot, relative(planRoot, plan))
  if (states.length === 0) return
  throw new Error(
    `${basename(plan)} is not committed as it stands: ${states.join(" and ")}.`,
  )
}

/** How one path differs from HEAD, or nothing when HEAD holds it as it stands. */
export async function uncommittedStates(
  planRoot: string,
  path: string,
): Promise<readonly string[]> {
  const { stdout } = await execa(
    "git",
    [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignored",
      "--",
      path,
    ],
    { cwd: planRoot },
  )
  const states = new Set<string>()
  for (const line of stdout.split("\n").filter((line) => line.length > 0)) {
    const status = line.slice(0, 2)
    if (status === "??" || status === "!!") {
      states.add("untracked")
      continue
    }
    if (status[0] !== " " && status[0] !== "!") states.add("staged changes")
    if (status[1] !== " " && status[1] !== "!") states.add("unstaged changes")
  }
  return [...states]
}

/** Whether HEAD holds a file at this path of the plan checkout. */
async function heldAtHead(planRoot: string, path: string): Promise<boolean> {
  const held = await execa("git", ["cat-file", "-e", `HEAD:${path}`], {
    cwd: planRoot,
    reject: false,
  })
  return held.exitCode === 0
}

/**
 * A new planning round reads a plan that HEAD holds. The audit report names the
 * judged commit and the fix lands the round's record after the plan's init, so
 * a plan no commit holds would pass every reading phase and stall in its fix.
 */
export async function requirePlanAtHead(
  planRoot: string,
  plan: string,
): Promise<void> {
  if (await heldAtHead(planRoot, relative(planRoot, plan))) return
  throw new Error(
    `${basename(plan)} has no commit, so a planning round cannot start. Commit it first as ${planStem(plan)}/init <tag>: <sentence>.`,
  )
}

/**
 * A finished close session or a rerun finishes a close only when HEAD holds
 * the plan move. A move still in the index or the working tree may yet stop or
 * be left uncommitted, and the round data would then sit in the archive beside
 * a plan that never closed.
 */
export async function requireMoveAtHead(
  planRoot: string,
  archived: string,
): Promise<void> {
  const path = relative(planRoot, archived)
  if (await heldAtHead(planRoot, path)) return
  throw new Error(
    `The move of ${planStem(archived)} to ${path} has no commit yet. Let its close session finish, then run the close again.`,
  )
}

/** Write one repo's empty completion marker without disturbing concurrent work. */
export async function markImplemented(
  context: ExecutionContext,
  stem: string,
  repository: Repository,
  tag: string,
  record: string,
): Promise<LifecycleCommit> {
  const cwd = repository === "repo-edu" ? context.repoEduRoot : context.planRoot
  const share = repository === "repo-edu" ? "Repo Edu" : "plan repo"
  return commitOnly({
    cwd,
    subject: `${stem}/implemented ${tag}: complete the ${share} share`,
    body: record,
  })
}

/** The plan's round-data file names that still sit in the round folder. */
export async function activeRoundData(
  context: Pick<ExecutionContext, "roundRoot">,
  stem: string,
): Promise<readonly string[]> {
  const names: string[] = []
  for (const kind of ["planning", "implementation"] as const) {
    const name = roundDataFilename(stem, kind)
    try {
      if ((await stat(join(context.roundRoot, name))).isFile()) names.push(name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }
  return names
}

/**
 * Move a closed plan's round data from the round folder to the folder its
 * archived plan now sits in, and commit the moved files. The runner does this
 * itself after the close session, because the files are the plan's complete
 * round data and it cannot see whether a session remembered them. Verifies that
 * a single archived plan exists and is committed at HEAD even when no round
 * data exists, so `runClose` fails before `moveRoundFiles` runs. Returns null
 * when the plan had no round data.
 */
export async function archiveRoundData(
  context: ExecutionContext,
  stem: string,
  tag: string,
  record: string,
): Promise<LifecycleCommit | null> {
  const archived = await archivedPlans(context.planRoot, stem)
  if (archived.length !== 1)
    throw new Error(
      archived.length === 0
        ? `No archived plan named ${stem} to hold its round data.`
        : `More than one archived plan named ${stem}: ${archived.join(", ")}.`,
    )
  await requireMoveAtHead(context.planRoot, archived[0])

  const names = await activeRoundData(context, stem)
  if (names.length === 0) return null

  const folder = dirname(archived[0])
  const paths: string[] = []
  for (const name of names) {
    const destination = join(folder, name)
    await rename(join(context.roundRoot, name), destination)
    paths.push(relative(context.planRoot, destination))
  }
  return commitOnly({
    cwd: context.planRoot,
    subject: `${stem}/closed ${tag}: archive the round data`,
    body: record,
    paths,
  })
}
