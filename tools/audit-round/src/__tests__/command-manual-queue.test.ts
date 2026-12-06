import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { namedModels, runCommand, testSettings } from "./configured-runner.js"
import { roundFixture } from "./round-fixture.js"

test("repeated auditor entries run beyond the old cap with one startup", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "b")
  await f.steps(3)
  assert.equal(
    await runCommand(
      ["round", "example.md", "3", "--auditor", "codex,codex,codex,codex"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const names = (await f.roundFiles()).toSorted()
  assert.deepEqual(names, [
    "example-impl-audit-03..03-01-1-round.obh.log",
    "example-impl-audit-03..03-01-1-round.obh.md",
    "example-impl-audit-03..03-02-1-round.obh.log",
    "example-impl-audit-03..03-02-1-round.obh.md",
    "example-impl-audit-03..03-03-1-round.obh.log",
    "example-impl-audit-03..03-03-1-round.obh.md",
    "example-impl-audit-03..03-04-1-round.obh.log",
    "example-impl-audit-03..03-04-1-round.obh.md",
  ])
  const invocations = (await f.calls()).filter(
    (call) =>
      call.args[0] === "exec" ||
      (call.args[0] === "-p" &&
        !call.args.includes("--no-session-persistence")),
  )
  // Four rounds of the four phases; the glance after each runs in the runner
  // and a finished fix opens no ruling.
  assert.equal(invocations.length, 16)
  const visible = f.visible.join("\n")
  assert.match(visible, /Next round: codex; 3 auditor entries remain\./)
  assert.match(visible, /Next round: codex; 2 auditor entries remain\./)
  assert.match(visible, /Auditor sequence finished after 4 rounds\./)
  // Updates and releases are read once for the run; later rounds still set
  // their roles from the releases that first round resolved, one read per
  // model the settings may pin.
  assert.equal(
    (await f.calls()).filter((call) =>
      call.args.includes("--no-session-persistence"),
    ).length,
    namedModels("claude", testSettings).size,
  )
  const second = await readFile(join(f.roundRoot, names[2]), "utf8")
  assert.match(
    second,
    /Implementation audit of .*example\.md, step 3 \(round 2\)/,
  )
  assert.match(second, /audit +codex +gpt-5\.6-sol +high/)
})

test("manual queues do not prune a setting from audit report prose", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "b")
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "codex,o,otl,codex"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 4)
  const visible = f.visible.join("\n")
  assert.doesNotMatch(visible, /skipped .* queued entr/)
  assert.match(visible, /Next round: codex; 3 auditor entries remain\./)
})

test("manual queues preserve repeated non-clean settings", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "b")
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "codex,o"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const audits = (await f.prompts()).filter((call) =>
    call.prompt.startsWith("Run the audit phase "),
  )
  assert.equal(audits.length, 2)
  const visible = f.visible.join("\n")
  assert.doesNotMatch(visible, /skipped .* queued entr/)
  assert.match(visible, /Next round: codex; 1 auditor entries remain\./)
})

test("a clean fix record does not skip later entries for the same auditor", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, null)
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "codex,codex,claude"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const names = (await f.roundFiles()).toSorted()
  assert.deepEqual(names, [
    "example-impl-audit-01..01-01-1-round.obh.log",
    "example-impl-audit-01..01-01-1-round.obh.md",
    "example-impl-audit-01..01-02-1-round.obh.log",
    "example-impl-audit-01..01-02-1-round.obh.md",
    "example-impl-audit-01..01-03-1-round.abh.log",
    "example-impl-audit-01..01-03-1-round.abh.md",
  ])
  const visible = f.visible.join("\n")
  assert.match(visible, /Next round: codex; 2 auditor entries remain\./)
  assert.match(visible, /Auditor sequence finished after 3 rounds\./)
})

test("a chained run stops when the ruling receives no reply", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "codex,claude"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  assert.equal((await f.roundFiles()).length, 2)
  assert.match(
    f.visible.join("\n"),
    /Auditor sequence stopped: this round required your ruling\./,
  )
})
