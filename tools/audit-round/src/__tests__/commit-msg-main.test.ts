import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { execa } from "execa"
import type { Repository } from "../subject.js"
import {
  codeFinding,
  message,
  planFinding,
  planningFinding,
  stamp,
} from "./commit-msg-fixture.js"

test("the hook entry writes the derived sequence and leaves a refused file untouched", async () => {
  const directory = await mkdtemp(join(tmpdir(), "commit-msg-"))
  try {
    const file = join(directory, "COMMIT_EDITMSG")
    const main = fileURLToPath(
      new URL("../commit-msg-main.ts", import.meta.url),
    )
    const run = (
      repository: Repository,
      env: Record<string, string> = {},
      changedPaths = "",
    ) =>
      execa(
        process.execPath,
        ["--import", import.meta.resolve("tsx"), main, repository, file],
        {
          env: {
            COMMIT_AUDITOR: "",
            COMMIT_PHASES: "",
            COMMIT_FORM: "",
            COMMIT_OPEN_CONTESTS: "",
            ...env,
          },
          input: changedPaths,
          reject: false,
        },
      )
    await writeFile(
      file,
      `example/plan-audit o growth-none !a9: s\n\n${planningFinding}\n`,
    )
    const result = await run("plan", {
      COMMIT_AUDITOR: "otx",
      COMMIT_PHASES: "audit: gpt-6-astra xhigh",
    })
    assert.equal(result.exitCode, 0, result.stderr)
    assert.equal(
      await readFile(file, "utf8"),
      message(
        "example/plan-audit otx growth-none c1: s",
        planningFinding,
        "audit: gpt-6-astra xhigh",
      ),
    )
    const blockedInput = message("example/impl-audit-1 oth clean: blocked")
    for (const repository of ["repo-edu", "plan"] as const) {
      await writeFile(file, blockedInput)
      const blocked = await run(repository, { COMMIT_OPEN_CONTESTS: "2,5" })
      assert.equal(blocked.exitCode, 1)
      assert.match(blocked.stderr, /findings 2, 5 still need/)
      assert.equal(await readFile(file, "utf8"), blockedInput)
    }
    for (const subject of [
      "example/impl-audit-1 oth growth-none docs(x)",
      "example/impl-audit-1 oth",
      "oth growth-none docs(x)",
    ]) {
      await writeFile(file, message(`${subject}: s`, planFinding))
      const accepted = await run("plan")
      assert.equal(accepted.exitCode, 0, accepted.stderr)
      assert.equal(
        await readFile(file, "utf8"),
        stamp(message(`${subject}: s`, planFinding), "plan"),
      )
      const input = message(`${subject}: s`, planningFinding)
      await writeFile(file, input)
      const refused = await run("plan")
      assert.equal(refused.exitCode, 1)
      assert.match(refused.stderr, /field.*only to a planning audit/)
      assert.equal(await readFile(file, "utf8"), input)
    }
    for (const repository of ["repo-edu", "plan"] as const) {
      const finding =
        repository === "repo-edu"
          ? codeFinding
          : codeFinding.replace("- [C]", "- C")
      for (const [location, accepted, reason] of [
        ["[area:tool-audit-round]", true, null],
        ["[area:tool-audit-rounds]", false, /unknown primary area/],
        ["[area:cover-llm-runtime]", false, /unknown primary area/],
        ["[area:tool-audit-round] [cover:cover-llm-runtime]", true, null],
        [
          "[area:tool-audit-round] [cover:tool-audit-round]",
          false,
          /unknown cover area/,
        ],
        [
          "[area:tool-audit-round] [cover:retired-cover]",
          false,
          /unknown cover area/,
        ],
      ] as const) {
        const input = message(
          "oth growth-none fix(audit-round): correct the record",
          finding.replace("[area:tool-audit-round]", location),
        )
        await writeFile(file, input)
        const checked = await run(repository)
        assert.equal(checked.exitCode, accepted ? 0 : 1, checked.stderr)
        if (accepted)
          assert.equal(await readFile(file, "utf8"), stamp(input, repository))
        else {
          assert.match(checked.stderr, reason)
          assert.match(checked.stderr, /subject-grammar\.md/)
          assert.equal(await readFile(file, "utf8"), input)
        }
      }
    }
    const offPlan = message("oth growth-none docs(repo): s", codeFinding)
    await writeFile(file, offPlan)
    const listed = await run(
      "repo-edu",
      {},
      "README.md\0.agents/skills/watch/references/new.md\0",
    )
    assert.equal(listed.exitCode, 1)
    assert.match(
      listed.stderr,
      /\.agents\/skills\/watch\/references\/new\.md is a listed file/,
    )
    assert.equal(await readFile(file, "utf8"), offPlan)
    const unlisted = await run("repo-edu", {}, "README.md\0")
    assert.equal(unlisted.exitCode, 0, unlisted.stderr)
    for (const repository of ["repo-edu", "plan"] as const) {
      const finding = repository === "repo-edu" ? codeFinding : planFinding
      await writeFile(file, message("oth growth-none docs(repo): s", finding))
      const series = await run(repository, {
        COMMIT_FORM: "commit-804833/commit-audit",
      })
      assert.equal(series.exitCode, 0, series.stderr)
      assert.equal(
        await readFile(file, "utf8"),
        message(
          "commit-804833/commit-audit oth growth-none c1 docs(repo): s",
          finding,
        ),
      )
    }
    const fileAuditInput = message(
      "gbx growth-none fix(pkg-domain): s",
      codeFinding,
    )
    await writeFile(file, fileAuditInput)
    const fileAuditStamped = await run("repo-edu", {
      COMMIT_AUDITOR: "abx",
      COMMIT_PHASES:
        "audit, vet: claude-opus-5-5 xhigh\nfix: gemini-4-neon xhigh\nAudit and vet took 8 min.",
      COMMIT_FORM: "file-roster.ts-58b58/file-audit",
    })
    assert.equal(fileAuditStamped.exitCode, 0, fileAuditStamped.stderr)
    assert.equal(
      await readFile(file, "utf8"),
      message(
        "file-roster.ts-58b58/file-audit abx growth-none c1 fix(pkg-domain): s",
        codeFinding,
        "audit, vet: claude-opus-5-5 xhigh\nfix: gemini-4-neon xhigh\nAudit and vet took 8 min.",
      ),
    )
    const fileAuditPlanInput = message(
      "gbx growth-none docs(x): s",
      planFinding,
    )
    await writeFile(file, fileAuditPlanInput)
    const fileAuditPlanRefused = await run("plan", {
      COMMIT_FORM: "file-roster.ts-58b58/file-audit",
    })
    assert.equal(fileAuditPlanRefused.exitCode, 1)
    assert.match(fileAuditPlanRefused.stderr, /belongs to the Repo Edu/)
    assert.equal(await readFile(file, "utf8"), fileAuditPlanInput)
    await writeFile(file, fileAuditInput)
    const fileAuditListedRefused = await run(
      "repo-edu",
      { COMMIT_FORM: "file-roster.ts-58b58/file-audit" },
      ".agents/references/round-protocol.md\0",
    )
    assert.equal(fileAuditListedRefused.exitCode, 1)
    assert.match(
      fileAuditListedRefused.stderr,
      /\.agents\/references\/round-protocol\.md is a listed file/,
    )
    assert.equal(await readFile(file, "utf8"), fileAuditInput)
    const joined = message(
      "oth fix(audit-round): correct the record",
      `${codeFinding}\n${codeFinding.replace("[C] ", "[C]")}`,
    )
    await writeFile(file, joined)
    const joinedResult = await run("repo-edu")
    assert.equal(joinedResult.exitCode, 1)
    assert.match(joinedResult.stderr, /finding bullet.*needs location/)
    assert.equal(await readFile(file, "utf8"), joined)
    const missing = message(
      "oth fix(audit-round): correct the record",
      codeFinding.replace("[reach:developer] ", ""),
    )
    await writeFile(file, missing)
    const refused = await run("repo-edu")
    assert.equal(refused.exitCode, 1)
    assert.match(refused.stderr, /finding bullet.*reach/)
    assert.equal(await readFile(file, "utf8"), missing)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
