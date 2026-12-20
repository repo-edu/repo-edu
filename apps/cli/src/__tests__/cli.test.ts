import assert from "node:assert/strict"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { describe, it } from "node:test"
import type {
  WorkflowClient,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import {
  createCourseStorageFailure,
  createWorkflowClient,
} from "@repo-edu/application-contract"
import {
  type PersistedAppSettings,
  splitAppSettings,
} from "@repo-edu/domain/settings"
import { createBlankCourse, type PersistedCourse } from "@repo-edu/domain/types"
import { createProgram } from "../cli.js"
import {
  makeFixtureSeed,
  makeProfile,
  makeSettings,
  runCli,
  seedCliDataDirectory,
  withTempCliDataDirectory,
} from "./cli-harness.js"

function normalize(text: string): string {
  return text.replace(/\r\n/g, "\n").trimEnd()
}

function createInspectionProgram() {
  return createProgram({
    output: {
      writeOut: assert.fail,
      writeErr: assert.fail,
      setExitCode: () =>
        assert.fail("The command tree is inspected, never run."),
    },
    createWorkflowClient: () => {
      throw new Error("The command tree is inspected, never run.")
    },
  })
}

describe("CLI command tree", () => {
  it("captures nested help and parser errors without running workflows", async () => {
    const workflowClient: WorkflowClient = {
      async run() {
        assert.fail("Help and parser errors must not run workflows.")
      },
    }
    const help = await runCli(["repo", "update", "--help"], { workflowClient })
    assert.equal(help.exitCode, 0)
    assert.match(help.stdout, /Usage: redu repo update/)
    assert.equal(help.stderr, "")

    const invalid = await runCli(["repo", "update"], { workflowClient })
    assert.equal(invalid.exitCode, 1)
    assert.equal(invalid.stdout, "")
    assert.match(invalid.stderr, /required option '--assignment <name>'/)
  })

  it("keeps overlapping command output and exit status independent of host streams", async () => {
    const stdoutWrite = process.stdout.write
    const stderrWrite = process.stderr.write
    const exitCode = process.exitCode
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const handlers: Partial<WorkflowHandlerMap> = {
      "settings.loadApp": async () => {
        started.resolve()
        await release.promise
        return { ...splitAppSettings(makeSettings(null)), recovery: [] }
      },
    }
    const workflowClient = createWorkflowClient(handlers as WorkflowHandlerMap)
    const active = runCli(["course", "active"], { workflowClient })
    try {
      await started.promise
      assert.equal(process.stdout.write, stdoutWrite)
      assert.equal(process.stderr.write, stderrWrite)
      assert.equal(process.exitCode, exitCode)
      process.stdout.write("# Host output during a CLI command\n")
      const failed = await runCli(["course", "show"], { workflowClient })
      assert.equal(failed.exitCode, 1)
      assert.equal(failed.stdout, "")
      assert.match(failed.stderr, /requires --course <id>/)
      assert.equal(process.exitCode, exitCode)
    } finally {
      release.resolve()
      await active
    }
    assert.deepEqual(await active, {
      exitCode: 0,
      stdout: "No active course.\n",
      stderr: "",
    })
  })

  it("top-level help matches golden", async () => {
    const golden = await readFile(
      join(import.meta.dirname, "goldens", "help-top.txt"),
      "utf8",
    )

    const help = createInspectionProgram().helpInformation()
    assert.equal(normalize(help), normalize(golden))
  })
})

describe("CLI workflow-backed behaviors", () => {
  it("requires an explicit course for every course-scoped command before running workflows", async () => {
    const calls: string[] = []
    const workflowClient: WorkflowClient = {
      async run(id) {
        calls.push(id)
        throw new Error("Unexpected workflow call")
      },
    }
    const commands = [
      ["course", "show"],
      ["lms", "verify"],
      ["validate", "--assignment", "Project 1"],
      ["repo", "create", "--all"],
      ["repo", "clone", "--all"],
      ["repo", "update", "--assignment", "Project 1"],
    ]
    for (const args of commands) {
      const result = await runCli(args, { workflowClient })
      assert.equal(result.exitCode, 1, args.join(" "))
      assert.match(result.stderr, /requires --course <id>/)
      assert.equal(result.stdout, "")
    }
    assert.deepEqual(calls, [])
  })

  it("keeps desktop observations independent of invocation selection without changing preferences", async () => {
    await withTempCliDataDirectory(async (storageRoot) => {
      const course = makeProfile()
      await seedCliDataDirectory(storageRoot, {
        course,
        settings: makeSettings(course.id),
      })
      const other = {
        ...course,
        id: "other-course",
        displayName: "Other Course",
      }
      await seedCliDataDirectory(storageRoot, { course: other })
      const preferencesPath = join(storageRoot, "settings", "preferences.json")
      const before = await readFile(preferencesPath, "utf8")
      const active = await runCli(["--course", other.id, "course", "active"], {
        storageRoot,
      })
      assert.equal(active.exitCode, 0)
      assert.equal(active.stdout, `${course.id}\n`)
      const list = await runCli(["course", "list", "--course", other.id], {
        storageRoot,
      })
      assert.equal(list.exitCode, 0)
      assert.match(list.stdout, /^\* seed-course\t/m)
      assert.match(list.stdout, /^ {2}other-course\t/m)
      const show = await runCli(["course", "show", "--course", other.id], {
        storageRoot,
      })
      assert.equal(show.exitCode, 0)
      assert.match(show.stdout, /"id": "other-course"/)
      assert.match(show.stdout, /"revision": 1/)
      const missingSelection = await runCli(["course", "show"], { storageRoot })
      assert.equal(missingSelection.exitCode, 1)
      assert.match(missingSelection.stderr, /requires --course <id>/)
      assert.equal(await readFile(preferencesPath, "utf8"), before)
      assert.deepEqual((await readdir(storageRoot)).sort(), [
        "courses.sqlite",
        "settings",
      ])
    })
  })

  it("reports no desktop active course even when --course is supplied", async () => {
    await withTempCliDataDirectory(async (storageRoot) => {
      await seedCliDataDirectory(storageRoot, { settings: makeSettings(null) })
      const active = await runCli(
        ["--course", "seed-course", "course", "active"],
        { storageRoot },
      )
      assert.equal(active.exitCode, 0)
      assert.equal(active.stdout, "No active course.\n")
      assert.deepEqual(await readdir(storageRoot), ["settings"])
    })
  })

  it("fails course list and show on a corrupt shared database without success output", async () => {
    await withTempCliDataDirectory(async (storageRoot) => {
      await writeFile(join(storageRoot, "courses.sqlite"), "invalid database")
      for (const args of [
        ["course", "list"],
        ["--course", "seed-course", "course", "show"],
      ]) {
        const result = await runCli(args, { storageRoot })
        assert.equal(result.exitCode, 1)
        assert.equal(result.stdout, "")
        assert.match(result.stderr, /database/i)
      }
      assert.equal(
        await readFile(join(storageRoot, "courses.sqlite"), "utf8"),
        "invalid database",
      )
    })
  })

  it("does not report repository success or retry after a terminal course save failure", async () => {
    const calls: string[] = []
    const handlers: Partial<WorkflowHandlerMap> = {
      "course.load": async () => ({ ...makeProfile(), revision: 1 }),
      "settings.loadApp": async () => ({
        ...splitAppSettings(makeSettings(null)),
        recovery: [],
      }),
      "repo.update": async () => ({
        prsCreated: 1,
        prsSkipped: 0,
        prsFailed: 0,
        repositoriesPlanned: 1,
        completedAt: "2026-09-06T12:00:00.000Z",
        templateCommitSha: "abc123",
        recordedRepositories: {},
      }),
      "course.save": async () => {
        calls.push("save")
        throw createCourseStorageFailure("Course storage failed.")
      },
    }
    const result = await runCli(
      [
        "--course",
        "seed-course",
        "repo",
        "update",
        "--assignment",
        "Project 1",
      ],
      {
        workflowClient: createWorkflowClient(handlers as WorkflowHandlerMap),
      },
    )
    assert.equal(result.exitCode, 1)
    assert.equal(result.stdout, "")
    assert.match(result.stderr, /Course storage failed/)
    assert.deepEqual(calls, ["save"])
  })

  it("keeps a template baseline when Create reports no replacement", async () => {
    const course = makeProfile()
    const assignment = course.roster.assignments[0]
    assert.ok(assignment)
    assignment.templateCommitSha = "old-template-sha"
    const savedCourses: PersistedCourse[] = []
    const handlers: Partial<WorkflowHandlerMap> = {
      "course.load": async () => course,
      "settings.loadApp": async () => ({
        ...splitAppSettings(makeSettings(null)),
        recovery: [],
      }),
      "repo.create": async () => ({
        repositoriesPlanned: 2,
        repositoriesCreated: 2,
        repositoriesAdopted: 0,
        repositoriesFailed: 0,
        templateCommitShas: {},
        recordedRepositories: {},
        completedAt: "2026-09-06T12:00:00.000Z",
      }),
      "course.save": async (input) => {
        savedCourses.push(input)
        return { revision: 1, updatedAt: "2026-09-06T12:01:00.000Z" }
      },
    }

    const result = await runCli(
      [
        "--course",
        course.id,
        "repo",
        "create",
        "--assignment",
        assignment.name,
      ],
      {
        workflowClient: createWorkflowClient(handlers as WorkflowHandlerMap),
      },
    )

    assert.equal(result.exitCode, 0)
    assert.equal(
      savedCourses.at(-1)?.roster.assignments[0]?.templateCommitSha,
      "old-template-sha",
    )
  })

  it("course list shows seeded course and active marker", async () => {
    await withTempCliDataDirectory(async (rootDirectory) => {
      const course = makeProfile()
      await seedCliDataDirectory(rootDirectory, {
        course,
        settings: makeSettings(course.id),
      })

      const result = await runCli(["course", "list"], {
        storageRoot: rootDirectory,
      })
      assert.equal(result.exitCode, 0)
      assert.match(result.stdout, /^\* seed-course\tSeed Course\t/m)
    })
  })

  it("validate reports domain issues with non-zero exit", async () => {
    await withTempCliDataDirectory(async (rootDirectory) => {
      const course = makeProfile()
      await seedCliDataDirectory(rootDirectory, {
        course,
        settings: makeSettings(course.id),
      })

      const result = await runCli(
        ["--course", course.id, "validate", "--assignment", "Project 1"],
        {
          storageRoot: rootDirectory,
        },
      )
      assert.equal(result.exitCode, 1)
      assert.match(result.stdout, /Validation found/)
      assert.match(result.stdout, /missing_email/)
    })
  })

  it("validate passes for a valid RepoBee course without system group sets", async () => {
    await withTempCliDataDirectory(async (rootDirectory) => {
      const course = createBlankCourse(
        "repobee-course",
        "2026-03-04T10:00:00Z",
        {
          backing: "repobee",
          displayName: "RepoBee Course",
        },
      )
      course.roster.groupSets.push({
        id: "gs_0001",
        name: "Imported Teams",
        nameMode: "unnamed",
        teams: [
          { id: "ut_0001", gitUsernames: ["alice"] },
          { id: "ut_0002", gitUsernames: ["bob"] },
        ],
        connection: null,
        repoNameTemplate: "{assignment}-{members}",
        columnVisibility: {},
        columnSizing: {},
      })
      course.roster.assignments.push({
        id: "a_0001",
        name: "lab1",
        groupSetId: "gs_0001",
        repositories: {},
      })

      await seedCliDataDirectory(rootDirectory, {
        course,
        settings: makeSettings(course.id),
      })

      const result = await runCli(
        ["--course", course.id, "validate", "--assignment", "lab1"],
        { storageRoot: rootDirectory },
      )
      assert.equal(result.exitCode, 0)
      assert.match(result.stdout, /Validation passed for assignment 'lab1'/)
      assert.equal(result.stderr, "")
    })
  })

  it("rejects ambiguous assignment selectors across name and id while allowing self-matching names", async () => {
    await withTempCliDataDirectory(async (rootDirectory) => {
      const course = makeProfile()
      course.roster.assignments = [
        {
          id: "a_0001",
          name: "a_0002",
          groupSetId: course.roster.groupSets[0].id,
          repositories: {},
        },
        {
          id: "a_0002",
          name: "Lab 2",
          groupSetId: course.roster.groupSets[0].id,
          repositories: {},
        },
        {
          id: "a_0003",
          name: "a_0003",
          groupSetId: course.roster.groupSets[0].id,
          repositories: {},
        },
      ]

      await seedCliDataDirectory(rootDirectory, {
        course,
        settings: makeSettings(course.id),
      })

      const validateAmbiguous = await runCli(
        ["--course", course.id, "validate", "--assignment", "a_0002"],
        { storageRoot: rootDirectory },
      )
      assert.equal(validateAmbiguous.exitCode, 1)
      assert.equal(validateAmbiguous.stdout, "")
      assert.match(validateAmbiguous.stderr, /ambiguous/i)

      const dryRunAmbiguous = await runCli(
        [
          "--course",
          course.id,
          "repo",
          "create",
          "--assignment",
          "a_0002",
          "--dry-run",
        ],
        { storageRoot: rootDirectory },
      )
      assert.equal(dryRunAmbiguous.exitCode, 1)
      assert.equal(dryRunAmbiguous.stdout, "")
      assert.match(dryRunAmbiguous.stderr, /ambiguous/i)

      const selfMatched = await runCli(
        [
          "--course",
          course.id,
          "repo",
          "create",
          "--assignment",
          "a_0003",
          "--dry-run",
        ],
        { storageRoot: rootDirectory },
      )
      assert.equal(selfMatched.exitCode, 0)
      assert.match(selfMatched.stdout, /assignment 'a_0003' \(a_0003\)/)
    })
  })

  it("git verify forwards the configured user-agent into the workflow input", async () => {
    const settings: PersistedAppSettings = {
      ...makeSettings(null),
      gitConnections: [
        {
          id: "main-git",
          provider: "github",
          baseUrl: "https://github.com",
          token: "token-1",
          userAgent: "Name / Organization / email@example.com",
        },
      ],
    }

    let verifyInput: unknown = null
    const handlers: Partial<WorkflowHandlerMap> = {
      "settings.loadApp": async () => ({
        ...splitAppSettings(settings),
        recovery: [],
      }),
      "connection.verifyGitDraft": async (input) => {
        verifyInput = input
        return { verified: true, checkedAt: "2026-03-04T10:00:00.000Z" }
      },
    }
    const workflowClient = createWorkflowClient(handlers as WorkflowHandlerMap)

    const result = await runCli(["git", "verify"], { workflowClient })
    assert.equal(result.exitCode, 0)
    assert.deepStrictEqual(verifyInput, {
      provider: "github",
      baseUrl: "https://github.com",
      token: "token-1",
      userAgent: "Name / Organization / email@example.com",
    })
  })

  it("repo create fails when selected course has no git connection", async () => {
    await withTempCliDataDirectory(async (rootDirectory) => {
      const course = makeProfile()
      await seedCliDataDirectory(rootDirectory, {
        course,
        settings: makeSettings(course.id),
      })

      const result = await runCli(
        ["--course", course.id, "repo", "create", "--assignment", "Project 1"],
        { storageRoot: rootDirectory },
      )
      assert.equal(result.exitCode, 1)
      assert.match(result.stderr, /No Git connection is configured/)
    })
  })
})

describe("CLI fixture-backed integration", () => {
  it("runs offline-safe commands against fixture-seeded data", async () => {
    await withTempCliDataDirectory(async (rootDirectory) => {
      const { course, settings } = makeFixtureSeed({
        tier: "small",
        preset: "shared-teams",
      })
      await seedCliDataDirectory(rootDirectory, { course, settings })

      const courseList = await runCli(["course", "list"], {
        storageRoot: rootDirectory,
      })
      assert.equal(courseList.exitCode, 0)
      assert.equal(
        courseList.stdout.includes(`* ${course.id}\t${course.displayName}`),
        true,
      )

      const validate = await runCli(
        ["--course", course.id, "validate", "--assignment", "lab01"],
        {
          storageRoot: rootDirectory,
        },
      )
      assert.equal(validate.exitCode, 1)
      assert.match(validate.stdout, /Validation found \d+ issue/)

      const repoDryRun = await runCli(
        [
          "--course",
          course.id,
          "repo",
          "create",
          "--assignment",
          "lab01",
          "--dry-run",
        ],
        { storageRoot: rootDirectory },
      )
      assert.equal(repoDryRun.exitCode, 0)
      assert.match(
        repoDryRun.stdout,
        /Planned repository operation for assignment 'lab01' \(a1\)/,
      )
      assert.match(repoDryRun.stdout, /^- .+\tgroup=.+\tassignment=.+$/m)
    })
  })

  it("fails LMS-dependent command with fixture file source overlay", async () => {
    await withTempCliDataDirectory(async (rootDirectory) => {
      const { course, settings } = makeFixtureSeed({
        tier: "small",
        preset: "shared-teams",
        source: "file",
      })
      await seedCliDataDirectory(rootDirectory, { course, settings })

      const verify = await runCli(["--course", course.id, "lms", "verify"], {
        storageRoot: rootDirectory,
      })
      assert.equal(verify.exitCode, 1)
      assert.match(
        verify.stderr,
        /Selected course does not reference an LMS connection/,
      )
    })
  })
})
