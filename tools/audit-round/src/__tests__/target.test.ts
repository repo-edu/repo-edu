import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { commitTargetRequest, planRepositoryPrefix } from "../commit-target.js"
import { splitSource } from "../split-source.js"
import { planningScope, planTargetRequest, resolvePlan } from "../target.js"
import { fixture } from "./helpers.js"

test("a plan request carries its scopes, or none for the plan's history to decide", () => {
  assert.deepEqual(planTargetRequest("example", []), {
    plan: "example",
    scope: null,
  })
  for (const scope of ["1", "2-4"])
    assert.deepEqual(planTargetRequest("example.md", [scope]), {
      plan: "example",
      scope: [scope],
    })
  assert.deepEqual(planTargetRequest("example.md", [planningScope]), {
    plan: "example",
    scope: planningScope,
  })
})

test("a scope list reads commas and spaces alike and keeps its order", () => {
  for (const rest of [
    ["2,3-5,6-7"],
    ["2", "3-5", "6-7"],
    ["2,3-5", "6-7"],
    ["2", "3-5,6-7"],
    ["2,", "3-5", "6-7"],
    ["2, 3-5, 6-7"],
    ["2", ",", "3-5", "6-7"],
  ])
    assert.deepEqual(planTargetRequest("example", rest), {
      plan: "example",
      scope: ["2", "3-5", "6-7"],
    })
  assert.deepEqual(planTargetRequest("example", ["3", "1-2"]), {
    plan: "example",
    scope: ["3", "1-2"],
  })
  for (const rest of [["1,"], [",1"], ["1,,2"]])
    assert.deepEqual(planTargetRequest("example", rest), {
      plan: "example",
      scope: rest[0].includes("2") ? ["1", "2"] : ["1"],
    })
  for (const rest of [[`${planningScope},1`], ["1", planningScope]])
    assert.throws(
      () => planTargetRequest("example", rest),
      /The plan word stands alone/,
    )
})

test("plan arguments discard the extension and widening postfix", () => {
  for (const name of [
    "example",
    "example.md",
    "example-widen",
    "example-widen.md",
  ])
    assert.deepEqual(planTargetRequest(name, []), {
      plan: "example",
      scope: null,
    })
})

test("plan stems can be spelled like commit references", () => {
  for (const stem of [
    "cd8b28",
    "HEAD",
    "HEAD-1",
    "HEAD-2..HEAD",
    "plan@HEAD",
  ]) {
    for (const name of [stem, `${stem}.md`])
      assert.deepEqual(planTargetRequest(name, []), { plan: stem, scope: null })
  }
})

test("commit targets keep typed references for the runner to resolve", () => {
  for (const references of [
    ["HEAD"],
    ["HEAD-0"],
    ["HEAD-1"],
    ["23674f"],
    ["a".repeat(40)],
    ["HEAD-2..HEAD"],
    ["HEAD..HEAD-2"],
    ["23674f..HEAD"],
    ["HEAD-2..abcdef"],
    ["abcdef..23674f"],
    ["HEAD-2", "23674f", "HEAD"],
  ])
    assert.deepEqual(commitTargetRequest(references), {
      groups: [{ references, repository: "repo-edu" }],
      roundKind: "implementation",
    })
})

test("plan-prefixed commit targets preserve the typed prefix and name their repository", () => {
  for (const references of [
    [`${planRepositoryPrefix}HEAD`],
    [`${planRepositoryPrefix}HEAD-1`],
    [`${planRepositoryPrefix}23674f`],
    [`${planRepositoryPrefix}HEAD-2..HEAD`],
    [`${planRepositoryPrefix}23674f..HEAD`],
    [`${planRepositoryPrefix}HEAD-2`, "23674f", "HEAD"],
  ]) {
    assert.deepEqual(commitTargetRequest(references), {
      groups: [{ references, repository: "plan" }],
      roundKind: "implementation",
    })
  }
})

test("the first plan prefix opens a second repository group", () => {
  assert.deepEqual(
    commitTargetRequest([
      "HEAD-1",
      "HEAD",
      `${planRepositoryPrefix}HEAD-2`,
      "HEAD",
    ]),
    {
      groups: [
        {
          references: ["HEAD-1", "HEAD"],
          repository: "repo-edu",
        },
        {
          references: [`${planRepositoryPrefix}HEAD-2`, "HEAD"],
          repository: "plan",
        },
      ],
      roundKind: "implementation",
    },
  )
})

test("commit references share the comma-and-space entry grammar", () => {
  assert.deepEqual(
    commitTargetRequest([
      "HEAD-1,HEAD",
      `${planRepositoryPrefix}HEAD-2,`,
      "HEAD",
    ]),
    commitTargetRequest([
      "HEAD-1",
      "HEAD",
      `${planRepositoryPrefix}HEAD-2`,
      "HEAD",
    ]),
  )
})

test("commit audits refuse empty lists, invalid references and mixed ranges", () => {
  for (const args of [
    [],
    [","],
    ["example"],
    ["HEAD--1"],
    ["HEAD-1.5"],
    ["HEAD-9007199254740992"],
    ["HEAD-01"],
    ["HEAD-"],
    ["HEAD...HEAD-2"],
    ["HEAD.."],
    ["..HEAD"],
    ["HEAD-2..HEAD", "HEAD-3"],
    [`${planRepositoryPrefix}HEAD`, `${planRepositoryPrefix}HEAD-1`],
    [`${planRepositoryPrefix}example`],
    [planRepositoryPrefix],
    [`${planRepositoryPrefix}HEAD.md`],
    ["HEAD", "example.md"],
    ["HEAD", "3"],
  ])
    assert.throws(() => commitTargetRequest(args))
})

test("plan audits refuse paths and invalid scopes", () => {
  for (const args of [
    ["example.md", "HEAD"],
    ["example.md", "0"],
    ["example.md", "3-1"],
    ["example.md", "all"],
    ["example.md", "planning"],
    ["example.md", "Plan"],
    ["example.md", "plan", "1"],
    ["example.md", "9007199254740992"],
    ["example.md", "1,0"],
    ["example.md", "1", "3-2"],
    ["phase-arguments", "HEAD"],
    ["../plan/example.md"],
    ["/tmp/example.md"],
    ["archive/example/plan.md"],
  ])
    assert.throws(() => planTargetRequest(args[0], args.slice(1)))
  assert.throws(
    () => planTargetRequest("example", ["all"]),
    /Use plan for a planning round, or a positive step number or an increasing range/,
  )
})

test("stem resolution accepts active plans and refuses archived targets", async (t) => {
  const f = await fixture(t)
  const planRoot = join(f.root, "../plan")
  const activeRoot = join(planRoot, "active")
  for (const file of [
    "active/example-widen.md",
    "archive/example/plan.md",
    "archive/closed/plan.md",
    "archive/group/peer.md",
  ]) {
    const path = join(planRoot, file)
    await mkdir(join(path, ".."), { recursive: true })
    await writeFile(path, "# Plan\n")
  }
  const roots = { planRoot, activeRoot }
  assert.equal(
    await resolvePlan(roots, "example"),
    join(activeRoot, "example-widen.md"),
  )
  await writeFile(join(activeRoot, "example.md"), "# Settled plan\n")
  assert.equal(
    await resolvePlan(roots, "example"),
    join(activeRoot, "example.md"),
  )
  await assert.rejects(resolvePlan(roots, "peer"), /not audit targets/)
  await assert.rejects(resolvePlan(roots, "closed"), /not audit targets/)
  await assert.rejects(
    resolvePlan(roots, "missing"),
    /No active plan named missing/,
  )
})

test("a split source is a file inside one workspace package, named from the Repo Edu root", async (t) => {
  const f = await fixture(t)
  await mkdir(join(f.root, "packages/demo/src"), { recursive: true })
  await writeFile(join(f.root, "packages/demo/src/a.ts"), "export {}\n")
  await writeFile(join(f.root, "outside.ts"), "export {}\n")
  assert.equal(
    await splitSource(f.root, "./packages/demo/src/a.ts"),
    "packages/demo/src/a.ts",
  )
  for (const [value, refusal] of [
    [join(f.root, "packages/demo/src/a.ts"), /relative to the Repo Edu root/],
    ["../repo-edu/packages/demo/src/a.ts", /relative to the Repo Edu root/],
    ["outside.ts", /outside the workspace packages/],
    ["packages/demo/src/b.ts", /No file packages\/demo\/src\/b\.ts/],
    ["packages/demo/src", /is not a file/],
  ] as const)
    await assert.rejects(splitSource(f.root, value), refusal)
})
