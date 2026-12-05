import assert from "node:assert/strict"
import { test } from "node:test"
import { openRunFiles } from "../run-files.js"
import { runCommand } from "./configured-runner.js"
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
