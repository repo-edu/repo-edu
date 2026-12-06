import { readFile, writeFile } from "node:fs/promises"
import { basename, join, relative } from "node:path"
import { execa } from "execa"
import type { ExecutionContext } from "./context.js"
import { commitOnly, type LifecycleCommit } from "./git-commit.js"
import { requireCommittedPlan, uncommittedStates } from "./lifecycle.js"
import { retargetLinks } from "./plan-links.js"
import { markerPath } from "./round-paths.js"
import { claimRound } from "./run-files.js"
import { planStem } from "./target.js"

export type SettleCommit = LifecycleCommit & {
  readonly marker: string
  /** Files whose rewritten links stay uncommitted beside their other changes. */
  readonly uncommitted: readonly string[]
}

/**
 * Rename a widening plan, point other files' links at the new name, commit only
 * those changes and then claim its marker.
 */
export async function settlePlan(
  context: ExecutionContext,
  plan: string,
): Promise<SettleCommit> {
  const name = basename(plan)
  if (!name.endsWith("-widen.md"))
    throw new Error(
      `Cannot settle ${name}: the active plan is not at ${planStem(plan)}-widen.md.`,
    )
  await requireCommittedPlan(context.planRoot, plan)

  const settled = join(context.activeRoot, `${planStem(plan)}.md`)
  const source = relative(context.planRoot, plan)
  const destination = relative(context.planRoot, settled)
  const linking = await retargetedFiles(context.planRoot, plan, settled)
  await execa("git", ["mv", "--", source, destination], {
    cwd: context.planRoot,
  })
  for (const file of linking)
    await writeFile(join(context.planRoot, file.path), file.source)
  const subject = `${planStem(plan)}/settle: settle the plan's shape`
  const commit = await commitOnly({
    cwd: context.planRoot,
    subject,
    paths: [
      source,
      destination,
      ...linking.filter((file) => file.clean).map((file) => file.path),
    ],
  })
  const marker = await markerPath(context, settled, "settle")
  claimRound(marker)
  return {
    ...commit,
    marker,
    uncommitted: linking.filter((file) => !file.clean).map((file) => file.path),
  }
}

/**
 * Every other Markdown file outside the archive that Git does not ignore and
 * that links to the widening plan, with those links pointed at the settled
 * name. That is the set the repo-wide `rumdl fmt .` checks, and nothing else
 * repairs a link in another file. The plan's own text stays as it is. A file
 * is clean when HEAD holds it as it stands. The settle commit takes only clean
 * files, because Git commits a whole file and would take its other changes too.
 */
async function retargetedFiles(
  planRoot: string,
  plan: string,
  settled: string,
): Promise<
  readonly {
    readonly path: string
    readonly source: string
    readonly clean: boolean
  }[]
> {
  const found = await execa(
    "git",
    [
      "grep",
      "--untracked",
      "-l",
      "-z",
      "-F",
      "-e",
      basename(plan),
      "--",
      "*.md",
      ":(exclude)archive/",
    ],
    { cwd: planRoot, reject: false },
  )
  if (found.exitCode !== 0 && found.exitCode !== 1)
    throw new Error(`git grep failed: ${found.stderr}`)
  const own = relative(planRoot, plan)
  const files = []
  for (const path of found.stdout.split("\0").sort()) {
    if (path.length === 0 || path === own) continue
    const source = await readFile(join(planRoot, path), "utf8")
    const retargeted = retargetLinks(
      source,
      join(planRoot, path),
      plan,
      settled,
    )
    if (retargeted === source) continue
    const clean = (await uncommittedStates(planRoot, path)).length === 0
    files.push({ path, source: retargeted, clean })
  }
  return files
}
