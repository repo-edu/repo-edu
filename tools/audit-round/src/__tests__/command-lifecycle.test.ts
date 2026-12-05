import assert from "node:assert/strict"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { runCommand, testSettings } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { type Fixture, lifecyclePlan } from "./lifecycle-fixture.js"
import { roundFixture } from "./round-fixture.js"

async function enableLifecycleHook(fixture: Fixture) {
  const hooks = join(fixture.root, "lifecycle-hooks")
  const signal = join(fixture.root, "lifecycle-hook-ran")
  await mkdir(hooks)
  await writeFile(
    join(hooks, "pre-commit"),
    `#!/bin/sh\nprintf 'ran\\n' >> '${signal}'\n`,
    { mode: 0o755 },
  )
  await execa("git", ["config", "core.hooksPath", hooks], {
    cwd: fixture.planRoot,
  })
  return signal
}

test("settle commits only the widening rename through hooks and then leaves its marker", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const plan = await lifecyclePlan(f, "widening")
  const hook = await enableLifecycleHook(f)
  await writeFile(
    join(f.roundRoot, "example-plan-audit-03-2-audit.oth.md"),
    "Peer report",
  )
  await writeFile(join(f.planRoot, "staged.txt"), "Staged work\n")
  await execa("git", ["add", "staged.txt"], { cwd: f.planRoot })
  await writeFile(join(f.planRoot, "untracked.txt"), "Untracked work\n")

  assert.equal(
    await runCommand(["settle", "example-widen.md"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )

  const settled = join(f.activeRoot, "example.md")
  const marker = join(f.roundRoot, "example-plan-audit-04-0-settle.md")
  await assert.rejects(readFile(plan), { code: "ENOENT" })
  assert.equal(await readFile(settled, "utf8"), "# Example plan\n")
  assert.equal(await readFile(marker, "utf8"), "")
  assert.equal(
    (
      await execa("git", ["log", "-1", "--format=%B"], { cwd: f.planRoot })
    ).stdout.trim(),
    "example/settle: settle the plan's shape",
  )
  assert.match(
    (
      await execa(
        "git",
        [
          "diff-tree",
          "--no-commit-id",
          "--name-status",
          "--find-renames",
          "-r",
          "HEAD",
        ],
        { cwd: f.planRoot },
      )
    ).stdout,
    /^R100\tactive\/example-widen\.md\tactive\/example\.md$/,
  )
  assert.equal(
    (
      await execa("git", ["diff", "--cached", "--name-only"], {
        cwd: f.planRoot,
      })
    ).stdout,
    "staged.txt",
  )
  assert.equal(
    await readFile(join(f.planRoot, "untracked.txt"), "utf8"),
    "Untracked work\n",
  )
  assert.equal(await readFile(hook, "utf8"), "ran\n")
  const head = (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot }))
    .stdout
  assert.equal(
    f.visible.at(-1),
    `Committed ${head}: example/settle: settle the plan's shape\nMarker: ${marker}`,
  )
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

/** Commit a peer plan, a note and an archived plan that each link to the widening plan. */
async function linkingFiles(f: Fixture) {
  const files = {
    "active/peer.md": "The [`example-widen.md`](example-widen.md) peer.\n",
    "notes/design.md": "See [example](../active/example-widen.md#decisions).\n",
    "archive/old/plan.md": "Frozen [example](../../active/example-widen.md).\n",
  }
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(f.planRoot, path)), { recursive: true })
    await writeFile(join(f.planRoot, path), source)
  }
  await execa("git", ["add", "--", ...Object.keys(files)], {
    cwd: f.planRoot,
  })
  await commitFixture(f.planRoot, "fixture/init ath: link to the example plan")
}

test("settle points other tracked files' links at the settled plan in its commit", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await lifecyclePlan(
    f,
    "widening",
    true,
    "example",
    "# Example plan\n\nThis is [`example-widen.md`](example-widen.md).\n",
  )
  await linkingFiles(f)

  assert.equal(
    await runCommand(["settle", "example"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )

  const read = (path: string) => readFile(join(f.planRoot, path), "utf8")
  assert.equal(
    await read("active/peer.md"),
    "The [`example.md`](example.md) peer.\n",
  )
  assert.equal(
    await read("notes/design.md"),
    "See [example](../active/example.md#decisions).\n",
  )
  assert.equal(
    await read("archive/old/plan.md"),
    "Frozen [example](../../active/example-widen.md).\n",
  )
  assert.equal(
    await read("active/example.md"),
    "# Example plan\n\nThis is [`example-widen.md`](example-widen.md).\n",
  )
  assert.deepEqual(
    (
      await execa(
        "git",
        [
          "diff-tree",
          "--no-commit-id",
          "--name-status",
          "--find-renames",
          "-r",
          "HEAD",
        ],
        { cwd: f.planRoot },
      )
    ).stdout.split("\n"),
    [
      "R100\tactive/example-widen.md\tactive/example.md",
      "M\tactive/peer.md",
      "M\tnotes/design.md",
    ],
  )
  assert.equal(
    (
      await execa("git", ["status", "--porcelain", "--untracked-files=no"], {
        cwd: f.planRoot,
      })
    ).stdout,
    "",
  )
})

test("settle rewrites a file with other changes but leaves it out of its commit", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await lifecyclePlan(f, "widening")
  await linkingFiles(f)
  await writeFile(
    join(f.planRoot, "notes/design.md"),
    "See [example](../active/example-widen.md#decisions).\n\nDraft.\n",
  )
  await writeFile(
    join(f.planRoot, "active/draft.md"),
    "Draft of [example](example-widen.md).\n",
  )

  assert.equal(
    await runCommand(["settle", "example"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )

  const read = (path: string) => readFile(join(f.planRoot, path), "utf8")
  assert.equal(
    await read("notes/design.md"),
    "See [example](../active/example.md#decisions).\n\nDraft.\n",
  )
  assert.equal(
    await read("active/draft.md"),
    "Draft of [example](example.md).\n",
  )
  assert.equal(
    (
      await execa("git", ["show", "HEAD:notes/design.md"], {
        cwd: f.planRoot,
      })
    ).stdout,
    "See [example](../active/example-widen.md#decisions).",
  )
  assert.deepEqual(
    (
      await execa(
        "git",
        [
          "diff-tree",
          "--no-commit-id",
          "--name-status",
          "--find-renames",
          "-r",
          "HEAD",
        ],
        { cwd: f.planRoot },
      )
    ).stdout.split("\n"),
    ["R100\tactive/example-widen.md\tactive/example.md", "M\tactive/peer.md"],
  )
  assert.deepEqual(
    (
      await execa(
        "git",
        ["status", "--porcelain", "--", "active/draft.md", "notes/design.md"],
        { cwd: f.planRoot },
      )
    ).stdout.split("\n"),
    [" M notes/design.md", "?? active/draft.md"],
  )
  assert.equal(
    f.visible.at(-1)?.split("\n").at(-1),
    "Links rewritten but left uncommitted beside other changes: active/draft.md, notes/design.md",
  )
})

test("ready lands one empty commit through hooks and refuses a second marker", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await lifecyclePlan(f, "settled")
  const hook = await enableLifecycleHook(f)
  await writeFile(join(f.planRoot, "staged.txt"), "Staged work\n")
  await execa("git", ["add", "staged.txt"], { cwd: f.planRoot })
  const parentTree = (
    await execa("git", ["rev-parse", "HEAD^{tree}"], { cwd: f.planRoot })
  ).stdout

  assert.equal(
    await runCommand(["ready"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )

  const head = (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot }))
    .stdout
  assert.equal(
    (
      await execa("git", ["log", "-1", "--format=%B"], { cwd: f.planRoot })
    ).stdout.trim(),
    "example/ready: declare the plan ready for implementation\n\nCoder: codex gpt-5.6-sol high",
  )
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD^{tree}"], { cwd: f.planRoot }))
      .stdout,
    parentTree,
  )
  assert.equal(
    (
      await execa("git", ["diff", "--cached", "--name-only"], {
        cwd: f.planRoot,
      })
    ).stdout,
    "staged.txt",
  )
  assert.equal(await readFile(hook, "utf8"), "ran\n")
  assert.match(f.visible.at(-1) ?? "", new RegExp(head))

  assert.equal(await runCommand(["ready", "example"], f.runtime, f.options), 1)
  assert.match(
    f.errors.at(-1) ?? "",
    /already has ready marker .+example\/ready:/,
  )
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })).stdout,
    head,
  )
  assert.equal(await readFile(hook, "utf8"), "ran\n")
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})

test("ready assignments advance through the coder list and wrap", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const settings = structuredClone(testSettings)
  settings.coders = [
    { assistant: "claude", model: "claude-opus-5-5", effort: "xhigh" },
    { assistant: "codex", model: "gpt-6.1-sol", effort: "high" },
  ]
  const records: string[] = []
  for (const stem of ["example", "second", "third"]) {
    await lifecyclePlan(f, "settled", true, stem)
    assert.equal(
      await runCommand(["ready", stem], f.runtime, {
        ...f.options,
        settings,
      }),
      0,
      f.errors.join("\n"),
    )
    records.push(
      (
        await execa("git", ["log", "-1", "--format=%b"], {
          cwd: f.planRoot,
        })
      ).stdout.trim(),
    )
  }
  assert.deepEqual(records, [
    "Coder: claude claude-opus-5-5 xhigh",
    "Coder: codex gpt-6.1-sol high",
    "Coder: claude claude-opus-5-5 xhigh",
  ])
})

test("ready refuses a committed plan whose implementation steps do not read", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await lifecyclePlan(
    f,
    "settled",
    true,
    "example",
    `# Example plan

## Implementation plan

1. **Example step.** The hosting repo is missing.
`,
  )
  const head = (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot }))
    .stdout

  assert.equal(await runCommand(["ready"], f.runtime, f.options), 1)
  assert.match(f.errors.at(-1) ?? "", /Implementation plan item 1/)
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })).stdout,
    head,
  )
})

test("ready refuses a committed plan whose audit ranges do not read", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  await lifecyclePlan(
    f,
    "settled",
    true,
    "example",
    `# Example plan

## Implementation plan

1. **Example step.** Hosted in Repo Edu.

### Execution and audits

Audit ranges: 2.
`,
  )
  const head = (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot }))
    .stdout

  assert.equal(await runCommand(["ready"], f.runtime, f.options), 1)
  assert.match(
    f.errors.at(-1) ?? "",
    /Audit ranges must start at step 1; found step 2/,
  )
  assert.equal(
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })).stdout,
    head,
  )
})

for (const [command, phase, pattern] of [
  ["settle", "settled", /active plan is not at example-widen\.md/],
  ["ready", "widening", /still widening/],
] as const) {
  test(`${command} refuses a plan in the wrong lifecycle phase`, async (t) => {
    const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
    await lifecyclePlan(f, phase)
    const head = (
      await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })
    ).stdout
    assert.equal(
      await runCommand([command, "example"], f.runtime, f.options),
      1,
    )
    assert.match(f.errors.at(-1) ?? "", pattern)
    assert.equal(
      (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })).stdout,
      head,
    )
  })
}

for (const command of ["settle", "ready"] as const) {
  test(`${command} reports its own missing active plan`, async (t) => {
    const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")

    assert.equal(
      await runCommand([command, "missing"], f.runtime, f.options),
      1,
    )
    assert.match(
      f.errors.at(-1) ?? "",
      new RegExp(`The ${command} command requires an active plan\\.`),
    )
    assert.doesNotMatch(f.errors.at(-1) ?? "", /already closed/)
    await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
      code: "ENOENT",
    })
  })

  for (const state of ["unstaged", "staged", "untracked", "ignored"] as const) {
    test(`${command} refuses a plan with ${state} state`, async (t) => {
      const f = await roundFixture(
        t,
        "codex",
        "plan",
        false,
        null,
        false,
        "plan",
      )
      const stem = state === "ignored" ? "implementation-audit" : "example"
      if (state === "ignored") {
        await writeFile(join(f.planRoot, ".gitignore"), "/active/*-audit.md\n")
        await execa("git", ["add", ".gitignore"], { cwd: f.planRoot })
        await commitFixture(
          f.planRoot,
          "fixture/init ath: ignore audit-named plans",
        )
      }
      const plan = await lifecyclePlan(
        f,
        command === "settle" ? "widening" : "settled",
        state !== "untracked" && state !== "ignored",
        stem,
      )
      await writeFile(plan, `# ${state} plan\n`)
      if (state === "staged")
        await execa("git", ["add", "--", plan], { cwd: f.planRoot })
      const head = (
        await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })
      ).stdout

      assert.equal(await runCommand([command, stem], f.runtime, f.options), 1)
      assert.match(
        f.errors.at(-1) ?? "",
        new RegExp(
          state === "unstaged"
            ? "unstaged changes"
            : state === "staged"
              ? "staged changes"
              : "untracked",
        ),
      )
      assert.equal(
        (await execa("git", ["rev-parse", "HEAD"], { cwd: f.planRoot })).stdout,
        head,
      )
      assert.equal(await readFile(plan, "utf8"), `# ${state} plan\n`)
      await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
        code: "ENOENT",
      })
    })
  }
}

test("mark claims the plan's next number only for an empty reopen marker that later claims skip", async (t) => {
  const f = await roundFixture(t, "codex", "plan", false, null, false, "plan")
  const root = f.roundRoot
  await writeFile(
    join(root, "example-plan-audit-03-2-audit.oth.md"),
    "Peer report",
  )
  const before = await readdir(root)
  assert.equal(
    await runCommand(["mark", "reopen", "example"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )
  const reopen = join(root, "example-plan-audit-04-0-reopen.md")
  assert.equal(f.visible[0], reopen)
  assert.deepEqual(
    (await readdir(root)).filter((name) => !before.includes(name)),
    ["example-plan-audit-04-0-reopen.md"],
  )
  assert.equal(await readFile(reopen, "utf8"), "")
  assert.equal(
    await runCommand(["mark", "reopen", "example"], f.runtime, f.options),
    0,
  )
  assert.equal(f.visible[1], join(root, "example-plan-audit-05-0-reopen.md"))
  for (const args of [
    ["mark", "close", "example"],
    ["mark", "settle", "example"],
    ["mark", "reopen", "missing"],
  ])
    assert.notEqual(await runCommand(args, f.runtime, f.options), 0, args[1])
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
})
