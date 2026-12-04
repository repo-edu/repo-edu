import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import type { RepositoryTemplate } from "@repo-edu/domain/types"
import type {
  FileSystemBatchRequest,
  FileSystemBatchResult,
  ProcessResult,
} from "@repo-edu/host-runtime-contract"
import { composeCourseCommandTransition } from "../course-command-transition.js"
import type { RepositoryWorkflowPorts } from "../repository-workflows.js"
import {
  createRepoHarness,
  gitAnswer,
  gitEffect,
  hasDisposition,
  knownPortFailure,
  localTemplate,
  lostGitResult,
  readGitCall,
  remoteTemplate,
  templateCheckoutPath,
} from "./helpers/repo-workflow-harness.js"

type GitCall = { folder: string | undefined; args: string[]; cwd?: string }

function setUpCreate(
  setup: {
    template?: RepositoryTemplate | null
    git?: Partial<RepositoryWorkflowPorts["git"]>
    answer?: (call: GitCall) => ProcessResult | undefined
    applyBatch?: (request: FileSystemBatchRequest) => FileSystemBatchResult
    createTempDirectory?: () => Promise<string>
  } = {},
) {
  const gitCalls: GitCall[] = []
  const deleted: string[] = []
  const warnings: string[] = []
  const teams: string[] = []
  const { course, settings, handlers } = createRepoHarness({
    git: {
      resolveRepositoryCloneUrls: async (_draft, request) => ({
        resolved: request.repositoryNames.map((repositoryName) => ({
          repositoryName,
          cloneUrl: `https://x-access-token:token-1@github.com/${request.organization}/${repositoryName}.git`,
        })),
        missing: [],
      }),
      createTeam: async (_draft, request) => {
        teams.push(request.groupId)
        return {
          created: true,
          teamSlug: request.groupId,
          membersAdded: request.memberUsernames,
          membersNotFound: [],
        }
      },
      ...setup.git,
    },
    gitCommand: {
      run: async (request) => {
        const call = { ...readGitCall(request), cwd: request.cwd }
        gitCalls.push(call)
        const answered = setup.answer?.(call)
        if (answered !== undefined) return answered
        if (call.args[0] === "rev-parse") return gitAnswer("abc1234\n")
        if (call.args[0] === "symbolic-ref") return gitAnswer("main\n")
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
      createTempDirectory: setup.createTempDirectory,
    },
  })
  const run = (courseInput = course) =>
    handlers["repo.create"](
      {
        course: courseInput,
        credentials: settings,
        assignmentId: "a1",
        template:
          setup.template === undefined ? remoteTemplate : setup.template,
      },
      {
        onOutput: (output) => {
          if (output.channel === "warn") warnings.push(output.message)
        },
      },
    )
  const pushes = () => gitCalls.filter((call) => call.args[0] === "push")
  return { course, settings, run, gitCalls, pushes, deleted, warnings, teams }
}

describe("repo.create answers every outside call", () => {
  it("pushes a remote template from one temporary clone and removes the clone", async () => {
    const create = setUpCreate()

    const result = await create.run()

    const clone = create.gitCalls.find((call) => call.args[0] === "clone")
    assert.deepEqual(clone?.args, [
      "clone",
      "--single-branch",
      "https://x-access-token:token-1@github.com/template-org/course-template.git",
      templateCheckoutPath,
    ])
    assert.equal(create.pushes().length, result.repositoriesCreated)
    assert.ok(
      create.pushes().every((call) => call.folder === templateCheckoutPath),
    )
    assert.equal(result.templateCommitShas.a1, "abc1234")
    assert.deepEqual(create.deleted, [templateCheckoutPath])
  })

  it("warns and pushes nothing when a remote template cannot be cloned", async () => {
    const cases = [
      {
        setup: {
          git: {
            resolveRepositoryCloneUrls: async () => ({
              resolved: [],
              missing: ["course-template"],
            }),
          },
        },
        detail:
          "the Git server has no repository 'template-org/course-template'.",
      },
      {
        setup: {
          answer: (call: GitCall) =>
            call.args[0] === "clone"
              ? gitAnswer("", "fatal: repository not found", 128)
              : undefined,
        },
        detail: "fatal: repository not found",
      },
    ]
    for (const { setup, detail } of cases) {
      const create = setUpCreate(setup)

      const result = await create.run()

      assert.deepEqual(create.warnings, [
        `Could not clone template 'template-org/course-template (private)': ${detail}`,
      ])
      assert.deepEqual(create.pushes(), [])
      assert.deepEqual(result.templateCommitShas, {})
      assert.ok(create.teams.length > 0)
      assert.deepEqual(create.deleted, [templateCheckoutPath])
    }
  })

  it("keeps the temporary clone when the clone or a push loses its result", async () => {
    for (const command of ["clone", "push"]) {
      const create = setUpCreate({
        answer: (call) => {
          if (call.args[0] === command) throw lostGitResult()
          return undefined
        },
      })

      await assert.rejects(create.run(), hasDisposition("uncertain"))
      assert.deepEqual(create.deleted, [])
    }
  })

  it("removes the temporary clone after a known failure or a stop", async () => {
    const cases = [
      {
        setup: {
          git: {
            resolveRepositoryCloneUrls: async () => {
              throw gitEffect("completed", "GET /repos answered 500")
            },
          },
        },
        disposition: "completed" as const,
      },
      {
        setup: {
          answer: (call: GitCall) => {
            if (call.args[0] === "push")
              throw new CommandOutcomeError({
                disposition: "stopped",
                result: null,
              })
            return undefined
          },
        },
        disposition: "stopped" as const,
      },
    ]
    for (const { setup, disposition } of cases) {
      const create = setUpCreate(setup)

      await assert.rejects(create.run(), hasDisposition(disposition))
      assert.deepEqual(create.deleted, [templateCheckoutPath])
    }
  })

  it("answers an adopted repository head read the Git server refuses or stops", async () => {
    for (const disposition of ["completed", "stopped"] as const) {
      const create = setUpCreate({
        git: {
          createRepositories: async (_draft, request) => ({
            created: [],
            alreadyExisted: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
              cloneUrl: `https://x-access-token:token@github.com/repo-edu/${repositoryName}.git`,
            })),
            failed: [],
          }),
          getRepositoryDefaultBranchHead: async () => {
            throw gitEffect(disposition, "GET /repos answered 500")
          },
        },
      })

      await assert.rejects(create.run(), hasDisposition(disposition))
      assert.deepEqual(create.gitCalls, [])
    }
  })

  it("keeps an existing baseline on a no-push rerun and seeds a missing one", async () => {
    for (const existingBaseline of ["old-template-sha", undefined] as const) {
      const create = setUpCreate({
        git: {
          createRepositories: async (_draft, request) => ({
            created: [],
            alreadyExisted: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
              cloneUrl: `https://x-access-token:token@github.com/repo-edu/${repositoryName}.git`,
            })),
            failed: [],
          }),
          getRepositoryDefaultBranchHead: async () => ({
            sha: "student-sha",
            branchName: "main",
          }),
        },
      })
      const assignment = create.course.roster.assignments.find(
        (item) => item.id === "a1",
      )
      assert.ok(assignment)
      assignment.templateCommitSha = existingBaseline

      const result = await create.run()
      const nextCourse = composeCourseCommandTransition(
        "repo.create",
        {
          course: create.course,
          credentials: create.settings,
          assignmentId: "a1",
          template: remoteTemplate,
        },
        result,
      )
      const nextAssignment = nextCourse.roster.assignments.find(
        (item) => item.id === "a1",
      )

      assert.deepEqual(create.pushes(), [])
      assert.deepEqual(
        result.templateCommitShas,
        existingBaseline === undefined ? { a1: "abc1234" } : {},
      )
      assert.equal(
        nextAssignment?.templateCommitSha,
        existingBaseline ?? "abc1234",
      )
      assert.equal(
        create.gitCalls.some((call) => call.args[0] === "clone"),
        existingBaseline === undefined,
      )
    }
  })

  it("keeps the stored baseline when a mixed rerun pushes one new repository", async () => {
    let firstRepositoryName: string | undefined
    const create = setUpCreate({
      git: {
        createRepositories: async (_draft, request) => {
          firstRepositoryName = request.repositoryNames[0]
          const repositories = request.repositoryNames.map(
            (repositoryName) => ({
              repositoryName,
              repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
              cloneUrl: `https://x-access-token:token@github.com/repo-edu/${repositoryName}.git`,
            }),
          )
          return {
            created: repositories.slice(0, 1),
            alreadyExisted: repositories.slice(1),
            failed: [],
          }
        },
        getRepositoryDefaultBranchHead: async () => ({
          sha: "student-sha",
          branchName: "main",
        }),
      },
    })
    const assignment = create.course.roster.assignments.find(
      (item) => item.id === "a1",
    )
    assert.ok(assignment)
    assignment.templateCommitSha = "old-template-sha"

    const result = await create.run()
    const nextCourse = composeCourseCommandTransition(
      "repo.create",
      {
        course: create.course,
        credentials: create.settings,
        assignmentId: "a1",
        template: remoteTemplate,
      },
      result,
    )
    const nextAssignment = nextCourse.roster.assignments.find(
      (item) => item.id === "a1",
    )

    assert.equal(create.pushes().length, 1)
    assert.ok(firstRepositoryName)
    assert.ok(create.pushes()[0]?.args[1]?.includes(firstRepositoryName))
    assert.deepEqual(result.templateCommitShas, {})
    assert.equal(nextAssignment?.templateCommitSha, "old-template-sha")
  })

  it("keeps the earliest safe baseline across refused pushes and later template heads", async () => {
    for (const initialBaseline of ["old-template-sha", undefined] as const) {
      for (const refusal of ["partial", "complete"] as const) {
        let createAttempt = 0
        let firstAttemptPushes = 0
        const populatedRepositoryNames = new Set<string>()
        const refusedRepositoryNames = new Set<string>()
        const pushNamesByAttempt: string[][] = [[], []]
        const create = setUpCreate({
          git: {
            createRepositories: async (_draft, request) => {
              createAttempt += 1
              const repositories = request.repositoryNames.map(
                (repositoryName) => ({
                  repositoryName,
                  repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
                  cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
                }),
              )
              return createAttempt === 1
                ? { created: repositories, alreadyExisted: [], failed: [] }
                : { created: [], alreadyExisted: repositories, failed: [] }
            },
            getRepositoryDefaultBranchHead: async (_draft, request) =>
              populatedRepositoryNames.has(request.repositoryName)
                ? { sha: "student-sha", branchName: "main" }
                : null,
          },
          answer: (call) => {
            if (call.args[0] === "rev-parse") {
              return gitAnswer(`template-${createAttempt}\n`)
            }
            if (call.args[0] !== "push") return undefined
            const repositoryName = call.args[1]
              ?.split("/")
              .at(-1)
              ?.replace(/\.git$/, "")
            assert.ok(repositoryName)
            pushNamesByAttempt[createAttempt - 1]?.push(repositoryName)
            if (createAttempt === 1) {
              firstAttemptPushes += 1
              if (refusal === "complete" || firstAttemptPushes === 1) {
                refusedRepositoryNames.add(repositoryName)
                return gitAnswer("", "remote: Permission denied", 1)
              }
            }
            populatedRepositoryNames.add(repositoryName)
            return gitAnswer("")
          },
        })
        const initialAssignment = create.course.roster.assignments.find(
          (assignment) => assignment.id === "a1",
        )
        assert.ok(initialAssignment)
        if (initialBaseline === undefined) {
          delete initialAssignment.templateCommitSha
        } else {
          initialAssignment.templateCommitSha = initialBaseline
        }

        const firstResult = await create.run()
        const firstCourse = composeCourseCommandTransition(
          "repo.create",
          {
            course: create.course,
            credentials: create.settings,
            assignmentId: "a1",
            template: remoteTemplate,
          },
          firstResult,
        )
        const firstAssignment = firstCourse.roster.assignments.find(
          (assignment) => assignment.id === "a1",
        )
        const firstBaseline =
          initialBaseline ?? (refusal === "partial" ? "template-1" : undefined)
        assert.deepEqual(
          firstResult.templateCommitShas,
          initialBaseline === undefined && refusal === "partial"
            ? { a1: "template-1" }
            : {},
        )
        assert.equal(firstAssignment?.templateCommitSha, firstBaseline)
        assert.equal(
          create.warnings.filter((warning) =>
            warning.includes("remote: Permission denied"),
          ).length,
          refusal === "partial" ? 1 : firstResult.repositoriesCreated,
        )

        const secondResult = await create.run(firstCourse)
        const secondCourse = composeCourseCommandTransition(
          "repo.create",
          {
            course: firstCourse,
            credentials: create.settings,
            assignmentId: "a1",
            template: remoteTemplate,
          },
          secondResult,
        )
        const secondAssignment = secondCourse.roster.assignments.find(
          (assignment) => assignment.id === "a1",
        )
        assert.deepEqual(new Set(pushNamesByAttempt[1]), refusedRepositoryNames)
        assert.deepEqual(
          secondResult.templateCommitShas,
          refusal === "complete" ? { a1: "template-2" } : {},
        )
        assert.equal(
          secondAssignment?.templateCommitSha,
          refusal === "complete" ? "template-2" : firstBaseline,
        )
      }
    }
  })

  it("names a missing local template folder and goes on with the teams", async () => {
    const create = setUpCreate({
      template: localTemplate,
      answer: (call) =>
        call.folder === "/course-template"
          ? gitAnswer(
              "",
              "fatal: cannot change to '/course-template': No such file or directory",
              128,
            )
          : undefined,
    })

    const result = await create.run()

    assert.deepEqual(create.warnings, [
      "Template 'local:/course-template (private)' has no readable commit on a branch to push: fatal: cannot change to '/course-template': No such file or directory",
    ])
    assert.deepEqual(create.pushes(), [])
    assert.deepEqual(result.templateCommitShas, {})
    assert.ok(create.teams.length > 0)
    assert.ok(create.gitCalls.every((call) => call.cwd === undefined))
    assert.deepEqual(create.deleted, [])
  })

  it("warns when the temporary clone cannot be removed", async () => {
    const create = setUpCreate({
      applyBatch: () => {
        throw knownPortFailure("EBUSY: resource busy")
      },
    })

    const result = await create.run()

    assert.equal(result.templateCommitShas.a1, "abc1234")
    assert.deepEqual(create.warnings, [
      `Could not remove the temporary folder '${templateCheckoutPath}': EBUSY: resource busy`,
    ])
  })

  it("passes on a temporary folder the host cannot create", async () => {
    const create = setUpCreate({
      createTempDirectory: async () => {
        throw knownPortFailure("ENOSPC: no space left on device")
      },
    })

    await assert.rejects(
      create.run(),
      hasDisposition("completed", "ENOSPC: no space left on device"),
    )
    assert.equal(create.gitCalls.length, 0)
  })

  it("answers a repository create the Git server refuses, stops or fails for every repository", async () => {
    const cases = [
      {
        createRepositories: async () => {
          throw gitEffect("completed", "POST /orgs/repo-edu/repos answered 403")
        },
        disposition: "completed" as const,
        message: "answered 403",
      },
      {
        createRepositories: async () => {
          throw gitEffect("stopped", "Operation cancelled.")
        },
        disposition: "stopped" as const,
        message: undefined,
      },
      {
        createRepositories: async (
          _draft: unknown,
          request: { repositoryNames: string[] },
        ) => ({
          created: [],
          alreadyExisted: [],
          failed: request.repositoryNames.map((repositoryName) => ({
            repositoryName,
            reason: "name is reserved",
          })),
        }),
        disposition: "completed" as const,
        message: "Repository creation failed for all planned repositories.",
      },
    ]
    for (const { createRepositories, disposition, message } of cases) {
      const create = setUpCreate({
        template: null,
        git: { createRepositories },
      })

      await assert.rejects(create.run(), hasDisposition(disposition, message))
      assert.deepEqual(create.teams, [])
    }
  })

  it("ends on a stopped team write", async () => {
    for (const failedOperation of ["create", "assign"] as const) {
      const stop = () => {
        throw gitEffect("stopped", "Operation cancelled.")
      }
      const create = setUpCreate({
        template: null,
        git: {
          createTeam: async (_draft, request) => {
            if (failedOperation === "create") stop()
            return {
              created: true,
              teamSlug: request.groupId,
              membersAdded: request.memberUsernames,
              membersNotFound: [],
            }
          },
          assignRepositoriesToTeam: async () => {
            if (failedOperation === "assign") stop()
          },
        },
      })

      await assert.rejects(create.run(), hasDisposition("stopped"))
    }
  })
})
