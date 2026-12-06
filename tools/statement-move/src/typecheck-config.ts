import * as fs from "node:fs"
import * as path from "node:path"
import { MoveInputError } from "./input-error.js"

const SCRIPT_SEPARATORS = new Set(["&&", "||", ";", "|"])

export interface PackageConfig {
  readonly configPath: string
  readonly isPublicEntry: boolean
}

/**
 * Finds the TypeScript configuration that the source file's package checks
 * with and whether `exports → source` in its manifest marks the source as a
 * public package entry. The configuration is the `tsc -p` argument of the
 * nearest package's `typecheck` script. That configuration holds the package's
 * own tests, so a move repoints them and the diagnostic comparison covers them.
 * The nearest `tsconfig.json` excludes them, so there is no fallback to it.
 */
export function findPackageConfig(
  root: string,
  sourcePath: string,
): PackageConfig {
  const packageDir = findPackageDir(root, sourcePath)
  const packageLabel = path.relative(root, packageDir)
  const manifest = JSON.parse(
    fs.readFileSync(path.join(packageDir, "package.json"), "utf8"),
  ) as { scripts?: Record<string, string>; exports?: unknown }
  const script = manifest.scripts?.typecheck
  if (script === undefined) {
    throw new MoveInputError(`${packageLabel} has no typecheck script`)
  }
  const projectArgument = tscProjectArgument(script)
  if (projectArgument === undefined) {
    throw new MoveInputError(
      `${packageLabel}: its typecheck script "${script}" names no tsc -p configuration`,
    )
  }
  const configPath = path.resolve(packageDir, projectArgument)
  const resolved =
    fs.existsSync(configPath) && fs.statSync(configPath).isDirectory()
      ? path.join(configPath, "tsconfig.json")
      : configPath
  if (!fs.existsSync(resolved)) {
    throw new MoveInputError(
      `${packageLabel}: typecheck configuration ${path.relative(root, resolved)} does not exist`,
    )
  }
  return {
    configPath: resolved,
    isPublicEntry: matchesManifestExportSource(
      packageDir,
      sourcePath,
      manifest.exports,
    ),
  }
}

function matchesManifestExportSource(
  packageDir: string,
  sourcePath: string,
  exportsField: unknown,
): boolean {
  const relativeSource = path
    .relative(packageDir, sourcePath)
    .split(path.sep)
    .join("/")
  const sourceTargets: string[] = []
  collectExportSourceTargets(exportsField, sourceTargets)
  return sourceTargets.some((target) => {
    const normalized = path.posix.normalize(target.replaceAll("\\", "/"))
    if (normalized.includes("*")) {
      return wildcardPathMatcher(normalized).test(relativeSource)
    }
    return normalized === relativeSource
  })
}

function collectExportSourceTargets(value: unknown, targets: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectExportSourceTargets(item, targets)
    }
    return
  }
  if (typeof value !== "object" || value === null) {
    return
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key === "source" && typeof entry === "string") {
      targets.push(entry)
    } else {
      collectExportSourceTargets(entry, targets)
    }
  }
}

function wildcardPathMatcher(value: string): RegExp {
  const escaped = value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")
  return new RegExp(`^${escaped.replaceAll("\\*", ".+")}$`)
}

function findPackageDir(root: string, sourcePath: string): string {
  let dir = path.dirname(sourcePath)
  while (dir !== root && dir.startsWith(`${root}${path.sep}`)) {
    if (fs.existsSync(path.join(dir, "package.json"))) {
      return dir
    }
    dir = path.dirname(dir)
  }
  throw new MoveInputError(
    `${path.relative(root, sourcePath)} is in no workspace package`,
  )
}

function tscProjectArgument(script: string): string | undefined {
  const tokens = script.trim().split(/\s+/)
  const tscIndex = tokens.indexOf("tsc")
  if (tscIndex === -1) {
    return undefined
  }
  for (let index = tscIndex + 1; index < tokens.length - 1; index++) {
    const token = tokens[index]
    if (SCRIPT_SEPARATORS.has(token)) {
      return undefined
    }
    if (token === "-p" || token === "--project") {
      return tokens[index + 1]
    }
  }
  return undefined
}
