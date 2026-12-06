import assert from "node:assert/strict"
import * as path from "node:path"
import { test } from "node:test"
import { withProject } from "./fixture-project.js"

// Moves through the patched TypeScript 6 engine. Twenty-one tests prove a shape
// that the patch repairs, and they fail when the patch is missing. Two prove a
// limit of the repairs: a result of the published engine that the patch keeps.

// The default export of `checks` makes TypeScript give each `import * as` of
// it a symbol of its own, so a repair must compare those imports by module.
// Like `node:path`, `separators` exports one object through `export =`, so a
// default import and an `import * as` of it resolve to the same symbol. Its
// namespace lets the engine write an `import * as` of it.
const MODULES = `declare module "assertion" {
  function assertion(value: unknown): void
  namespace assertion {
    function equal(actual: unknown, expected: unknown): void
  }
  export = assertion
}

declare module "checks" {
  export function equal(actual: unknown, expected: unknown): void
  export default function ok(value: unknown): void
}

declare module "separators" {
  namespace separators {
    type Name = "posix" | "windows"
  }
  const separators: Record<separators.Name, string>
  export = separators
}

declare module "runner" {
  export function test(name: string, body: () => void): void
}

declare module "plain" {
  const plain: (value: unknown) => void
  export = plain
}

declare module "suite" {
  function test(name: string, body: () => void): void
  namespace test {
    function skip(name: string): void
  }
  export { test }
}

declare module "platform" {
  export function arch(): string
  export function release(): string
}
`

// Like `zod`, `schema` exports a whole inner module by name and as its
// default. Its `exports` keep that inner file out of reach.
const SCHEMA_PACKAGE = {
  "node_modules/schema/package.json": JSON.stringify({
    name: "schema",
    type: "module",
    exports: { ".": { types: "./index.d.ts" } },
  }),
  "node_modules/schema/api.d.ts": `export declare function text(): string
`,
  "node_modules/schema/index.d.ts": `import * as s from "./api.js"

export * from "./api.js"
export { s, s as default }
`,
}

function linesMatching(text: string, pattern: RegExp): string[] {
  return text.split("\n").filter((line) => pattern.test(line))
}

test("imports a moved declaration that the source uses only as a short-form property", () => {
  withProject(
    {
      "src/round.ts": `export const cacheRoot = "/tmp/cache"

export function options() {
  return { cacheRoot }
}
`,
    },
    (project) => {
      const result = project.move("src/round.ts", 1, 1, "src/fixture.ts")

      assert.equal(result.kind, "accepted")
      assert.match(
        project.read("src/fixture.ts"),
        /^export const cacheRoot = "\/tmp\/cache"$/m,
      )
      assert.match(
        project.read("src/round.ts"),
        /^import \{ cacheRoot \} from "\.\/fixture\.js"$/m,
      )
    },
  )
})

test("writes no second default import into a target that already has it", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import assertion from "assertion"

export function check(value: unknown): void {
  assertion.equal(value, 1)
}

export function other(): void {
  assertion.equal(1, 1)
}
`,
      "src/fixture.ts": `import assertion from "assertion"

export function base(): void {
  assertion.equal(0, 0)
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 5, "src/fixture.ts")

      assert.equal(result.kind, "accepted")
      const target = project.read("src/fixture.ts")
      assert.deepEqual(linesMatching(target, /^import /), [
        `import assertion from "assertion"`,
      ])
      assert.match(
        target,
        /^export function check\(value: unknown\): void \{$/m,
      )
    },
  )
})

test("writes no second import * as name into a target that already has it", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import * as checks from "checks"

export function check(value: unknown): void {
  checks.equal(value, 1)
}

export function other(): void {
  checks.equal(1, 1)
}
`,
      "src/fixture.ts": `import * as checks from "checks"

export function base(): void {
  checks.equal(0, 0)
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 5, "src/fixture.ts")

      assert.equal(result.kind, "accepted")
      const target = project.read("src/fixture.ts")
      assert.deepEqual(linesMatching(target, /^import /), [
        `import * as checks from "checks"`,
      ])
      assert.match(
        target,
        /^export function check\(value: unknown\): void \{$/m,
      )
    },
  )
})

test("a list adds each name the target lacks for a default or import * as name and then reuses it", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import assertion from "assertion"
import verify from "assertion"
import * as checks from "checks"

export function check(value: unknown): void {
  assertion.equal(value, 1)
  verify.equal(value, 1)
  checks.equal(value, 1)
}

export function recheck(value: unknown): void {
  assertion.equal(value, 2)
}
`,
      "src/fixture.ts": `import verify from "assertion"
import * as rules from "checks"

export function base(): void {
  verify.equal(0, 0)
  rules.equal(0, 0)
}
`,
    },
    (project) => {
      const reply = project.attemptList("src/cases.ts", [
        {
          target: "src/fixture.ts",
          ranges: [
            { start: 5, end: 9 },
            { start: 11, end: 13 },
          ],
        },
      ])

      assert.equal(reply.outcome, "clean", JSON.stringify(reply))
      assert.ok(reply.outcome === "clean")
      const target = reply.files.find(
        (file) => file.path === path.join("pkg", "src", "fixture.ts"),
      )
      assert.deepEqual(linesMatching(target?.text ?? "", /^import /).sort(), [
        `import * as checks from "checks"`,
        `import * as rules from "checks"`,
        `import assertion from "assertion"`,
        `import verify from "assertion"`,
      ])
      assert.match(target?.text ?? "", /export function check\(/)
      assert.match(target?.text ?? "", /export function recheck\(/)
    },
  )
})

test("a list sends two ranges that use one default import to one new target", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import assertion from "assertion"

export function first(value: unknown): void {
  assertion.equal(value, 1)
}

export function middle(value: unknown): void {
  assertion.equal(value, 2)
}

export function last(value: unknown): void {
  assertion.equal(value, 3)
}
`,
    },
    (project) => {
      const reply = project.attemptList("src/cases.ts", [
        {
          target: "src/checks.ts",
          ranges: [
            { start: 3, end: 5 },
            { start: 11, end: 13 },
          ],
        },
      ])

      assert.equal(reply.outcome, "clean", JSON.stringify(reply))
      assert.ok(reply.outcome === "clean")
      const target = reply.files.find(
        (file) => file.path === path.join("pkg", "src", "checks.ts"),
      )
      assert.deepEqual(linesMatching(target?.text ?? "", /^import /), [
        `import assertion from "assertion"`,
      ])
      assert.match(target?.text ?? "", /export function first\(/)
      assert.match(target?.text ?? "", /export function last\(/)
    },
  )
})

test("refuses to reuse a default import for an import * as name of the same name", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import * as separators from "separators"

export function posix(): string {
  return separators.posix
}
`,
      "src/fixture.ts": `import separators from "separators"

export function windows(): string {
  return separators.windows
}
`,
    },
    (project) => {
      const before = project.snapshot()
      const result = project.move("src/cases.ts", 3, 5, "src/fixture.ts")

      assert.equal(result.kind, "refused")
      assert.deepEqual(project.snapshot(), before)
    },
  )
})

test("moves a top-level loop without taking its loop name for a name of the file", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import { test } from "runner"

export const CASES = ["first", "second"]

for (const name of CASES) {
  test(name, () => {})
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 5, 7, "src/run.ts")

      assert.equal(result.kind, "accepted")
      const target = project.read("src/run.ts")
      assert.deepEqual(linesMatching(target, /^import /).sort(), [
        `import { CASES } from "./cases.js"`,
        `import { test } from "runner"`,
      ])
      assert.match(target, /^for \(const name of CASES\) \{$/m)
      assert.doesNotMatch(project.read("src/cases.ts"), /^for /m)
    },
  )
})

test("moves a top-level try statement without taking its catch name for a name of the file", () => {
  withProject(
    {
      "src/results.ts": `export const RESULTS: string[] = []

try {
  RESULTS.push(String(JSON.parse("1")))
} catch (error) {
  RESULTS.push(String(error))
}
`,
    },
    (project) => {
      const result = project.move("src/results.ts", 3, 7, "src/parse.ts")

      assert.equal(result.kind, "accepted")
      const target = project.read("src/parse.ts")
      assert.deepEqual(linesMatching(target, /^import /), [
        `import { RESULTS } from "./results.js"`,
      ])
      assert.match(target, /^\} catch \(error\) \{$/m)
      assert.doesNotMatch(project.read("src/results.ts"), /try|catch/)
    },
  )
})

test("a list writes no import of a type that an earlier range moved into the target", () => {
  withProject(
    {
      "src/command.ts": `type Invocation = { readonly kind: "run" } | { readonly kind: "close" }

const writers: ReadonlySet<Invocation["kind"]> = new Set(["run"])

function parse(): Invocation {
  return { kind: "run" }
}

export function run(): number {
  return writers.size + parse().kind.length
}
`,
    },
    (project) => {
      const reply = project.attemptList("src/command.ts", [
        {
          target: "src/grammar.ts",
          ranges: [
            { start: 1, end: 1 },
            { start: 5, end: 7 },
          ],
        },
      ])

      assert.equal(reply.outcome, "clean", JSON.stringify(reply))
      assert.ok(reply.outcome === "clean")
      const target = reply.files.find(
        (file) => file.path === path.join("pkg", "src", "grammar.ts"),
      )
      assert.deepEqual(linesMatching(target?.text ?? "", /^import /), [])
      assert.match(target?.text ?? "", /^export type Invocation = /m)
      assert.match(
        target?.text ?? "",
        /^export function parse\(\): Invocation \{$/m,
      )
    },
  )
})

// The target sits in another folder, so the import is worked out for it and
// not copied from the source.
test("imports a name that its module exports through an export list", () => {
  withProject(
    {
      "src/ui.ts": `function Provider(): void {}

export { Provider }
`,
      "src/cases.ts": `import { Provider } from "./ui.js"

export function first(): void {
  Provider()
}

export function second(): void {
  Provider()
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 5, "src/sub/first.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/sub/first.ts"), /^import /),
        [`import { Provider } from "../ui.js"`],
      )
    },
  )
})

// The package's `exports` keep the file of the default export out of reach,
// as `happy-dom` does for its `Window`.
test("imports by its own name a default export that a package exports by name", () => {
  withProject(
    {
      "node_modules/dom/package.json": JSON.stringify({
        name: "dom",
        type: "module",
        exports: { ".": { types: "./index.d.ts" } },
      }),
      "node_modules/dom/window.d.ts": `export default class Window {}
`,
      "node_modules/dom/index.d.ts": `import Window from "./window.js"

export { Window }
`,
      "src/cases.ts": `import { Window } from "dom"

export function first(): Window {
  return new Window()
}

export function second(): Window {
  return new Window()
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 5, "src/first.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/first.ts"), /^import /),
        [`import { Window } from "dom"`],
      )
    },
  )
})

test("copies a default import of a constant that its module exports through export =", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import plain from "plain"

export function first(): void {
  plain(1)
}

export function second(): void {
  plain(2)
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 5, "src/first.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/first.ts"), /^import /),
        [`import plain from "plain"`],
      )
    },
  )
})

test("imports by its own name a whole module that a package exports by name", () => {
  withProject(
    {
      ...SCHEMA_PACKAGE,
      "src/cases.ts": `import { s } from "schema"

export const first = s.text()

export const second = s.text()
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 3, "src/first.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/first.ts"), /^import /),
        [`import { s } from "schema"`],
      )
    },
  )
})

test("imports as the default a whole module that a package exports as its default", () => {
  withProject(
    {
      ...SCHEMA_PACKAGE,
      "src/cases.ts": `import s from "schema"

export const first = s.text()

export const second = s.text()
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 3, "src/first.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/first.ts"), /^import /),
        [`import s from "schema"`],
      )
    },
  )
})

// A function that is also a namespace counts as a module to the engine, as
// the `assert` of `node:assert/strict` and the `test` of `node:test` do.
test("imports a function that is also a namespace as a value", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import assertion from "assertion"
import { test } from "suite"

test("first", () => {
  assertion.equal(1, 1)
})

test("second", () => {
  assertion.equal(2, 2)
})
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 8, 10, "src/second.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(result.fixes, [])
      assert.deepEqual(
        linesMatching(project.read("src/second.ts"), /^import /).sort(),
        [`import assertion from "assertion"`, `import { test } from "suite"`],
      )
    },
  )
})

// Like `node:os`, `platform` has no default export, so a default import of it
// names the whole module.
test("imports as a value the default import of a module that has no default export", () => {
  withProject(
    {
      "src/modules.d.ts": MODULES,
      "src/cases.ts": `import platform from "platform"

export function first(): string {
  return platform.arch()
}

export function second(): string {
  return platform.release()
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 5, "src/first.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/first.ts"), /^import /),
        [`import platform from "platform"`],
      )
    },
  )
})

// The moved function was the last user of `Dropped` in the source, and the
// source still calls it. One import of the target then loses a name and gains
// a value.
test("drops a name from a type-only import of the target that gains a moved value", () => {
  withProject(
    {
      "src/shapes.ts": `export type Kept = { readonly a: number }
export type Dropped = { readonly b: number }
`,
      "src/cases.ts": `import type { Dropped, Kept } from "./shapes.js"

export function build(input: Dropped): number {
  return input.b
}

export function run(kept: Kept): number {
  return build({ b: kept.a })
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 5, "src/shapes.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/cases.ts"), /^import /),
        [`import { build, type Kept } from "./shapes.js"`],
      )
      assert.match(
        project.read("src/shapes.ts"),
        /^export function build\(input: Dropped\): number \{$/m,
      )
    },
  )
})

// The target already imports `normalize` from the source, and the move brings
// it there with a new need of the source, `isRecord`. One import of the target
// then loses a name and gains one.
test("adds a name to an import of the target that loses its last name to the move", () => {
  withProject(
    {
      "src/cases.ts": `export function isCode(value: unknown): boolean {
  return value === 1
}

function isRecord(value: unknown): boolean {
  return typeof value === "object"
}

export function normalize(value: unknown): boolean {
  return isRecord(value)
}
`,
      "src/fixture.ts": `import { isCode, normalize } from "./cases.js"

export function read(value: unknown): boolean {
  return isCode(value) && normalize(value)
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 9, 11, "src/fixture.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/fixture.ts"), /^import /),
        [`import { isCode, isRecord } from "./cases.js"`],
      )
    },
  )
})

test("adds a name to an import of the target that loses its only name to the move", () => {
  withProject(
    {
      "src/cases.ts": `function isRecord(value: unknown): boolean {
  return typeof value === "object"
}

export function normalize(value: unknown): boolean {
  return isRecord(value)
}

export function other(): boolean {
  return isRecord(1)
}
`,
      "src/fixture.ts": `import { normalize } from "./cases.js"

export function read(value: unknown): boolean {
  return normalize(value)
}
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 5, 7, "src/fixture.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/fixture.ts"), /^import /),
        [`import { isRecord } from "./cases.js"`],
      )
    },
  )
})

// A `var` in a loop's head stays a name of the file. A global of the same name
// and type, such as the DOM's `origin`, would let a reader cut off from it read
// the global with no new diagnostic.
test("imports the var of a loop's head into a moved reader", () => {
  withProject(
    {
      "src/globals.d.ts": `declare var origin: string
`,
      "src/source.ts": `for (var origin of ["course"]) {}

export { origin }

export function read(): string {
  return origin
}
`,
    },
    (project) => {
      const result = project.move("src/source.ts", 5, 7, "src/reader.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/reader.ts"), /^import /),
        [`import { origin } from "./source.js"`],
      )
    },
  )
})

// Each map in `getUsageInfo` preserves an earlier runtime use when a later
// reference is valid in a type-only position.
test("keeps a value import when a moved statement uses an imported name as a value before a type", () => {
  withProject(
    {
      "node_modules/schema/package.json": JSON.stringify({
        name: "schema",
        type: "module",
        exports: { ".": { types: "./index.d.ts" } },
      }),
      "node_modules/schema/api.d.ts": `export declare function text(): string
export type Kind = string
`,
      "node_modules/schema/index.d.ts": `import * as s from "./api.js"

export * from "./api.js"
export { s }
`,
      "src/cases.ts": `import { s } from "schema"

export const label = s.text()

export type LabelKind = s.Kind

export const other = s.text()
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 5, "src/moved.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/moved.ts"), /^import /),
        [`import { s } from "schema"`],
      )
    },
  )
})

test("keeps a value import from the source when a moved statement uses a source symbol as a value before a type", () => {
  withProject(
    {
      "src/cases.ts": `const schema = { parse: (value: unknown) => value }

export function parseRow(value: unknown): unknown {
  return schema.parse(value)
}

export type SchemaShape = typeof schema
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 3, 7, "src/moved.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/moved.ts"), /^import /),
        [`import { schema } from "./cases.js"`],
      )
    },
  )
})

test("keeps a value import from the target when the source uses a moved symbol as a value before a type", () => {
  withProject(
    {
      "src/cases.ts": `export const schema = { parse: (value: unknown) => value }

export function parseRow(value: unknown): unknown {
  return schema.parse(value)
}

export type SchemaShape = typeof schema
`,
    },
    (project) => {
      const result = project.move("src/cases.ts", 1, 1, "src/schema.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(
        linesMatching(project.read("src/cases.ts"), /^import /),
        [`import { schema } from "./schema.js"`],
      )
    },
  )
})
