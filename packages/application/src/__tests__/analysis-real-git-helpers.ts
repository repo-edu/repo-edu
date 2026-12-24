import { spawn } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type {
  GitCommandPort,
  GitCommandRequest,
  ProcessResult,
} from "@repo-edu/host-runtime-contract"
import { createAnalysisWorkflowHandlers } from "../analysis-workflows/analysis-workflows.js"
import { stubFileSystem } from "./analysis-test-helpers.js"

const DROPPED_GIT_LOCAL_ENV_VARS = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
])

const ISOLATED_HOME = join(tmpdir(), "repo-edu-analysis-test-no-home")

function buildIsolatedGitEnv(
  overrides?: Readonly<Record<string, string>>,
): Record<string, string> {
  const base = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        !DROPPED_GIT_LOCAL_ENV_VARS.has(entry[0].toUpperCase()),
    ),
  )
  return {
    ...base,
    HOME: ISOLATED_HOME,
    XDG_CONFIG_HOME: ISOLATED_HOME,
    USERPROFILE: ISOLATED_HOME,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    ...overrides,
  }
}

export function createRealGitCommandPort(
  extraEnv?: Readonly<Record<string, string>>,
): GitCommandPort {
  return {
    cancellation: "best-effort",
    run(request: GitCommandRequest): Promise<ProcessResult> {
      if (request.signal?.aborted) {
        return Promise.reject(new DOMException("Aborted", "AbortError"))
      }

      return new Promise((resolve, reject) => {
        const child = spawn("git", request.args, {
          cwd: request.cwd,
          env: buildIsolatedGitEnv({ ...extraEnv, ...request.env }),
          windowsHide: true,
        })

        const stdoutChunks: Buffer[] = []
        const stderrChunks: Buffer[] = []
        let settled = false

        const cleanupAbort = () => {
          request.signal?.removeEventListener("abort", onAbort)
        }

        const onAbort = () => {
          if (settled) return
          settled = true
          cleanupAbort()
          child.kill()
          reject(new DOMException("Aborted", "AbortError"))
        }

        request.signal?.addEventListener("abort", onAbort, { once: true })

        child.stdout.on("data", (chunk: Buffer) => {
          stdoutChunks.push(chunk)
        })
        child.stderr.on("data", (chunk: Buffer) => {
          stderrChunks.push(chunk)
        })

        child.on("error", (error) => {
          if (settled) return
          settled = true
          cleanupAbort()
          reject(error)
        })

        child.on("close", (exitCode, signal) => {
          if (settled) return
          settled = true
          cleanupAbort()
          const encoding = request.stdoutEncoding ?? "utf8"
          resolve({
            exitCode,
            signal,
            stdout: Buffer.concat(stdoutChunks).toString(encoding),
            stderr: Buffer.concat(stderrChunks).toString("utf8"),
          })
        })

        if (request.stdinText !== undefined) {
          child.stdin.write(request.stdinText)
        }
        child.stdin.end()
      })
    },
  }
}

export function createRealAnalysisHandlers(
  gitPort: GitCommandPort = createRealGitCommandPort(),
) {
  return createAnalysisWorkflowHandlers({
    gitCommand: gitPort,
    fileSystem: stubFileSystem,
  })
}

export type TestCommitOptions = {
  message: string
  authorName?: string
  authorEmail?: string
  committerName?: string
  committerEmail?: string
  /** ISO date or Unix timestamp string with timezone offset, e.g. `2026-01-15T12:00:00+00:00` or `1768478400 +0000`. */
  date?: string
  committerDate?: string
  files?: Readonly<Record<string, string | Buffer>>
  deletes?: readonly string[]
  skipStage?: boolean
  allowEmpty?: boolean
}

export type TestGitRepo = {
  readonly repoPath: string
  readonly gitPort: GitCommandPort
  git(
    args: readonly string[],
    options?: { env?: Readonly<Record<string, string>>; stdinText?: string },
  ): Promise<string>
  config(key: string, value: string): Promise<void>
  writeFile(relativePath: string, content: string | Buffer): Promise<void>
  deleteFile(relativePath: string): Promise<void>
  hashBlob(content: string | Buffer): Promise<string>
  commit(options: TestCommitOptions): Promise<string>
  cleanup(): Promise<void>
}

const DEFAULT_START_TIMESTAMP = 1_768_478_400 // 2026-01-15T12:00:00+00:00

export async function createTestGitRepo(options?: {
  objectFormat?: "sha1" | "sha256"
}): Promise<TestGitRepo> {
  const repoPath = await mkdtemp(join(tmpdir(), "repo-edu-analysis-git-"))
  const gitPort = createRealGitCommandPort()
  let nextTimestamp = DEFAULT_START_TIMESTAMP

  const git: TestGitRepo["git"] = async (args, callOptions) => {
    const result = await gitPort.run({
      args: ["-C", repoPath, ...args],
      env: callOptions?.env ? { ...callOptions.env } : undefined,
      stdinText: callOptions?.stdinText,
    })
    if (result.exitCode !== 0) {
      throw new Error(
        `git ${args.join(" ")} failed (${result.exitCode ?? result.signal}): ${result.stderr.trim()}`,
      )
    }
    return result.stdout
  }

  const initArgs = ["init", "-b", "main"]
  if (options?.objectFormat) {
    initArgs.push(`--object-format=${options.objectFormat}`)
  }
  await git(initArgs)

  return {
    repoPath,
    gitPort,
    git,

    async config(key: string, value: string): Promise<void> {
      await git(["config", key, value])
    },

    async writeFile(
      relativePath: string,
      content: string | Buffer,
    ): Promise<void> {
      const fullPath = join(repoPath, ...relativePath.split("/"))
      await mkdir(dirname(fullPath), { recursive: true })
      await writeFile(fullPath, content)
    },

    async deleteFile(relativePath: string): Promise<void> {
      const fullPath = join(repoPath, ...relativePath.split("/"))
      await rm(fullPath, { force: true })
    },

    async hashBlob(content: string | Buffer): Promise<string> {
      const text =
        typeof content === "string" ? content : content.toString("utf8")
      const stdout = await git(["hash-object", "-w", "--stdin"], {
        stdinText: text,
      })
      return stdout.trim()
    },

    async commit(commitOptions: TestCommitOptions): Promise<string> {
      if (commitOptions.files) {
        for (const [relativePath, content] of Object.entries(
          commitOptions.files,
        )) {
          const fullPath = join(repoPath, ...relativePath.split("/"))
          await mkdir(dirname(fullPath), { recursive: true })
          await writeFile(fullPath, content)
        }
      }
      if (commitOptions.deletes) {
        for (const relativePath of commitOptions.deletes) {
          const fullPath = join(repoPath, ...relativePath.split("/"))
          await rm(fullPath, { force: true })
        }
      }
      if (!commitOptions.skipStage) {
        await git(["add", "-A"])
      }

      const defaultDate = `${nextTimestamp} +0000`
      nextTimestamp += 60
      const authorName = commitOptions.authorName ?? "Alice"
      const authorEmail = commitOptions.authorEmail ?? "alice@example.test"
      const committerName = commitOptions.committerName ?? authorName
      const committerEmail = commitOptions.committerEmail ?? authorEmail
      const authorDate = commitOptions.date ?? defaultDate
      const committerDate = commitOptions.committerDate ?? authorDate

      const commitArgs = ["commit", "-m", commitOptions.message]
      if (commitOptions.allowEmpty) commitArgs.push("--allow-empty")

      await git(commitArgs, {
        env: {
          GIT_AUTHOR_NAME: authorName,
          GIT_AUTHOR_EMAIL: authorEmail,
          GIT_AUTHOR_DATE: authorDate,
          GIT_COMMITTER_NAME: committerName,
          GIT_COMMITTER_EMAIL: committerEmail,
          GIT_COMMITTER_DATE: committerDate,
        },
      })
      return (await git(["rev-parse", "HEAD"])).trim()
    },

    async cleanup(): Promise<void> {
      await rm(repoPath, { recursive: true, force: true })
    },
  }
}
