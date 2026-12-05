import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TestContext } from "node:test"
import type { PlanRoots } from "../context.js"
import type { LogCommit } from "../episode-log.js"
import type { Repository } from "../subject.js"

export async function planRoots(
  t: TestContext,
): Promise<PlanRoots & { readonly roundRoot: string }> {
  const planRoot = await mkdtemp(join(tmpdir(), "default-target-"))
  t.after(() => rm(planRoot, { recursive: true, force: true }))
  const root = join(planRoot, "active")
  await mkdir(root)
  const roundRoot = join(planRoot, "rounds")
  await mkdir(roundRoot)
  await writeFile(
    join(root, "example.md"),
    `# Plan

## Implementation plan

1. **First Repo Edu step.** Hosted in Repo Edu.
2. **Second Repo Edu step.** Hosted in Repo Edu.
3. **Plan step.** Hosted in the plan repo.

### Execution and audits

Audit ranges: 1-2, 3.
`,
  )
  for (const name of ["one.md", "widened-widen.md"])
    await writeFile(
      join(root, name),
      `# Plan

## Implementation plan

1. **Only step.** Hosted in Repo Edu.

### Execution and audits

Audit ranges: 1.
`,
    )
  await writeFile(
    join(root, "unstructured-widen.md"),
    `# Plan

The shape is still open, so no implementation steps exist yet.
`,
  )
  await writeFile(
    join(root, "malformed.md"),
    `# Plan

## Implementation plan

1. **Title without a full stop** Hosted in Repo Edu.
`,
  )
  await writeFile(
    join(root, "bad-ranges.md"),
    `# Plan

## Implementation plan

1. **First step.** Hosted in Repo Edu.
2. **Second step.** Hosted in Repo Edu.

### Execution and audits

Audit ranges: 1, 3.
`,
  )
  return { planRoot, activeRoot: root, roundRoot }
}

/** Each repository's commits are supplied oldest first and returned in Git order. */
export function logs(
  ...commits: readonly [Repository, number, string][]
): Record<Repository, LogCommit[]> {
  const read = (repository: Repository) =>
    commits
      .filter(([owner]) => owner === repository)
      .map(([, committedAt, subject], at) => ({
        sha: `${repository}${at}`.padEnd(40, "0"),
        committedAt: new Date(committedAt * 1000).toISOString(),
        subject,
        body: "",
        files: [],
        renames: [],
      }))
      .reverse()
  return { plan: read("plan"), "repo-edu": read("repo-edu") }
}

export const named = { plan: "example", scope: null }

/** Every listed share has landed and both markers follow their hosted steps. */
export const implemented = logs(
  ["plan", 1, "example/ready: ready"],
  ["repo-edu", 2, "example/impl-1 obx feat(x): step"],
  ["repo-edu", 3, "example/impl-2 obx feat(x): step"],
  ["plan", 4, "example/impl-3 obx docs(audit): step"],
  ["repo-edu", 5, "example/implemented obx: Repo Edu share"],
  ["plan", 6, "example/implemented obx: plan share"],
  [
    "repo-edu",
    7,
    "example/impl-audit-2 ath growth-none c1 fix(x): newest unfinished record",
  ],
)
