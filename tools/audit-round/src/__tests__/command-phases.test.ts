import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { runCommand } from "./configured-runner.js"
import { recordedFixStamp, recordedTag, recordedText } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

for (const auditor of ["claude", "codex"] as const) {
  for (const owner of ["repo-edu", "plan"] as const) {
    for (const ruling of [false, true]) {
      test(`command runs ${auditor} audit, ${owner} routing and ${ruling ? "ruling" : "completion"}`, async (t) => {
        const f = await roundFixture(t, auditor, owner, ruling)
        await f.steps(3)
        const argv = [
          "round",
          "example.md",
          "2-3",
          "--auditor",
          auditor === "claude" ? "a" : "o",
        ]
        assert.equal(
          await runCommand(argv, { ...f.runtime, cwd: f.planRoot }, f.options),
          0,
          f.errors.join("\n"),
        )
        const calls = await f.calls()
        const invocations = calls.filter(
          (call) =>
            call.args[0] === "exec" ||
            (call.args[0] === "-p" &&
              !call.args.includes("--no-session-persistence")),
        )
        // The class's panel vets the audit report whoever audited it.
        assert.deepEqual(
          invocations.map((call) => call.assistant),
          [auditor, "claude", auditor, "codex"],
        )
        assert.equal(
          invocations[0].args.includes("resume") ||
            invocations[0].args.includes("--resume"),
          false,
        )
        assert.equal(
          invocations[1].args.includes("resume") ||
            invocations[1].args.includes("--resume"),
          false,
        )
        assert.equal(invocations[2].args.includes("resume"), false)
        assert.equal(invocations[2].args.includes("--resume"), false)
        assert.equal(invocations[3].args.includes("resume"), false)
        // The fix commits the round, so it carries the round's commit stamps:
        // the phases grouped by what they ran on, the auditor's capability
        // tag and an empty series label, which keeps the plan round's records
        // in its plan form. The phase reports take precedence over the
        // startup settings.
        const stamps = {
          phases: recordedFixStamp(auditor),
          auditor: recordedTag(auditor),
          series: "",
        }
        assert.deepEqual(
          {
            phases: invocations[3].phases,
            auditor: invocations[3].auditor,
            series: invocations[3].series,
          },
          stamps,
        )
        if (ruling)
          assert.equal(
            calls.some((call) => call.args[0] === "resume"),
            false,
          )
        assert.ok(
          calls
            .filter(
              (call) =>
                call.assistant === "codex" &&
                ["exec", "resume"].includes(call.args[0]),
            )
            .every((call) => call.args.includes("--approve-for-me")),
        )
        const { log, markdown } = await f.records()
        // A finished fix and a ruling both keep the round's reports.
        for (const path of [f.report, f.vet, f.rebut]) {
          const text = await readFile(path, "utf8")
          assert.ok(text.length > 0)
          assert.doesNotMatch(text, /PHASE RESULT:/)
          assert.ok(markdown.includes(text.trimEnd()))
        }
        const visible = f.visible.join("\n")
        assert.doesNotMatch(visible, /PHASE RESULT:|"closingNote":/)
        assert.doesNotMatch(markdown, /"closingNote":/)
        assert.match(log, /\[fix\] result: \{"status":/)
        // The run's rule is heavier than the phase rule and boxes the run in,
        // whether the round finished or handed over for a ruling.
        assert.match(log, /\n═{72}\n[^\n]+\nStarted \d{4}-/)
        assert.match(
          log,
          /(finished\.|retained\.\nSession: [^\n]+\nRerun: [^\n]+)\n═{72}\n/,
        )
        assert.equal(log.match(/═{72}/g)?.length, 2)
        assert.doesNotMatch(log, /─{72}\n[^\n]*\nStarted /)
        // A round that handed over has not proved its work landed, so it never glances.
        assert.equal(log.includes("[glance]"), !ruling)
        if (!ruling)
          assert.match(
            log,
            /\[glance\] not due: episode example recorded green at [0-9a-f]+\. No A–C audit correction commits since\. No area reached the green limit of 3/,
          )
        assert.match(log, /fix +codex +gpt-5.6-sol +high/)
        const vetTag = basename(f.vet).split(".").at(-2)
        for (const phase of ["audit", "vet", "rebut", "fix"] as const) {
          // A vetter's texts open under its tag, which names it among the panel.
          assert.ok(
            markdown.includes(
              `## ${phase === "vet" ? `vet ${vetTag}` : phase} (`,
            ),
          )
          const text = {
            audit: "Judged repos:",
            vet: "### 1. [B] Revise",
            rebut: `### 1. [B] [${vetTag}] Agree`,
            fix: "Complete fix text.",
          }[phase]
          assert.ok(markdown.includes(text))
          assert.ok(visible.includes(text))
          assert.equal(log.includes(text), phase === "fix")
        }
        assert.ok(
          log.includes(
            `Phase arguments (JSON array): ${JSON.stringify([f.report, join(f.activeRoot, "example.md"), "2-3", { deferrals: [] }])}`,
          ),
        )
        for (const args of [
          [f.report, f.vet],
          [f.report, f.vet, f.rebut],
        ]) {
          assert.ok(
            log.includes(
              `Phase arguments (JSON array): ${JSON.stringify(args)}`,
            ),
          )
        }
        assert.ok(
          log.includes(
            `Source file: ${join(f.repoRoot, ".agents/skills/fix/references/workflow.md")} `,
          ),
        )
        assert.match(log, /audit-round-probe-error/)
        assert.equal(visible.includes("audit-round-probe-error"), false)
        assert.equal(log.includes("\u001b"), false)
        if (ruling) {
          // The notice names the ruling, and the chat shows its text.
          assert.equal(visible.includes("Written ruling by fix"), false)
          assert.match(visible, /^Claude: \/ruling example$/m)
          assert.match(visible, /^Codex: \$ruling example$/m)
          assert.ok(
            log.includes(
              `Ruling output path (JSON string): ${JSON.stringify(f.ruling)}`,
            ),
          )
          assert.doesNotMatch(log, /\[rule(?:-edit)?\] starting/)
          assert.match(visible, /Stopped without a ruling/)
          assert.doesNotMatch(visible, /Opening codex session/)
          assert.doesNotMatch(visible, /Audit round finished\./)
        } else assert.match(visible, /Audit round finished\./)
        assert.ok(f.clears() >= 4)
      })
    }
  }
}

for (const auditor of ["claude", "codex"] as const) {
  test(`a clean ${auditor} audit records only its auditor without later sessions`, async (t) => {
    const f = await roundFixture(
      t,
      auditor,
      "plan",
      false,
      null,
      false,
      "repo-edu",
      true,
    )
    await f.steps(3)
    const argv = [
      "round",
      "example.md",
      "2-3",
      "--auditor",
      auditor === "claude" ? "a" : "o",
    ]
    assert.equal(
      await runCommand(argv, f.runtime, f.options),
      0,
      f.errors.join("\n"),
    )
    const calls = await f.calls()
    const invocations = calls.filter(
      (call) =>
        call.args[0] === "exec" ||
        (call.args[0] === "-p" &&
          !call.args.includes("--no-session-persistence")),
    )
    assert.deepEqual(
      invocations.map((call) => call.assistant),
      [auditor],
    )
    const commit = (
      await execa("git", ["log", "-1", "--format=%s%n%b"], { cwd: f.planRoot })
    ).stdout
    assert.match(
      commit,
      new RegExp(`^example/impl-audit-2-3 ${recordedTag(auditor)} clean:`),
    )
    assert.ok(commit.includes(`audit: ${recordedText(auditor)}`))
    assert.doesNotMatch(commit, /fix:|vet:|rebut:/)
    const { log, markdown } = await f.records()
    assert.doesNotMatch(
      log,
      /\[(?:vet(?: \w+)?|rebut|fix|rule|watch)\] starting|\[glance\]/,
    )
    assert.match(markdown, /## Clean completion/)
    assert.match(f.visible.join("\n"), /Audit round finished\./)
  })
}

for (const auditor of ["claude", "codex"] as const) {
  test(`a vetter that accepts every ${auditor} finding skips the rebuttal, and the fix stamps only the phases that ran`, async (t) => {
    const f = await roundFixture(
      t,
      auditor,
      "plan",
      false,
      "b",
      false,
      "repo-edu",
      false,
      true,
    )
    await f.steps(3)
    const argv = [
      "round",
      "example.md",
      "2-3",
      "--auditor",
      auditor === "claude" ? "a" : "o",
    ]
    assert.equal(
      await runCommand(argv, f.runtime, f.options),
      0,
      f.errors.join("\n"),
    )
    const calls = await f.calls()
    const invocations = calls.filter(
      (call) =>
        call.args[0] === "exec" ||
        (call.args[0] === "-p" &&
          !call.args.includes("--no-session-persistence")),
    )
    assert.deepEqual(
      invocations.map((call) => call.assistant),
      [auditor, "claude", "codex"],
    )
    // The auditor had nothing to answer, so the rebuttal that never ran is
    // not stamped into the record.
    assert.deepEqual(
      { phases: invocations[2].phases, auditor: invocations[2].auditor },
      {
        phases: recordedFixStamp(auditor, false),
        auditor: recordedTag(auditor),
      },
    )
    const { log, markdown } = await f.records()
    assert.doesNotMatch(log, /\[rebut\] starting/)
    const files = await readdir(f.roundRoot)
    assert.equal(
      files.some((name) => name.includes("-4-rebut.")),
      false,
    )
    const vetTag = basename(f.vet).split(".").at(-2)
    for (const phase of ["audit", `vet ${vetTag}`, "fix"])
      assert.ok(markdown.includes(`## ${phase} (`))
    assert.equal(markdown.includes("## rebut ("), false)
    assert.match(f.visible.join("\n"), /Audit round finished\./)
  })
}
