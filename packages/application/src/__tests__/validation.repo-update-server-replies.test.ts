import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import { composeCourseCommandTransition } from "../course-command-transition.js"
import { setUpUpdate } from "./helpers/repo-update-fixture.js"
import { gitEffect, hasDisposition } from "./helpers/repo-workflow-harness.js"

describe("repo.update answers the Git server's replies", () => {
  it("answers a template head the Git server lacks, refuses or stops", async () => {
    const cases = [
      { head: async () => null, disposition: "refused" as const },
      {
        head: async () => {
          throw gitEffect("completed", "GET /repos answered 500")
        },
        disposition: "completed" as const,
      },
      {
        head: async () => {
          throw gitEffect("stopped", "Operation cancelled.")
        },
        disposition: "stopped" as const,
      },
    ]
    for (const { head, disposition } of cases) {
      const update = setUpUpdate({
        git: { getRepositoryDefaultBranchHead: head },
      })

      await assert.rejects(update.run(), hasDisposition(disposition))
      assert.deepEqual(update.commands(), [])
    }
  })

  it("counts a missing student repository as a failed pull request and ends on a failed or stopped read", async () => {
    for (const answer of ["missing", "completed", "stopped"] as const) {
      let studentReads = 0
      const update = setUpUpdate({
        git: {
          getRepositoryDefaultBranchHead: async (_draft, request) => {
            if (request.owner === "template-org")
              return { sha: "new-template-sha", branchName: "main" }
            studentReads += 1
            if (studentReads > 1)
              return { sha: "repo-base-sha", branchName: "main" }
            if (answer === "missing") return null
            throw gitEffect(answer, "GET /repos answered 500")
          },
        },
      })

      if (answer !== "missing") {
        await assert.rejects(update.run(), hasDisposition(answer))
        continue
      }
      const result = await update.run()
      assert.equal(result.prsFailed, 1)
      assert.equal(result.prsCreated, result.repositoriesPlanned - 1)
      assert.equal(update.warnings.length, 1)
    }
  })

  it("goes on past one refused branch or pull request and stores the new template commit", async () => {
    for (const failedOperation of ["branch", "pull-request"] as const) {
      const refusedRepositories: string[] = []
      const refuseFirst = (repositoryName: string) => {
        if (refusedRepositories.length > 0) return
        refusedRepositories.push(repositoryName)
        throw gitEffect("completed", "Repository is archived.")
      }
      const update = setUpUpdate({
        git: {
          createBranch: async (_draft, request) => {
            if (failedOperation === "branch")
              refuseFirst(request.repositoryName)
          },
          createPullRequest: async (_draft, request) => {
            if (failedOperation === "pull-request")
              refuseFirst(request.repositoryName)
            return { url: "https://example.com/pr/1", created: true }
          },
        },
      })

      const result = await update.run()

      assert.equal(result.prsFailed, 1)
      assert.equal(result.prsCreated, result.repositoriesPlanned - 1)
      assert.equal(result.templateCommitSha, "new-template-sha")
      assert.ok(
        update.warnings.some((message) =>
          message.includes(
            `'${refusedRepositories[0]}': Repository is archived.`,
          ),
        ),
      )
      const next = composeCourseCommandTransition(
        "repo.update",
        update.input,
        result,
      )
      assert.equal(
        next.roster.assignments.find((candidate) => candidate.id === "a1")
          ?.templateCommitSha,
        "new-template-sha",
      )
    }
  })

  it("counts a pull request the Git server already has as skipped", async () => {
    const update = setUpUpdate({
      git: { createPullRequest: async () => ({ created: false }) },
    })

    const result = await update.run()

    assert.equal(result.prsCreated, 0)
    assert.equal(result.prsSkipped, result.repositoriesPlanned)
  })

  it("ends the update on a stopped branch or pull request write", async () => {
    for (const failedOperation of ["branch", "pull-request"] as const) {
      const stop = () => {
        throw gitEffect("stopped", "Operation cancelled.")
      }
      const update = setUpUpdate({
        git: {
          createBranch: async () => {
            if (failedOperation === "branch") stop()
          },
          createPullRequest: async () => {
            if (failedOperation === "pull-request") stop()
            return { url: "https://example.com/pr/1", created: true }
          },
        },
      })

      await assert.rejects(update.run(), hasDisposition("stopped"))
    }
  })

  it("does not turn a branch or pull request failure without an outcome into a warning", async () => {
    for (const failedOperation of ["branch", "pull-request"] as const) {
      const controller = new AbortController()
      const abort = () => {
        controller.abort(new Error("stop"))
        throw new DOMException("The operation was aborted.", "AbortError")
      }
      const update = setUpUpdate({
        git: {
          createBranch: async () => {
            if (failedOperation === "branch") abort()
          },
          createPullRequest: async () => {
            if (failedOperation === "pull-request") abort()
            return { url: "https://example.com/pr/1", created: true }
          },
        },
      })

      await assert.rejects(
        update.run(controller.signal),
        (error: unknown) =>
          !(error instanceof CommandOutcomeError) &&
          typeof error === "object" &&
          error !== null &&
          "type" in error &&
          error.type === "cancelled",
      )
      assert.deepEqual(update.warnings, [])
    }
  })
})
