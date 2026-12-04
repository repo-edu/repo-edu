import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import { planRepositoryOperation } from "@repo-edu/domain/repository-planning"
import { splitAppSettings } from "@repo-edu/domain/settings"
import type { PersistedCourse } from "@repo-edu/domain/types"
import { getCourseAndSettingsScenario } from "./helpers/fixture-scenarios.js"
import {
  createRepoHarness,
  gitAnswer,
  readGitCall,
} from "./helpers/repo-workflow-harness.js"

function planForAssignment(course: PersistedCourse, assignmentId: string) {
  const plan = planRepositoryOperation(course, assignmentId, "create")
  assert.equal(plan.ok, true)
  if (!plan.ok) {
    throw new Error("Expected repository planning to succeed.")
  }
  return plan.value
}

describe("application repository create workflow helpers", () => {
  it("creates repositories from assignment planning output", async () => {
    let requestedOrganization = ""
    let requestedVisibility = ""
    let requestedAutoInit = false
    const requestedRepositoryNames = new Set<string>()
    const { course, settings, handlers } = createRepoHarness({
      git: {
        createRepositories: async (_draft, request) => {
          requestedOrganization = request.organization
          requestedVisibility = request.visibility
          requestedAutoInit = request.autoInit
          for (const repositoryName of request.repositoryNames) {
            requestedRepositoryNames.add(repositoryName)
          }
          return {
            created: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
              cloneUrl: `https://x-access-token:token@github.com/repo-edu/${repositoryName}.git`,
            })),
            alreadyExisted: [],
            failed: [],
          }
        },
      },
    })

    const result = await handlers["repo.create"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: null,
    })
    const plan = planForAssignment(course, "a1")
    const plannedRepositoryNames = new Set(
      plan.groups.map((group) => group.repoName),
    )

    assert.equal(requestedOrganization, "repo-edu")
    assert.equal(requestedVisibility, "private")
    assert.equal(requestedAutoInit, true)
    assert.deepStrictEqual(requestedRepositoryNames, plannedRepositoryNames)
    assert.equal(result.repositoriesPlanned, plan.groups.length)
    assert.equal(result.repositoriesCreated, plannedRepositoryNames.size)
    assert.equal(result.repositoriesAdopted, 0)
    assert.equal(result.repositoriesFailed, 0)
    assert.equal(Number.isNaN(Date.parse(result.completedAt)), false)
  })

  it("creates repositories from hybrid fixture scenarios", async () => {
    let requestedOrganization = ""
    const requestedRepositoryNames = new Set<string>()
    const { course, settings } = getCourseAndSettingsScenario(
      { tier: "small", preset: "shared-teams" },
      ({ course }) => {
        course.organization = "hybrid-org"
      },
    )

    const { handlers } = createRepoHarness({
      git: {
        createRepositories: async (_draft, request) => {
          requestedOrganization = request.organization
          for (const repositoryName of request.repositoryNames) {
            requestedRepositoryNames.add(repositoryName)
          }
          return {
            created: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              repositoryUrl: `https://github.com/${request.organization}/${repositoryName}`,
              cloneUrl: `https://x-access-token:token@github.com/${request.organization}/${repositoryName}.git`,
            })),
            alreadyExisted: [],
            failed: [],
          }
        },
      },
    })

    const result = await handlers["repo.create"]({
      course,
      credentials: splitAppSettings(settings).credentials,
      assignmentId: "a1",
      template: null,
    })
    const plan = planForAssignment(course, "a1")
    const plannedRepositoryNames = new Set(
      plan.groups.map((group) => group.repoName),
    )

    assert.equal(requestedOrganization, "hybrid-org")
    assert.deepStrictEqual(requestedRepositoryNames, plannedRepositoryNames)
    assert.equal(result.repositoriesPlanned, plan.groups.length)
    assert.equal(result.repositoriesCreated, plannedRepositoryNames.size)
    assert.equal(result.repositoriesFailed, 0)
  })

  it("normalizes provider failures from repo.create", async () => {
    const { course, settings, handlers } = createRepoHarness({
      git: {
        createRepositories: async () => {
          throw new Error("provider unavailable")
        },
      },
    })

    await assert.rejects(
      () =>
        handlers["repo.create"]({
          course,
          credentials: settings,
          assignmentId: null,
          template: null,
        }),
      (error: unknown) =>
        typeof error === "object" &&
        error !== null &&
        "type" in error &&
        error.type === "provider" &&
        "provider" in error &&
        error.provider === "github" &&
        "operation" in error &&
        error.operation === "createRepositories",
    )
  })

  it("reports alreadyExisted and failed buckets in repo.create result", async () => {
    const requestedRepositoryNames = new Set<string>()
    const { course, settings, handlers } = createRepoHarness({
      git: {
        createRepositories: async (_draft, request) => {
          for (const repositoryName of request.repositoryNames) {
            requestedRepositoryNames.add(repositoryName)
          }
          return {
            created: [],
            alreadyExisted: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
              cloneUrl: `https://x-access-token:token@github.com/repo-edu/${repositoryName}.git`,
            })),
            failed: [],
          }
        },
      },
    })

    const result = await handlers["repo.create"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: null,
    })
    const plan = planForAssignment(course, "a1")
    const plannedRepositoryNames = new Set(
      plan.groups.map((group) => group.repoName),
    )

    assert.deepStrictEqual(requestedRepositoryNames, plannedRepositoryNames)
    assert.equal(result.repositoriesPlanned, plan.groups.length)
    assert.equal(result.repositoriesCreated, 0)
    assert.equal(result.repositoriesAdopted, plannedRepositoryNames.size)
    assert.equal(result.repositoriesFailed, 0)
  })

  it("records every accepted repository under its group and re-creates one the server lost", async () => {
    let lostRepositoryName = ""
    const { course, settings, handlers } = createRepoHarness({
      git: {
        createRepositories: async (_draft, request) => {
          const accepted = request.repositoryNames.map((repositoryName) => ({
            repositoryName,
            repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
            cloneUrl: `https://x-access-token:token@github.com/repo-edu/${repositoryName}.git`,
          }))
          return {
            created: accepted.filter(
              (repository) => repository.repositoryName === lostRepositoryName,
            ),
            alreadyExisted: accepted.filter(
              (repository) => repository.repositoryName !== lostRepositoryName,
            ),
            failed: [],
          }
        },
      },
    })
    const plan = planForAssignment(course, "a1")
    const recorded = Object.fromEntries(
      plan.groups.map((group) => [group.groupId, group.repoName]),
    )
    const assignment = course.roster.assignments.find(
      (item) => item.id === "a1",
    )
    assert.ok(assignment)
    assignment.repositories = { ...recorded }
    lostRepositoryName = plan.groups[0]?.repoName ?? ""
    assert.notEqual(lostRepositoryName, "")

    const result = await handlers["repo.create"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: null,
    })

    assert.equal(result.repositoriesCreated, 1)
    assert.equal(result.repositoriesAdopted, plan.groups.length - 1)
    assert.equal(result.repositoriesFailed, 0)
    assert.deepStrictEqual(result.recordedRepositories, { a1: recorded })
  })

  it("uses per-assignment template when available", async () => {
    const assignmentTemplate = {
      kind: "remote" as const,
      owner: "assignment-templates",
      name: "hw1-template",
      visibility: "private" as const,
    }
    const { course, settings } = getCourseAndSettingsScenario(
      { tier: "small", preset: "shared-teams" },
      ({ course, settings }) => {
        course.organization = "repo-edu"
        course.repositoryTemplate = {
          kind: "remote",
          owner: "course-templates",
          name: "default-template",
          visibility: "private",
        }
        const assignment = course.roster.assignments.find(
          (item) => item.id === "a1",
        )
        if (assignment) {
          assignment.repositoryTemplate = assignmentTemplate
        }
        settings.activeSurface = { kind: "course", courseId: course.id }
        settings.gitConnections = [
          {
            id: "main-git",
            provider: "github",
            baseUrl: "https://github.com",
            token: "token-1",
          },
        ]
        settings.activeGitConnectionId = "main-git"
      },
    )
    let receivedVisibility: unknown = null

    const { handlers } = createRepoHarness({
      git: {
        createRepositories: async (_draft, request) => {
          receivedVisibility = request.visibility
          return {
            created: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
              cloneUrl: `https://x-access-token:token@github.com/repo-edu/${repositoryName}.git`,
            })),
            alreadyExisted: [],
            failed: [],
          }
        },
      },
    })

    await handlers["repo.create"]({
      course,
      credentials: splitAppSettings(settings).credentials,
      assignmentId: "a1",
      template: null,
    })

    assert.equal(receivedVisibility, assignmentTemplate.visibility)
  })

  it("pushes local templates through clone URLs returned by creation", async () => {
    const cloneUrls: string[] = []
    let resolutionCalls = 0
    const { course, settings, handlers } = createRepoHarness({
      git: {
        createRepositories: async (_draft, request) => ({
          created: request.repositoryNames.map((repositoryName) => ({
            repositoryName,
            repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
            cloneUrl: `https://x-access-token:token-1@github.com/repo-edu/${repositoryName}.git`,
          })),
          alreadyExisted: [],
          failed: [],
        }),
        resolveRepositoryCloneUrls: async () => {
          resolutionCalls += 1
          return { resolved: [], missing: [] }
        },
      },
      gitCommand: {
        run: async (request) => {
          const { args } = readGitCall(request)
          if (args[0] === "push") cloneUrls.push(args[1] ?? "")
          return gitAnswer(args[0] === "symbolic-ref" ? "main\n" : "sha\n")
        },
      },
    })

    const result = await handlers["repo.create"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: {
        kind: "local",
        path: "/course-template",
        visibility: "private",
      },
    })

    assert.equal(resolutionCalls, 0)
    assert.equal(cloneUrls.length, result.repositoriesCreated)
    assert.ok(cloneUrls.every((url) => url.includes("x-access-token:token-1@")))
  })

  it("pushes and records the template commit it read before pushing", async () => {
    for (const branch of ["trunk", null] as const) {
      const refspecs: string[] = []
      const warnings: string[] = []
      const { course, settings, handlers } = createRepoHarness({
        gitCommand: {
          run: async (request) => {
            const { args } = readGitCall(request)
            if (args[0] === "push") refspecs.push(args[2] ?? "")
            if (args[0] === "symbolic-ref" && branch === null) {
              return gitAnswer("", "fatal: ref HEAD is not a symbolic ref", 128)
            }
            return gitAnswer(
              args[0] === "symbolic-ref" ? `${branch}\n` : "abc1234\n",
            )
          },
        },
      })

      const result = await handlers["repo.create"](
        {
          course,
          credentials: settings,
          assignmentId: "a1",
          template: {
            kind: "local",
            path: "/course-template",
            visibility: "private",
          },
        },
        {
          onOutput: (output) => {
            if (output.channel === "warn") warnings.push(output.message)
          },
        },
      )

      if (branch === null) {
        assert.deepEqual(refspecs, [])
        assert.deepEqual(result.templateCommitShas, {})
        assert.ok(
          warnings.some((warning) => warning.includes("not a symbolic ref")),
        )
      } else {
        assert.ok(refspecs.length > 0)
        assert.ok(
          refspecs.every((refspec) => refspec === "abc1234:refs/heads/trunk"),
        )
        assert.equal(result.templateCommitShas.a1, "abc1234")
      }
    }
  })

  it("does not turn caller cancellation during team setup into a warning", async () => {
    for (const failedOperation of ["create", "assign"] as const) {
      const controller = new AbortController()
      const abort = () => {
        controller.abort(new Error("stop"))
        throw new DOMException("The operation was aborted.", "AbortError")
      }
      const { course, settings, handlers } = createRepoHarness({
        git: {
          createTeam: async (_draft, request) => {
            if (failedOperation === "create") abort()
            return {
              created: true,
              teamSlug: request.groupId,
              membersAdded: request.memberUsernames,
              membersNotFound: [],
            }
          },
          assignRepositoriesToTeam: async () => {
            if (failedOperation === "assign") abort()
          },
        },
      })

      await assert.rejects(
        handlers["repo.create"](
          {
            course,
            credentials: settings,
            assignmentId: "a1",
            template: null,
          },
          { signal: controller.signal },
        ),
        (error: unknown) =>
          typeof error === "object" &&
          error !== null &&
          "type" in error &&
          error.type === "cancelled",
      )
    }
  })

  it("goes on past one refused team write and records every repository", async () => {
    for (const failedOperation of ["create", "assign"] as const) {
      const teamGroups: Array<{ groupId: string; groupName: string }> = []
      const assignedTeams: string[] = []
      const warnings: string[] = []
      const refuse = () => {
        throw Object.assign(new Error("Team name is rejected."), {
          type: "git-effect" as const,
          disposition: "completed" as const,
        })
      }
      const { course, settings, handlers } = createRepoHarness({
        git: {
          createTeam: async (_draft, request) => {
            teamGroups.push(request)
            if (failedOperation === "create" && teamGroups.length === 1)
              refuse()
            return {
              created: true,
              teamSlug: request.groupId,
              membersAdded: request.memberUsernames,
              membersNotFound: [],
            }
          },
          assignRepositoriesToTeam: async (_draft, request) => {
            if (
              failedOperation === "assign" &&
              request.teamSlug === teamGroups[0]?.groupId
            )
              refuse()
            assignedTeams.push(request.teamSlug)
          },
        },
      })

      const result = await handlers["repo.create"](
        {
          course,
          credentials: settings,
          assignmentId: "a1",
          template: null,
        },
        {
          onOutput: (output) => {
            if (output.channel === "warn") warnings.push(output.message)
          },
        },
      )
      const plan = planForAssignment(course, "a1")

      assert.equal(teamGroups.length > 1, true)
      assert.deepStrictEqual(
        assignedTeams,
        teamGroups.slice(1).map((group) => group.groupId),
      )
      assert.equal(
        Object.keys(result.recordedRepositories.a1 ?? {}).length,
        plan.groups.length,
      )
      assert.equal(
        warnings.some((message) =>
          message.includes(
            `'${teamGroups[0]?.groupName}': Team name is rejected.`,
          ),
        ),
        true,
      )
    }
  })

  it("sends each course and group identity with its team", async () => {
    const teamGroups: Array<{
      courseId: string
      groupId: string
      groupName: string
    }> = []
    const { course, settings, handlers } = createRepoHarness({
      git: {
        createTeam: async (_draft, request) => {
          teamGroups.push({
            courseId: request.courseId,
            groupId: request.groupId,
            groupName: request.groupName,
          })
          return {
            created: true,
            teamSlug: request.groupId,
            membersAdded: request.memberUsernames,
            membersNotFound: [],
          }
        },
      },
    })

    await handlers["repo.create"]({
      course,
      credentials: settings,
      assignmentId: "a1",
      template: null,
    })

    assert.deepStrictEqual(
      teamGroups,
      planForAssignment(course, "a1").groups.map((group) => ({
        courseId: course.id,
        groupId: group.groupId,
        groupName: group.groupName,
      })),
    )
  })

  it("forwards the normalized user-agent from git connection into the adapter draft", async () => {
    let receivedDraft: unknown = null
    const { course, settings } = getCourseAndSettingsScenario(
      { tier: "small", preset: "shared-teams" },
      ({ course, settings }) => {
        course.organization = "repo-edu"
        settings.activeSurface = { kind: "course", courseId: course.id }
        settings.gitConnections = [
          {
            id: "main-git",
            provider: "github",
            baseUrl: "https://github.com",
            token: "token-1",
            userAgent: "  Name / Organization / email@example.com  ",
          },
        ]
        settings.activeGitConnectionId = "main-git"
      },
    )

    const { handlers } = createRepoHarness({
      git: {
        createRepositories: async (draft, request) => {
          receivedDraft = draft
          return {
            created: request.repositoryNames.map((repositoryName) => ({
              repositoryName,
              repositoryUrl: `https://github.com/repo-edu/${repositoryName}`,
              cloneUrl: `https://x-access-token:token@github.com/repo-edu/${repositoryName}.git`,
            })),
            alreadyExisted: [],
            failed: [],
          }
        },
      },
    })

    await handlers["repo.create"]({
      course,
      credentials: splitAppSettings(settings).credentials,
      assignmentId: "a1",
      template: null,
    })

    assert.deepStrictEqual(receivedDraft, {
      provider: "github",
      baseUrl: "https://github.com",
      token: "token-1",
      userAgent: "Name / Organization / email@example.com",
    })
  })

  it("treats empty group-set template as explicit empty template in repo.create", async () => {
    const { course, settings, handlers } = createRepoHarness()
    const assignment = course.roster.assignments.find(
      (item) => item.id === "a1",
    )
    assert.ok(assignment)
    const groupSet = course.roster.groupSets.find(
      (item) => item.id === assignment.groupSetId,
    )
    assert.ok(groupSet)
    groupSet.repoNameTemplate = ""

    await assert.rejects(
      () =>
        handlers["repo.create"]({
          course,
          credentials: settings,
          assignmentId: "a1",
          template: null,
        }),
      (error: unknown) => {
        assert.ok(error instanceof CommandOutcomeError)
        assert.equal(error.outcome.disposition, "refused")
        if (error.outcome.disposition !== "refused") return false
        error = error.outcome.error
        if (typeof error !== "object" || error === null) {
          return false
        }
        if (!("type" in error) || error.type !== "validation") {
          return false
        }
        if (!("issues" in error) || !Array.isArray(error.issues)) {
          return false
        }
        return error.issues.some(
          (issue) =>
            typeof issue === "object" &&
            issue !== null &&
            "message" in issue &&
            typeof issue.message === "string" &&
            issue.message.includes("Repository name collision"),
        )
      },
    )
  })
})
