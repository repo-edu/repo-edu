import assert from "node:assert/strict"
import * as path from "node:path"
import { test } from "node:test"
import { withProject } from "./fixture-project.js"

function manifestWithExports(exportsField: unknown): string {
  return JSON.stringify({
    name: "fixture",
    private: true,
    type: "module",
    exports: exportsField,
    scripts: { typecheck: "tsc -p tsconfig.typecheck.json --noEmit" },
  })
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "")
}

function fileText(
  reply: ReturnType<
    import("./fixture-project.js").FixtureProject["attemptList"]
  >,
  file: string,
): string {
  assert.equal(reply.outcome, "clean", JSON.stringify(reply))
  if (reply.outcome !== "clean") {
    return ""
  }
  return (
    reply.files.find((entry) => entry.path === path.join("pkg", file))?.text ??
    ""
  )
}

test("preserves value, type-only and mixed exports from an exact exports source entry", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/index.ts": `export type PureType = { readonly id: string }

export const pureValue = 1

export type MixedType = { readonly name: string }

export function mixedValue(input: MixedType): number {
  return input.name.length
}

export const STAY = 0
`,
    },
    (project) => {
      const reply = project.attemptList("src/index.ts", [
        { target: "src/pure-type.ts", ranges: [{ start: 1, end: 1 }] },
        { target: "src/pure-value.ts", ranges: [{ start: 3, end: 3 }] },
        {
          target: "src/mixed.ts",
          ranges: [{ start: 5, end: 9 }],
        },
      ])

      const index = fileText(reply, "src/index.ts")
      assert.deepEqual(lines(index), [
        "export const STAY = 0",
        'export type { PureType } from "./pure-type.js"',
        'export { pureValue } from "./pure-value.js"',
        'export { mixedValue, type MixedType } from "./mixed.js"',
      ])
    },
  )
})

test("preserves exports from a wildcard exports source entry", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        "./lib/*": { import: { source: "./src/lib/*.ts" } },
      }),
      "src/lib/utils.ts": `export function formatName(name: string): string {
  return name.trim()
}

export const VERSION = 1
`,
    },
    (project) => {
      const result = project.move("src/lib/utils.ts", 1, 3, "src/lib/format.ts")

      assert.equal(result.kind, "accepted")
      assert.deepEqual(lines(project.read("src/lib/utils.ts")), [
        "export const VERSION = 1",
        'export { formatName } from "./format.js"',
      ])
    },
  )
})

test("preserves type-only exports of value symbols without TS1448", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/cls.ts": `export class MyClass {
  x = 1
}
`,
      "src/index.ts": `export type { MyClass } from "./cls.js"

class LocalClass {
  y = 2
}

export type { LocalClass }

export const STAY = 0
`,
    },
    (project) => {
      const reply = project.attemptList("src/index.ts", [
        { target: "src/reexported.ts", ranges: [{ start: 1, end: 1 }] },
        { target: "src/local.ts", ranges: [{ start: 3, end: 7 }] },
      ])

      const index = fileText(reply, "src/index.ts")
      assert.deepEqual(lines(index), [
        "export const STAY = 0",
        'export type { MyClass } from "./reexported.js"',
        'export type { LocalClass } from "./local.js"',
      ])
    },
  )
})

test("preserves default value and default interface exports", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        "./fn": { source: "./src/fn-entry.ts" },
        "./iface": { source: "./src/iface-entry.ts" },
      }),
      "src/fn-entry.ts": `export default function hello(): string {
  return "hi"
}

export const STAY = 1
`,
      "src/iface-entry.ts": `export default interface Config {
  name: string
}

export const STAY = 1
`,
    },
    (project) => {
      const fnResult = project.move("src/fn-entry.ts", 1, 3, "src/hello.ts")
      assert.equal(fnResult.kind, "accepted")
      assert.deepEqual(lines(project.read("src/fn-entry.ts")), [
        "export const STAY = 1",
        'export { default } from "./hello.js"',
      ])

      const ifaceResult = project.move(
        "src/iface-entry.ts",
        1,
        3,
        "src/config.ts",
      )
      assert.equal(ifaceResult.kind, "accepted")
      assert.deepEqual(lines(project.read("src/iface-entry.ts")), [
        "export const STAY = 1",
        'export type { default } from "./config.js"',
      ])
    },
  )
})

test("preserves aliased exports using their public name", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/dep.ts": `export const foo = 1
`,
      "src/index.ts": `function impl(): number {
  return 1
}

export { impl as publicName }

export { foo as bar } from "./dep.js"

export const STAY = 0
`,
    },
    (project) => {
      const reply = project.attemptList("src/index.ts", [
        { target: "src/impl.ts", ranges: [{ start: 1, end: 5 }] },
        { target: "src/dep-reexport.ts", ranges: [{ start: 7, end: 7 }] },
      ])

      const index = fileText(reply, "src/index.ts")
      assert.deepEqual(lines(index), [
        "export const STAY = 0",
        'export { publicName } from "./impl.js"',
        'export { bar } from "./dep-reexport.js"',
      ])
    },
  )
})

test("keeps moved private helpers out of public entry exports in list mode", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/index.ts": `function helper(): number {
  return 42
}

export function publicFn(): number {
  return helper()
}

export const STAY = 0
`,
    },
    (project) => {
      const reply = project.attemptList("src/index.ts", [
        { target: "src/public-fn.ts", ranges: [{ start: 5, end: 7 }] },
        { target: "src/public-fn.ts", ranges: [{ start: 1, end: 3 }] },
      ])

      const index = fileText(reply, "src/index.ts")
      assert.deepEqual(lines(index), [
        "export const STAY = 0",
        'export { publicFn } from "./public-fn.js"',
      ])
      const target = fileText(reply, "src/public-fn.ts")
      assert.match(target, /^function helper\(\): number \{$/m)
      assert.doesNotMatch(target, /export function helper/)
    },
  )
})

test("handles moving every statement out of a public entry", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/index.ts": `export const FIRST = 1

export const SECOND = 2
`,
    },
    (project) => {
      const reply = project.attemptList("src/index.ts", [
        { target: "src/first.ts", ranges: [{ start: 1, end: 1 }] },
        { target: "src/second.ts", ranges: [{ start: 3, end: 3 }] },
      ])

      const index = fileText(reply, "src/index.ts")
      assert.deepEqual(lines(index), [
        'export { FIRST } from "./first.js"',
        'export { SECOND } from "./second.js"',
      ])
    },
  )
})

test("refuses in list mode when a private helper remains exported on the public entry", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/index.ts": `function helper(): number {
  return 1
}

export function caller(): number {
  return helper()
}
`,
    },
    (project) => {
      const reply = project.attemptList("src/index.ts", [
        { target: "src/caller.ts", ranges: [{ start: 5, end: 7 }] },
      ])

      assert.equal(reply.outcome, "refused", JSON.stringify(reply))
      if (reply.outcome === "refused") {
        assert.equal(reply.entry, 1)
        assert.match(reply.message, /expose private export\(s\): helper/)
      }
    },
  )
})

test("refuses in list mode when a re-exported target forms a direct or transitive cycle back to the public entry", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/index.ts": `export type Base = { readonly id: string }

export type Direct = { readonly base: Base }

export type Middle = { readonly base: Base }

export type Leaf = { readonly middle: Middle }
`,
    },
    (project) => {
      const directReply = project.attemptList("src/index.ts", [
        { target: "src/direct.ts", ranges: [{ start: 3, end: 3 }] },
      ])
      assert.equal(directReply.outcome, "refused", JSON.stringify(directReply))
      if (directReply.outcome === "refused") {
        assert.equal(directReply.entry, 1)
        assert.match(directReply.message, /creates a cycle back to/)
      }

      const transitiveReply = project.attemptList("src/index.ts", [
        { target: "src/middle.ts", ranges: [{ start: 5, end: 5 }] },
        { target: "src/leaf.ts", ranges: [{ start: 7, end: 7 }] },
      ])
      assert.equal(
        transitiveReply.outcome,
        "refused",
        JSON.stringify(transitiveReply),
      )
      if (transitiveReply.outcome === "refused") {
        assert.match(transitiveReply.message, /creates a cycle back to/)
      }
    },
  )
})

test("accepts in list mode when a later move breaks an intermediate cycle back to the public entry", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/index.ts": `export type Base = { readonly id: string }

export type Derived = { readonly base: Base }

export const STAY = 0
`,
    },
    (project) => {
      const reply = project.attemptList("src/index.ts", [
        { target: "src/derived.ts", ranges: [{ start: 3, end: 3 }] },
        { target: "src/base.ts", ranges: [{ start: 1, end: 1 }] },
      ])

      const index = fileText(reply, "src/index.ts")
      assert.deepEqual(lines(index), [
        "export const STAY = 0",
        'export type { Derived } from "./derived.js"',
        'export type { Base } from "./base.js"',
      ])
      assert.match(
        fileText(reply, "src/derived.ts"),
        /^import type \{ Base \} from "\.\/base\.js"$/m,
      )
    },
  )
})

test("leaves non-public source files without added re-exports", () => {
  withProject(
    {
      "package.json": manifestWithExports({
        ".": { source: "./src/index.ts" },
      }),
      "src/index.ts": `export { internalFn } from "./internal.js"
`,
      "src/internal.ts": `export function internalFn(): number {
  return 1
}

export const OTHER = 2
`,
    },
    (project) => {
      const reply = project.attemptList("src/internal.ts", [
        { target: "src/moved.ts", ranges: [{ start: 1, end: 3 }] },
      ])

      assert.deepEqual(lines(fileText(reply, "src/internal.ts")), [
        "export const OTHER = 2",
      ])
      assert.deepEqual(lines(fileText(reply, "src/index.ts")), [
        'export { internalFn } from "./moved.js"',
      ])
    },
  )
})
