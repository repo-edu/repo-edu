import * as fs from "node:fs"
import { repoPathToAbsolute } from "./repo-paths.js"
import {
  isRuntimeSuppliedLoadName,
  requirePackageRoot,
} from "./runtime-package-names.js"
import type { Violation } from "./violations.js"

export const RUNTIME_EXTERNALS_FILE =
  "apps/desktop/src/desktop-runtime-externals.json"

export type RollupRuntimeExternal = {
  readonly fullName: string
  readonly packageRoot: string
  readonly proof: "rollup"
}

export type DirectRuntimeExternal = {
  readonly fullName: string
  readonly packageRoot: string
  readonly proof: "direct"
  readonly entry: string
}

export type DesktopRuntimeExternal =
  | RollupRuntimeExternal
  | DirectRuntimeExternal

type RuntimeExternalRead = {
  readonly declarations: readonly DesktopRuntimeExternal[]
  readonly violations: readonly Violation[]
}

export function readRuntimeExternals(
  root: string,
  worktreePaths: readonly string[],
): RuntimeExternalRead {
  if (!worktreePaths.includes(RUNTIME_EXTERNALS_FILE)) {
    return {
      declarations: [],
      violations: [
        {
          file: RUNTIME_EXTERNALS_FILE,
          message: "desktop runtime-external declaration is missing",
        },
      ],
    }
  }

  let value: unknown
  try {
    value = JSON.parse(
      fs.readFileSync(repoPathToAbsolute(root, RUNTIME_EXTERNALS_FILE), "utf8"),
    ) as unknown
  } catch (error) {
    return {
      declarations: [],
      violations: [
        {
          file: RUNTIME_EXTERNALS_FILE,
          message: `desktop runtime-external declaration is not valid JSON: ${errorText(error)}`,
        },
      ],
    }
  }

  if (!Array.isArray(value)) {
    return {
      declarations: [],
      violations: [
        {
          file: RUNTIME_EXTERNALS_FILE,
          message: "desktop runtime-external declaration must be an array",
        },
      ],
    }
  }

  const declarations: DesktopRuntimeExternal[] = []
  const violations: Violation[] = []
  const fullNames = new Set<string>()
  for (const [index, candidate] of value.entries()) {
    const declaration = parseRuntimeExternal(candidate, index, violations)
    if (!declaration) continue
    if (fullNames.has(declaration.fullName)) {
      violations.push({
        file: RUNTIME_EXTERNALS_FILE,
        message: `runtime external "${declaration.fullName}" is declared more than once`,
      })
      continue
    }
    fullNames.add(declaration.fullName)
    declarations.push(declaration)
  }

  return { declarations, violations }
}

function parseRuntimeExternal(
  value: unknown,
  index: number,
  violations: Violation[],
): DesktopRuntimeExternal | null {
  const record = isRecord(value) ? value : null
  const label = `runtime external at index ${index}`
  if (!record || typeof record.fullName !== "string") {
    violations.push({
      file: RUNTIME_EXTERNALS_FILE,
      message: `${label} must name one package load`,
    })
    return null
  }

  let packageRoot: string
  try {
    packageRoot = requirePackageRoot(record.fullName)
  } catch (error) {
    violations.push({
      file: RUNTIME_EXTERNALS_FILE,
      message: `${label} ${errorText(error)}`,
    })
    return null
  }
  if (isRuntimeSuppliedLoadName(record.fullName)) {
    violations.push({
      file: RUNTIME_EXTERNALS_FILE,
      message: `${label} names runtime-supplied load "${record.fullName}"`,
    })
    return null
  }

  if (record.proof === "rollup") {
    if (!hasExactKeys(record, ["fullName", "proof"])) {
      violations.push({
        file: RUNTIME_EXTERNALS_FILE,
        message: `${label} has fields outside the Rollup proof shape`,
      })
      return null
    }
    return { fullName: record.fullName, packageRoot, proof: "rollup" }
  }

  if (record.proof === "direct" && typeof record.entry === "string") {
    if (!hasExactKeys(record, ["entry", "fullName", "proof"])) {
      violations.push({
        file: RUNTIME_EXTERNALS_FILE,
        message: `${label} has fields outside the direct proof shape`,
      })
      return null
    }
    return {
      entry: record.entry,
      fullName: record.fullName,
      packageRoot,
      proof: "direct",
    }
  }

  violations.push({
    file: RUNTIME_EXTERNALS_FILE,
    message: `${label} must select a valid proof path`,
  })
  return null
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): boolean {
  const expected = new Set(keys)
  const actual = Object.keys(value)
  return (
    actual.length === expected.size && actual.every((key) => expected.has(key))
  )
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
