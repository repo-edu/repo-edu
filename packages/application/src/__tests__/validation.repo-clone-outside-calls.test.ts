import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import type {
  FileSystemBatchRequest,
  FileSystemBatchResult,
  FileSystemEntryStatus,
  ProcessResult,
} from "@repo-edu/host-runtime-contract"
import type { RepositoryWorkflowPorts } from "../repository-workflows.js"
import {
  cloneTargetDirectory,
  planForAssignment,
} from "./helpers/repo-clone-fixture.js"
import {
  createRepoHarness,
  gitAnswer,
  gitEffect,
  hasDisposition,
  knownPortFailure,
  lostGitResult,
  readGitCall,
} from "./helpers/repo-workflow-harness.js"

type GitCall = { folder: string | undefined; args: string[] }

function setUpClone(
  setup: {
    git?: Partial<RepositoryWorkflowPorts["git"]>
    existing?: FileSystemEntryStatus["kind"]
    inspect?: () => Promise<FileSystemEntryStatus[]>
    answer?: (call: GitCall) => ProcessResult | undefined
    applyBatch?: (
      request: FileSystemBatchRequest,
    ) => FileSystemBatchResult | undefined
  } = {},
) {
  const gitCalls: GitCall[] = []
  const deleted: string[] = []
  const moved: string[] = []
  const warnings: string[] = []
  const { course, settings, handlers } = createRepoHarness({
    git: {
      resolveRepositoryCloneUrls: async (_draft, request) => ({
        resolved: request.repositoryNames.map((repositoryName) => ({
          repositoryName,
          cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
        })),
        missing: [],
      }),
      ...setup.git,
    },
    gitCommand: {
      run: async (request) => {
        const call = readGitCall(request)
        gitCalls.push(call)
        return setup.answer?.(call) ?? gitAnswer("")
      },
    },
    fileSystem: {
      inspect:
        setup.inspect ??
        (async (request) =>
          request.paths.map((path) => ({
            path,
            kind: setup.existing ?? ("missing" as const),
          }))),
      applyBatch: async (request) => {
        for (const operation of request.operations) {
          if (operation.kind === "delete-path") deleted.push(operation.path)
          if (operation.kind === "move-directory")
            moved.push(operation.destinationPath)
        }
        return (
          setup.applyBatch?.(request) ?? { completed: [...request.operations] }
        )
      },
    },
  })
  const run = () =>
    handlers["repo.clone"](
      {
        course,
        credentials: settings,
        assignmentId: "a1",
        template: null,
        targetDirectory: cloneTargetDirectory,
        directoryLayout: "flat",
      },
      {
        onOutput: (output) => {
          if (output.channel === "warn") warnings.push(output.message)
        },
      },
    )
  const planned = planForAssignment(course, "a1").groups.length
  const pulledFolders = () =>
    gitCalls
      .filter((call) => call.args[0] === "pull")
      .map((call) => call.folder ?? "")
  return {
    run,
    planned,
    gitCalls,
    pulledFolders,
    deleted,
    moved,
    warnings,
  }
}

function refusalIssues(error: unknown): string[] {
  assert.ok(error instanceof CommandOutcomeError)
  assert.equal(error.outcome.disposition, "refused")
  if (error.outcome.disposition !== "refused") return []
  const failure = error.outcome.error
  return failure.type === "validation"
    ? failure.issues.map((issue) => ("message" in issue ? issue.message : ""))
    : []
}

describe("repo.clone answers every outside call", () => {
  it("admits an existing folder only at the top of its own work tree", async () => {
    const top = setUpClone({
      existing: "directory",
      answer: (call) =>
        call.args[0] === "rev-parse" ? gitAnswer("true\n\n") : undefined,
    })

    const result = await top.run()

    assert.equal(result.repositoriesCloned, 0)
    assert.equal(result.repositoriesFailed, 0)
    assert.deepEqual(
      top.gitCalls.map((call) => call.args),
      Array.from({ length: top.planned }, () => [
        "rev-parse",
        "--is-inside-work-tree",
        "--show-prefix",
      ]),
    )
    assert.ok(
      top.gitCalls.every((call) =>
        call.folder?.startsWith(cloneTargetDirectory),
      ),
    )

    const cases: Array<{
      answer: () => ProcessResult
      detail: string
    }> = [
      {
        answer: () => gitAnswer("true\nnested/\n"),
        detail: "Git reads it as folder 'nested/' of an enclosing repository.",
      },
      {
        answer: () => gitAnswer("true\n\nTeam/\n"),
        detail: "Git reads it as folder '\nTeam/' of an enclosing repository.",
      },
      {
        answer: () => gitAnswer("false\n\n"),
        detail: "Git finds no work tree there.",
      },
      {
        answer: () =>
          gitAnswer("", "fatal: not a git repository (or any parent)", 128),
        detail: "fatal: not a git repository (or any parent)",
      },
      {
        answer: () => {
          throw lostGitResult()
        },
        detail: "git rev-parse lost its result",
      },
    ]
    for (const { answer, detail } of cases) {
      const clone = setUpClone({
        existing: "directory",
        answer: (call) => (call.args[0] === "rev-parse" ? answer() : undefined),
      })

      await assert.rejects(clone.run(), (error: unknown) => {
        const issues = refusalIssues(error)
        assert.equal(issues.length, clone.planned)
        assert.ok(issues.every((issue) => issue.includes(detail)))
        return true
      })
      assert.equal(
        clone.gitCalls.some((call) => call.args[0] === "init"),
        false,
      )
    }
  })

  it("removes the temporary checkout when publication fails", async () => {
    const clone = setUpClone({
      applyBatch: (request) => {
        if (request.operations[0]?.kind === "move-directory")
          throw knownPortFailure("Destination path already exists.")
        return undefined
      },
    })

    await assert.rejects(
      clone.run(),
      hasDisposition("completed", "Destination path already exists."),
    )
    assert.equal(clone.moved.length, clone.planned)
    assert.ok(clone.pulledFolders().length > 0)
    for (const folder of clone.pulledFolders()) {
      assert.equal(clone.deleted.filter((path) => path === folder).length, 2)
    }
  })

  it("keeps a temporary checkout whose pull lost its result", async () => {
    const clone = setUpClone({
      answer: (call) => {
        if (call.args[0] === "pull") throw lostGitResult()
        return undefined
      },
    })

    await assert.rejects(clone.run(), hasDisposition("uncertain"))
    assert.ok(clone.pulledFolders().length > 0)
    for (const folder of clone.pulledFolders()) {
      assert.equal(clone.deleted.filter((path) => path === folder).length, 1)
    }
  })

  it("counts a clone whose remote cannot be added as failed", async () => {
    const clone = setUpClone({
      answer: (call) =>
        call.args[0] === "remote"
          ? gitAnswer("", "error: remote origin already exists.", 3)
          : undefined,
    })

    const result = await clone.run()

    assert.equal(result.repositoriesCloned, 0)
    assert.equal(result.repositoriesFailed, clone.planned)
    assert.deepEqual(clone.moved, [])
    assert.equal(clone.warnings.length, clone.planned)
    assert.ok(
      clone.warnings.every((warning) =>
        warning.includes("error: remote origin already exists."),
      ),
    )
  })

  it("answers a clone URL lookup the Git server refuses or stops, and counts missing repositories as failed", async () => {
    for (const disposition of ["completed", "stopped"] as const) {
      const clone = setUpClone({
        git: {
          resolveRepositoryCloneUrls: async () => {
            throw gitEffect(disposition, "GET /repos answered 500")
          },
        },
      })

      await assert.rejects(clone.run(), hasDisposition(disposition))
    }

    const clone = setUpClone({
      git: {
        resolveRepositoryCloneUrls: async (_draft, request) => ({
          resolved: [],
          missing: request.repositoryNames,
        }),
      },
    })

    const result = await clone.run()

    assert.equal(result.repositoriesCloned, 0)
    assert.equal(result.repositoriesFailed, clone.planned)
    assert.deepEqual(clone.gitCalls, [])
  })

  it("counts a clone as failed when its temporary checkout cannot be prepared", async () => {
    const clone = setUpClone({
      applyBatch: (request) => {
        if (request.operations[0]?.kind === "delete-path")
          throw knownPortFailure("EBUSY: resource busy")
        return undefined
      },
    })

    const result = await clone.run()

    assert.equal(result.repositoriesCloned, 0)
    assert.equal(result.repositoriesFailed, clone.planned)
    assert.deepEqual(clone.gitCalls, [])
    assert.deepEqual(clone.moved, [])
    assert.equal(clone.warnings.length, clone.planned)
    assert.ok(
      clone.warnings.every((warning) =>
        warning.startsWith("Could not remove the temporary folder"),
      ),
    )
  })

  it("does not delete a checkout after publishing it", async () => {
    const clone = setUpClone()

    const result = await clone.run()

    assert.equal(result.repositoriesCloned, clone.planned)
    assert.equal(result.repositoriesFailed, 0)
    assert.equal(clone.moved.length, clone.planned)
    assert.equal(clone.warnings.length, 0)
    for (const folder of clone.pulledFolders()) {
      assert.equal(clone.deleted.filter((path) => path === folder).length, 1)
    }
  })

  it("passes on a target folder the host cannot inspect or create", async () => {
    const inspected = setUpClone({
      inspect: async () => {
        throw knownPortFailure("EACCES: permission denied")
      },
    })
    await assert.rejects(inspected.run(), hasDisposition("completed"))

    const created = setUpClone({
      applyBatch: (request) => {
        if (request.operations[0]?.kind === "ensure-directory")
          throw knownPortFailure("EACCES: permission denied")
        return undefined
      },
    })
    await assert.rejects(created.run(), hasDisposition("completed"))
    assert.deepEqual(created.gitCalls, [])
  })
})
