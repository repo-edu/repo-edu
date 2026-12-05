import * as fs from "node:fs"
import {
  type DesktopRuntimeExternal,
  isRecord,
} from "./desktop-runtime-externals.js"
import { repoPathToAbsolute } from "./repo-paths.js"
import type { Violation } from "./violations.js"

const DESKTOP_MANIFEST = "apps/desktop/package.json"
const WORKSPACE_MANIFEST_PATTERN =
  /^(?:apps|packages|tools)\/[^/]+\/package\.json$/
const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const

type WorkspaceManifest = {
  readonly file: string
  readonly dependencies: Readonly<Record<string, string>>
  readonly declarations: readonly ManifestDependencyDeclaration[]
}

type ManifestDependencyDeclaration = {
  readonly file: string
  readonly section: (typeof DEPENDENCY_SECTIONS)[number]
  readonly packageName: string
  readonly specifier: string
}

export function checkManifestOwnership(
  root: string,
  worktreePaths: readonly string[],
  declarations: readonly DesktopRuntimeExternal[],
  violations: Violation[],
): void {
  const manifests = readWorkspaceManifests(root, worktreePaths)
  const desktop = manifests.find(({ file }) => file === DESKTOP_MANIFEST)

  for (const declaration of declarations) {
    if (!desktop?.dependencies[declaration.packageRoot]) {
      violations.push({
        file: DESKTOP_MANIFEST,
        message: `runtime external "${declaration.fullName}" derives package root "${declaration.packageRoot}", which is absent from desktop runtime dependencies`,
      })
    }
  }

  const packageRoots = new Set(
    declarations.map((declaration) => declaration.packageRoot),
  )
  for (const packageRoot of packageRoots) {
    const packageDeclarations = manifests.flatMap(({ declarations }) =>
      declarations.filter(({ packageName }) => packageName === packageRoot),
    )
    const manifestCount = new Set(packageDeclarations.map(({ file }) => file))
      .size
    if (manifestCount <= 1) continue

    for (const packageDeclaration of packageDeclarations) {
      if (packageDeclaration.specifier === "catalog:") continue
      violations.push({
        file: packageDeclaration.file,
        message: `desktop runtime-external package "${packageRoot}" is declared by ${manifestCount} workspace manifests, so ${packageDeclaration.section} must use "catalog:" instead of "${packageDeclaration.specifier}"`,
      })
    }
  }
}

function readWorkspaceManifests(
  root: string,
  worktreePaths: readonly string[],
): WorkspaceManifest[] {
  const manifests: WorkspaceManifest[] = []
  for (const file of worktreePaths.filter((candidate) =>
    WORKSPACE_MANIFEST_PATTERN.test(candidate),
  )) {
    let value: unknown
    try {
      value = JSON.parse(
        fs.readFileSync(repoPathToAbsolute(root, file), "utf8"),
      ) as unknown
    } catch {
      continue
    }
    if (!isRecord(value)) continue

    const declarations: ManifestDependencyDeclaration[] = []
    for (const section of DEPENDENCY_SECTIONS) {
      const dependencies = value[section]
      if (!isRecord(dependencies)) continue
      for (const [packageName, specifier] of Object.entries(dependencies)) {
        if (typeof specifier !== "string") continue
        declarations.push({ file, packageName, section, specifier })
      }
    }
    const runtimeDependencies = isRecord(value.dependencies)
      ? Object.fromEntries(
          Object.entries(value.dependencies).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {}
    manifests.push({
      declarations,
      dependencies: runtimeDependencies,
      file,
    })
  }
  return manifests
}
