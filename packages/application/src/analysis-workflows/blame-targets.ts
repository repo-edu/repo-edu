// ---------------------------------------------------------------------------
// Line exclusion
// ---------------------------------------------------------------------------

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

function normalizeInputFilePath(path: string, index: number): string {
  const normalized = path.trim().replace(/\\/g, "/")
  if (normalized.length === 0) {
    throw {
      type: "validation",
      message: "Blame file path must not be empty.",
      issues: [
        { path: `files.${index}`, message: "File path must not be empty." },
      ],
    } satisfies AppError
  }
  if (
    normalized.startsWith("/") ||
    /^[a-zA-Z]:\//.test(normalized) ||
    normalized.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw {
      type: "validation",
      message: "Blame file path must be a safe repository-relative path.",
      issues: [
        {
          path: `files.${index}`,
          message: "Absolute paths and '..' segments are not allowed.",
        },
      ],
    } satisfies AppError
  }
  return normalized.replace(/\/+/g, "/")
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
  const includeFiles = config.includeFiles ?? ["*"]
  const excludeFiles = config.excludeFiles ?? []
  const extensions = config.extensions ?? []
  const extensionSet =
    extensions.length > 0 && !extensions.includes("*")
      ? new Set(extensions.map((extension) => extension.toLowerCase()))
      : null

  const dedupedTargets = new Map<string, BlameFileTarget>()
  for (let index = 0; index < files.length; index++) {
    const normalized = normalizeInputFilePath(files[index], index)
    const repoPath =
      subfolderPrefix.length > 0
        ? `${subfolderPrefix}${normalized}`
        : normalized
    const displayPath =
      subfolderPrefix.length > 0 && repoPath.startsWith(subfolderPrefix)
        ? repoPath.slice(subfolderPrefix.length)
        : repoPath

    // Keep stable first-in path shape after normalization.
    if (!dedupedTargets.has(repoPath)) {
      dedupedTargets.set(repoPath, { repoPath, displayPath })
    }
  }

  let targets = [...dedupedTargets.values()]

  if (extensionSet) {
    targets = targets.filter((target) =>
      extensionSet.has(getFileExtension(target.repoPath)),
    )
  }

  if (excludeFiles.length > 0) {
    targets = targets.filter(
      (target) => !matchers.excludeFiles(target.displayPath),
    )
  }

  if (!(includeFiles.length === 1 && includeFiles[0] === "*")) {
    targets = targets.filter((target) =>
      matchers.includeFiles(target.displayPath),
    )
  }

  targets.sort((left, right) => left.repoPath.localeCompare(right.repoPath))
  return targets
}
