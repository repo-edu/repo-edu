import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import type { RepositoryTemplate } from "@repo-edu/domain/types"
import type {
  FileSystemBatchRequest,
  FileSystemBatchResult,
  ProcessResult,
} from "@repo-edu/host-runtime-contract"
import type { PatchFile } from "@repo-edu/integrations-git-contract"
import type { RepositoryWorkflowPorts } from "../../repository-workflows.js"
import {
  createRepoHarness,
  gitAnswer,
  readGitCall,
  remoteTemplate,
} from "./repo-workflow-harness.js"

function blobOf(path: string): string {
  return createHash("sha1").update(path).digest("hex")
}

/** One entry of `git diff-tree -r -z -M` output. */
export function rawChange(
  letter: "A" | "D" | "M" | "R" | "T",
  path: string,
  options: { modes?: [string, string]; previousPath?: string } = {},
): string {
  const [before, after] =
    options.modes ??
    (letter === "A"
      ? ["000000", "100644"]
      : letter === "D"
        ? ["100644", "000000"]
        : ["100644", "100644"])
  const blob = letter === "D" ? "0".repeat(40) : blobOf(path)
  const header = `:${before} ${after} ${"a".repeat(40)} ${blob} ${letter}${letter === "R" ? "100" : ""}`
  return letter === "R"
    ? `${header}\0${options.previousPath}\0${path}\0`
    : `${header}\0${path}\0`
}

export type GitCall = {
  folder: string | undefined
  args: string[]
  cwd?: string
}

export function setUpUpdate(
  setup: {
    template?: RepositoryTemplate
    baseline?: string | null
    changes?: string
    contents?: Record<string, string | Buffer>
    git?: Partial<RepositoryWorkflowPorts["git"]>
    answer?: (call: GitCall) => ProcessResult | undefined
    applyBatch?: (request: FileSystemBatchRequest) => FileSystemBatchResult
  } = {},
) {
  const changes = setup.changes ?? rawChange("M", "README.md")
  const contents = setup.contents ?? { "README.md": "updated" }
  const gitCalls: GitCall[] = []
  const deleted: string[] = []
  const branchFiles: PatchFile[][] = []
  const branchNames: string[] = []
  const warnings: string[] = []
  const { course, settings, handlers } = createRepoHarness({
    git: {
      getRepositoryDefaultBranchHead: async (_draft, request) =>
        request.owner === "template-org"
          ? { sha: "new-template-sha", branchName: "main" }
          : { sha: "repo-base-sha", branchName: "main" },
      resolveRepositoryCloneUrls: async (_draft, request) => ({
        resolved: request.repositoryNames.map((repositoryName) => ({
          repositoryName,
          cloneUrl: `https://x-access-token:token-1@github.com/${request.organization}/${repositoryName}.git`,
        })),
        missing: [],
      }),
      createBranch: async (_draft, request) => {
        branchFiles.push(request.files)
        branchNames.push(request.branchName)
      },
      ...setup.git,
    },
    gitCommand: {
      run: async (request) => {
        const call = { ...readGitCall(request), cwd: request.cwd }
        gitCalls.push(call)
        const answered = setup.answer?.(call)
        if (answered !== undefined) return answered
        const [command, ...rest] = call.args
        if (command === "rev-parse") return gitAnswer("new-template-sha\n")
        if (command === "diff-tree") return gitAnswer(changes)
        if (command === "cat-file") {
          const path = Object.keys(contents).find(
            (candidate) => blobOf(candidate) === rest[1],
          )
          if (path === undefined) {
            return gitAnswer(
              "",
              `fatal: Not a valid object name ${rest[1]}`,
              128,
            )
          }
          assert.equal(request.stdoutEncoding, "base64")
          return gitAnswer(Buffer.from(contents[path]).toString("base64"))
        }
        return gitAnswer("")
      },
    },
    fileSystem: {
      applyBatch: async (request) => {
        for (const operation of request.operations) {
          if (operation.kind === "delete-path") deleted.push(operation.path)
        }
        return (
          setup.applyBatch?.(request) ?? { completed: [...request.operations] }
        )
      },
    },
  })
  course.repositoryTemplate = setup.template ?? remoteTemplate
  const assignment = course.roster.assignments.find(
    (candidate) => candidate.id === "a1",
  )
  assert.ok(assignment)
  assignment.templateCommitSha =
    setup.baseline === undefined ? "old-template-sha" : setup.baseline
  const input = { course, credentials: settings, assignmentId: "a1" }
  const run = (signal?: AbortSignal) =>
    handlers["repo.update"](input, {
      signal,
      onOutput: (output) => {
        if (output.channel === "warn") warnings.push(output.message)
      },
    })
  const commands = () => gitCalls.map((call) => call.args[0])
  return {
    input,
    run,
    gitCalls,
    commands,
    deleted,
    branchFiles,
    branchNames,
    warnings,
  }
}
