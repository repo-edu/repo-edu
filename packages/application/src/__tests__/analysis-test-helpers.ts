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

export function createMockGitCommandPort(
  responses: Record<
    string,
    { exitCode: number; stdout: string | Buffer; stderr: string }
  >,
): GitCommandPort {
  return {
    cancellation: "cooperative",
    async run(request) {
      if (request.signal?.aborted) {
        throw Object.assign(new DOMException("Aborted", "AbortError"))
      }

      const key = request.args.join(" ")

      // Match by prefix for flexibility.
      for (const [pattern, response] of Object.entries(responses)) {
        if (key.startsWith(pattern) || key.includes(pattern)) {
          return {
            exitCode: response.exitCode,
            stdout: encodeMockStdout(response.stdout, request.stdoutEncoding),
            stderr: response.stderr,
            signal: null,
          }
        }
      }

      throw new Error(`Unexpected Git command: ${key}`)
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
