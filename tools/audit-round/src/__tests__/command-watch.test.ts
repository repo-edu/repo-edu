import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { test } from "node:test"
import { readPlanRoundData } from "../round-data-files.js"
import { seriesArchiveFolder } from "../round-paths.js"
import { runCommand, singleAuditorSettings } from "./configured-runner.js"
import { recorded } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

test("a red watch stops an automatic series before the next round", async (t) => {
  // The fixture's record is red, and the watch leaves it red.
  const f = await roundFixture(t, "codex", "repo-edu", false, "b", true)
  await f.configure({
    phases: {
      ...f.phases,
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        commits: [
          {
            ...((f.phases.fix as { commits: Record<string, unknown>[] })
              .commits[0] ?? {}),
            body: "- [B] [finding:1] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Fixture finding: fix the bug.",
          },
        ],
      },
    },
  })
  assert.equal(
    await runCommand(["round", "example.md", "1"], f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
    }),
    0,
    f.errors.join("\n"),
  )
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Auditor sequence stopped: the watch graded red\. Read .*-01-9-watch\.obh\.md before running more rounds\./,
  )
  assert.doesNotMatch(visible, /Next round:/)
  assert.equal((await f.roundFiles()).length, 2)
})

test("a compacted watch publishes its final document and grade and records the compaction", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, null, true)
  await f.steps(3)
  const watchPhase = f.phases.watch as {
    assistants: { codex: { stream: string } }
    usage: { text: string }
  }
  const progress = "The watch is checking the evidence."
  const draft = {
    status: "finished",
    reason: null,
    result: { document: "Draft watch text.", grade: "green" },
  }
  const [opening, ...events] = watchPhase.assistants.codex.stream
    .replace("The session is working.", progress)
    .split("\n")
  watchPhase.assistants.codex.stream = [
    opening,
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", id: "draft", text: JSON.stringify(draft) },
    }),
    ...events,
  ].join("\n")
  watchPhase.usage.text = await recorded("codex-compacted.jsonl")
  await f.configure({ phases: f.phases })

  assert.equal(
    await runCommand(["round", "example.md", "3"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )
  // The watch lands nothing of its own in the pair, so the round still writes two files.
  const { log, markdown, transcript } = await f.records()
  const watch = transcript.replace(
    /-1-round(?:\.[^.]+)?\.md$/,
    "-9-watch.obh.md",
  )
  assert.match(
    log,
    /\n─{72}\n\[glance\] due: episode example recorded red at [0-9a-f]+\. A–C audit correction commits since: area:tool-audit-round 2\. An area reached the red limit of 2\./,
  )
  assert.ok(
    log.includes(
      join(f.repoRoot, ".agents/skills/watch/references/workflow.md"),
    ),
  )
  assert.ok(log.includes(`Phase arguments (JSON array): ${JSON.stringify([])}`))
  assert.doesNotMatch(log, /Source file: .*\/watch\/SKILL\.md/)
  assert.doesNotMatch(log, /watch-edit/)
  assert.equal(log.match(/\[watch\] starting/g)?.length, 1)
  assert.ok(log.includes(`[watch] finished`))
  assert.match(
    markdown,
    /## Watch\n\n# Example: trajectory watch\n\nComplete watch text\./,
  )
  assert.ok(f.visible.join("\n").includes("Complete watch text."))
  assert.equal(
    await readFile(watch, "utf8"),
    "# Example: trajectory watch\n\nComplete watch text.\n",
  )
  const record = JSON.parse(
    await readFile(join(f.options.cacheRoot, "watch.json"), "utf8"),
  ).example
  const watchPrompt = (await f.prompts()).find((call) =>
    call.prompt.startsWith("Run the watch phase "),
  )?.prompt
  assert.ok(watchPrompt)
  const supplied = JSON.parse(
    watchPrompt.slice(watchPrompt.lastIndexOf("Joined watch evidence:\n") + 23),
  )
  const suppliedHeads = Object.fromEntries(
    supplied.repositories.map(
      (repository: { repository: string; head: string }) => [
        repository.repository,
        repository.head,
      ],
    ),
  )
  assert.equal(record.grade, "red")
  assert.deepEqual(record.heads, suppliedHeads)
  assert.notDeepEqual(record.heads, f.recordHeads)
  const { implementation } = await readPlanRoundData(f.roundRoot, "example")
  const watchRun = implementation?.[0]?.allPhases.find(
    ({ phase }) => phase === "watch",
  )
  assert.equal(watchRun?.compactions, 1)
  assert.ok(log.includes(`[watch] result: ${JSON.stringify(draft)}`))
  assert.ok(f.visible.includes(progress))
  assert.doesNotMatch(markdown, /Draft watch text\./)
  assert.doesNotMatch(f.visible.join("\n"), /Draft watch text\./)
  assert.match(f.visible.join("\n"), /Audit round finished\./)
})

for (const target of ["implementation", "planning", "commits"] as const) {
  test(`${target} rounds complete and keep their reports while the watch still runs`, async (t) => {
    const working = target === "planning" ? "plan" : "repo-edu"
    const f = await roundFixture(
      t,
      "codex",
      working,
      false,
      null,
      true,
      working,
    )
    const args =
      target === "commits"
        ? ["round-commits", "HEAD", "--no-watch"]
        : ["round", "example.md", ...(target === "planning" ? [] : ["1"])]
    assert.equal(
      await runCommand(args, f.runtime, {
        ...f.options,
        settings: singleAuditorSettings,
      }),
      0,
      f.errors.join("\n"),
    )
    const visible = f.visible.join("\n")
    assert.match(visible, /Audit round finished\./)
    if (target !== "commits") {
      // The fixture's red record stops the sequence after the first watch.
      assert.match(visible, /Auditor sequence stopped: the watch graded red\./)
      assert.equal(visible.match(/\[watch\] finished/g)?.length, 1)
    }
    // A finished fix deletes nothing: the reports stay until the close, or
    // move together with their completed commit series.
    const folder =
      target === "commits"
        ? seriesArchiveFolder(
            f.evidenceRoot,
            basename(f.report).replace(/-\d{2,}-2-audit(?:-\d+)?\..+$/, ""),
          )
        : f.roundRoot
    const files = await readdir(folder)
    for (const kind of ["2-audit", "3-vet", "4-rebut"])
      assert.ok(
        files.some((name) => new RegExp(`-01-${kind}(?:-\\d+)?\\.`).test(name)),
        `${kind} in ${files.join(", ")}`,
      )
    for (const name of await f.roundFiles()) {
      const text = await readFile(join(folder, name), "utf8")
      assert.match(text, /## fix|\[fix\] finished/)
    }
  })
}

test("--no-watch skips the glance and the watch, whatever the record says", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, null, true)
  await f.steps(3)
  assert.equal(
    await runCommand(
      ["round", "example.md", "3", "--no-watch", "--auditor", "o"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const { log } = await f.records()
  assert.doesNotMatch(log, /\[glance\]|\[watch\]/)
  assert.match(f.visible.join("\n"), /Audit round finished\./)
})
