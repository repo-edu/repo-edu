import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { seriesFile } from "../round-paths.js"
import { splitFolder, splitLabel } from "../split-paths.js"

test("a split label and folder keep a source's split files separate from commit series", () => {
  const source = "packages/domain/src/roster.ts"
  const label = splitLabel(source)
  assert.equal(label, "split-roster.ts-58b58")
  assert.equal(
    splitFolder("/evidence", source),
    join("/evidence", "splits", source),
  )
  assert.equal(
    splitLabel("a+b/c%d.ts"),
    "split-c%25d.ts-977a1",
    "the name is percent-encoded and the folders show only in the hash",
  )
  assert.notEqual(
    splitLabel("packages/other/src/roster.ts"),
    label,
    "the hash tells same-named files apart",
  )
  assert.notEqual(
    splitFolder("/evidence", "packages/other/src/roster.ts"),
    splitFolder("/evidence", source),
    "two source files with one file name get two folders",
  )
  for (const name of [
    "design-01.otx.md",
    "design-02.gbh.md",
    "pick-01.atx.md",
    "designs.json",
    "call-01-design.log",
    "split-rosterXts-58b58-rounds.json",
    "split-roster.tsx-9fc30-01-0-claim.md",
    "split-roster.ts-58b58.bak-12345-split.log",
  ])
    assert.equal(seriesFile(label, name), false, name)
})
