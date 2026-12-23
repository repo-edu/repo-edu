import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { execa } from "execa"
import { installationRoot } from "../context.js"
import type { PhaseInput } from "../phase.js"
import { phasePrompt } from "../phase-prompt.js"
import { pinned, runCommand } from "./configured-runner.js"
import { fixture, testContext } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

// These integration checks exercise files owned by both checkouts. Ordinary
// CI checks out Repo Edu alone; the controlled round tests need no peer.
const checkoutRequirement =
  process.platform === "win32"
    ? "The planning command supports macOS and Linux"
    : !existsSync(join(installationRoot, "../plan"))
      ? "Requires the sibling plan checkout"
      : false

test("watch evidence reaches the assistant but is omitted from the log prompt", async (t) => {
  const f = await fixture(t)
  const evidence = '{\n  "commits": ["Complete episode evidence"]\n}'
  const { text, log } = phasePrompt({
    ...testContext(f.root),
    phase: "watch",
    assistant: "codex",
    model: pinned("codex"),
    sessionId: null,
    arguments: [],
    evidence,
  })
  assert.ok(text.endsWith(`Joined watch evidence:\n${evidence}`))
  assert.ok(log.endsWith("Joined watch evidence:\n(contents omitted from log)"))
  assert.ok(!log.includes(evidence))
})

for (const working of ["repo-edu", "plan"] as const) {
  test(`published ${working} workflow headers supply every phase's current instructions`, {
    skip: checkoutRequirement,
  }, async () => {
    const context = testContext(
      installationRoot,
      working === "plan" ? "planning" : "implementation",
    )
    for (const assistant of ["claude", "codex"] as const) {
      for (const phase of [
        "audit",
        "vet",
        "rebut",
        "rule",
        "fix",
        "watch",
      ] as const) {
        const { text: prompt } = phasePrompt({
          ...context,
          phase,
          assistant,
          model: pinned(assistant),
          sessionId: null,
          arguments: ["input.md", "output.md", "review.md"],
          rulingFile: "ruling.md",
          evidence: "Episode facts",
          options: ["claude", "codex"],
        } as PhaseInput)
        const protocol = `Source file: ${join(installationRoot, ".agents/references/round-protocol.md")}\n`
        assert.equal(
          prompt.split(protocol).length,
          2,
          `${working} ${assistant} ${phase}`,
        )
        assert.ok(prompt.includes("End of supplied phase instructions."))
        const simple = `Source file: ${join(context.planRoot, "home/claude/commands/simple.md")}\n`
        assert.equal(
          prompt.split(simple).length,
          2,
          `${working} ${assistant} ${phase}`,
        )
        assert.match(prompt, /skip its confirm-and-wait step/)
        // No phase receives a chat launcher; the workflow header supplies everything.
        assert.doesNotMatch(
          prompt,
          /Source file: .*\/(SKILL\.md|commands\/(audit|vet|rebut|rule|fix|watch)\.md)\n/,
        )
      }
      if (working === "plan") {
        const { roundKind: _roundKind, ...planContext } = context
        const { text: planDesignPrompt } = phasePrompt({
          ...planContext,
          phase: "plan-design",
          number: 1,
          assistant,
          model: pinned(assistant),
          sessionId: null,
          arguments: [
            "example",
            ["/plan-evidence/active/example.requirements.1.md"],
          ],
        })
        for (const source of [
          join(
            context.planRoot,
            ".agents/skills/plan-design/references/workflow.md",
          ),
          join(installationRoot, "glossaries/audit-round.md"),
          join(context.planRoot, "home/claude/commands/simple.md"),
          join(context.planRoot, "BOUNDARIES.md"),
          join(context.planRoot, ".agents/references/requirements-contract.md"),
        ]) {
          assert.equal(
            planDesignPrompt.split(`Source file: ${source}\n`).length,
            2,
            `plan-design ${assistant} ${source}`,
          )
        }
        const { text: planPickPrompt } = phasePrompt({
          ...planContext,
          phase: "plan-pick",
          assistant,
          model: pinned(assistant),
          sessionId: null,
          arguments: [
            "example",
            "abh",
            "claude-opus-5 high",
            ["/plan-evidence/active/example.requirements.1.md"],
            ["/plan-evidence/active/example.statements.1.md"],
            ["/plan-evidence/active/example-design-01.abh.md"],
          ],
        })
        for (const source of [
          join(
            context.planRoot,
            ".agents/skills/plan-pick/references/workflow.md",
          ),
          join(installationRoot, "glossaries/audit-round.md"),
          join(context.planRoot, "home/claude/commands/simple.md"),
          join(installationRoot, ".agents/references/round-protocol.md"),
          join(installationRoot, ".agents/references/plan-grammar.md"),
          join(installationRoot, ".agents/references/subject-grammar.md"),
          join(context.planRoot, "BOUNDARIES.md"),
          join(context.planRoot, "GROWTH-PATTERNS.md"),
          join(context.planRoot, ".agents/references/requirements-contract.md"),
          join(context.planRoot, ".agents/references/lifecycle.md"),
          join(context.planRoot, ".agents/references/planning-rules.md"),
          join(context.planRoot, ".agents/references/commit-convention.md"),
          join(installationRoot, "tools/audit-round/src/listed-files.json"),
        ]) {
          assert.equal(
            planPickPrompt.split(`Source file: ${source}\n`).length,
            2,
            `plan-pick ${assistant} ${source}`,
          )
        }
      }
      if (working === "repo-edu") {
        const { text: filePrompt } = phasePrompt({
          ...context,
          phase: "audit",
          assistant,
          model: pinned(assistant),
          sessionId: null,
          arguments: ["report.md", "packages/domain/src/roster.ts"],
          reportScope: {
            target: "packages/domain/src/roster.ts",
            planPhase: null,
            heads: [{ repository: "repo-edu", head: "abcdef" }],
            fileAudit: true,
          },
        })
        assert.ok(
          filePrompt.includes(
            `Source file: ${join(installationRoot, ".agents/skills/audit/references/file-audit.md")}\n`,
          ),
        )
        assert.ok(
          filePrompt.includes(
            `Source file: ${join(installationRoot, ".agents/references/round-protocol.md")}\n`,
          ),
        )
        assert.ok(
          filePrompt.includes(
            `Source file: ${join(context.planRoot, "home/claude/commands/simple.md")}\n`,
          ),
        )
        const { text: seedBuildPrompt } = phasePrompt({
          ...context,
          phase: "implement",
          seedBuild: true,
          number: 1,
          seed: "Name: create-result\nScope: Create result reporting",
          assistant,
          model: pinned(assistant),
          sessionId: null,
          arguments: ["create-result", "gemini-4-neon", "xhigh"],
          rulingFile: "build-01-ruling.gbx.md",
        })
        for (const source of [
          join(
            installationRoot,
            ".agents/skills/implement/references/seed-build.md",
          ),
          join(
            installationRoot,
            ".agents/skills/implement/references/workflow.md",
          ),
          join(installationRoot, ".agents/references/round-protocol.md"),
          join(installationRoot, ".agents/references/subject-grammar.md"),
          join(installationRoot, ".agents/references/round-grammar.md"),
          join(installationRoot, "glossaries/audit-round.md"),
        ]) {
          assert.equal(
            seedBuildPrompt.split(`Source file: ${source}\n`).length,
            2,
            `seed-build ${assistant} ${source}`,
          )
        }
        assert.ok(
          seedBuildPrompt.includes(
            "Seed (as given):\nName: create-result\nScope: Create result reporting",
          ),
        )
        assert.ok(!seedBuildPrompt.includes("seed-try-report.md"))
        const { text: tryReportPrompt } = phasePrompt({
          ...context,
          phase: "try-report",
          seed: "Name: create-result\nScope: Create result reporting",
          extraDirectories: ["/workspace/repo-edu-try-create-result-1"],
          assistant,
          model: pinned(assistant),
          sessionId: null,
          arguments: ["create-result", "1".repeat(40), []],
        })
        for (const source of [
          join(
            installationRoot,
            "tools/audit-round/references/seed-try-report.md",
          ),
          join(installationRoot, "glossaries/audit-round.md"),
          join(context.planRoot, "home/claude/commands/simple.md"),
        ]) {
          assert.equal(
            tryReportPrompt.split(`Source file: ${source}\n`).length,
            2,
            `try-report ${assistant} ${source}`,
          )
        }
        assert.ok(
          tryReportPrompt.includes(
            "Seed (as given):\nName: create-result\nScope: Create result reporting",
          ),
        )
        const { text: fileMergePrompt } = phasePrompt({
          ...context,
          phase: "merge",
          fileAudit: true,
          assistant,
          model: pinned(assistant),
          sessionId: null,
          target: "packages/domain/src/roster.ts",
          reports: [],
          arguments: ["packages/domain/src/roster.ts", [], "merge.md"],
        })
        for (const source of [
          join(
            installationRoot,
            ".agents/skills/audit/references/file-audit-merge.md",
          ),
          join(
            installationRoot,
            ".agents/skills/audit/references/round-merge.md",
          ),
          join(
            installationRoot,
            ".agents/skills/audit/references/file-audit.md",
          ),
          join(installationRoot, ".agents/references/round-protocol.md"),
          join(context.planRoot, "home/claude/commands/simple.md"),
          join(installationRoot, "glossaries/audit-round.md"),
        ]) {
          assert.equal(
            fileMergePrompt.split(`Source file: ${source}\n`).length,
            2,
            `file-audit-merge ${assistant} ${source}`,
          )
        }
        const { text: roundMergePrompt } = phasePrompt({
          ...context,
          phase: "merge",
          assistant,
          model: pinned(assistant),
          sessionId: null,
          target: "example.md",
          reports: [],
          arguments: ["example.md", [], "merge.md"],
        })
        for (const source of [
          join(
            installationRoot,
            ".agents/skills/audit/references/round-merge.md",
          ),
          join(installationRoot, ".agents/references/round-protocol.md"),
          join(context.planRoot, "home/claude/commands/simple.md"),
          join(installationRoot, "glossaries/audit-round.md"),
        ]) {
          assert.equal(
            roundMergePrompt.split(`Source file: ${source}\n`).length,
            2,
            `round-merge ${assistant} ${source}`,
          )
        }
        assert.ok(
          !roundMergePrompt.includes(
            join(
              installationRoot,
              ".agents/skills/audit/references/file-audit-merge.md",
            ),
          ),
          `round-merge ${assistant} must not load file-audit-merge.md`,
        )
        assert.ok(
          !roundMergePrompt.includes(
            join(
              installationRoot,
              ".agents/skills/audit/references/file-audit.md",
            ),
          ),
          `round-merge ${assistant} must not load file-audit.md`,
        )
      }
    }
  })

  test(`the published ${working} pnpm entry resolves the runner without changing directories`, {
    skip: checkoutRequirement,
  }, async (t) => {
    const f = await fixture(t)
    const bin = join(f.root, "bin")
    await mkdir(bin)
    // Even a regression into startup must never reach a real assistant.
    for (const assistant of ["claude", "codex", "agy"]) {
      await writeFile(
        join(bin, assistant),
        '#!/bin/sh\nprintf "unexpected assistant invocation" >> "$AUDIT_TEST_CALLS"\nexit 97\n',
        { mode: 0o755 },
      )
    }
    const calls = join(f.root, "unexpected-calls")
    const cwd =
      working === "plan" ? join(installationRoot, "../plan") : installationRoot
    const options = {
      cwd,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        AUDIT_TEST_CALLS: calls,
        XDG_CACHE_HOME: join(f.root, "cache"),
      },
      reject: false,
      timeout: 30_000,
    }
    const help = await execa("pnpm", ["audit-round", "--help"], options)
    assert.equal(help.exitCode, 0, help.stderr)
    assert.match(help.stdout, /Usage: audit-round/)
    const invalid = [
      ["round", "example.md", "0"],
      ["round", "../plan/example.md", "1"],
    ]
    for (const args of invalid) {
      const result = await execa("pnpm", ["audit-round", ...args], options)
      assert.equal(result.exitCode, 2, result.stderr)
      assert.match(
        result.stderr,
        /positive step number|Name the plan by its stem/,
      )
    }
    await assert.rejects(readFile(calls), { code: "ENOENT" })
  })
}

for (const auditor of ["codex", "claude"] as const) {
  for (const clean of [false, true]) {
    test(`planning hook records ${auditor}'s actual capability and phase models for ${clean ? "clean" : "findings"}`, {
      skip: checkoutRequirement,
    }, async (t) => {
      const f = await roundFixture(
        t,
        auditor,
        "plan",
        false,
        clean ? null : "b",
        false,
        "plan",
      )
      assert.equal(
        await runCommand(
          ["round", "example.md", "--auditor", auditor === "codex" ? "o" : "a"],
          f.runtime,
          f.options,
        ),
        0,
      )
      const call = (await f.prompts()).find(
        (call) =>
          call.assistant === "codex" && /^Run the fix phase /.test(call.prompt),
      )
      const message = join(f.root, "commit-message")
      const suffix = clean
        ? "clean: record a clean round"
        : "growth-none b1: correct the plan"
      const bullet = clean
        ? "Preserve the decision."
        : "B [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Preserve: the decision."
      await writeFile(
        message,
        `example/plan-audit ${auditor === "codex" ? "o" : "a"} ${suffix}\n\ngpt-6-astra high\n\n- ${bullet}\n`,
      )
      await execa(
        "sh",
        [join(installationRoot, "../plan/hooks/commit-msg"), message],
        {
          cwd: f.planRoot,
          env: {
            COMMIT_AUDITOR: call.auditor,
            COMMIT_PHASES: call.phases,
            COMMIT_SERIES: "",
            COMMIT_OPEN_CONTESTS: "",
          },
        },
      )
      assert.equal(
        await readFile(message, "utf8"),
        `example/plan-audit ${call.auditor} ${suffix}\n\n${call.phases}\n\n- ${bullet}\n`,
      )
    })
  }
}
