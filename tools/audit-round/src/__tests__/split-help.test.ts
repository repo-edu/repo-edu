import assert from "node:assert/strict"
import { test } from "node:test"
import { runCommand } from "./configured-runner.js"
import { splitNextFixture } from "./split-next-fixture.js"

test("split help and runner usage name all seven split forms and explain due rules and caveats", async (t) => {
  const { f, command } = await splitNextFixture(t, {})
  const forms = [
    "split run <source>",
    "split run (next | next-retry) [n]",
    "split design (<source> | next | next-retry)",
    "split pick (<source> | next | next-retry) <number>...",
    "split try (<source> | next | next-retry) <number>",
    "split apply (<source> | next | next-retry) <number>",
    "split print (next | next-retry) [n]",
  ]

  assert.equal(await command(["--help"]), 0, f.errors.join("\n"))
  const splitHelp = f.visible.at(-1) ?? ""
  for (const form of forms) assert.ok(splitHelp.includes(form), form)
  assert.ok(splitHelp.includes("split.lineFloor"), splitHelp)
  assert.ok(splitHelp.includes("split.growthBound"), splitHelp)
  assert.ok(splitHelp.includes("plan-evidence/splits/records.json"), splitHelp)
  assert.match(splitHelp, /two calls at once.*repeat each other's work/s)
  assert.match(splitHelp, /always make fresh designs/s)
  assert.match(splitHelp, /Each\s+source numbers its own designs from 1/)
  assert.match(splitHelp, /relative to the Repo Edu root/)
  assert.ok(splitHelp.includes("plan-evidence/splits/<source>/"), splitHelp)
  for (const result of [
    "designs-saved",
    "designed",
    "made",
    "fine",
    "blocked",
    "skipped",
    "checks-failed",
  ])
    assert.match(splitHelp, new RegExp(`\\n {2}${result} +\\S`), result)
  for (const cure of ["lift", "plan", "tool"])
    assert.match(splitHelp, new RegExp(`\\n {2}${cure} +\\S`), cure)
  assert.doesNotMatch(splitHelp, /Run audit-round split -h/)
  assert.doesNotMatch(splitHelp, /Commands:/)

  // Each form's own help names only its forms and takes options after its name.
  // Commander writes the built-in help and the forms text separately.
  const helpFrom = async (args: readonly string[]) => {
    const before = f.visible.length
    assert.equal(await command(args), 0, f.errors.join("\n"))
    return f.visible.slice(before).join("\n")
  }
  const formHelp = (name: string) => helpFrom([name, "--help"])

  // A bare split is a correct call that prints the same help.
  assert.equal(await helpFrom([]), await helpFrom(["--help"]))
  assert.deepEqual(f.errors, [])

  const applyHelp = await formHelp("apply")
  assert.ok(
    applyHelp.startsWith(
      "Usage: audit-round split apply [options] (<source> | next | next-retry) <number>\n\n",
    ),
    applyHelp,
  )
  assert.match(applyHelp, /-v, --verbose/)
  assert.match(applyHelp, /--plain/)
  assert.deepEqual(
    forms.filter((form) => applyHelp.includes(form)),
    ["split apply (<source> | next | next-retry) <number>"],
  )
  assert.doesNotMatch(applyHelp, /Due files and records/)
  // A form's own help leaves the shared sections to the overview and says so.
  assert.match(applyHelp, /Run audit-round split -h for saved files/)
  const runHelp = await formHelp("run")
  assert.ok(
    runHelp.startsWith(
      "Usage: audit-round split run [options] <source>\n       audit-round split run [options] (next | next-retry) [n]\n\n",
    ),
    runHelp,
  )
  assert.deepEqual(
    forms.filter((form) => runHelp.includes(form)),
    ["split run <source>", "split run (next | next-retry) [n]"],
  )
  const printHelp = await formHelp("print")
  assert.ok(
    printHelp.startsWith(
      "Usage: audit-round split print (next | next-retry) [n]\n\n",
    ),
    printHelp,
  )
  assert.doesNotMatch(printHelp, /--verbose/)
  assert.doesNotMatch(printHelp, /--plain/)
  // Only the forms that take a selection option explain its grammar.
  const designHelp = await formHelp("design")
  assert.match(designHelp, /--models <selections>/)
  assert.match(designHelp, /Selections \(--models <selections>/)
  const pickHelp = await formHelp("pick")
  assert.match(pickHelp, /--model <selection>/)
  assert.doesNotMatch(runHelp, /Selections \(--models/)
  // Only the forms that take a source say what one is and that next stands in for it.
  const tryHelp = await formHelp("try")
  assert.deepEqual(
    forms.filter((form) => tryHelp.includes(form)),
    ["split try (<source> | next | next-retry) <number>"],
  )
  for (const help of [runHelp, designHelp, pickHelp, tryHelp, applyHelp]) {
    assert.match(help, /<source> is a path relative to the Repo Edu root/)
    assert.match(help, /word next in its place takes the biggest\s+due file/)
    assert.match(
      help,
      /word next-retry takes the biggest file that waits for a\s+retry/,
    )
  }
  assert.doesNotMatch(printHelp, /<source> is a path/)
  // The pick help says where a design's number comes from.
  assert.ok(
    pickHelp.includes("plan-evidence/splits/<source>/design-<number>.<tag>.md"),
    pickHelp,
  )

  const beforeRootHelp = f.visible.length
  assert.equal(
    await runCommand(["--help"], f.runtime, f.options),
    0,
    f.errors.join("\n"),
  )
  const rootHelp = f.visible.slice(beforeRootHelp).join("\n")
  for (const form of [
    "split run [options] <source>",
    "split run [options] (next | next-retry) [n]",
    "split design [options] (<source> | next | next-retry)",
    "split pick [options] (<source> | next | next-retry) <number>...",
    "split try [options] (<source> | next | next-retry) <number>",
    "split apply [options] (<source> | next | next-retry) <number>",
    "split print (next | next-retry) [n]",
  ])
    assert.ok(rootHelp.includes(form), form)
})
