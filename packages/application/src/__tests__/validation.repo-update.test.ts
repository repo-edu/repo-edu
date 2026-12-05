import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import { composeCourseCommandTransition } from "../course-command-transition.js"
import {
  type GitCall,
  rawChange,
  setUpUpdate,
} from "./helpers/repo-update-fixture.js"
import {
  gitAnswer,
  gitEffect,
  hasDisposition,
  knownPortFailure,
  localTemplate,
  lostGitResult,
  remoteTemplate,
  templateCheckoutPath,
} from "./helpers/repo-workflow-harness.js"

function refusalIssues(error: unknown): string[] {
  assert.ok(error instanceof CommandOutcomeError)
  assert.equal(error.outcome.disposition, "refused")
  if (error.outcome.disposition !== "refused") return []
  const failure = error.outcome.error
  return failure.type === "validation"
    ? failure.issues.map((issue) => ("message" in issue ? issue.message : ""))
    : []
}

describe("repo.update reads template changes through local Git", () => {
  it("opens a pull request in every planned repository from one temporary clone of a remote template", async () => {
    const update = setUpUpdate()

    const result = await update.run()

    assert.equal(result.repositoriesPlanned > 1, true)
    assert.equal(result.prsCreated, result.repositoriesPlanned)
    assert.equal(result.templateCommitSha, "new-template-sha")
    const clone = update.gitCalls.find((call) => call.args[0] === "clone")
    assert.deepEqual(clone?.args, [
      "clone",
      "--single-branch",
      "https://x-access-token:token-1@github.com/template-org/course-template.git",
      templateCheckoutPath,
    ])
    const diff = update.gitCalls.find((call) => call.args[0] === "diff-tree")
    assert.equal(diff?.folder, templateCheckoutPath)
    assert.deepEqual(diff?.args, [
      "diff-tree",
      "-r",
      "-z",
      "-M",
      "old-template-sha",
      "new-template-sha",
    ])
    assert.deepEqual(update.branchFiles[0], [
      {
        path: "README.md",
        previousPath: null,
        status: "modified",
        contentBase64: Buffer.from("updated").toString("base64"),
      },
    ])
    assert.equal(update.branchNames[0], "template-update-new-template-sha")
    assert.deepEqual(update.deleted, [templateCheckoutPath])
  })

  it("reads a local template in place", async () => {
    const update = setUpUpdate({ template: localTemplate })

    const result = await update.run()

    assert.equal(result.prsCreated, result.repositoriesPlanned)
    assert.equal(update.commands().includes("clone"), false)
    assert.ok(
      update.gitCalls.every((call) => call.folder === "/course-template"),
    )
    assert.deepEqual(update.deleted, [])
  })

  it("keeps a missing baseline unset and answers an unchanged template before any download", async () => {
    for (const baseline of [null, "new-template-sha"]) {
      const update = setUpUpdate({ baseline })

      const result = await update.run()

      assert.equal(result.prsCreated, 0)
      assert.equal(result.prsSkipped, result.repositoriesPlanned)
      assert.equal(
        result.templateCommitSha,
        baseline === null ? null : "new-template-sha",
      )
      assert.deepEqual(update.commands(), [])
      assert.equal(update.warnings.length, baseline === null ? 1 : 0)
      const next = composeCourseCommandTransition(
        "repo.update",
        update.input,
        result,
      )
      assert.equal(
        next.roster.assignments.find((candidate) => candidate.id === "a1")
          ?.templateCommitSha,
        baseline,
      )
    }
  })

  it("carries a renamed file under its new path and a binary file byte for byte", async () => {
    const image = Buffer.from([0xff, 0x00, 0x89, 0x50])
    const update = setUpUpdate({
      template: localTemplate,
      changes:
        rawChange("R", "new name.md", { previousPath: "old.md" }) +
        rawChange("A", "logo.png") +
        rawChange("D", "gone.md"),
      contents: { "new name.md": "renamed", "logo.png": image },
    })

    await update.run()

    assert.deepEqual(update.branchFiles[0], [
      {
        path: "new name.md",
        previousPath: "old.md",
        status: "renamed",
        contentBase64: Buffer.from("renamed").toString("base64"),
      },
      {
        path: "logo.png",
        previousPath: null,
        status: "added",
        contentBase64: image.toString("base64"),
      },
      {
        path: "gone.md",
        previousPath: null,
        status: "removed",
        contentBase64: null,
      },
    ])
  })

  it("refuses a changed symbolic link or submodule before it reads content or writes a branch", async () => {
    const cases = [
      {
        change: rawChange("T", "link", { modes: ["100644", "120000"] }),
        message: "Changed template entry 'link' is a symbolic link.",
      },
      {
        change: rawChange("D", "old-link", { modes: ["120000", "000000"] }),
        message: "Changed template entry 'old-link' is a symbolic link.",
      },
      {
        change: rawChange("A", "vendor/lib", { modes: ["000000", "160000"] }),
        message: "Changed template entry 'vendor/lib' is a submodule.",
      },
    ]
    for (const template of [remoteTemplate, localTemplate]) {
      for (const { change, message } of cases) {
        const update = setUpUpdate({
          template,
          changes: rawChange("M", "README.md") + change,
        })

        await assert.rejects(update.run(), (error: unknown) => {
          assert.deepEqual(refusalIssues(error), [message])
          return true
        })
        assert.equal(update.commands().includes("cat-file"), false)
        assert.deepEqual(update.branchFiles, [])
        assert.deepEqual(
          update.deleted,
          template.kind === "remote" ? [templateCheckoutPath] : [],
        )
      }
    }
  })

  it("refuses the update when Git cannot list or read the template changes", async () => {
    for (const command of ["diff-tree", "cat-file"]) {
      for (const failure of ["exit", "lost"] as const) {
        const update = setUpUpdate({
          answer: (call) => {
            if (call.args[0] !== command) return undefined
            if (failure === "lost") throw lostGitResult()
            return gitAnswer("", "fatal: bad object old-template-sha", 128)
          },
        })

        await assert.rejects(
          update.run(),
          hasDisposition(
            "refused",
            failure === "lost"
              ? `git ${command} lost its result`
              : "fatal: bad object old-template-sha",
          ),
        )
        assert.deepEqual(update.branchFiles, [])
        assert.deepEqual(update.deleted, [templateCheckoutPath])
      }
    }

    const unreadable = setUpUpdate({ changes: "M\0README.md\0" })
    await assert.rejects(
      unreadable.run(),
      hasDisposition("refused", "in a form the update cannot read"),
    )
    assert.deepEqual(unreadable.branchFiles, [])
  })

  it("refuses an update whose local template folder is gone and names the folder", async () => {
    const update = setUpUpdate({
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

    await assert.rejects(update.run(), (error: unknown) => {
      assert.ok(error instanceof CommandOutcomeError)
      assert.match(error.message, /Local template at '\/course-template'/)
      assert.deepEqual(refusalIssues(error), [
        "fatal: cannot change to '/course-template': No such file or directory",
      ])
      return true
    })
    assert.ok(update.gitCalls.every((call) => call.cwd === undefined))
  })

  it("refuses an update whose remote template cannot be cloned", async () => {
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
        message:
          "the Git server has no repository 'template-org/course-template'",
      },
      {
        setup: {
          answer: (call: GitCall) =>
            call.args[0] === "clone"
              ? gitAnswer("", "fatal: repository not found", 128)
              : undefined,
        },
        message: "fatal: repository not found",
      },
    ]
    for (const { setup, message } of cases) {
      const update = setUpUpdate(setup)

      await assert.rejects(update.run(), hasDisposition("refused", message))
      assert.deepEqual(update.branchFiles, [])
      assert.deepEqual(update.deleted, [templateCheckoutPath])
    }
  })

  it("keeps the temporary clone when the clone loses its result", async () => {
    const update = setUpUpdate({
      answer: (call) => {
        if (call.args[0] === "clone") throw lostGitResult()
        return undefined
      },
    })

    await assert.rejects(update.run(), hasDisposition("uncertain"))
    assert.deepEqual(update.deleted, [])
  })

  it("removes the temporary clone after a stop or a known failure while it reads the remote template", async () => {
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
          git: {
            resolveRepositoryCloneUrls: async () => {
              throw gitEffect("stopped", "Operation cancelled.")
            },
          },
        },
        disposition: "stopped" as const,
      },
      {
        setup: {
          answer: (call: GitCall) => {
            if (call.args[0] === "clone")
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
      const update = setUpUpdate(setup)

      await assert.rejects(update.run(), hasDisposition(disposition))
      assert.deepEqual(update.deleted, [templateCheckoutPath])
    }
  })

  it("warns when the temporary clone cannot be removed and still answers the update", async () => {
    const update = setUpUpdate({
      applyBatch: () => {
        throw knownPortFailure("EBUSY: resource busy")
      },
    })

    const result = await update.run()

    assert.equal(result.prsCreated, result.repositoriesPlanned)
    assert.deepEqual(update.warnings, [
      `Could not remove the temporary folder '${templateCheckoutPath}': EBUSY: resource busy`,
    ])
  })
})
