import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { InvalidArgumentError } from "commander"
import type { PlanRoots } from "../context.js"
import { selectTargets } from "../default-target.js"
import type { LogCommit } from "../episode-log.js"
import type { ImplementationRoundData } from "../round-data.js"
import { roundDataFilename, writeRoundData } from "../round-data-files.js"
import type { Repository } from "../subject.js"
import { type AuditTarget, planningScope, planStem } from "../target.js"

async function planRoots(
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
function logs(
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

const named = { plan: "example", scope: null }

/** Every listed share has landed and both markers follow their hosted steps. */
const implemented = logs(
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

test("the plan's history selects what its name or no target audits", async (t) => {
  const root = await planRoots(t)
  const cases: [
    Record<Repository, LogCommit[]>,
    readonly Extract<AuditTarget, { plan: string }>[],
  ][] = [
    [
      logs(
        ["plan", 1, "example/init ath: start"],
        ["repo-edu", 2, "oth growth-none c1 fix(x): unstemmed and newer"],
      ),
      [{ roundKind: "planning", plan: join(root.activeRoot, "example.md") }],
    ],
    [
      logs(
        ["plan", 1, "example/init ath: start"],
        ["plan", 3, "archived/closed ath: archived and newest"],
        ["plan", 2, "widened/plan-audit oth growth-none B1: widening round"],
      ),
      [
        {
          roundKind: "planning",
          plan: join(root.activeRoot, "widened-widen.md"),
        },
      ],
    ],
    [
      logs(["plan", 1, "unstructured/init ath: start"]),
      [
        {
          roundKind: "planning",
          plan: join(root.activeRoot, "unstructured-widen.md"),
        },
      ],
    ],
    [
      implemented,
      [
        {
          roundKind: "implementation",
          plan: join(root.activeRoot, "example.md"),
          scope: "1-2",
        },
        {
          roundKind: "implementation",
          plan: join(root.activeRoot, "example.md"),
          scope: "3",
        },
        {
          roundKind: "implementation",
          plan: join(root.activeRoot, "example.md"),
          scope: "1-3",
        },
      ],
    ],
    [
      logs(
        ["repo-edu", 1, "one/impl-1 oth feat(x): step"],
        ["repo-edu", 2, "one/implemented oth: marker"],
      ),
      [
        {
          roundKind: "implementation",
          plan: join(root.activeRoot, "one.md"),
          scope: "1",
        },
      ],
    ],
  ]
  for (const [history, expected] of cases) {
    assert.deepEqual(await selectTargets(history, root, null), expected)
    assert.deepEqual(
      await selectTargets(history, root, {
        plan: planStem(expected[0].plan),
        scope: null,
      }),
      expected,
    )
  }
})

test("a completed bare plan refuses malformed audit ranges", async (t) => {
  const root = await planRoots(t)
  await assert.rejects(
    selectTargets(
      logs(
        ["repo-edu", 1, "bad-ranges/impl-1 obx feat(x): first step"],
        ["repo-edu", 2, "bad-ranges/impl-2 obx feat(x): second step"],
        ["repo-edu", 3, "bad-ranges/implemented obx: marker"],
      ),
      root,
      { plan: "bad-ranges", scope: null },
    ),
    /Audit ranges leave a gap before step 3; expected step 2\./,
  )
})

/** One retained round on a range of the example plan, as the runner keeps it. */
function rangeRound(
  scope: "1-2" | "3" | "1-3",
  round: number,
  started: number,
  status: ImplementationRoundData["status"],
): ImplementationRoundData {
  const target = {
    "1-2": "example-impl-audit-01..02",
    "3": "example-impl-audit-03..03",
    "1-3": "example-impl-audit-01..03",
  }[scope]
  return {
    target,
    round,
    tag: "obx",
    started: new Date(started * 1000).toISOString(),
    status,
    settings: {
      vetters: [
        { assistant: "claude", model: "claude-opus-5", effort: "high" },
      ],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "xhigh",
      chosenBy: "settings",
    },
    phases: [],
    commits: [],
    findings: [],
    judge: null,
    scope,
    judgedRepos: ["repo-edu"],
  }
}

test("an implemented plan's name goes on at the range where its run stopped", async (t) => {
  const root = await planRoots(t)
  const data = join(
    root.roundRoot,
    roundDataFilename("example", "implementation"),
  )
  const claim = (target: string, round: number) =>
    writeFile(
      join(
        root.roundRoot,
        `${target}-${String(round).padStart(2, "0")}-0-claim.md`,
      ),
      "",
    )
  const keep = async (round: ImplementationRoundData) => {
    await claim(round.target, round.round)
    writeRoundData(data, round)
  }
  const scopes = (targets: readonly AuditTarget[]) =>
    targets.map((target) =>
      "scope" in target ? target.scope : target.roundKind,
    )
  const resolved = async () =>
    scopes(await selectTargets(implemented, root, named))

  await keep(rangeRound("1-2", 1, 10, "finished"))
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
  // A stopped round on a later range skips the ranges before it.
  await keep(rangeRound("3", 1, 20, "failed"))
  assert.deepEqual(await resolved(), ["3", "1-3"])
  assert.deepEqual(scopes(await selectTargets(implemented, root, null)), [
    "3",
    "1-3",
  ])
  // A typed scope list runs as typed.
  assert.deepEqual(
    scopes(
      await selectTargets(implemented, root, {
        plan: "example",
        scope: ["1-2", "3"],
      }),
    ),
    ["1-2", "3"],
  )
  // Of several stopped ranges, the round that started last names the range.
  await keep(rangeRound("1-2", 2, 30, "interrupted"))
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
  await keep(rangeRound("1-3", 1, 40, "awaiting-ruling"))
  assert.deepEqual(await resolved(), ["1-3"])
  // A killed round keeps its claim but no entry, so its range holds no stopped round.
  await claim("example-impl-audit-01..03", 2)
  assert.deepEqual(await resolved(), ["1-2", "3", "1-3"])
  // Only a range's newest round counts.
  await keep(rangeRound("1-2", 3, 50, "finished"))
  assert.deepEqual(await resolved(), ["3", "1-3"])
})

test("named step scopes audit implementation in list order once a step has landed", async (t) => {
  const root = await planRoots(t)
  const plan = join(root.activeRoot, "example.md")
  assert.deepEqual(
    await selectTargets(implemented, root, { plan: "example", scope: ["1-2"] }),
    [{ roundKind: "implementation", plan, scope: "1-2" }],
  )
  assert.deepEqual(
    await selectTargets(implemented, root, {
      plan: "example",
      scope: ["2", "1-3", "3"],
    }),
    [
      { roundKind: "implementation", plan, scope: "2" },
      { roundKind: "implementation", plan, scope: "1-3" },
      { roundKind: "implementation", plan, scope: "3" },
    ],
  )
  assert.deepEqual(
    await selectTargets(
      logs(["repo-edu", 1, "malformed/impl-1 obx feat(x): step"]),
      root,
      { plan: "malformed", scope: ["1"] },
    ),
    [
      {
        roundKind: "implementation",
        plan: join(root.activeRoot, "malformed.md"),
        scope: "1",
      },
    ],
  )
  for (const scope of [["1"], ["1", "2"]] as const)
    await assert.rejects(
      selectTargets(logs(["plan", 1, "example/ready: ready"]), root, {
        plan: "example",
        scope,
      }),
      /No step of example has landed/,
    )
})

test("the planning word selects the planning round whatever the plan's history holds", async (t) => {
  const root = await planRoots(t)
  const planning = {
    roundKind: "planning",
    plan: join(root.activeRoot, "example.md"),
  }
  for (const history of [
    logs(["plan", 1, "example/ready: ready"]),
    implemented,
    logs(
      ["repo-edu", 1, "example/impl-1 oth feat(x): step"],
      ["repo-edu", 2, "example/impl-2 oth feat(x): step"],
      ["repo-edu", 3, "example/implemented oth: marker"],
    ),
  ])
    assert.deepEqual(
      await selectTargets(history, root, {
        plan: "example",
        scope: planningScope,
      }),
      [planning],
    )
  // The step list is not read, so a malformed one does not block the round.
  assert.deepEqual(
    await selectTargets(
      logs(["repo-edu", 1, "malformed/impl-1 obx feat(x): step"]),
      root,
      { plan: "malformed", scope: planningScope },
    ),
    [{ roundKind: "planning", plan: join(root.activeRoot, "malformed.md") }],
  )
  await assert.rejects(
    selectTargets(implemented, root, { plan: "missing", scope: planningScope }),
    /No active plan named missing/,
  )
})

test("marker freshness follows Git order when commit dates disagree", async (t) => {
  const root = await planRoots(t)
  assert.deepEqual(
    await selectTargets(
      logs(
        ["repo-edu", 40, "example/impl-1 obx feat(x): first step"],
        ["repo-edu", 30, "example/impl-2 obx feat(x): second step"],
        ["repo-edu", 10, "example/implemented obx: current marker"],
        ["plan", 20, "example/impl-3 obx docs(audit): plan step"],
        ["plan", 50, "example/implemented obx: plan marker"],
      ),
      root,
      named,
    ),
    [
      {
        roundKind: "implementation",
        plan: join(root.activeRoot, "example.md"),
        scope: "1-2",
      },
      {
        roundKind: "implementation",
        plan: join(root.activeRoot, "example.md"),
        scope: "3",
      },
      {
        roundKind: "implementation",
        plan: join(root.activeRoot, "example.md"),
        scope: "1-3",
      },
    ],
  )
  await assert.rejects(
    selectTargets(
      logs(
        ["repo-edu", 90, "example/implemented obx: stale marker"],
        ["repo-edu", 40, "example/impl-1 obx feat(x): first step"],
        ["repo-edu", 30, "example/impl-2 obx feat(x): second step"],
        ["plan", 20, "example/impl-3 obx docs(audit): plan step"],
        ["plan", 50, "example/implemented obx: plan marker"],
      ),
      root,
      named,
    ),
    /implemented marker is stale in Repo Edu/,
  )
})

test("a plan between its listed steps and current markers stops with its reason", async (t) => {
  const root = await planRoots(t)
  const cases: [Record<Repository, LogCommit[]>, RegExp][] = [
    [
      logs(
        ["repo-edu", 1, "example/impl-1 oth feat(x): step"],
        ["repo-edu", 2, "example/impl-2 oth feat(x): step"],
        ["repo-edu", 3, "example/implemented oth: marker"],
      ),
      /Pending steps in the plan repo: 3\. The implemented marker is missing in the plan repo/,
    ],
    [
      logs(
        ["repo-edu", 1, "example/impl-1 obx feat(x): first step"],
        ["repo-edu", 2, "example/implemented obx: old marker"],
        ["repo-edu", 3, "example/impl-2 obx feat(x): later step"],
        ["plan", 4, "example/impl-3 obx docs(audit): plan step"],
        ["plan", 5, "example/implemented obx: plan marker"],
      ),
      /implemented marker is stale in Repo Edu/,
    ],
    [
      logs(
        ["repo-edu", 1, "example/impl-1 obx feat(x): first step"],
        ["repo-edu", 2, "example/impl-2 obx feat(x): second step"],
        ["plan", 3, "example/impl-3 obx docs(audit): plan step"],
      ),
      /implemented marker is missing in Repo Edu\. The implemented marker is missing in the plan repo/,
    ],
  ]
  for (const [history, reason] of cases) {
    await assert.rejects(selectTargets(history, root, null), reason)
    await assert.rejects(selectTargets(history, root, named), reason)
  }
  await assert.rejects(
    selectTargets(
      logs(["plan", 1, "archived/init ath: archived only"]),
      root,
      null,
    ),
    /No active plan/,
  )
})

test("an unfinished plan omits the scope example when no listed step has landed", async (t) => {
  const root = await planRoots(t)
  await assert.rejects(
    selectTargets(
      logs(["repo-edu", 1, "example/impl-4 obx feat(x): removed step"]),
      root,
      named,
    ),
    (error: unknown) =>
      error instanceof InvalidArgumentError &&
      error.message ===
        "example is still being implemented. Pending steps in Repo Edu: 1, 2. Pending steps in the plan repo: 3. The implemented marker is missing in Repo Edu. The implemented marker is missing in the plan repo. Name a step scope.",
  )
})
