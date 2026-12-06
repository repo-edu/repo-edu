import assert from "node:assert/strict"
import * as path from "node:path"
import { test } from "node:test"
import { withProject } from "./fixture-project.js"

const SHAPES = `export interface Shape {
  size: number
}

export const SCALE = 2

export function area(shape: Shape): number {
  return shape.size * SCALE
}
`

// Reaches the source's names through the file that passes them on, so a
// re-export the move leaves behind fails the project.
const USER = `import { area, type Shape } from "./index.js"

const shape: Shape = { size: 1 }

export const result = area(shape)
`

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "")
}

test("a named re-export follows a moved name to the target and keeps the rest", () => {
  withProject(
    {
      "src/shapes.ts": SHAPES,
      "src/index.ts": `export { area, SCALE, type Shape } from "./shapes.js"\n`,
      "src/user.ts": USER,
    },
    (project) => {
      const result = project.move("src/shapes.ts", 7, 9, "src/area.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(lines(project.read("src/index.ts")), [
        'export { SCALE, type Shape } from "./shapes.js"',
        'export { area } from "./area.js"',
      ])
      assert.equal(project.read("src/user.ts"), USER)
    },
  )
})

test("a named re-export whose every name moves names the target alone", () => {
  withProject(
    {
      "src/shapes.ts": SHAPES,
      "src/index.ts": `export { area as surface } from "./shapes.js"\n`,
    },
    (project) => {
      const result = project.move("src/shapes.ts", 7, 9, "src/area.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(lines(project.read("src/index.ts")), [
        'export { area as surface } from "./area.js"',
      ])
    },
  )
})

test("a type-only re-export stays type-only at the target", () => {
  withProject(
    {
      "src/shapes.ts": SHAPES,
      "src/index.ts": `export type { Shape as Form } from "./shapes.js"\n`,
    },
    (project) => {
      const result = project.move("src/shapes.ts", 1, 3, "src/shape.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(lines(project.read("src/index.ts")), [
        'export type { Shape as Form } from "./shape.js"',
      ])
    },
  )
})

test("a file behind export * gets a named re-export of each moved name", () => {
  withProject(
    {
      "src/shapes.ts": SHAPES,
      "src/index.ts": `export * from "./shapes.js"\n`,
      "src/user.ts": USER,
    },
    (project) => {
      const moved = project.move("src/shapes.ts", 7, 9, "src/area.ts")
      assert.equal(moved.kind, "accepted")
      assert.deepEqual(lines(project.read("src/index.ts")), [
        'export * from "./shapes.js"',
        'export { area } from "./area.js"',
      ])

      const typeMoved = project.move("src/shapes.ts", 1, 3, "src/shape.ts")
      assert.equal(typeMoved.kind, "accepted")
      assert.deepEqual(lines(project.read("src/index.ts")), [
        'export * from "./shapes.js"',
        'export { type Shape } from "./shape.js"',
        'export { area } from "./area.js"',
      ])
      assert.equal(project.read("src/user.ts"), USER)
    },
  )
})

test("a name the file behind export * declares itself stays its own", () => {
  const index = `export * from "./shapes.js"

export const SCALE = 10
`
  withProject({ "src/shapes.ts": SHAPES, "src/index.ts": index }, (project) => {
    const result = project.move("src/shapes.ts", 5, 5, "src/scale.ts")

    assert.equal(result.kind, "accepted")
    assert.equal(project.read("src/index.ts"), index)
  })
})

test("a target behind export * gets no re-export of a name it now declares", () => {
  withProject(
    {
      "src/shapes.ts": SHAPES,
      "src/index.ts": `export * from "./shapes.js"\n`,
    },
    (project) => {
      const result = project.move("src/shapes.ts", 7, 9, "src/index.ts")

      assert.equal(result.kind, "accepted")
      const index = project.read("src/index.ts")
      assert.match(index, /^export \* from "\.\/shapes\.js"$/m)
      assert.match(index, /^export function area\(shape: Shape\): number \{$/m)
      assert.doesNotMatch(index, /export \{/)
    },
  )
})

test("a re-export in another folder names the target by its relative path", () => {
  withProject(
    {
      "src/shapes.ts": SHAPES,
      "src/api/index.ts": `export { area } from "../shapes.js"\n`,
    },
    (project) => {
      const result = project.move("src/shapes.ts", 7, 9, "src/area.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(lines(project.read("src/api/index.ts")), [
        'export { area } from "../area.js"',
      ])
    },
  )
})

test("a repointed re-export takes the ending of the source's imports", () => {
  withProject(
    {
      "src/lib.ts": "export const LIMIT = 3\n",
      "src/sizes.ts": `import { LIMIT } from "./lib"

export function grow(size: number): number {
  return Math.min(size + 1, LIMIT)
}

export const START = 0
`,
      "src/index.ts": `export * from "./sizes"\n`,
    },
    (project) => {
      const result = project.move("src/sizes.ts", 3, 5, "src/grow.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(lines(project.read("src/index.ts")), [
        'export * from "./sizes"',
        'export { grow } from "./grow"',
      ])
    },
  )
})

test("a list repoints one re-export to each target its names move to", () => {
  withProject(
    {
      "src/shapes.ts": SHAPES,
      "src/index.ts": `export { area, SCALE, type Shape } from "./shapes.js"\n`,
      "src/user.ts": USER,
    },
    (project) => {
      const reply = project.attemptList("src/shapes.ts", [
        { target: "src/area.ts", ranges: [{ start: 7, end: 9 }] },
        { target: "src/scale.ts", ranges: [{ start: 5, end: 5 }] },
      ])

      assert.equal(reply.outcome, "clean", JSON.stringify(reply))
      const index =
        reply.outcome === "clean"
          ? reply.files.find(
              (file) => file.path === path.join("pkg", "src", "index.ts"),
            )
          : undefined
      assert.deepEqual(lines(index?.text ?? ""), [
        'export { type Shape } from "./shapes.js"',
        'export { SCALE } from "./scale.js"',
        'export { area } from "./area.js"',
      ])
    },
  )
})

test("export * repointing preserves type on a moved type-only re-export of a value", () => {
  withProject(
    {
      "src/cls.ts": `export class MyClass {
  x = 1
}
`,
      "src/entry.ts": `export type { MyClass } from "./cls.js"

export const KEEP = 1
`,
      "src/index.ts": `export * from "./entry.js"
`,
    },
    (project) => {
      const result = project.move("src/entry.ts", 1, 1, "src/my-class.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(lines(project.read("src/index.ts")), [
        'export * from "./entry.js"',
        'export { type MyClass } from "./my-class.js"',
      ])
    },
  )
})
