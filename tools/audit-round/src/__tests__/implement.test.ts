import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import type { LogCommit } from "../episode-log.js"
import {
  type ImplementationDependencies,
  type ImplementerResume,
  prepareImplementation,
  runImplementation,
} from "../implement.js"
import {
  type ImplementationProgress,
  implementationProgress,
} from "../implementation-progress.js"
import type { PlanImplementInput } from "../phase.js"
import { phasePrompt } from "../phase-prompt.js"
import { implementationPhase } from "../phase-runs.js"
import type { PlanStep } from "../plan-steps.js"
import { recoveryCommand } from "../requests.js"
import type { Coder } from "../settings.js"
import type { Repository } from "../subject.js"
import { commitFixture } from "./git-fixture.js"
import { fixture, testContext } from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

const coder: Coder = {
  assistant: "codex",
  model: "gpt-6.1-sol",
  effort: "xhigh",
}

function commit(subject: string, index: number): LogCommit {
  return {
    sha: String(index).padStart(40, "0"),
    committedAt: new Date(index * 1000).toISOString(),
    subject,
    body: "",
    files: [],
    renames: [],
  }
}

function mutableProgress(steps: readonly PlanStep[]) {
  const logs: Record<Repository, LogCommit[]> = { plan: [], "repo-edu": [] }
  let next = 1
  const read = (): ImplementationProgress =>
    implementationProgress(logs, "example", steps)
  const land = (repository: Repository, step: number) => {
    logs[repository].unshift(
      commit(`example/impl-${step} obx feat(audit-round): fixture`, next++),
    )
  }
  return { logs, read, land }
}

function input(
  steps: readonly PlanStep[],
  resume: ImplementerResume | null = null,
) {
  const context = testContext("/repo-edu")
  return {
    ...context,
    plan: `${context.activeRoot}/example.md`,
    stem: "example",
    steps,
    selectedSteps: steps,
    coder,
    phaseRun: implementationPhase(coder),
    release: coder.model,
    effort: coder.effort,
    resume,
  }
}

/** Dependencies that land each implementer's shares unless its call is told to fail. */
function recoveryDependencies(
  history: ReturnType<typeof mutableProgress>,
  failing: (call: number) => boolean = () => false,
) {
  const implementers: PlanImplementInput[] = []
  const opened: [number, string | null][] = []
  const messages: string[] = []
  const markers: Repository[] = []
  const dependencies: ImplementationDependencies = {
    readProgress: async () => history.read(),
    openStep: async (step, _shares, resumedSession) => {
      opened.push([step.number, resumedSession])
      return { rulingFile: "/ruling.md" }
    },
    runImplementer: async (phase) => {
      implementers.push(phase)
      if (failing(implementers.length))
        return {
          status: "failed",
          sessionId: phase.sessionId ?? `step-${phase.arguments[1]}`,
          reason: "stream disconnected",
        }
      for (const repository of phase.arguments[2])
        history.land(repository, phase.arguments[1])
      return {
        status: "finished",
        sessionId: phase.sessionId ?? `step-${phase.arguments[1]}`,
      }
    },
    checkFile: async () => {},
    requestRuling: async () => null,
    markImplemented: async (repository) => {
      markers.push(repository)
      return {
        sha: `${repository}-marker`,
        subject: `example/implemented obx: ${repository}`,
      }
    },
    message: async (text) => {
      messages.push(text)
    },
  }
  return { dependencies, implementers, opened, messages, markers }
}

test("implementation requires an assigned ready marker before implementers start", async (t) => {
  const f = await roundFixture(t)
  const context = {
    ...f.runtime,
    repoEduRoot: f.repoRoot,
    planRoot: f.planRoot,
    activeRoot: f.activeRoot,
  }
  await assert.rejects(
    prepareImplementation(context, "example"),
    /has no ready marker/,
  )
  await commitFixture(
    f.planRoot,
    "example/ready: declare the plan ready for implementation",
  )
  await assert.rejects(
    prepareImplementation(context, "example"),
    /ready marker without a coder assignment/,
  )
  await commitFixture(
    f.planRoot,
    "example/ready: assign the coder\n\nCoder: codex gpt-6.1-sol xhigh",
  )
  const prepared = await prepareImplementation(context, "example", "1")
  assert.deepEqual(prepared.coder, coder)
  assert.deepEqual(prepared.selectedSteps, [
    { number: 1, repositories: ["repo-edu"] },
  ])
})

test("landed-share scans keep the two repository histories independent", () => {
  const steps: PlanStep[] = [{ number: 1, repositories: ["plan", "repo-edu"] }]
  const progress = implementationProgress(
    {
      plan: [],
      "repo-edu": [
        commit("example/impl-1 obx feat(audit-round): Repo Edu share", 1),
      ],
    },
    "example",
    steps,
  )
  assert.deepEqual(progress.repositories, [
    {
      repository: "repo-edu",
      name: "Repo Edu",
      pending: [],
      marker: "missing",
    },
    {
      repository: "plan",
      name: "the plan repo",
      pending: [1],
      marker: "missing",
    },
  ])
})

test("remaining shares run in step order and markers follow the last hosted share", async () => {
  const steps: PlanStep[] = [
    { number: 1, repositories: ["plan", "repo-edu"] },
    { number: 2, repositories: ["repo-edu"] },
  ]
  const history = mutableProgress(steps)
  history.land("repo-edu", 1)
  const implementers: PlanImplementInput[] = []
  const markers: Repository[] = []
  const result = await runImplementation(input(steps), {
    readProgress: async () => history.read(),
    openStep: async () => ({ rulingFile: "/ruling.md" }),
    runImplementer: async (phase) => {
      implementers.push(phase)
      for (const repository of phase.arguments[2])
        history.land(repository, phase.arguments[1])
      return {
        status: "finished",
        sessionId: `step-${phase.arguments[1]}`,
      }
    },
    checkFile: async () => {},
    requestRuling: async () => null,
    markImplemented: async (repository) => {
      markers.push(repository)
      return {
        sha: `${repository}-marker`,
        subject: `example/implemented obx: ${repository}`,
      }
    },
    message: async () => {},
  })
  assert.equal(result.status, "finished")
  assert.deepEqual(
    implementers.map((implementer) => [
      implementer.arguments[1],
      implementer.arguments[2],
      implementer.sessionId,
    ]),
    [
      [1, ["plan"], null],
      [2, ["repo-edu"], null],
    ],
  )
  assert.deepEqual(markers, ["repo-edu", "plan"])
})

test("a failed implementer stops before the next step and retains its recovery command", async () => {
  const steps: PlanStep[] = [
    { number: 1, repositories: ["repo-edu"] },
    { number: 2, repositories: ["repo-edu"] },
  ]
  const history = mutableProgress(steps)
  let calls = 0
  const result = await runImplementation(input(steps), {
    readProgress: async () => history.read(),
    openStep: async () => ({ rulingFile: "/ruling.md" }),
    runImplementer: async () => {
      calls += 1
      return {
        status: "failed",
        sessionId: "failed-session",
        reason: "implementer failed",
      }
    },
    checkFile: async () => {},
    requestRuling: async () => null,
    markImplemented: async () => {
      throw new Error("marker must not be written")
    },
    message: async () => {},
  })
  assert.equal(calls, 1)
  assert.equal(result.status, "failed")
  if (result.status !== "failed") throw new Error("Expected a failed result")
  assert.equal(result.step, 1)
  assert.equal(result.reason, "implementer failed")
  assert.ok(result.session)
  assert.match(
    recoveryCommand(result.session),
    /codex .*resume.*failed-session/,
  )
})

test("a finished implementer without every requested share stops the sequence", async () => {
  const steps: PlanStep[] = [
    { number: 1, repositories: ["plan", "repo-edu"] },
    { number: 2, repositories: ["repo-edu"] },
  ]
  const history = mutableProgress(steps)
  let calls = 0
  const result = await runImplementation(input(steps), {
    readProgress: async () => history.read(),
    openStep: async () => ({ rulingFile: "/ruling.md" }),
    runImplementer: async () => {
      calls += 1
      history.land("repo-edu", 1)
      return { status: "finished", sessionId: "incomplete-session" }
    },
    checkFile: async () => {},
    requestRuling: async () => null,
    markImplemented: async () => {
      throw new Error("marker must not be written")
    },
    message: async () => {},
  })
  assert.equal(calls, 1)
  assert.deepEqual(result, {
    status: "failed",
    step: 1,
    reason: "Implementer finished without landing step 1 in the plan repo.",
    session: {
      ...testContext("/repo-edu"),
      ...implementationPhase(coder),
      sessionId: "incomplete-session",
    },
  })
})

test("a ruling reply resumes the same implementer without adding a time argument", async () => {
  const steps: PlanStep[] = [{ number: 1, repositories: ["repo-edu"] }]
  const history = mutableProgress(steps)
  const calls: PlanImplementInput[] = []
  let checked = false
  const dependencies: ImplementationDependencies = {
    readProgress: async () => history.read(),
    openStep: async () => ({ rulingFile: "/implementation-ruling.md" }),
    runImplementer: async (phase) => {
      calls.push(phase)
      if (calls.length === 1)
        return { status: "needs-ruling", sessionId: "ruling-session" }
      history.land("repo-edu", 1)
      return { status: "finished", sessionId: "ruling-session" }
    },
    checkFile: async (file) => {
      assert.equal(file, "/implementation-ruling.md")
      checked = true
    },
    requestRuling: async () => "Use the existing parser.",
    markImplemented: async () => ({
      sha: "marker",
      subject: "example/implemented obx: Repo Edu",
    }),
    message: async () => {},
  }
  assert.equal(
    (await runImplementation(input(steps), dependencies)).status,
    "finished",
  )
  assert.equal(checked, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].sessionId, null)
  assert.equal(calls[1].sessionId, "ruling-session")
  assert.equal(calls[1].rulingReply, "Use the existing parser.")
  assert.deepEqual(calls[1].arguments, calls[0].arguments)
  assert.equal(calls[1].arguments.length, 5)
})

test("a recovery resumes the failed session on its step without inventing a reply", async () => {
  const steps: PlanStep[] = [
    { number: 1, repositories: ["repo-edu"] },
    { number: 2, repositories: ["repo-edu"] },
  ]
  const history = mutableProgress(steps)
  const run = recoveryDependencies(history)
  const result = await runImplementation(
    input(steps, { step: 1, sessionId: "failed-session" }),
    run.dependencies,
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(
    run.implementers.map((implementer) => [
      implementer.arguments[1],
      implementer.sessionId,
    ]),
    [
      [1, "failed-session"],
      [2, null],
    ],
  )
  assert.equal(run.implementers[0].rulingReply, undefined)
  assert.equal("rulingReply" in run.implementers[0], false)
  assert.deepEqual(run.opened, [
    [1, "failed-session"],
    [2, null],
  ])
  assert.match(
    run.messages[0],
    /Step 1: resuming session failed-session for the remaining share in Repo Edu\./,
  )
  assert.deepEqual(run.markers, ["repo-edu"])
  const prompt = phasePrompt(run.implementers[0]).text
  assert.match(prompt, /in this resumed session/)
  assert.match(prompt, /Continue the supplied workflow in this resumed session/)
  assert.doesNotMatch(prompt, /User reply|Source file:/)
})

test("a recovered two-repo step resumes only its unproved share", async () => {
  const steps: PlanStep[] = [{ number: 1, repositories: ["plan", "repo-edu"] }]
  const history = mutableProgress(steps)
  history.land("repo-edu", 1)
  const run = recoveryDependencies(history)
  const result = await runImplementation(
    input(steps, { step: 1, sessionId: "failed-session" }),
    run.dependencies,
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(
    run.implementers.map((implementer) => [
      implementer.arguments[2],
      implementer.sessionId,
    ]),
    [[["plan"], "failed-session"]],
  )
  assert.deepEqual(run.markers, ["repo-edu", "plan"])
})

test("a landed named step leaves its session unused and later steps start fresh", async () => {
  const steps: PlanStep[] = [
    { number: 1, repositories: ["repo-edu"] },
    { number: 2, repositories: ["repo-edu"] },
    { number: 3, repositories: ["repo-edu"] },
  ]
  const history = mutableProgress(steps)
  history.land("repo-edu", 1)
  const run = recoveryDependencies(history)
  const result = await runImplementation(
    input(steps, { step: 1, sessionId: "landed-session" }),
    run.dependencies,
  )
  assert.equal(result.status, "finished")
  assert.equal(
    run.messages[0],
    "Step 1 has no pending selected share, so session landed-session stays unused.",
  )
  assert.deepEqual(
    run.implementers.map((implementer) => [
      implementer.arguments[1],
      implementer.sessionId,
    ]),
    [
      [2, null],
      [3, null],
    ],
  )
  assert.deepEqual(run.opened, [
    [2, null],
    [3, null],
  ])
})

test("a recovered implementer that fails again keeps its step and latest session", async () => {
  const steps: PlanStep[] = [
    { number: 1, repositories: ["repo-edu"] },
    { number: 2, repositories: ["repo-edu"] },
  ]
  const history = mutableProgress(steps)
  const run = recoveryDependencies(history, () => true)
  const result = await runImplementation(
    input(steps, { step: 1, sessionId: "failed-session" }),
    run.dependencies,
  )
  assert.equal(run.implementers.length, 1)
  assert.equal(result.status, "failed")
  if (result.status !== "failed") throw new Error("Expected a failed result")
  assert.equal(result.step, 1)
  assert.equal(result.session?.sessionId, "failed-session")
  assert.deepEqual(run.markers, [])
})

test("a sessionless failure retains no session to resume", async () => {
  const steps: PlanStep[] = [{ number: 1, repositories: ["repo-edu"] }]
  const history = mutableProgress(steps)
  const run = recoveryDependencies(history)
  const result = await runImplementation(input(steps), {
    ...run.dependencies,
    runImplementer: async () => ({
      status: "failed",
      sessionId: null,
      reason: "the assistant reported no session",
    }),
  })
  assert.equal(result.status, "failed")
  if (result.status !== "failed") throw new Error("Expected a failed result")
  assert.equal(result.session, null)
})

test("the implement phase uses Repo Edu's implementer workflow", async (t) => {
  const f = await fixture(t)
  const context = testContext(f.root)
  const phase: PlanImplementInput = {
    ...context,
    ...implementationPhase(coder),
    phase: "implement",
    sessionId: null,
    arguments: [
      join(context.activeRoot, "example.md"),
      3,
      ["plan", "repo-edu"],
      coder.model,
      coder.effort,
    ],
    rulingFile: join(context.activeRoot, "ruling.md"),
  }
  const prompt = phasePrompt(phase).text
  assert.ok(
    prompt.includes(
      join(
        context.repoEduRoot,
        ".agents/skills/implement/references/workflow.md",
      ),
    ),
  )
  assert.ok(prompt.includes(JSON.stringify(phase.arguments)))
  const resumed = phasePrompt({
    ...phase,
    sessionId: "implementation-session",
    rulingReply: "Use the existing parser.",
  }).text
  assert.match(resumed, /Continue this implement session/)
  assert.doesNotMatch(resumed, /Source file:/)
})

test("supplied initialProgress serves the first pass without a duplicate progress read before opening step 1", async () => {
  const steps: PlanStep[] = [{ number: 1, repositories: ["repo-edu"] }]
  const history = mutableProgress(steps)
  let readCalls = 0
  let readCallsAtOpen: number | null = null
  const markers: Repository[] = []
  const result = await runImplementation(
    { ...input(steps), initialProgress: history.read() },
    {
      readProgress: async () => {
        readCalls += 1
        return history.read()
      },
      openStep: async () => {
        readCallsAtOpen = readCalls
        return { rulingFile: "/ruling.md" }
      },
      runImplementer: async (phase) => {
        for (const repository of phase.arguments[2])
          history.land(repository, phase.arguments[1])
        return { status: "finished", sessionId: "step-1" }
      },
      checkFile: async () => {},
      requestRuling: async () => null,
      markImplemented: async (repository) => {
        markers.push(repository)
        return {
          sha: `${repository}-marker`,
          subject: `example/implemented obx: ${repository}`,
        }
      },
      message: async () => {},
    },
  )
  assert.equal(result.status, "finished")
  assert.equal(readCallsAtOpen, 0)
  assert.equal(readCalls, 2)
  assert.deepEqual(markers, ["repo-edu"])
})
