import { win32 } from "node:path"
import type { AppError } from "@repo-edu/application-contract"
import type { AnalysisBlameConfig } from "@repo-edu/domain/analysis"
import type { CompiledAnalysisMatchers } from "./analysis-matchers.js"
import {
  createFilePathScopeMapper,
  resolveSubfolderPrefix,
} from "./analysis-scope.js"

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

export function buildBlameTargets(
  files: readonly string[],
  config: AnalysisBlameConfig,
  matchers: CompiledAnalysisMatchers,
): BlameFileTarget[] {
  const subfolderPrefix = resolveSubfolderPrefix(config.subfolder)
  const mapPath = createFilePathScopeMapper(config, matchers)

  const dedupedTargets = new Map<string, BlameFileTarget>()
  for (const [index, requestedPath] of files.entries()) {
    validateInputFilePath(requestedPath, index)
    const repoPath = subfolderPrefix + requestedPath
    const displayPath = mapPath(repoPath)
    if (displayPath === undefined) continue
    dedupedTargets.set(repoPath, { repoPath, displayPath })
  }

  const targets = [...dedupedTargets.values()]
  targets.sort((left, right) => left.repoPath.localeCompare(right.repoPath))
  return targets
}
