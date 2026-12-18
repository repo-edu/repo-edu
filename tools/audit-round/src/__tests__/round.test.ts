import assert from "node:assert/strict"
import { basename, join } from "node:path"
import { test } from "node:test"
import { commitTargetRequest } from "../commit-target.js"
import { resolveTargets } from "../default-target.js"
import { phaseWorkflow, type RoundPhase } from "../phase.js"
import { panelPhases } from "../phase-runs.js"
import { RunClock } from "../run-clock.js"
import {
  type Assistant,
  roundRun as allocateRound,
  type Phase,
  pinned,
  pinnedCoder,
  RoundOutput,
  testVetter,
  testWatch,
} from "./configured-runner.js"
import {
  arrange,
  cacheRoot,
  commitTarget,
  controlledRound,
  dueDecision,
  files,
  landedRecords,
  panelReports,
  panelSettings,
  phases,
  repoRoot,
  ruling,
  runRound,
  runRoundOn,
  vetReport,
  vetTag,
  watchPhases,
  withoutAccount,
} from "./controlled-round.js"
import { commitFixture } from "./git-fixture.js"
import { releases, testContext, testSetup } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

/**
 * The fix either leaves an open item for the user or finishes through a due
 * watch. Each route is walked by the failure, rejection and settling tests.
 */
const endings: readonly (readonly [
  ending: "ruling" | "watch",
  phases: readonly RoundPhase[],
])[] = [
  ["ruling", phases],
  ["watch", watchPhases],
]

test("a failed vetter of a panel fails the round once every vetter has ended", async () => {
  const round = controlledRound()
  const failure = {
    status: "failed",
    sessionId: "codex-vet-session",
    reason: "Required work remains blocked by a permission refusal",
  } as const
  const result = await runRoundOn(
    {
      ...files,
      documents: { ...files.documents, vets: panelReports },
      plan: "example.md",
      scope: "1",
    },
    {
      ...round.dependencies,
      runPhase: {
        ...round.dependencies.runPhase,
        async vet(input) {
          round.calls.push(input)
          return input.arguments[1] === panelReports[1]
            ? failure
            : {
                status: "finished",
                sessionId: "vet-session",
                reviews: [{ number: 1, tier: "B", verdict: "accept" }],
              }
        },
      },
    },
    releases,
    panelSettings,
  )
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["audit", "vet", "vet"],
  )
  assert.deepEqual(result.account.reports?.vets, ["abh"])
  assert.deepEqual(result.account.findings[0]?.reviews, [
    { vet: "abh", verdict: "accept", answer: null },
  ])
  const [, codexVet] = panelPhases(
    "implementation",
    files.auditor,
    panelSettings,
  )
  assert.deepEqual(withoutAccount(result), {
    ...failure,
    phase: "vet",
    ...codexVet,
    ...testContext(repoRoot),
    commits: [],
  })
})

/** Which assistant a phase runs on under the test settings. */
function runner(phase: Phase, auditor: Assistant): Assistant {
  if (phase === "audit" || phase === "rebut") return auditor
  if (phase === "vet") return testVetter().assistant
  return "codex"
}

const repoEduDeferrals = [
  {
    deferringRepository: "plan",
    sha: `abcdef0${"0".repeat(33)}`,
    position: 1,
    tier: "c",
    destination: "tool-audit-round",
    title: "Runner correction",
  },
] as const

for (const auditor of ["claude", "codex"] as const) {
  for (const ownerRoot of [repoRoot, "/workspace/plan"]) {
    test(`${auditor} audit uses the selected workflows at ${ownerRoot}`, async () => {
      const report = files.documents.report
      const round = controlledRound()

      const result = await runRound(
        {
          ...files,
          cwd: ownerRoot,
          plan: "../plan/example.md",
          scope: "2-3",
          auditor,
          deferrals: repoEduDeferrals,
        },
        round.dependencies,
      )

      assert.deepEqual(result, {
        status: "finished",
        report,
        cleanAudit: false,
        decision: null,
        watch: null,
        deferralChain: "none",
        commits: landedRecords("repo-edu", round.evidence.subjects).map(
          ({ repository, sha }) => ({ repository, sha }),
        ),
      })
      assert.deepEqual(round.calls, [
        {
          phase: "audit",
          reportScope: {
            target: "example.md 2-3",
            planPhase: null,
            heads: [{ repository: "repo-edu", head: `before-${repoRoot}` }],
          },
          assistant: auditor,
          model: pinned(auditor),
          ...testContext(repoRoot),
          cwd: ownerRoot,
          arguments: [
            files.documents.report,
            "../plan/example.md",
            "2-3",
            { deferrals: repoEduDeferrals },
          ],
          sessionId: null,
        },
        {
          phase: "vet",
          findings: [{ number: 1, tier: "B" }],
          ...testVetter(),
          ...testContext(repoRoot),
          cwd: ownerRoot,
          arguments: [report, vetReport],
          sessionId: null,
        },
        {
          phase: "rebut",
          findings: [{ number: 1, tier: "B" }],
          reviews: [
            {
              vet: vetTag,
              reviews: [{ number: 1, tier: "B", verdict: "revise" }],
            },
          ],
          assistant: auditor,
          model: pinned(auditor),
          ...testContext(repoRoot),
          cwd: ownerRoot,
          arguments: [report, vetReport, files.documents.rebut],
          sessionId: null,
        },
        {
          phase: "fix",
          rulingFile: ruling,
          assistant: "codex",
          model: pinnedCoder(),
          ...testContext(repoRoot),
          cwd: ownerRoot,
          arguments: [
            report,
            vetReport,
            files.documents.rebut,
            { deferrals: repoEduDeferrals },
          ],
          sessionId: null,
        },
      ])
      // The glance reads the round kind's repository record.
      assert.deepEqual(round.glances, [
        {
          cwd: ownerRoot,
          repoEduRoot: repoRoot,
          repository: "repo-edu",
          cacheRoot,
          stem: "example",
        },
      ])
      for (const call of round.calls)
        assert.equal(
          phaseWorkflow(call),
          join(
            ownerRoot,
            ".agents/skills",
            call.phase,
            "references/workflow.md",
          ),
        )
      assert.deepEqual(round.rulings, [])
    })
  }

  test(`the runner requests a reply after the ruling is written with ${auditor} auditing`, async () => {
    const round = controlledRound()
    round.results.fix = {
      status: "needs-ruling",
      sessionId: "fix-session",
    }

    const result = await runRound(
      { ...files, plan: "example.md", scope: "1", auditor },
      round.dependencies,
    )

    assert.deepEqual(
      round.calls.map((call) => call.phase),
      phases,
    )
    assert.equal(round.calls[3].sessionId, null)
    assert.equal(round.calls[3].phase, "fix")
    assert.equal(round.calls[3].rulingFile, ruling)
    assert.deepEqual(
      round.rulings.map((request) => request.document),
      [ruling],
    )
    assert.deepEqual(result, {
      status: "awaiting-ruling",
      report: `${repoRoot}/AUDIT-example.md`,
      sessionId: "fix-session",
      commits: landedRecords("repo-edu", round.evidence.subjects).map(
        ({ repository, sha }) => ({ repository, sha }),
      ),
    })
  })

  for (const [ending, sequence] of endings) {
    for (const phase of sequence) {
      test(`${auditor} round stops at a failed ${phase} on the way to a ${ending} with its recovery identity`, async () => {
        const round = controlledRound()
        arrange(round, ending)
        const failure = {
          status: "failed",
          sessionId: `${phase}-session`,
          reason: "Required work remains blocked by a permission refusal",
        } as const
        round.results[phase] = failure

        const result = await runRound(
          { ...files, plan: "example.md", scope: "1", auditor },
          round.dependencies,
        )

        assert.deepEqual(
          round.calls.map((call) => call.phase),
          sequence.slice(0, sequence.indexOf(phase) + 1),
        )
        assert.deepEqual(round.rulings, [])
        assert.deepEqual(result, {
          ...failure,
          phase,
          assistant: runner(phase, auditor),
          model:
            phase === "fix"
              ? pinnedCoder()
              : phase === "vet"
                ? testVetter().model
                : phase === "watch"
                  ? testWatch().model
                  : pinned(runner(phase, auditor)),
          ...testContext(repoRoot),
          commits:
            phase === "fix" || phase === "watch"
              ? landedRecords("repo-edu", round.evidence.subjects).map(
                  ({ repository, sha }) => ({ repository, sha }),
                )
              : [],
        })
      })
    }
  }
}

test("defaults to Codex and preserves plan arguments as data without inventing a scope", async () => {
  const round = controlledRound()
  const plan = '../plan/a "quoted" plan; $(touch should-not-exist).md'
  await runRound(
    { ...files, ...testContext(repoRoot, "planning"), plan },
    round.dependencies,
  )

  assert.equal(round.calls[0].assistant, "codex")
  assert.deepEqual(round.calls[0].arguments, [files.documents.report, plan])
})

for (const ruling of [false, true]) {
  test(`commit audit ${ruling ? "hands over after its ruling" : "finishes after its fix"} without a watch`, async () => {
    const round = controlledRound()
    if (ruling) arrange(round, "ruling")
    round.decide(dueDecision)
    const commits = ["HEAD-2", "HEAD-1", "HEAD"] as const
    const group = {
      references: commits,
      repository: "repo-edu" as const,
      startingHead: "abc1234",
      commits: ["a".repeat(40)] as const,
      shortReferences: ["abc111", "abc222", "abc123"] as const,
    }
    const result = await runRound(
      { ...files, ...commitTarget(group) },
      round.dependencies,
    )
    assert.equal(result.status, ruling ? "awaiting-ruling" : "finished")
    assert.deepEqual(round.glances, [])
    assert.deepEqual(round.calls[0].arguments, [
      files.documents.report,
      { ...group, originalCommits: group.commits },
    ])
    assert.deepEqual(
      round.calls.map((call) => call.phase),
      phases,
    )
  })
}

test("commit groups keep their starting head after document allocation", async (t) => {
  const fixture = await roundFixture(t)
  const context = testContext(fixture.repoRoot)
  const [target] = await resolveTargets(context, commitTargetRequest(["HEAD"]))
  assert.ok("groups" in target)
  const setup = { ...testSetup(fixture.repoRoot), ...target }
  const allocated = await allocateRound(setup, 0, releases)
  const output = new RoundOutput(allocated, {
    clock: new RunClock(Date.now),
    terminal: { write() {}, status() {}, clear() {} },
  })
  t.after(() => output.close())

  const startingHead = target.groups[0].startingHead
  const currentHead = await commitFixture(
    fixture.repoRoot,
    "obx test(audit-round): advance after allocation",
  )
  assert.notEqual(currentHead, startingHead)

  const round = controlledRound()
  const result = await runRound(
    {
      ...setup,
      documents: allocated.documents,
      transcript: allocated.paths.markdown,
      watch: null,
    },
    round.dependencies,
  )

  assert.equal(result.status, "finished")
  assert.ok(
    basename(allocated.paths.markdown).startsWith(
      `commit-${startingHead.slice(0, 6)}-`,
    ),
  )
  assert.deepEqual(round.calls[0].arguments, [
    allocated.documents.report,
    ...target.groups.map((group) => ({
      ...group,
      originalCommits: group.commits,
    })),
  ])
})

test("retains a failure before the assistant establishes a session", async () => {
  const round = controlledRound()
  round.results.audit = {
    status: "failed",
    sessionId: null,
    reason: "Unable to start the assistant",
  }
  const result = await runRound(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )
  assert.deepEqual(result, {
    ...round.results.audit,
    phase: "audit",
    assistant: "codex",
    model: pinned("codex"),
    ...testContext(repoRoot),
    commits: [],
  })
  assert.equal(round.calls.length, 1)
})

for (const [ending, sequence] of endings) {
  for (const phase of sequence) {
    test(`does not start another phase or retry when ${phase} rejects before a ${ending}`, async () => {
      const failure = new Error("Required run-file write failed")
      const round = controlledRound(async (input) => {
        if (input.phase === phase) throw failure
      })
      arrange(round, ending)

      const result = await runRound(
        { ...files, plan: "example.md", scope: "1" },
        round.dependencies,
      )
      const call = round.calls.at(-1)
      assert.ok(call)
      assert.deepEqual(result, {
        status: "failed",
        sessionId: null,
        phase,
        assistant: call.assistant,
        model: call.model,
        ...testContext(repoRoot),
        reason: failure.message,
        commits:
          phase === "fix" || phase === "watch"
            ? landedRecords("repo-edu", round.evidence.subjects).map(
                ({ repository, sha }) => ({ repository, sha }),
              )
            : [],
      })
      assert.deepEqual(
        round.calls.map((call) => call.phase),
        sequence.slice(0, sequence.indexOf(phase) + 1),
      )
      assert.deepEqual(round.rulings, [])
    })
  }
}

for (const [ending, sequence] of endings) {
  test(`each phase settles before the next starts on the way to a ${ending}`, {
    timeout: 2000,
  }, async () => {
    const entered = sequence.map(() => Promise.withResolvers<void>())
    const release = sequence.map(() => Promise.withResolvers<void>())
    const round = controlledRound(async (input) => {
      if (
        input.phase === "implement" ||
        input.phase === "design" ||
        input.phase === "pick" ||
        input.phase === "plan-design" ||
        input.phase === "plan-pick" ||
        input.phase === "try-report"
      )
        throw new Error(`A round cannot start the ${input.phase} phase`)
      const index = sequence.indexOf(input.phase)
      entered[index].resolve()
      await release[index].promise
    })
    arrange(round, ending)
    const running = runRound(
      { ...files, plan: "example.md", scope: "1" },
      round.dependencies,
    )

    for (let index = 0; index < sequence.length; index += 1) {
      await entered[index].promise
      assert.equal(round.calls.length, index + 1)
      assert.deepEqual(round.rulings, [])
      release[index].resolve()
    }
    assert.equal(
      (await running).status,
      ending === "ruling" ? "awaiting-ruling" : "finished",
    )
  })
}

test("the rebuttal starts fresh for either auditor with the audit selection", async () => {
  for (const auditor of ["claude", "codex"] as const) {
    const round = controlledRound()

    const result = await runRound(
      { ...files, plan: "example.md", scope: "1", auditor },
      round.dependencies,
    )

    assert.equal(result.status, "finished")
    assert.equal(round.calls[2].phase, "rebut")
    assert.equal(round.calls[2].sessionId, null)
    assert.equal(round.calls[2].assistant, auditor)
    assert.deepEqual(round.calls[2].model, round.calls[0].model)
  }
})

for (const auditor of ["claude", "codex"] as const) {
  test(`a vetter that accepts every ${auditor} finding skips the rebuttal on the way to the fix`, async () => {
    const report = files.documents.report
    const round = controlledRound()
    round.results.vet = {
      status: "finished",
      sessionId: "vet-session",
    }
    round.results.fix = {
      status: "finished",
      sessionId: "fix-session",
      settling: null,
    }

    round.evidence.accepted = true
    round.evidence.subjects = [
      "example/impl-audit-1 oth growth-none c1 fix(audit-round): correct",
    ]
    const result = await runRound(
      { ...files, plan: "../plan/example.md", scope: "1", auditor },
      round.dependencies,
    )

    assert.deepEqual(result, {
      status: "finished",
      report,
      cleanAudit: false,
      decision: null,
      watch: null,
      deferralChain: "none",
      commits: landedRecords("repo-edu", round.evidence.subjects).map(
        ({ repository, sha }) => ({ repository, sha }),
      ),
    })
    // Every verdict is an accept, so the auditor has nothing to answer.
    assert.deepEqual(
      round.calls.map((call) => call.phase),
      ["audit", "vet", "fix"],
    )
    assert.deepEqual(round.calls[2], {
      phase: "fix",
      rulingFile: ruling,
      assistant: "codex",
      model: pinnedCoder(),
      ...testContext(repoRoot),
      arguments: [report, vetReport],
      sessionId: null,
    })
    assert.deepEqual(round.rulings, [])
  })
}

for (const [reader, phase, sessionId, called] of [
  ["readSteps", "audit", null, []],
  ["readHead", "audit", null, []],
  ["readRecords", "fix", "fix-session", ["audit", "vet", "rebut", "fix"]],
] as const) {
  test(`${reader} failure stops the round with the owning phase and recovery session`, async () => {
    const round = controlledRound()
    const result = await runRound(
      { ...files, plan: "example.md", scope: "1" },
      {
        ...round.dependencies,
        [reader]: async () => {
          throw new Error("Unreadable evidence")
        },
      },
    )
    assert.equal(result.status, "failed")
    if (result.status !== "failed") return
    assert.equal(result.phase, phase)
    assert.equal(result.sessionId, sessionId)
    assert.equal(result.reason, "Unreadable evidence")
    assert.deepEqual(
      round.calls.map((call) => call.phase),
      called,
    )
    assert.deepEqual(round.glances, [])
  })
}
