import fs from "node:fs"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { LlmError } from "@repo-edu/integrations-llm-contract"
import { errorMessage } from "./errors"

type ClaudeCliInspectionFailure = {
  readonly cause: unknown
  readonly path: string
}

type ClaudeCliExecutableSearch = {
  readonly candidates: readonly string[]
  readonly failures: readonly ClaudeCliInspectionFailure[]
}

export function findClaudeCliExecutable(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const search = claudeExecutableCandidates(env)
  let failure = search.failures[0]
  for (const candidate of search.candidates) {
    try {
      if (isExecutableFile(candidate)) return candidate
    } catch (cause) {
      if (isMissingPathError(cause)) continue
      failure ??= { cause, path: candidate }
    }
  }
  if (failure !== undefined) {
    throw new LlmError(
      "other",
      `Could not inspect the Claude CLI path "${failure.path}": ${errorMessage(failure.cause)}`,
      {
        cause: failure.cause,
        context: {
          provider: "claude",
          authMode: "subscription",
          outcome: "refused",
        },
      },
    )
  }
  return null
}

function claudeExecutableCandidates(
  env: NodeJS.ProcessEnv,
): ClaudeCliExecutableSearch {
  const names = process.platform === "win32" ? ["claude.exe"] : ["claude"]
  const candidates: string[] = []
  const failures: ClaudeCliInspectionFailure[] = []
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir.length === 0) continue
    for (const name of names) candidates.push(join(dir, name))
  }

  const home = env.HOME ?? env.USERPROFILE ?? homedir()
  if (home) {
    for (const name of names) {
      candidates.push(join(home, ".local", "bin", name))
    }
    const versions = claudeVersionCandidates(
      join(home, ".local", "share", "claude", "versions"),
      names,
    )
    candidates.push(...versions.candidates)
    failures.push(...versions.failures)
  }

  if (process.platform === "darwin") {
    candidates.push("/opt/homebrew/bin/claude", "/usr/local/bin/claude")
  }

  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA
    const userProfile = env.USERPROFILE
    if (localAppData) {
      for (const name of names)
        candidates.push(join(localAppData, "Claude", name))
    }
    if (userProfile) {
      for (const name of names)
        candidates.push(join(userProfile, "AppData", "Local", "Claude", name))
    }
  }

  return { candidates: [...new Set(candidates)], failures }
}

function claudeVersionCandidates(
  root: string,
  names: readonly string[],
): ClaudeCliExecutableSearch {
  try {
    return {
      candidates: fs
        .readdirSync(root, { withFileTypes: true })
        .flatMap((entry) => {
          if (!entry.isDirectory()) return []
          return names.flatMap((name) => [
            join(root, entry.name, name),
            join(root, entry.name, "bin", name),
          ])
        }),
      failures: [],
    }
  } catch (cause) {
    if (isMissingPathError(cause)) return { candidates: [], failures: [] }
    return { candidates: [], failures: [{ cause, path: root }] }
  }
}

function isExecutableFile(path: string): boolean {
  const stat = fs.statSync(path)
  if (!stat.isFile()) return false
  if (process.platform === "win32") return true
  return (stat.mode & 0o111) !== 0
}

function isMissingPathError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false
  }
  return error.code === "ENOENT" || error.code === "ENOTDIR"
}
