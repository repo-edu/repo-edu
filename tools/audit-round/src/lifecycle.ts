import { readFile, rename, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import { execa } from "execa"
import type { CommitStamps } from "./commit-msg.js"
import type { ExecutionContext } from "./context.js"
import { retargetLinks } from "./plan-links.js"
import { readAuditRanges, readPlanSteps } from "./plan-steps.js"
import { roundDataFilename } from "./round-data-files.js"
import { markerPath } from "./round-paths.js"
import { claimRound } from "./run-files.js"
import { type Coder, coderRecord, parseCoderRecord } from "./settings.js"
import { planForm, type Repository } from "./subject.js"
import { archivedPlans, planStem } from "./target.js"

type CommitOnlyInput = {
  readonly cwd: string
  readonly subject: string
  readonly body?: string
  readonly paths?: readonly string[]
  readonly stamps?: CommitStamps
}

export type LifecycleCommit = {
  readonly sha: string
  readonly subject: string
}

export type SettleCommit = LifecycleCommit & {
  readonly marker: string
  /** Files whose rewritten links stay uncommitted beside their other changes. */
  readonly uncommitted: readonly string[]
}

/**
 * Commit only the named paths, or HEAD's tree when there are none. Existing
 * staged work remains staged, and Git runs the repository's normal hooks.
 */
export async function commitOnly(
  input: CommitOnlyInput,
): Promise<LifecycleCommit> {
  for (const path of input.paths ?? []) {
    const tracked = await execa(
      "git",
      ["ls-files", "--error-unmatch", "--", path],
      { cwd: input.cwd, reject: false },
    )
    if (tracked.exitCode === 0) continue
    try {
      await stat(join(input.cwd, path))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw error
    }
    await execa("git", ["add", "--intent-to-add", "--", path], {
      cwd: input.cwd,
    })
  }
  const args = [
    "commit",
    "--only",
    "--allow-empty",
    "-m",
    input.subject,
    ...(input.body === undefined ? [] : ["-m", input.body]),
    ...(input.paths === undefined || input.paths.length === 0
      ? []
      : ["--", ...input.paths]),
  ]
  await execa("git", args, {
    cwd: input.cwd,
    env:
      input.stamps === undefined
        ? undefined
        : {
            COMMIT_AUDITOR: input.stamps.auditor ?? undefined,
            COMMIT_PHASES: input.stamps.phases ?? undefined,
            COMMIT_SERIES: input.stamps.series ?? "",
          },
  })
  const sha = (await execa("git", ["rev-parse", "HEAD"], { cwd: input.cwd }))
    .stdout
  return { sha, subject: input.subject }
}

/** A lifecycle marker records only a plan version already committed at HEAD. */
async function requireCommittedPlan(planRoot: string, plan: string) {
  const states = await uncommittedStates(planRoot, relative(planRoot, plan))
  if (states.length === 0) return
  throw new Error(
    `${basename(plan)} is not committed as it stands: ${states.join(" and ")}.`,
  )
}

/** How one path differs from HEAD, or nothing when HEAD holds it as it stands. */
async function uncommittedStates(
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

/** Record the user's ready declaration for one clean, settled plan version. */
export async function readyPlan(
  context: ExecutionContext,
  plan: string,
  coders: readonly Coder[],
): Promise<LifecycleCommit> {
  const name = basename(plan)
  if (name.endsWith("-widen.md"))
    throw new Error(`Cannot declare ${name} ready while it is still widening.`)
  await requireCommittedPlan(context.planRoot, plan)
  const source = await readFile(plan, "utf8")
  const steps = readPlanSteps(source)
  readAuditRanges(source, steps.length)

  const stem = planStem(plan)
  const existing = await findMarker(context.planRoot, stem, "ready")
  if (existing !== undefined)
    throw new Error(`${name} already has ready marker ${existing}.`)

  const markers = await readyMarkers(context.planRoot)
  let previous: Coder | null = null
  for (const marker of markers) {
    previous = await markerCoder(context.planRoot, marker.sha)
    if (previous !== null) break
  }
  const coder = nextCoder(coders, previous)

  return commitOnly({
    cwd: context.planRoot,
    subject: `${stem}/ready: declare the plan ready for implementation`,
    body: coderRecord(coder),
  })
}

/** Pick the coder after the newest assigned ready marker, wrapping the list. */
export function nextCoder(
  coders: readonly Coder[],
  previous: Coder | null,
): Coder {
  if (coders.length === 0) throw new Error("Coder list is empty")
  const at =
    previous === null
      ? -1
      : coders.findIndex(
          (coder) =>
            coder.assistant === previous.assistant &&
            coder.model === previous.model &&
            coder.effort === previous.effort,
        )
  return coders[(at + 1) % coders.length]
}

/** Read one active plan's ready assignment, or null before it has one. */
export async function readReadyCoder(
  planRoot: string,
  stem: string,
): Promise<Coder | null> {
  const marker = (await readyMarkers(planRoot)).find(
    (candidate) => candidate.stem === stem,
  )
  return marker === undefined ? null : markerCoder(planRoot, marker.sha)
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

/**
 * A close without an abort reason archives the plan as shipped work, so it
 * requires the user's ready declaration in the stem scan. A plan that never
 * reached `ready` is an abandoned attempt under the plan doctrine and closes
 * only through `--aborted`.
 */
export async function requireReadyMarker(
  planRoot: string,
  plan: string,
): Promise<void> {
  const existing = await findMarker(planRoot, planStem(plan), "ready")
  if (existing !== undefined) return
  throw new Error(
    `${basename(plan)} has no ready marker. Run pnpm audit-round ready first, or close it with --aborted <reason>.`,
  )
}

/** The newest stem-scan line of the plan's marker with that role, as `<sha>\t<subject>`. */
async function findMarker(
  planRoot: string,
  stem: string,
  role: "ready",
): Promise<string | undefined> {
  const marker = (await readyMarkers(planRoot)).find(
    (candidate) => candidate.stem === stem,
  )
  return marker === undefined || role !== "ready"
    ? undefined
    : `${marker.short}\t${marker.subject}`
}

type ReadyMarker = {
  readonly sha: string
  readonly short: string
  readonly stem: string
  readonly subject: string
}

/** Ready markers in newest-first Git order, across every plan on this branch. */
async function readyMarkers(planRoot: string): Promise<readonly ReadyMarker[]> {
  const { stdout } = await execa("git", ["log", "--format=%H%x09%h%x09%s"], {
    cwd: planRoot,
  })
  const markers: ReadyMarker[] = []
  for (const line of stdout.split("\n")) {
    const [sha, short, subject] = line.split("\t", 3)
    const form = subject === undefined ? null : planForm(subject)
    if (form?.role === "ready")
      markers.push({ sha, short, stem: form.stem, subject })
  }
  return markers
}

async function markerCoder(
  planRoot: string,
  sha: string,
): Promise<Coder | null> {
  const { stdout } = await execa("git", ["show", "-s", "--format=%b", sha], {
    cwd: planRoot,
  })
  return parseCoderRecord(stdout)
}
