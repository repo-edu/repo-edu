import * as fs from "node:fs"
import type { DependencyGraph } from "./dependency-cruiser-runner.js"
import { checkManifestOwnership } from "./desktop-runtime-dependency-manifests.js"
import {
  analyzeDesktopRuntimeLoadSyntax,
  type DesktopRuntimeLoadSyntax,
  type RuntimePackageLoad,
} from "./desktop-runtime-dependency-syntax.js"
import {
  type DesktopRuntimeExternal,
  type DirectRuntimeExternal,
  type RollupRuntimeExternal,
  RUNTIME_EXTERNALS_FILE,
  readRuntimeExternals,
} from "./desktop-runtime-externals.js"
import type { SourceInventory } from "./inventory.js"
import { repoPathToAbsolute } from "./repo-paths.js"
import { requirePackageRoot } from "./runtime-package-names.js"
import { collectRuntimeSourceClosure } from "./runtime-source-closure.js"
import type { Violation } from "./violations.js"

const SHIPPED_ENTRY_SOURCES = new Map([
  ["main", "apps/desktop/src/main.ts"],
  ["codex-sdk-host", "packages/integrations-llm/src/codex/sdk-host-entry.ts"],
] as const)
export function checkDesktopRuntimeDependencyOwnership(
  root: string,
  inventory: SourceInventory,
  graph: DependencyGraph,
): Violation[] {
  const externalRead = readRuntimeExternals(root, inventory.worktreePaths)
  const violations = [...externalRead.violations]
  const entrySources = Array.from(SHIPPED_ENTRY_SOURCES.values())

  for (const source of entrySources) {
    if (!inventory.fileSet.has(source)) {
      violations.push({
        file: source,
        message:
          "desktop shipped-host entry is missing from the source inventory",
      })
    }
  }

  const shippedClosure = collectRuntimeSourceClosure(
    entrySources,
    inventory,
    graph,
  )
  for (const testImport of shippedClosure.testSourceImports) {
    violations.push({
      file: testImport.from,
      message: `shipped host production source imports test source "${testImport.to}"`,
    })
  }

  const entryClosures = new Map(
    Array.from(SHIPPED_ENTRY_SOURCES, ([entry, source]) => [
      entry,
      collectRuntimeSourceClosure([source], inventory, graph).files,
    ]),
  )
  const syntax = analyzeShippedClosure(root, shippedClosure.files)
  for (const issue of syntax.issues) {
    violations.push({
      file: issue.file,
      message: `line ${issue.line}, column ${issue.column}: ${issue.message}`,
    })
  }

  checkProofPaths(externalRead.declarations, syntax, entryClosures, violations)
  checkManifestOwnership(
    root,
    inventory.worktreePaths,
    externalRead.declarations,
    violations,
  )

  return violations
}

function analyzeShippedClosure(
  root: string,
  files: ReadonlySet<string>,
): DesktopRuntimeLoadSyntax {
  const rollupLoads: RuntimePackageLoad[] = []
  const directLoads: RuntimePackageLoad[] = []
  const issues: DesktopRuntimeLoadSyntax["issues"][number][] = []

  for (const file of [...files].sort()) {
    const analysis = analyzeDesktopRuntimeLoadSyntax(
      fs.readFileSync(repoPathToAbsolute(root, file), "utf8"),
      file,
    )
    rollupLoads.push(...analysis.rollupLoads)
    directLoads.push(...analysis.directLoads)
    issues.push(...analysis.issues)
  }

  return { directLoads, issues, rollupLoads }
}

function checkProofPaths(
  declarations: readonly DesktopRuntimeExternal[],
  syntax: DesktopRuntimeLoadSyntax,
  entryClosures: ReadonlyMap<string, ReadonlySet<string>>,
  violations: Violation[],
): void {
  const rollupDeclarations = new Map(
    declarations
      .filter(
        (declaration): declaration is RollupRuntimeExternal =>
          declaration.proof === "rollup",
      )
      .map((declaration) => [declaration.fullName, declaration]),
  )
  const directDeclarations = new Map(
    declarations
      .filter(
        (declaration): declaration is DirectRuntimeExternal =>
          declaration.proof === "direct",
      )
      .map((declaration) => [declaration.fullName, declaration]),
  )
  const externalRoots = new Set(
    declarations.map((declaration) => declaration.packageRoot),
  )

  for (const load of syntax.rollupLoads) {
    const packageRoot = requirePackageRoot(load.fullName)
    if (
      externalRoots.has(packageRoot) &&
      !rollupDeclarations.has(load.fullName)
    ) {
      violations.push(
        loadViolation(
          load,
          `runtime load "${load.fullName}" belongs to externalized package root "${packageRoot}" but has no matching Rollup declaration`,
        ),
      )
    }
  }

  for (const load of syntax.directLoads) {
    const declaration = directDeclarations.get(load.fullName)
    if (!declaration) {
      violations.push(
        loadViolation(
          load,
          `direct package load "${load.fullName}" has no matching direct declaration`,
        ),
      )
      continue
    }
    const closure = entryClosures.get(declaration.entry)
    if (!closure?.has(load.file)) {
      violations.push(
        loadViolation(
          load,
          `direct package load "${load.fullName}" is outside declared entry "${declaration.entry}" source closure`,
        ),
      )
    }
  }

  for (const declaration of declarations) {
    if (declaration.proof === "rollup") {
      if (
        !syntax.rollupLoads.some(
          (load) => load.fullName === declaration.fullName,
        )
      ) {
        violations.push({
          file: RUNTIME_EXTERNALS_FILE,
          message: `Rollup runtime external "${declaration.fullName}" has no matching literal source load`,
        })
      }
      continue
    }

    const entryClosure = entryClosures.get(declaration.entry)
    if (!entryClosure) {
      violations.push({
        file: RUNTIME_EXTERNALS_FILE,
        message: `direct runtime external "${declaration.fullName}" names unknown emitted entry "${declaration.entry}"`,
      })
      continue
    }
    if (
      !syntax.directLoads.some(
        (load) =>
          load.fullName === declaration.fullName && entryClosure.has(load.file),
      )
    ) {
      violations.push({
        file: RUNTIME_EXTERNALS_FILE,
        message: `direct runtime external "${declaration.fullName}" has no matching literal load in entry "${declaration.entry}" source closure`,
      })
    }
  }
}

function loadViolation(load: RuntimePackageLoad, message: string): Violation {
  return {
    file: load.file,
    message: `line ${load.line}, column ${load.column}: ${message}`,
  }
}
