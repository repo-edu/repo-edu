import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AppError } from "@repo-edu/application-contract"
import { isAppError } from "@repo-edu/application-contract"
import type { PersistedCourse } from "@repo-edu/domain/types"
import type {
  FileSystemPort,
  GitCommandPort,
  ProcessOutputEncoding,
} from "@repo-edu/host-runtime-contract"

export function createMockCourse(
  overrides: Partial<PersistedCourse> = {},
): PersistedCourse {
  return {
    id: "course-1",
    name: "Test Course",
    repositoryCloneTargetDirectory: join(
      tmpdir(),
      "repo-edu-analysis-repositories",
    ),
    repositoryCloneDirectoryLayout: "flat",
    ...overrides,
  } as PersistedCourse
}

export const TOP_WORK_TREE_CHECK = {
  "rev-parse --is-inside-work-tree --show-prefix": {
    exitCode: 0,
    stdout: "true\n\n",
    stderr: "",
  },
} as const

export function encodeMockStdout(
  stdout: string | Buffer,
  encoding: ProcessOutputEncoding = "utf8",
): string {
  if (Buffer.isBuffer(stdout)) {
    return stdout.toString(encoding)
  }
  return encoding === "base64"
    ? Buffer.from(stdout, "utf8").toString("base64")
    : stdout
}

const GIT_COMMAND_NAME_RE = /^[a-z][a-z0-9-]*$/

const GIT_GLOBAL_OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source",
])

function splitGitCommand(args: readonly string[]): {
  command: string
  commandArgs: readonly string[]
} | null {
  let index = 0
  while (index < args.length) {
    const arg = args[index]
    if (arg === "--") return null
    if (GIT_GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      index += 2
      continue
    }
    if (arg.startsWith("-")) {
      index += 1
      continue
    }
    if (arg.length === 0) return null
    return {
      command: arg,
      commandArgs: args.slice(index + 1),
    }
  }
  return null
}

function parseMockGitPattern(pattern: string): {
  command: string
  selector: string
} {
  const spaceIndex = pattern.indexOf(" ")
  const command = spaceIndex === -1 ? pattern : pattern.slice(0, spaceIndex)
  const selector = spaceIndex === -1 ? "" : pattern.slice(spaceIndex + 1)
  if (!GIT_COMMAND_NAME_RE.test(command)) {
    throw new Error(
      `Mock Git response key '${pattern}' must start with a Git command name.`,
    )
  }
  return { command, selector }
}

export function createMockGitCommandPort(
  responses: Record<
    string,
    { exitCode: number; stdout: string | Buffer; stderr: string }
  >,
): GitCommandPort {
  const entries = Object.entries(responses).map(([pattern, response]) => ({
    ...parseMockGitPattern(pattern),
    response,
  }))

  return {
    cancellation: "cooperative",
    async run(request) {
      if (request.signal?.aborted) {
        throw Object.assign(new DOMException("Aborted", "AbortError"))
      }

      const parsed = splitGitCommand(request.args)
      if (parsed !== null) {
        const commandArgsKey = parsed.commandArgs.join(" ")
        for (const entry of entries) {
          if (
            entry.command === parsed.command &&
            (entry.selector.length === 0 ||
              commandArgsKey.includes(entry.selector))
          ) {
            return {
              exitCode: entry.response.exitCode,
              stdout: encodeMockStdout(
                entry.response.stdout,
                request.stdoutEncoding,
              ),
              stderr: entry.response.stderr,
              signal: null,
            }
          }
        }
      }

      throw new Error(`Unexpected Git command: ${request.args.join(" ")}`)
    },
  }
}

export const stubFileSystem: FileSystemPort = {
  userHomeSystemDirectories: [],
  async inspect(request) {
    return request.paths.map((path) => ({
      path,
      kind: "missing" as const,
    }))
  },
  async stat() {
    return { kind: "missing", size: null }
  },
  async applyBatch(request) {
    return { completed: request.operations }
  },
  async createTempDirectory() {
    return join(tmpdir(), "repo-edu-analysis-test")
  },
  async listDirectory() {
    return []
  },
  async listFiles() {
    return []
  },
  async readFileInsideRoot() {
    throw new Error("readFileInsideRoot not implemented in this test")
  },
}

export function emptyPersonDb() {
  return { persons: [], identityIndex: new Map<string, string>() }
}

export async function assertValidationError(
  action: () => Promise<unknown>,
): Promise<void> {
  try {
    await action()
    assert.fail("Should have thrown validation error")
  } catch (error) {
    assert.ok(isAppError(error))
    assert.equal((error as AppError).type, "validation")
  }
}

export type AnalysisCommit = {
  sha: string
  authorName: string
  authorEmail: string
  timestamp: number
  message: string
  files: { path: string; insertions: number; deletions: number }[]
}
