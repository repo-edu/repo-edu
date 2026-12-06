import assert from "node:assert/strict"
import { mkdir, readdir, symlink } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { runCommand } from "./configured-runner.js"
import { phaseStream, recordedFixStamp, recordedTag } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

test("a single explicit auditor claims one round", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, "b")
  await f.steps(3)
  assert.equal(
    await runCommand(
      ["round", "example.md", "3", "--auditor", "o"],
      f.runtime,
      f.options,
    ),
    0,
    f.errors.join("\n"),
  )
  const names = await f.roundFiles()
  assert.equal(names.length, 2)
  assert.ok(
    names.every((name) =>
      name.startsWith("example-impl-audit-03..03-01-1-round.obh."),
    ),
  )
  assert.doesNotMatch(f.visible.join("\n"), /Chain/)
})

for (const auditor of ["codex", "claude"] as const) {
  for (const ruling of [false, true]) {
    test(`planning from Repo Edu keeps every session in the plan checkout with ${auditor} auditing and ruling=${ruling}`, async (t) => {
      const f = await roundFixture(
        t,
        auditor,
        "plan",
        ruling,
        null,
        false,
        "plan",
      )
      assert.equal(
        await runCommand(
          [
            "round",
            "example-widen.md",
            "--auditor",
            auditor === "codex" ? "o" : "a",
          ],
          { ...f.runtime, cwd: f.repoRoot },
          f.options,
        ),
        0,
        f.errors.join("\n"),
      )
      const { log, transcript } = await f.records()
      // Every round file lands in the evidence round folder; the plans stay alone.
      assert.deepEqual(
        (await readdir(f.activeRoot)).filter(
          (name) => !/^example(-widen)?\.md$/.test(name),
        ),
        [],
      )
      assert.equal(
        transcript,
        join(
          f.roundRoot,
          `example-plan-audit-01-1-round.${auditor === "codex" ? "obh" : "abh"}.md`,
        ),
      )
      assert.match(log, /Plan audit of .*example\.md/)
      assert.ok(
        log.includes(
          `Phase arguments (JSON array): ${JSON.stringify([f.report, join(f.activeRoot, "example.md")])}`,
        ),
      )
      const calls = await f.calls()
      for (const call of calls) assert.equal(call.cwd, f.planRoot)
      const phases = calls.filter(
        (call) =>
          call.args[0] === "exec" ||
          (call.args[0] === "-p" &&
            !call.args.includes("--no-session-persistence")),
      )
      for (const call of phases.filter((call) => call.assistant === "claude"))
        assert.equal(call.args[call.args.indexOf("--add-dir") + 1], f.repoRoot)
      // Every phase of a planning round takes the plan checkout's workflow.
      for (const phase of ["audit", "vet", "rebut", "fix"]) {
        const workflow = join(
          f.planRoot,
          `.agents/skills/${phase}/references/workflow.md`,
        )
        assert.ok(log.includes(`Source file: ${workflow} `), workflow)
      }
      assert.doesNotMatch(log, /Source file: .*\/home\//)
      assert.ok(
        log.includes(
          `${f.repoRoot}/.agents/references/round-protocol.md#runner-result`,
        ),
      )
      assert.match(log, /unattended planning round/)
      assert.ok(log.includes(`Repo Edu checkout: ${f.repoRoot}`))
      assert.ok(log.includes(`Plan checkout: ${f.planRoot}`))
      const fixCall = phases[3]
      assert.equal(fixCall.assistant, "codex")
      assert.equal(fixCall.args.includes("resume"), false)
      assert.deepEqual(
        { phases: fixCall.phases, auditor: fixCall.auditor },
        {
          phases: recordedFixStamp(auditor),
          auditor: recordedTag(auditor),
        },
      )
      if (ruling) {
        assert.ok(
          log.includes(`${f.repoRoot}/.agents/skills/fix/references/ruling.md`),
        )
        assert.match(log, /^Session: fix-session$/m)
        assert.equal(
          log.match(/^Rerun: (.+)$/m)?.[1],
          `pnpm audit-round round example-widen.md --auditor ${auditor === "codex" ? "o" : "a"}`,
        )
        assert.doesNotMatch(log, /^Resume:/m)
      }
      assert.equal(
        (await readdir(f.repoRoot)).some((name) =>
          /-(?:1-round\.[ao][btu][lmhx]\.(?:md|log)|0-claim\.md)$/.test(name),
        ),
        false,
      )
    })
  }
}

test("discovery accepts aliases, subdirectories and unrelated directories", async (t) => {
  const f = await roundFixture(t)
  const nested = join(f.repoRoot, "nested")
  const unrelated = join(f.root, "unrelated")
  const alias = join(f.root, "alias")
  await mkdir(nested)
  await mkdir(unrelated)
  await symlink(f.repoRoot, alias)
  for (const cwd of [nested, unrelated, alias]) {
    assert.equal(
      await runCommand(["plan"], { ...f.runtime, cwd }, f.options),
      0,
      f.errors.join("\n"),
    )
  }
})

for (const phase of ["audit", "vet"] as const) {
  test(`an invalid ${phase} response fails with its recovery session`, async (t) => {
    const f = await roundFixture(t)
    f.phases[phase] = {
      ...(f.phases[phase] as object),
      result: { status: "finished", reason: null, report: {} },
    }
    await f.configure({ phases: f.phases })
    assert.equal(
      await runCommand(["round", "example.md", "1"], f.runtime, f.options),
      1,
    )
    const { log } = await f.records()
    assert.ok(log.includes(`[${phase}] failed:`))
    assert.ok(log.includes(`${phase}-session`))
    assert.doesNotMatch(log, /\[fix\] starting/)
  })
}

for (const phase of ["audit", "vet", "rebut", "fix"] as const) {
  test(`an empty ${phase} output cannot complete its phase`, async (t) => {
    const ruling = phase === "fix"
    const f = await roundFixture(t, "codex", "repo-edu", ruling, null, !ruling)
    f.phases[phase] = {
      ...(f.phases[phase] as object),
      ...(phase === "fix"
        ? { document: { text: " \n" } }
        : {
            result: { status: "finished", reason: null, report: null },
          }),
    }
    await f.configure({ phases: f.phases })
    assert.equal(
      await runCommand(["round", "example.md", "1"], f.runtime, f.options),
      1,
    )
    const { log } = await f.records()
    assert.ok(
      log.includes(
        phase === "fix"
          ? "[fix] failed: Phase output is empty:"
          : `[${phase}] failed: A finished phase needs its report fields`,
      ),
    )
    assert.ok(log.includes(`Session: ${phase}-session`))
  })
}

test("an empty returned watch cannot complete its phase", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, null, true)
  const watch = f.phases.watch as {
    stream: string
    assistants: { codex: { stream: string } }
  }
  const final = {
    status: "finished",
    reason: null,
    result: { document: " \n", grade: "red" },
  }
  watch.stream = await phaseStream("codex", final, "watch-session")
  watch.assistants.codex.stream = watch.stream
  await f.configure({ phases: f.phases })
  assert.equal(
    await runCommand(["round", "example.md", "1"], f.runtime, f.options),
    1,
  )
  const { log } = await f.records()
  assert.ok(log.includes("[watch] failed: Watch document is empty"))
  assert.ok(log.includes("Session: watch-session"))
})

test("a fix cannot request a ruling without writing its supplied document", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  f.phases.fix = { ...(f.phases.fix as object), document: undefined }
  await f.configure({ phases: f.phases })
  assert.equal(
    await runCommand(["round", "example.md", "1"], f.runtime, f.options),
    1,
  )
  const { log } = await f.records()
  assert.match(log, /\[fix\] failed:/)
  assert.match(log, /Session: fix-session/)
  assert.doesNotMatch(log, /\[glance\]/)
  assert.doesNotMatch(f.visible.join("\n"), /Your ruling is needed/)
})

test("a finished fix with no actual commit cannot complete a plan round with findings", async (t) => {
  const f = await roundFixture(t)
  f.phases.fix = { ...(f.phases.fix as object), commits: [] }
  await f.configure({ phases: f.phases })
  assert.equal(
    await runCommand(["round", "example.md", "1"], f.runtime, f.options),
    1,
  )
  const { log } = await f.records()
  assert.match(log, /\[fix\] failed:.*landed no commit/)
  assert.doesNotMatch(log, /\[glance\]/)
})

test("a failed planning audit retains its root and recovery session without starting the vet", async (t) => {
  const f = await roundFixture(t, "claude", "plan", false, null, false, "plan")
  await f.configure({
    phases: {
      audit: {
        result: undefined,
        stream: await phaseStream(
          "claude",
          { status: "failed", reason: "Premise conflict", report: null },
          "audit-session",
        ),
      },
    },
  })
  assert.equal(
    await runCommand(
      ["round", "example.md", "--auditor", "a"],
      f.runtime,
      f.options,
    ),
    1,
  )
  const { log } = await f.records()
  assert.match(log, /Premise conflict/)
  assert.doesNotMatch(log, /\[vet\] starting/)
  // A premise stop is answered by a rerun once the user has recorded the
  // decision; the session stays open to ask what went wrong.
  assert.match(log, /^Session: audit-session$/m)
  assert.equal(
    log.match(/^Rerun: (.+)$/m)?.[1],
    "pnpm audit-round round example.md --auditor a",
  )
  assert.doesNotMatch(log, /^Resume:/m)
  for (const output of [log, f.visible.join("\n")])
    assert.doesNotMatch(output, /Files at repository roots:/)
})

for (const phase of ["audit", "vet", "rebut", "fix"] as const) {
  test(`command stops at ${phase} failure and retains recovery evidence`, async (t) => {
    const f = await roundFixture(t)
    f.phases[phase] = { stream: "", exitCode: 7 }
    await f.configure({ phases: f.phases })
    assert.equal(
      await runCommand(
        ["round", "example.md", "1", "--auditor", "o"],
        f.runtime,
        f.options,
      ),
      1,
    )
    const log = (await f.records()).log
    assert.match(log, new RegExp(`\\[${phase}\\] failed:`))
    for (const output of [log, f.visible.join("\n")])
      assert.doesNotMatch(output, /Files at repository roots:/)
    assert.match(log, /Session: unavailable/)
    assert.doesNotMatch(log, /^Resume:/m)
    const calls = (await f.calls()).filter(
      (call) =>
        call.args[0] === "exec" ||
        (call.args[0] === "-p" &&
          !call.args.includes("--no-session-persistence")),
    )
    assert.equal(
      calls.length,
      ["audit", "vet", "rebut", "fix"].indexOf(phase) + 1,
    )
  })
}
