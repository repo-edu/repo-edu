import assert from "node:assert/strict"
import * as path from "node:path"
import { test } from "node:test"
import type { ListedFile, MoveListReply } from "../move-list.js"
import { withProject } from "./fixture-project.js"

// Every range names lines of the unchanged source. The first move adds an
// import above every later range, and because SCALE is not exported, it also
// adds `export` before SCALE, which the second move then selects.
const SHAPES = `export interface Shape {
  size: number
}

const SCALE = 2

export function area(shape: Shape): number {
  return shape.size * SCALE
}

export function describe(shape: Shape): string {
  return \`area \${area(shape)}\`
}

export const UNIT = 1
`

const USER = `import { area, type Shape } from "./shapes.js"

export const unitArea = (shape: Shape) => area(shape)
`

function cleanFiles(reply: MoveListReply): Map<string, ListedFile> {
  assert.equal(reply.outcome, "clean", JSON.stringify(reply))
  return new Map(
    reply.outcome === "clean"
      ? reply.files.map((file) => [file.path, file])
      : [],
  )
}

test("a clean list follows its ranges through the moves and writes nothing", () => {
  withProject({ "src/shapes.ts": SHAPES, "src/user.ts": USER }, (project) => {
    const before = project.snapshot()
    const reply = project.attemptList("src/shapes.ts", [
      { target: "src/area.ts", ranges: [{ start: 7, end: 9 }] },
      { target: "src/scale.ts", ranges: [{ start: 5, end: 5 }] },
      {
        target: "src/shape.ts",
        ranges: [
          { start: 11, end: 13 },
          { start: 1, end: 3 },
        ],
      },
    ])

    const files = cleanFiles(reply)
    const file = (name: string) => files.get(path.join("pkg", "src", name))
    assert.deepEqual(
      [...files.keys()].sort(),
      ["area.ts", "scale.ts", "shape.ts", "shapes.ts", "user.ts"]
        .map((name) => path.join("pkg", "src", name))
        .sort(),
    )
    assert.equal(file("area.ts")?.isNew, true)
    assert.equal(file("shapes.ts")?.isNew, false)
    assert.match(file("scale.ts")?.text ?? "", /^export const SCALE = 2$/m)
    const shape = file("shape.ts")?.text ?? ""
    assert.match(shape, /export interface Shape \{/)
    assert.match(shape, /export function describe\(shape: Shape\): string/)
    const area = file("area.ts")?.text ?? ""
    assert.match(area, /^import \{ SCALE \} from "\.\/scale\.js"$/m)
    assert.match(area, /^import \{ type Shape \} from "\.\/shape\.js"$/m)
    const source = file("shapes.ts")?.text ?? ""
    assert.match(source, /export const UNIT = 1/)
    assert.doesNotMatch(source, /SCALE|Shape|function/)
    assert.match(file("user.ts")?.text ?? "", /from "\.\/area\.js"/)
    assert.deepEqual(project.snapshot(), before)
  })
})

// SCALE and double carry no `export`. Each gets one from the engine while the
// other file of a move still uses it.
const MATH = `const SCALE = 2

function double(value: number): number {
  return value * SCALE
}

export function quadruple(value: number): number {
  return double(double(value))
}

export const UNIT = 1
`

test("a list removes an export it added once the last user has moved too", () => {
  withProject({ "src/math.ts": MATH }, (project) => {
    const reply = project.attemptList("src/math.ts", [
      {
        target: "src/parts.ts",
        ranges: [
          { start: 1, end: 1 },
          { start: 3, end: 5 },
          { start: 7, end: 9 },
        ],
      },
    ])

    const files = cleanFiles(reply)
    const parts = files.get(path.join("pkg", "src", "parts.ts"))?.text ?? ""
    assert.match(parts, /^const SCALE = 2$/m)
    assert.match(parts, /^function double\(value: number\): number \{$/m)
    assert.match(parts, /^export function quadruple\(/m)
    const source = files.get(path.join("pkg", "src", "math.ts"))?.text ?? ""
    assert.doesNotMatch(source, /import/)
  })
})

test("a list keeps an added export that another file still uses", () => {
  withProject({ "src/math.ts": MATH }, (project) => {
    // double moves before SCALE, so SCALE gets its `export` in the source
    // and takes it along. quadruple stays and goes on using double.
    const reply = project.attemptList("src/math.ts", [
      {
        target: "src/parts.ts",
        ranges: [
          { start: 3, end: 5 },
          { start: 1, end: 1 },
        ],
      },
    ])

    const files = cleanFiles(reply)
    const parts = files.get(path.join("pkg", "src", "parts.ts"))?.text ?? ""
    assert.match(parts, /^const SCALE = 2$/m)
    assert.match(parts, /^export function double\(/m)
    assert.match(
      files.get(path.join("pkg", "src", "math.ts"))?.text ?? "",
      /^import \{ double \} from "\.\/parts\.js"$/m,
    )
  })
})

test("a declaration the saved target holds keeps its export", () => {
  withProject(
    {
      "src/extra.ts": `interface Options {
  b: string
}

export const KEEP = 1
`,
      "src/options.ts": `export interface Options {
  a: string
}
`,
    },
    (project) => {
      // The moved half joins the target's exported half of the interface.
      // Removing the target's own `export` would hide the refusal.
      const reply = project.attemptList("src/extra.ts", [
        { target: "src/options.ts", ranges: [{ start: 1, end: 3 }] },
      ])

      assert.equal(reply.outcome, "refused", JSON.stringify(reply))
      assert.ok(reply.outcome === "refused")
      assert.ok(reply.diagnostics.some(({ code }) => code === 2395))
    },
  )
})

test("a refused entry is named with its diagnostics and nothing is written", () => {
  withProject(
    {
      "src/round.ts": `export const LIMIT = 1

export function double() {
  return LIMIT * 2
}

export const LABEL = "round"
`,
      "src/fixture.ts": `export const LIMIT = 2
`,
    },
    (project) => {
      const before = project.snapshot()
      const reply = project.attemptList("src/round.ts", [
        { target: "src/label.ts", ranges: [{ start: 7, end: 7 }] },
        { target: "src/fixture.ts", ranges: [{ start: 1, end: 1 }] },
      ])

      assert.equal(reply.outcome, "refused", JSON.stringify(reply))
      assert.ok(reply.outcome === "refused")
      assert.equal(reply.entry, 2)
      assert.equal(
        reply.message,
        `entry 2 (${path.join("pkg", "src", "fixture.ts")}), lines 1-1: the move adds TypeScript 6 project diagnostics`,
      )
      assert.ok(
        reply.diagnostics.length > 0 &&
          reply.diagnostics.every(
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
// default import of a JSON file. The first entry moves no such statement.
test("an entry the engine stops on is refused with the engine's message", () => {
  withProject(
    {
      "src/limits.json": `{ "limit": 1 }
`,
      "src/limits.ts": `import limits from "./limits.json"

export const LABEL = "limits"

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
      const reply = project.attemptList("src/limits.ts", [
        { target: "src/label.ts", ranges: [{ start: 3, end: 3 }] },
        { target: "src/limit.ts", ranges: [{ start: 5, end: 7 }] },
      ])

      assert.equal(reply.outcome, "refused", JSON.stringify(reply))
      assert.ok(reply.outcome === "refused")
      assert.equal(reply.entry, 2)
      assert.match(
        reply.message,
        /lines 5-7: the language service stopped on the move: Debug Failure/,
      )
      assert.deepEqual(reply.diagnostics, [])
      assert.deepEqual(project.snapshot(), before)
    },
  )
})

test("an entry whose range cuts a statement is refused before any move", () => {
  withProject({ "src/shapes.ts": SHAPES }, (project) => {
    const reply = project.attemptList("src/shapes.ts", [
      { target: "src/area.ts", ranges: [{ start: 7, end: 9 }] },
      { target: "src/describe.ts", ranges: [{ start: 12, end: 13 }] },
    ])

    assert.deepEqual(reply, {
      outcome: "refused",
      entry: 2,
      message: `entry 2 (${path.join("pkg", "src", "describe.ts")}), lines 12-13: lines 12-13 cut the top-level statement at lines 11-13`,
      diagnostics: [],
    })
  })
})

test("a list whose hash does not match the source is not tried", () => {
  withProject({ "src/shapes.ts": SHAPES }, (project) => {
    const stale = "0".repeat(40)
    const reply = project.attemptList(
      "src/shapes.ts",
      [{ target: "src/area.ts", ranges: [{ start: 7, end: 9 }] }],
      stale,
    )

    assert.equal(reply.outcome, "changed")
    assert.ok(reply.outcome === "changed")
    assert.match(reply.message, new RegExp(`not the content ${stale}`))
  })
})
