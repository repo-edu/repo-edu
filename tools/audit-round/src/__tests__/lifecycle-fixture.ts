import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { execa } from "execa"
import { commitFixture } from "./git-fixture.js"
import type { roundFixture } from "./round-fixture.js"

export type Fixture = Awaited<ReturnType<typeof roundFixture>>

export async function lifecyclePlan(
  fixture: Fixture,
  phase: "settled" | "widening",
  tracked = true,
  stem = "example",
  source = phase === "settled"
    ? `# Example plan

## Implementation plan

1. **Example step.** Hosted in Repo Edu.

### Execution and audits

Audit ranges: 1.
`
    : "# Example plan\n",
) {
  const name = phase === "settled" ? `${stem}.md` : `${stem}-widen.md`
  const other = phase === "settled" ? `${stem}-widen.md` : `${stem}.md`
  // The fixture's init holds both example artifacts, so Git drops them before
  // the one this test needs is written in the state it asks for.
  await execa(
    "git",
    [
      "rm",
      "--quiet",
      "--force",
      "--ignore-unmatch",
      "--",
      join("active", name),
      join("active", other),
    ],
    { cwd: fixture.planRoot },
  )
  // Git removes a folder it has emptied.
  await mkdir(fixture.activeRoot, { recursive: true })
  await writeFile(join(fixture.activeRoot, name), source)
  if (tracked)
    await execa("git", ["add", "--", join("active", name)], {
      cwd: fixture.planRoot,
    })
  await commitFixture(
    fixture.planRoot,
    tracked
      ? "example/plan-audit ath clean: track the active plan"
      : "fixture/init ath: leave the active plan untracked",
  )
  return join(fixture.activeRoot, name)
}
