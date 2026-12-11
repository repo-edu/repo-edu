import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import { dirname, join, posix, resolve } from "node:path"
import { packageManagerCommand } from "./package-manager-command.mjs"

const workspaceGroups = new Set(["apps", "packages", "tools"])
// The test script's own tests sit outside every workspace package.
const ownTests = "scripts/run-tests.test.mjs"
const usage = `Usage: pnpm test [apps/<package> | packages/<package> | tools/<package> | <test file>... | ${ownTests}]`
const scriptPath = fileURLToPath(import.meta.url)
const workspaceRoot = resolve(dirname(scriptPath), "..")
// A test file's path inside its package. It reaches a shell, so it takes plain names only.
const testFilePath = /^[\w.-]+(?:\/[\w.-]+)*\.test\.tsx?$/u

/** A selector as a workspace-relative path with forward slashes. */
function selectorPath(selector) {
  const target = posix
    .normalize(selector.replaceAll("\\", "/"))
    .replace(/\/+$/u, "")
  return target.startsWith("./") ? target.slice(2) : target
}

/** Whether the selectors name the test script's own tests and nothing else. */
export function selectsOwnTests(argv) {
  return argv.length === 1 && selectorPath(argv[0]) === ownTests
}

/** The workspace-relative segments a selector names, from its package down. */
function selectorSegments(selector) {
  const relativeTarget = selectorPath(selector)
  const segments = relativeTarget.split("/")

  if (
    segments.length < 2 ||
    !workspaceGroups.has(segments[0]) ||
    segments.some((segment) => !segment || segment === "." || segment === "..") ||
    /[*?[\]{}!]/u.test(relativeTarget)
  ) {
    throw new Error(usage)
  }

  return segments
}

function readTestScript(packagePath) {
  const manifest = JSON.parse(
    readFileSync(join(workspaceRoot, packagePath, "package.json"), "utf8"),
  )
  return manifest.scripts?.test
}

/**
 * The command that runs named test files with a package's own runner. A
 * package's test script ends with `--test` and its file patterns, so the files
 * replace the patterns and the package keeps its setup and runner options.
 */
export function testFileCommand(testScript, files) {
  const patterns = testScript?.lastIndexOf(" --test ") ?? -1
  if (patterns === -1) {
    throw new Error("The package's test script lists no files after --test.")
  }
  return `${testScript.slice(0, patterns)} --test ${files.join(" ")}`
}

export function createPnpmTestArguments(
  argv,
  platform = process.platform,
  testScriptOf = readTestScript,
) {
  if (argv.length === 0) {
    // The audit runner and its web viewer target macOS and Linux.
    const filter =
      platform === "win32"
        ? [
            "--filter",
            "!@repo-edu/audit-round",
            "--filter",
            "!@repo-edu/audit-round-ui",
          ]
        : []
    return ["-r", "--stream", "--if-present", ...filter, "run", "test"]
  }

  const selectors = argv.map(selectorSegments)
  const packagePathOf = (segments) => `./${segments.slice(0, 2).join("/")}`
  const packagePath = packagePathOf(selectors[0])
  const filter = ["--filter", packagePath, "--fail-if-no-match"]

  if (selectors.length === 1 && selectors[0].length === 2) {
    return [...filter, "run", "test"]
  }

  // Named test files share one package, whose runner takes them all in one run.
  const files = selectors.map((segments) => segments.slice(2).join("/"))
  if (
    selectors.some((segments) => packagePathOf(segments) !== packagePath) ||
    files.some((file) => !testFilePath.test(file))
  ) {
    throw new Error(usage)
  }

  return [
    ...filter,
    "exec",
    "--shell-mode",
    testFileCommand(testScriptOf(packagePath), files),
  ]
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: workspaceRoot,
    stdio: "inherit",
  })

  if (result.error) {
    throw result.error
  }

  return result.status ?? 1
}

function runPnpm(args) {
  const invocation = packageManagerCommand(args)
  return run(invocation.command, invocation.args)
}

function runOwnTests() {
  return run(process.execPath, ["--test", join(workspaceRoot, ownTests)])
}

export function main(argv) {
  if (selectsOwnTests(argv)) {
    return runOwnTests()
  }

  const pnpmArguments = createPnpmTestArguments(argv)

  if (argv.length === 0) {
    const commandTestStatus = runOwnTests()
    if (commandTestStatus !== 0) {
      return commandTestStatus
    }
  }

  return runPnpm(pnpmArguments)
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
