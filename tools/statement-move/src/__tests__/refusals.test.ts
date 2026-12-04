import assert from "node:assert/strict"
import * as path from "node:path"
import { test } from "node:test"
import { MoveInputError } from "../input-error.js"
import { withProject } from "./fixture-project.js"

// A move that adds a TypeScript 6 diagnostic is refused, and so is a move the
// engine stops on. The package keeps every file byte for byte. A name the
// target already declares adds diagnostic 2451 with the published engine and
// with the patched one alike.

test("refuses the move of a name that the target already declares", () => {
  withProject(
    {
      "src/limits.ts": `export const LIMIT = 1

export const DOUBLE = LIMIT * 2
`,
      "src/fixture.ts": `export const LIMIT = 2
`,
    },
    (project) => {
      const before = project.snapshot()
      const result = project.move("src/limits.ts", 1, 1, "src/fixture.ts")

      assert.equal(result.kind, "refused")
      assert.ok(
        result.kind === "refused" &&
          result.diagnostics.length > 0 &&
          result.diagnostics.every(
            (diagnostic) =>
              diagnostic.code === 2451 &&
              diagnostic.path === path.join("pkg", "src", "fixture.ts"),
          ),
      )
      assert.deepEqual(project.snapshot(), before)
    },
  )
})

// The engine stops with a `Debug Failure` on a moved statement that uses the
// default import of a JSON file.
test("refuses a move the engine stops on", () => {
  withProject(
    {
      "src/limits.json": `{ "limit": 1 }
`,
      "src/limits.ts": `import limits from "./limits.json"

export function limit(): number {
  return limits.limit
}

export function double(): number {
  return limits.limit * 2
}
`,
    },
    (project) => {
      const before = project.snapshot()

      assert.throws(
        () => project.move("src/limits.ts", 3, 5, "src/limit.ts"),
        (error) =>
          error instanceof MoveInputError &&
          /^the language service stopped on the move: Debug Failure/.test(
            error.message,
          ),
      )
      assert.deepEqual(project.snapshot(), before)
    },
  )
})
