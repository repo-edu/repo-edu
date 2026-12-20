import { win32 } from "node:path"
import type { AppError } from "@repo-edu/application-contract"
import type { AnalysisBlameConfig } from "@repo-edu/domain/analysis"
import type { CompiledAnalysisMatchers } from "./analysis-matchers.js"

function getFileExtension(path: string): string {
  const dotIndex = path.lastIndexOf(".")
  if (dotIndex === -1) return ""
  return path.slice(dotIndex + 1).toLowerCase()
}

type BlameFileTarget = {
  repoPath: string
  displayPath: string
}

function validateInputFilePath(path: string, index: number): void {
  if (path.length === 0) {
    throw {
      type: "validation",
      message: "Blame file path must not be empty.",
      issues: [
        { path: `files.${index}`, message: "File path must not be empty." },
      ],
    } satisfies AppError
  }
  if (
    win32.isAbsolute(path) ||
    path.split(/[\\/]/).some((segment) => segment === "." || segment === "..")
  ) {
    throw {
      type: "validation",
      message: "Blame file path must be a safe repository-relative path.",
      issues: [
        {
          path: `files.${index}`,
          message: "Absolute paths and '.' or '..' segments are not allowed.",
        },
      ],
    } satisfies AppError
  }
}

function normalizeSubfolderPrefix(subfolder: string | undefined): string {
  if (!subfolder) return ""
  return subfolder.endsWith("/") ? subfolder : `${subfolder}/`
}

export function buildBlameTargets(
  files: readonly string[],
  config: AnalysisBlameConfig,
  matchers: CompiledAnalysisMatchers,
): BlameFileTarget[] {
  const subfolderPrefix = normalizeSubfolderPrefix(config.subfolder)
  const extensions = config.extensions ?? []
  const extensionSet =
    extensions.length > 0 && !extensions.includes("*")
      ? new Set(extensions.map((extension) => extension.toLowerCase()))
      : null

  const dedupedTargets = new Map<string, BlameFileTarget>()
  for (const [index, displayPath] of files.entries()) {
    validateInputFilePath(displayPath, index)
    const repoPath = subfolderPrefix + displayPath
    dedupedTargets.set(repoPath, { repoPath, displayPath })
  }

  let targets = [...dedupedTargets.values()]

  if (extensionSet) {
    targets = targets.filter((target) =>
      extensionSet.has(getFileExtension(target.repoPath)),
    )
  }

  targets = targets.filter(
    ({ displayPath }) =>
      !matchers.excludeFiles(displayPath) && matchers.includeFiles(displayPath),
  )

  targets.sort((left, right) => left.repoPath.localeCompare(right.repoPath))
  return targets
}
