import assert from "node:assert/strict"
import test from "node:test"
import { packageManagerCommand } from "./package-manager-command.mjs"
import {
  createPnpmTestArguments,
  selectsOwnTests,
  testFileCommand,
} from "./run-tests.mjs"

test("runs every workspace test on macOS and Linux", () => {
  for (const platform of ["darwin", "linux"]) {
    assert.deepEqual(createPnpmTestArguments([], platform), [
      "-r",
      "--stream",
      "--if-present",
      "run",
      "test",
    ])
  }
})

test("the Windows workspace run excludes the audit runner and its viewer", () => {
  assert.deepEqual(createPnpmTestArguments([], "win32"), [
    "-r",
    "--stream",
    "--if-present",
    "--filter",
    "!@repo-edu/audit-round",
    "--filter",
    "!@repo-edu/audit-round-ui",
    "run",
    "test",
  ])
})

test("filters tests by workspace package path", () => {
  assert.deepEqual(createPnpmTestArguments(["tools/audit-round"], "win32"), [
    "--filter",
    "./tools/audit-round",
    "--fail-if-no-match",
    "run",
    "test",
  ])
})

test("normalises explicit and Windows-style relative paths", () => {
  assert.deepEqual(
    createPnpmTestArguments(["./packages/domain/"]),
    createPnpmTestArguments(["packages\\domain"]),
  )
})

test("runs named test files of one package with that package's runner", () => {
  const scripts = []
  assert.deepEqual(
    createPnpmTestArguments(
      [
        "tools/audit-round/src/__tests__/split.test.ts",
        ".\\tools\\audit-round\\src\\__tests__\\split-next.test.ts",
      ],
      "darwin",
      (packagePath) => {
        scripts.push(packagePath)
        return 'node --import tsx --test "src/**/*.test.ts"'
      },
    ),
    [
      "--filter",
      "./tools/audit-round",
      "--fail-if-no-match",
      "exec",
      "--shell-mode",
      "node --import tsx --test src/__tests__/split.test.ts src/__tests__/split-next.test.ts",
    ],
  )
  assert.deepEqual(scripts, ["./tools/audit-round"])
})

test("a test file run keeps the package's setup and runner options", () => {
  assert.equal(
    testFileCommand(
      "pnpm run copy-assets && tsx --tsconfig tsconfig.typecheck.json --test 'src/**/*.test.ts' 'src/**/*.test.tsx'",
      ["src/view.test.tsx"],
    ),
    "pnpm run copy-assets && tsx --tsconfig tsconfig.typecheck.json --test src/view.test.tsx",
  )
  for (const script of [undefined, "playwright test"]) {
    assert.throws(() => testFileCommand(script, ["src/a.test.ts"]), /--test/)
  }
})

test("selects the test script's own tests by their exact path alone", () => {
  for (const argv of [
    ["scripts/run-tests.test.mjs"],
    [".\\scripts\\run-tests.test.mjs"],
  ]) {
    assert.equal(selectsOwnTests(argv), true)
  }
  for (const argv of [
    [],
    ["scripts"],
    ["scripts/run-tests.mjs"],
    ["scripts/other.test.mjs"],
    ["scripts/run-tests.test.mjs", "tools/audit-round"],
  ]) {
    assert.equal(selectsOwnTests(argv), false)
  }
})

test("rejects selectors that name neither one package nor test files of one package", () => {
  for (const argv of [
    ["domain"],
    ["scripts/other.test.mjs"],
    ["scripts/run-tests.test.mjs", "tools/audit-round"],
    ["packages/*"],
    ["../repo-edu"],
    ["packages/domain", "packages/application"],
    ["packages/domain/src/index.ts"],
    ["packages/domain", "packages/domain/src/__tests__/a.test.ts"],
    [
      "packages/domain/src/__tests__/a.test.ts",
      "packages/application/src/__tests__/b.test.ts",
    ],
    ["packages/domain/src/__tests__/a b.test.ts"],
    ["packages/domain/src/__tests__/$(id).test.ts"],
  ]) {
    assert.throws(
      () => createPnpmTestArguments(argv),
      /Usage: pnpm test/,
    )
  }
})

test("launches a JavaScript package manager entrypoint through Node", () => {
  assert.deepEqual(
    packageManagerCommand(["run", "test"], {
      npmExecPath: "C:\\pnpm\\pnpm.cjs",
      nodeExecPath: "C:\\node\\node.exe",
      platform: "win32",
    }),
    {
      command: "C:\\node\\node.exe",
      args: ["C:\\pnpm\\pnpm.cjs", "run", "test"],
    },
  )
})

test("launches a native package manager entrypoint directly", () => {
  assert.deepEqual(
    packageManagerCommand(["run", "test"], {
      npmExecPath: "C:\\pnpm\\pnpm.exe",
      nodeExecPath: "C:\\node\\node.exe",
      platform: "win32",
    }),
    {
      command: "C:\\pnpm\\pnpm.exe",
      args: ["run", "test"],
    },
  )
})

test("requires the pnpm lifecycle entrypoint on Windows", () => {
  assert.throws(
    () =>
      packageManagerCommand(["run", "test"], {
        npmExecPath: "",
        nodeExecPath: "C:\\node\\node.exe",
        platform: "win32",
      }),
    /Run this script through pnpm on Windows\./,
  )
})
