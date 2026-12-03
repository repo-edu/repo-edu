import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { addToSourceRow, ownershipTableFile } from "../ownership-table.js"

// The first row names `command.ts` outside its first column, and the prose
// names two files outside the table.
const TABLE = `# Ownership

| Files | Own | Described in |
| --- | --- | --- |
| \`main.ts\` | The entry, which starts \`command.ts\` | [Invocation](../CLAUDE.md#invocation) |
| \`command.ts\`, \`target.ts\` | The command grammar | [Commands](commands.md) |

Keep \`command.ts\` small. A file such as \`helper.ts\` has no row.
`

const joined = (names: string) =>
  TABLE.replace("| `command.ts`, `target.ts`", `| \`command.ts\`, ${names}`)

test("new files join the source's row directly after its name and every other byte stays", () => {
  assert.equal(
    addToSourceRow(TABLE, "command.ts", [
      "command-grammar.ts",
      "command-help.ts",
    ]),
    joined("`command-grammar.ts`, `command-help.ts`, `target.ts`"),
  )
  assert.equal(
    addToSourceRow(TABLE, "target.ts", ["target-names.ts"]),
    TABLE.replace("`target.ts` |", "`target.ts`, `target-names.ts` |"),
  )
})

test("a table with no row for the source stays as it is", () => {
  assert.equal(addToSourceRow(TABLE, "missing.ts", ["new.ts"]), TABLE)
  assert.equal(addToSourceRow(TABLE, "helper.ts", ["new.ts"]), TABLE)
})

test("a split's table file holds only the files created beside a source directly under src", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-round-ownership-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, "tools/demo/references"), { recursive: true })
  await writeFile(join(root, "tools/demo/references/ownership.md"), TABLE)
  const file = (path: string, isNew: boolean) => ({ path, text: "", isNew })
  const source = "tools/demo/src/command.ts"
  const created = file("tools/demo/src/command-grammar.ts", true)

  // A file the split only changes and a file it creates in another folder
  // get no place in the row.
  assert.deepEqual(
    await ownershipTableFile(root, "tools/demo", source, [
      file(source, false),
      created,
      file("tools/demo/src/target.ts", false),
      file("tools/demo/src/__tests__/command-grammar.test.ts", true),
    ]),
    {
      path: "tools/demo/references/ownership.md",
      text: joined("`command-grammar.ts`, `target.ts`"),
      isNew: false,
    },
  )
  // No file is created beside the source.
  assert.equal(
    await ownershipTableFile(root, "tools/demo", source, [file(source, false)]),
    null,
  )
  // The source stands in a folder below src, which the table does not cover.
  assert.equal(
    await ownershipTableFile(
      root,
      "tools/demo",
      "tools/demo/src/__tests__/command.ts",
      [file("tools/demo/src/__tests__/command-grammar.ts", true)],
    ),
    null,
  )
  // The table has no row for the source.
  assert.equal(
    await ownershipTableFile(root, "tools/demo", "tools/demo/src/helper.ts", [
      file("tools/demo/src/helper-names.ts", true),
    ]),
    null,
  )
  // The package keeps no table.
  assert.equal(
    await ownershipTableFile(
      root,
      "tools/other",
      "tools/other/src/command.ts",
      [file("tools/other/src/command-grammar.ts", true)],
    ),
    null,
  )
})
