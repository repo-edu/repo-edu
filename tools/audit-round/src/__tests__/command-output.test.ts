import assert from "node:assert/strict"
import { readdir } from "node:fs/promises"
import { test } from "node:test"
import { execa } from "execa"
import { readPlanRoundData } from "../round-data-files.js"
import { openRunFiles } from "../run-files.js"
import { type ViewerEvent, viewerEventSchema } from "../viewer-protocol.js"
import { runCommand, singleAuditorSettings } from "./configured-runner.js"
import { roundFixture } from "./round-fixture.js"

test("an unavailable writer still prints the known session to the emergency channel", async (t) => {
  const f = await roundFixture(t)
  let failed = false
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "o"],
      f.runtime,
      {
        ...f.options,
        openFiles(paths) {
          const files = openRunFiles(paths)
          return {
            ...files,
            log(text) {
              if (text.includes("printf audit-round-probe")) failed = true
              if (failed) throw new Error("Disk full")
              files.log(text)
            },
          }
        },
      },
    ),
    1,
  )
  const errors = f.errors.join("\n")
  assert.match(errors, /^Session: audit-session$/m)
  assert.match(
    errors,
    /^Rerun: pnpm audit-round round example\.md 1 --auditor o$/m,
  )
})

test("a terminal failure during startup stops before any round file is created", async (t) => {
  const f = await roundFixture(t)
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "o"],
      f.runtime,
      {
        ...f.options,
        terminal: {
          ...f.options.terminal,
          write(text) {
            if (text === "claude update output")
              throw new Error("Update presentation failed")
            f.options.terminal.write(text)
          },
        },
      },
    ),
    1,
  )
  assert.equal((await f.calls()).length, 1)
  assert.deepEqual(await f.roundFiles(), [])
  assert.match(f.errors.join("\n"), /Update presentation failed/)
})

test("startup writes only to the terminal before the models table opens the run log", async (t) => {
  const f = await roundFixture(t)
  assert.equal(
    await runCommand(
      ["round", "example.md", "1", "--auditor", "o"],
      f.runtime,
      {
        ...f.options,
        openFiles(paths) {
          assert.ok(f.visible.includes("Checking claude updates..."))
          assert.ok(f.visible.includes("claude update output"))
          return openRunFiles(paths)
        },
      },
    ),
    0,
    f.errors.join("\n"),
  )
  const { log } = await f.records()
  assert.match(log, /^\n═{72}\nImplementation audit of /)
  assert.doesNotMatch(
    log,
    /Checking .* updates|claude update output|Codex is up to date/,
  )
})

for (const target of ["log", "markdown"] as const) {
  test(`required ${target} write failure stops the command and awaits the active child`, async (t) => {
    const f = await roundFixture(t)
    const phases = {
      ...f.phases,
      audit: { ...(f.phases.audit as object), wait: true },
    }
    await f.configure({ phases })
    const code = await runCommand(
      ["round", "example.md", "1", "--auditor", "o"],
      f.runtime,
      {
        ...f.options,
        openFiles(paths) {
          const files = openRunFiles(paths)
          const write = files[target] as (text: string) => void
          return {
            ...files,
            [target]: (text: string) => {
              if (
                text.includes(
                  target === "log"
                    ? "printf audit-round-probe"
                    : "The session is working.",
                )
              )
                throw new Error(`Required ${target} write failed`)
              write(text)
            },
          }
        },
      },
    )
    assert.equal(code, 1)
    assert.ok(f.visible.join("\n").includes(`Required ${target} write failed`))
    const calls = await f.calls()
    assert.equal(calls.filter((call) => call.args[0] === "exec").length, 1)
    assert.throws(() => process.kill(calls.at(-1).pid, 0), { code: "ESRCH" })
    const dataName = (await readdir(f.roundRoot)).find((name) =>
      name.endsWith("-impl-rounds.json"),
    )
    assert.ok(dataName)
    const stem = dataName.slice(0, -"-impl-rounds.json".length)
    const data = (await readPlanRoundData(f.roundRoot, stem))
      .implementation?.[0]
    assert.ok(data)
    assert.deepEqual(data.landedCommits, [])
    assert.equal(data.allPhases.at(-1)?.phase, "audit")
    assert.ok(f.clears() > 0)
  })
}

test("startViewerRun fills continues for round, round-commits, implement and run, and sends empty continues for close", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", false, null, true)
  const head = (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot }))
    .stdout
  const shortHead = head.slice(0, 6)

  const captureStart = async (argv: readonly string[]) => {
    const events: ViewerEvent[] = []
    await runCommand(argv, f.runtime, {
      ...f.options,
      settings: singleAuditorSettings,
      viewer: { emit: (event) => events.push(viewerEventSchema.parse(event)) },
    })
    const start = events.find((event) => event.type === "run-started")
    assert.ok(start && start.type === "run-started", argv.join(" "))
    return start
  }

  const roundStart = await captureStart([
    "round",
    "example.md",
    "1",
    "--auditor",
    "o",
    "--no-watch",
  ])
  assert.deepEqual(roundStart.continues, ["example"])

  const commitStart = await captureStart([
    "round-commits",
    shortHead,
    "--auditor",
    "o",
  ])
  assert.deepEqual(commitStart.continues, [`commit-${shortHead}`])

  const runStart = await captureStart(["run", "example", "--fast"])
  assert.deepEqual(runStart.continues, ["example"])

  // Mark ready so implement and close pass preflight.
  assert.equal(await runCommand(["ready", "example"], f.runtime, f.options), 0)

  const implementStart = await captureStart(["implement", "example"])
  assert.deepEqual(implementStart.continues, ["example"])

  const closeStart = await captureStart(["close", "example"])
  assert.deepEqual(closeStart.continues, [])
})
