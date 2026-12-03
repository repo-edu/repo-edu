import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import * as path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { withProject } from "./fixture-project.js"

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
)

/**
 * Formats text as the repository's `pnpm fix` does, under the root Biome
 * configuration. The engine reprints moved statements and drops layout such
 * as trailing commas and wrapped conditions; the later fix run restores it.
 */
function formatLikeFix(text: string): string {
  return execFileSync(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve("@biomejs/biome/bin/biome")),
      "format",
      "--stdin-file-path=tools/statement-move/src/moved.ts",
    ],
    { cwd: ROOT, input: text, encoding: "utf8" },
  )
}

const LABEL_PREFIX = `const LABEL_PREFIX = "item"`

const BUILD_LABEL = `/** Builds the label shown beside one numbered item of a long listing. */
function buildLabel(
  index: number,
  emphasis: "plain" | "strong",
  separator: string,
): string {
  // The prefix stays in the source file.
  if (
    emphasis === "strong" &&
    separator.length > 0 &&
    index > Number.MAX_SAFE_INTEGER / 2
  ) {
    throw new Error(
      "The item index is too large to label with a strong emphasis marker.",
    )
  }

  return \`\${LABEL_PREFIX}\${separator}\${index}\`
}`

const LABELS = `export const LABELS = [
  buildLabel(1, "plain", "-"),
  buildLabel(2, "strong", ":"),
]`

// FIRST and SECOND stand together. Every other statement has a blank line
// before it, and double has it before its comment.
const GROUPED = `export const FIRST = 1
export const SECOND = 2

/** Doubles a value. */
export function double(value: number): number {
  return value * 2
}

export function triple(value: number): number {
  return value * 3
}
`

test("moved statements keep the blank lines the source held before them", () => {
  withProject(
    { "src/numbers.ts": `${GROUPED}\nexport const KEEP = 0\n` },
    (project) => {
      // Each range is one move, so the lines between ranges count too.
      const reply = project.attemptList("src/numbers.ts", [
        {
          target: "src/moved.ts",
          ranges: [
            { start: 1, end: 2 },
            { start: 4, end: 11 },
          ],
        },
      ])

      assert.equal(reply.outcome, "clean", JSON.stringify(reply))
      assert.ok(reply.outcome === "clean")
      const moved = reply.files.find((file) => file.path.endsWith("moved.ts"))
      assert.equal(formatLikeFix(moved?.text ?? ""), GROUPED)
    },
  )
})

test("a statement moved into an existing target keeps its blank line", () => {
  withProject(
    {
      "src/numbers.ts": `${GROUPED}\nexport const KEEP = 0\n`,
      "src/base.ts": "export const BASE = 0\n",
    },
    (project) => {
      const result = project.move("src/numbers.ts", 4, 7, "src/base.ts")

      assert.equal(result.kind, "accepted")
      assert.equal(
        formatLikeFix(project.read("src/base.ts")),
        `export const BASE = 0

/** Doubles a value. */
export function double(value: number): number {
  return value * 2
}
`,
      )
    },
  )
})

const PARTS = `export interface Part {
  size: number
}

export const SCALE = 2
`

const SIZED = `export type Sized = Part & { label: string }

export function scaled(part: Part): number {
  return part.size * SCALE
}
`

test("a later range that adds a name to the target's import keeps its blank line", () => {
  withProject(
    {
      "src/parts.ts": PARTS,
      "src/numbers.ts": `import { type Part, SCALE } from "./parts.js"\n\n${SIZED}\nexport const KEEP = 0\n`,
    },
    (project) => {
      // The first range brings the target its import of Part. The second
      // needs SCALE too, which the engine writes into that import.
      const reply = project.attemptList("src/numbers.ts", [
        {
          target: "src/moved.ts",
          ranges: [
            { start: 3, end: 3 },
            { start: 5, end: 7 },
          ],
        },
      ])

      assert.equal(reply.outcome, "clean", JSON.stringify(reply))
      assert.ok(reply.outcome === "clean")
      const moved = reply.files.find((file) => file.path.endsWith("moved.ts"))
      assert.equal(
        formatLikeFix(moved?.text ?? ""),
        `import { SCALE, type Part } from "./parts.js"\n\n${SIZED}`,
      )
    },
  )
})

// The lines a statement can have before it: a comment after the code before
// it, one comment, two comments with a blank line between them and a comment
// that stands apart from its statement. five follows four without a line.
const COMMENTED = `/** One. */
function one(): number {
  return 1
}

function two(): number {
  return one()
} // after two

// A line comment.
export function three(): number {
  return two()
}

// ---- section ----

/** Four. */
export function four(): number {
  return 4
}
export function five(): number {
  return 5
}

// ---- apart ----

function six(): number {
  return 6
}
`

test("comments before a moved statement keep their blank lines", () => {
  withProject(
    {
      "src/numbers.ts": `export const KEEP = 0\n\n${COMMENTED}\nexport const user = () => three() + one() + six()\n`,
    },
    (project) => {
      const result = project.move("src/numbers.ts", 3, 31, "src/moved.ts")

      assert.equal(result.kind, "accepted")
      // The source goes on using one and six, so the engine exports them.
      assert.equal(
        formatLikeFix(project.read("src/moved.ts")),
        COMMENTED.replace("function one(", "export function one(").replace(
          "function six(",
          "export function six(",
        ),
      )
    },
  )
})

test("keeps statement bodies byte-equivalent apart from import and export edits", () => {
  withProject(
    {
      "src/labels.ts": `${LABEL_PREFIX}\n\n${BUILD_LABEL}\n\n${LABELS}\n`,
    },
    (project) => {
      const result = project.move("src/labels.ts", 3, 21, "src/label.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(result.fixes, [])
      const target = formatLikeFix(project.read("src/label.ts"))
      assert.equal(
        target,
        `import { LABEL_PREFIX } from "./labels.js"\n\n${BUILD_LABEL.replace(
          "function buildLabel(",
          "export function buildLabel(",
        )}\n`,
      )
      assert.equal(
        formatLikeFix(project.read("src/labels.ts")),
        `import { buildLabel } from "./label.js"\n\nexport ${LABEL_PREFIX}\n\n${LABELS}\n`,
      )
    },
  )
})
