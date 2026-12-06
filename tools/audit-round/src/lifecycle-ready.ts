import { readFile } from "node:fs/promises"
import { basename } from "node:path"
import { execa } from "execa"
import type { ExecutionContext } from "./context.js"
import { commitOnly, type LifecycleCommit } from "./git-commit.js"
import { requireCommittedPlan } from "./lifecycle.js"
import { readAuditRanges, readPlanSteps } from "./plan-steps.js"
import { type Coder, coderRecord, parseCoderRecord } from "./settings.js"
import { planForm } from "./subject.js"
import { planStem } from "./target.js"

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
