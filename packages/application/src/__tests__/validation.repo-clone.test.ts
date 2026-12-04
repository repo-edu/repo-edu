import assert from "node:assert/strict"
import { join } from "node:path"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import {
  cloneTargetDirectory,
  planForAssignment,
} from "./helpers/repo-clone-fixture.js"
import {
  createRepoHarness,
  readGitCall,
} from "./helpers/repo-workflow-harness.js"

describe("application repository clone workflow helpers", () => {
  it("clones repositories from assignment planning output", async () => {
    const cloneCommands: string[][] = []
    const batchOperations: Array<Array<Record<string, string>>> = []
    let requestedRepositoryNames: string[] = []

    const { course, settings, handlers } = createRepoHarness({
      git: {
        resolveRepositoryCloneUrls: async (_draft, request) => {
          requestedRepositoryNames = request.repositoryNames
          return {
            resolved: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
            })),
            missing: [],
          }
        },
      },
      gitCommand: {
        run: async (request) => {
          cloneCommands.push(readGitCall(request).args)
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "",
          }
        },
      },
      fileSystem: {
        inspect: async (request) =>
          request.paths.map((path) => ({ path, kind: "missing" as const })),
        applyBatch: async (request) => {
          batchOperations.push(
            request.operations as Array<Record<string, string>>,
          )
          return { completed: [] }
        },
      },
    })
    const cloneResult = await handlers["repo.clone"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: null,
      targetDirectory: cloneTargetDirectory,
      directoryLayout: "flat",
    })
    const plan = planForAssignment(course, "a1")
    const plannedRepositoryNames = plan.groups.map((group) => group.repoName)
    const plannedRepositorySet = new Set(plannedRepositoryNames)

    assert.equal(cloneResult.repositoriesPlanned, plan.groups.length)
    assert.equal(cloneResult.repositoriesCloned, plan.groups.length)
    assert.equal(cloneResult.repositoriesFailed, 0)

    assert.deepStrictEqual(
      new Set(requestedRepositoryNames),
      plannedRepositorySet,
    )
    assert.equal(
      cloneCommands.filter((args) => args[0] === "init").length,
      plan.groups.length,
    )
    assert.equal(
      cloneCommands.filter((args) => args[0] === "pull").length,
      plan.groups.length,
    )
    assert.equal(
      cloneCommands.filter((args) => args[0] === "remote").length,
      plan.groups.length,
    )

    const moveOperations = batchOperations.flat().filter((operation) => {
      return operation.kind === "move-directory"
    })
    assert.equal(moveOperations.length, plan.groups.length)
    assert.deepStrictEqual(
      new Set(moveOperations.map((operation) => operation.destinationPath)),
      new Set(
        plannedRepositoryNames.map((repository) =>
          join(cloneTargetDirectory, repository),
        ),
      ),
    )
  })

  it("treats empty remote repositories as successful clones", async () => {
    const cloneCommands: string[][] = []
    let requestedRepositoryNames: string[] = []

    const { course, settings, handlers } = createRepoHarness({
      git: {
        resolveRepositoryCloneUrls: async (_draft, request) => {
          requestedRepositoryNames = request.repositoryNames
          return {
            resolved: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
            })),
            missing: [],
          }
        },
      },
      gitCommand: {
        run: async (request) => {
          cloneCommands.push(readGitCall(request).args)
          if (readGitCall(request).args[0] === "pull") {
            return {
              exitCode: 1,
              signal: null,
              stdout: "",
              stderr: "fatal: couldn't find remote ref HEAD",
            }
          }
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "",
          }
        },
      },
      fileSystem: {
        inspect: async (request) =>
          request.paths.map((path) => ({ path, kind: "missing" as const })),
      },
    })
    const cloneResult = await handlers["repo.clone"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: null,
      targetDirectory: cloneTargetDirectory,
      directoryLayout: "flat",
    })
    const plan = planForAssignment(course, "a1")
    const plannedRepositorySet = new Set(
      plan.groups.map((group) => group.repoName),
    )

    assert.equal(cloneResult.repositoriesPlanned, plan.groups.length)
    assert.equal(cloneResult.repositoriesCloned, plan.groups.length)
    assert.equal(cloneResult.repositoriesFailed, 0)
    assert.deepStrictEqual(
      new Set(requestedRepositoryNames),
      plannedRepositorySet,
    )
    assert.equal(
      cloneCommands.filter((args) => args[0] === "remote").length,
      plan.groups.length,
    )
  })

  it("records adopted clones under their groups and re-records nothing already recorded", async () => {
    for (const recorded of [false, true]) {
      const { course, settings, handlers } = createRepoHarness({
        git: {
          resolveRepositoryCloneUrls: async (_draft, request) => ({
            resolved: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
            })),
            missing: [],
          }),
        },
        fileSystem: {
          inspect: async (request) =>
            request.paths.map((path) => ({ path, kind: "missing" as const })),
        },
      })
      const plan = planForAssignment(course, "a1")
      const records = Object.fromEntries(
        plan.groups.map((group) => [group.groupId, group.repoName]),
      )
      if (recorded) {
        const assignment = course.roster.assignments.find(
          (item) => item.id === "a1",
        )
        assert.ok(assignment)
        assignment.repositories = { ...records }
      }

      const cloneResult = await handlers["repo.clone"]({
        course,
        credentials: settings,
        assignmentId: "a1",
        template: null,
        targetDirectory: cloneTargetDirectory,
        directoryLayout: "flat",
      })

      assert.equal(cloneResult.repositoriesCloned, plan.groups.length)
      assert.deepStrictEqual(
        cloneResult.recordedRepositories,
        recorded ? {} : { a1: records },
      )
    }
  })

  it("places each clone in its group's folder under the by-team layout", async () => {
    const moved: string[] = []
    const { course, settings, handlers } = createRepoHarness({
      git: {
        resolveRepositoryCloneUrls: async (_draft, request) => ({
          resolved: request.repositoryNames.map((repositoryName) => ({
            repositoryName,
            cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
          })),
          missing: [],
        }),
      },
      fileSystem: {
        inspect: async (request) =>
          request.paths.map((path) => ({ path, kind: "missing" as const })),
        applyBatch: async (request) => {
          for (const operation of request.operations) {
            if (operation.kind === "move-directory")
              moved.push(operation.destinationPath)
          }
          return { completed: [...request.operations] }
        },
      },
    })
    const plan = planForAssignment(course, "a1")

    const cloneResult = await handlers["repo.clone"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: null,
      targetDirectory: cloneTargetDirectory,
      directoryLayout: "by-team",
    })

    assert.equal(cloneResult.repositoriesCloned, plan.groups.length)
    assert.deepStrictEqual(
      moved.sort(),
      plan.groups
        .map((group) =>
          join(cloneTargetDirectory, group.groupName, group.repoName),
        )
        .sort(),
    )
  })

  it("errors when clone target clashes with non-git directories", async () => {
    let requestedRepositoryNames: string[] = []
    const { course, settings, handlers } = createRepoHarness({
      git: {
        resolveRepositoryCloneUrls: async (_draft, request) => {
          requestedRepositoryNames = request.repositoryNames
          return {
            resolved: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
            })),
            missing: [],
          }
        },
      },
      gitCommand: {
        run: async (request) => {
          if (readGitCall(request).args[0] === "rev-parse") {
            return {
              exitCode: 1,
              signal: null,
              stdout: "",
              stderr: "fatal: not a git repository",
            }
          }
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "",
          }
        },
      },
      fileSystem: {
        inspect: async (request) =>
          request.paths.map((path) => ({ path, kind: "directory" as const })),
      },
    })
    await assert.rejects(
      async () =>
        handlers["repo.clone"]({
          course,
          credentials: settings,
          assignmentId: "a1",
          template: null,
          targetDirectory: cloneTargetDirectory,
          directoryLayout: "flat",
        }),
      (error: unknown) => {
        assert.ok(error instanceof CommandOutcomeError)
        assert.equal(error.outcome.disposition, "refused")
        if (error.outcome.disposition !== "refused") return false
        error = error.outcome.error
        const appError = error as { type?: string; message?: string }
        const plan = planForAssignment(course, "a1")
        assert.equal(appError.type, "validation", "expected validation error")
        assert.deepStrictEqual(
          new Set(requestedRepositoryNames),
          new Set(plan.groups.map((group) => group.repoName)),
        )
        assert.match(
          appError.message ?? "",
          /non-git entries/,
          "expected non-git clash message",
        )
        return true
      },
    )
  })

  it("does not move into final destination when clone pull fails", async () => {
    const cloneCommands: string[][] = []
    const batchOperations: Array<Array<Record<string, string>>> = []
    let requestedRepositoryNames: string[] = []

    const { course, settings, handlers } = createRepoHarness({
      git: {
        resolveRepositoryCloneUrls: async (_draft, request) => {
          requestedRepositoryNames = request.repositoryNames
          return {
            resolved: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
            })),
            missing: [],
          }
        },
      },
      gitCommand: {
        run: async (request) => {
          cloneCommands.push(readGitCall(request).args)
          if (readGitCall(request).args[0] === "pull") {
            return {
              exitCode: 1,
              signal: null,
              stdout: "",
              stderr: "fatal: authentication failed",
            }
          }
          return {
            exitCode: 0,
            signal: null,
            stdout: "",
            stderr: "",
          }
        },
      },
      fileSystem: {
        inspect: async (request) =>
          request.paths.map((path) => ({ path, kind: "missing" as const })),
        applyBatch: async (request) => {
          batchOperations.push(
            request.operations as Array<Record<string, string>>,
          )
          return { completed: [] }
        },
      },
    })
    const cloneResult = await handlers["repo.clone"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: null,
      targetDirectory: cloneTargetDirectory,
      directoryLayout: "flat",
    })
    const plan = planForAssignment(course, "a1")

    assert.equal(cloneResult.repositoriesPlanned, plan.groups.length)
    assert.equal(cloneResult.repositoriesCloned, 0)
    assert.equal(cloneResult.repositoriesFailed, plan.groups.length)
    assert.equal(
      cloneCommands.filter((args) => args[0] === "init").length,
      plan.groups.length,
    )
    assert.equal(
      cloneCommands.filter((args) => args[0] === "pull").length,
      plan.groups.length,
    )
    assert.equal(cloneCommands.filter((args) => args[0] === "remote").length, 0)
    const moveOperations = batchOperations.flat().filter((operation) => {
      return operation.kind === "move-directory"
    })
    assert.deepStrictEqual(moveOperations, [])
    assert.deepStrictEqual(
      new Set(requestedRepositoryNames),
      new Set(plan.groups.map((group) => group.repoName)),
    )
  })

  it("removes partial checkouts after Cancel stops their clones", async () => {
    const controller = new AbortController()
    const deletedPaths: string[] = []
    const pullPaths: string[] = []
    const { course, settings, handlers } = createRepoHarness({
      git: {
        resolveRepositoryCloneUrls: async (_draft, request) => ({
          resolved: request.repositoryNames.map((repositoryName) => ({
            repositoryName,
            cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
          })),
          missing: [],
        }),
      },
      gitCommand: {
        run: async (request) => {
          if (readGitCall(request).args[0] === "pull") {
            pullPaths.push(readGitCall(request).folder ?? "")
            controller.abort()
            throw new CommandOutcomeError({
              disposition: "stopped",
              result: null,
            })
          }
          return { exitCode: 0, signal: null, stdout: "", stderr: "" }
        },
      },
      fileSystem: {
        inspect: async (request) =>
          request.paths.map((path) => ({ path, kind: "missing" as const })),
        // Like the real port, an aborted signal refuses the whole batch.
        applyBatch: async (request) => {
          if (request.signal?.aborted)
            throw new CommandOutcomeError({
              disposition: "stopped",
              result: null,
            })
          for (const operation of request.operations) {
            if (operation.kind === "delete-path")
              deletedPaths.push(operation.path)
          }
          return { completed: [...request.operations] }
        },
      },
    })

    await assert.rejects(
      handlers["repo.clone"](
        {
          course,
          credentials: settings,
          assignmentId: "a1",
          template: null,
          targetDirectory: cloneTargetDirectory,
          directoryLayout: "flat",
        },
        { signal: controller.signal },
      ),
      (error: unknown) =>
        error instanceof CommandOutcomeError &&
        error.outcome.disposition === "stopped",
    )
    assert.equal(pullPaths.length > 0, true)
    for (const path of pullPaths) {
      assert.equal(deletedPaths.filter((deleted) => deleted === path).length, 2)
    }
  })

  it("rejects relative target directories", async () => {
    const { course, settings, handlers } = createRepoHarness()

    await assert.rejects(
      async () =>
        handlers["repo.clone"]({
          course,
          credentials: settings,
          assignmentId: "a1",
          template: null,
          targetDirectory: "./repos",
          directoryLayout: "flat",
        }),
      (error: unknown) => {
        assert.ok(error instanceof CommandOutcomeError)
        assert.equal(error.outcome.disposition, "refused")
        if (error.outcome.disposition !== "refused") return false
        error = error.outcome.error
        const appError = error as {
          type?: string
          message?: string
          issues?: Array<{ path?: string }>
        }
        assert.equal(appError.type, "validation")
        assert.match(appError.message ?? "", /absolute target directory/i)
        assert.equal(appError.issues?.[0]?.path, "targetDirectory")
        return true
      },
    )
  })

  it("rejects planned repositories that normalize to the same clone path", async () => {
    let providerCalls = 0
    const { course, settings, handlers } = createRepoHarness({
      git: {
        resolveRepositoryCloneUrls: async () => {
          providerCalls += 1
          return { resolved: [], missing: [] }
        },
      },
    })
    const assignment = course.roster.assignments.find(
      (candidate) => candidate.id === "a1",
    )
    assert.ok(assignment)
    const groupSet = course.roster.groupSets.find(
      (candidate) => candidate.id === assignment.groupSetId,
    )
    assert.ok(groupSet)
    assert.equal(groupSet.nameMode, "named")
    if (groupSet.nameMode !== "named") {
      throw new Error("Expected assignment a1 to use a named group set.")
    }
    const [firstGroupId, secondGroupId] = groupSet.groupIds
    assert.ok(firstGroupId)
    assert.ok(secondGroupId)
    assignment.repositories[firstGroupId] = "CON"
    assignment.repositories[secondGroupId] = "CON_"

    await assert.rejects(
      async () =>
        handlers["repo.clone"]({
          course,
          credentials: settings,
          assignmentId: "a1",
          template: null,
          targetDirectory: cloneTargetDirectory,
          directoryLayout: "flat",
        }),
      (error: unknown) => {
        assert.ok(error instanceof CommandOutcomeError)
        assert.equal(error.outcome.disposition, "refused")
        if (error.outcome.disposition !== "refused") return false
        error = error.outcome.error
        const appError = error as {
          type?: string
          message?: string
          issues?: Array<{ path?: string; message?: string }>
        }
        assert.equal(appError.type, "validation")
        assert.match(appError.message ?? "", /colliding local paths/i)
        assert.equal(appError.issues?.[0]?.path, "targetDirectory")
        assert.match(appError.issues?.[0]?.message ?? "", /CON_/)
        return true
      },
    )
    assert.equal(providerCalls, 0)
  })
})
