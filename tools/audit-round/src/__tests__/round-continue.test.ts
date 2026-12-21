import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import type { PhaseInput } from "../phase.js"
import type {
  ImplementationRoundData,
  LandedCommit,
  PlanningRoundData,
  RoundAccount,
} from "../round-data.js"
import { roundDataFilename, writeRoundData } from "../round-data-files.js"
import type { RoundFinding } from "../round-data-findings.js"
import type { RulingRequest } from "../round-dependencies.js"
import { continuedSetup } from "../round-setup.js"
import type { RulingInput, RulingQuestion } from "../ruling-wait.js"
import { RunClock } from "../run-clock.js"
import { ViewerRunEmitter } from "../viewer-events.js"
import { type ViewerEvent, viewerEventSchema } from "../viewer-protocol.js"
import { RoundOutput, releases, roundRun } from "./configured-runner.js"
import {
  controlledRound,
  files,
  implementationRead,
  landedRecords,
  openInCall,
  panelReports,
  panelSettings,
  panelSplit,
  reportFinding,
  runRoundOn,
  runRoundWithAccount,
  vetReport,
  vetTag,
  vetWins,
} from "./controlled-round.js"
import { fixture, testSetup } from "./helpers.js"

/** The entry a stopped round stored, as the runner writes it when the round ends. */
export function storedEntry(
  stopped: {
    readonly commits: readonly LandedCommit[]
    readonly account: RoundAccount
  },
  status: ImplementationRoundData["status"] = "failed",
): ImplementationRoundData {
  return {
    ...implementationRead("codex", 1, status),
    commits: [...stopped.commits],
    findings: [...stopped.account.findings],
    judgedRepos: [...stopped.account.judgedRepos],
    ...(stopped.account.reports === undefined
      ? { reports: { audit: true, vets: [vetTag], rebut: true, rule: false } }
      : {
          reports: {
            ...stopped.account.reports,
            vets: [...stopped.account.reports.vets],
          },
        }),
  }
}
/** The audit report's one finding as its vetter reviewed it, before the fix settles it. */
const reviewedFinding = {
  ...reportFinding,
  reviews: [{ vet: vetTag, verdict: "revise", answer: "agree" }],
  outcome: null,
  finalTier: null,
  finalReach: null,
  finalRarity: null,
} as const satisfies RoundFinding
for (const stopped of ["unanswered", "failed-fix"] as const) {
  test(`a stopped round with an ${stopped} serious contest continues on its kept reports and asks only for an unstored winner`, async () => {
    const round = controlledRound()
    round.evidence.rebuttalAnswer = "contest"
    if (stopped === "failed-fix")
      round.results.fix = {
        status: "failed",
        sessionId: "fix-session",
        reason: "The fix stopped.",
      }

    const initial = await runRoundWithAccount(
      { ...files, plan: "example.md", scope: "1" },
      stopped === "unanswered"
        ? round.dependencies
        : { ...round.dependencies, requestRuling: async () => vetWins },
    )
    assert.equal(
      initial.status,
      stopped === "unanswered" ? "awaiting-ruling" : "failed",
    )
    const priorCalls = round.calls.length
    round.results.fix = {
      status: "finished",
      sessionId: "fix-session",
      settling: null,
    }
    const asked: (readonly RulingQuestion[])[] = []

    const continued = await runRoundWithAccount(
      {
        ...files,
        plan: "example.md",
        scope: "1",
        stored: storedEntry(initial, initial.status),
      },
      {
        ...round.dependencies,
        requestRuling: async (request) => {
          asked.push(request.questions)
          return vetWins
        },
      },
    )

    assert.equal(continued.status, "finished")
    // A stored winner is not asked again.
    assert.deepEqual(
      asked,
      stopped === "unanswered" ? [[{ finding: 1, needs: "winner" }]] : [],
    )
    assert.deepEqual(continued.account.findings[0]?.ruling?.winner, [vetTag])
    // The kept audit, vet and rebuttal reports stand, and one fresh fix
    // starts with the winner.
    const later = round.calls.slice(priorCalls)
    assert.deepEqual(
      later.map((call) => [call.phase, call.sessionId]),
      [["fix", null]],
    )
    assert.deepEqual(later.map(openInCall), [[]])
  })
}
test("a choice answered before a stopped fix is asked again, because only winners are stored", async () => {
  const round = controlledRound()
  round.evidence.vetVerdict = "needs-user-ruling"
  round.results.fix = {
    status: "failed",
    sessionId: "fix-session",
    reason: "The fix stopped.",
  }
  const choose = async (request: RulingRequest): Promise<RulingInput> => {
    round.rulings.push(request)
    return {
      rulings: [],
      choices: [{ finding: 1, choice: "Keep the field." }],
      reply: "",
    }
  }
  const initial = await runRoundWithAccount(
    { ...files, plan: "example.md", scope: "1" },
    { ...round.dependencies, requestRuling: choose },
  )
  assert.equal(initial.status, "failed")
  round.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
  }
  const continued = await runRoundWithAccount(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      stored: storedEntry(initial, initial.status),
    },
    { ...round.dependencies, requestRuling: choose },
  )
  assert.equal(continued.status, "finished")
  assert.deepEqual(
    round.rulings.map((request) => request.questions),
    [[{ finding: 1, needs: "choice" }], [{ finding: 1, needs: "choice" }]],
  )
})
test("a winner answered with a choice before a stopped fix stands, and only its choice is asked again", async () => {
  const round = controlledRound()
  round.evidence.rebuttalAnswer = "contest"
  round.results.fix = {
    status: "failed",
    sessionId: "fix-session",
    reason: "The fix stopped.",
  }
  const initial = await runRoundWithAccount(
    { ...files, plan: "example.md", scope: "1" },
    {
      ...round.dependencies,
      requestRuling: async (request) => {
        round.rulings.push(request)
        return {
          ...vetWins,
          choices: [{ finding: 1, choice: "Take the smaller rule." }],
        }
      },
    },
  )
  assert.equal(initial.status, "failed")
  round.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
  }
  const priorCalls = round.calls.length
  const continued = await runRoundWithAccount(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      stored: storedEntry(initial, initial.status),
    },
    {
      ...round.dependencies,
      requestRuling: async (request) => {
        round.rulings.push(request)
        return {
          rulings: [],
          choices: [{ finding: 1, choice: "Take the smaller rule." }],
          reply: "",
        }
      },
    },
  )
  assert.equal(continued.status, "finished")
  assert.deepEqual(
    round.rulings.map((request) => request.questions),
    [[{ finding: 1, needs: "winner" }], [{ finding: 1, needs: "choice" }]],
  )
  assert.deepEqual(continued.account.findings[0]?.ruling, {
    winner: [vetTag],
    reason: "The vet read the current contract.",
    namedBy: "user",
    withChoice: true,
  })
  // The fresh fix starts with the stored winner and the choice asked again.
  const fix = round.calls.slice(priorCalls).find((call) => call.phase === "fix")
  assert.deepEqual(fix?.arguments.slice(-2), [
    {
      contests: [
        {
          finding: 1,
          winner: [vetTag],
          reason: "The vet read the current contract.",
        },
      ],
    },
    { choices: [{ finding: 1, choice: "Take the smaller rule." }] },
  ])
})
test("a stored winner stands while the reviews it judged are kept", async () => {
  const round = controlledRound()
  round.evidence.rebuttalAnswer = "contest"
  const initial = await runRoundWithAccount(
    { ...files, plan: "example.md", scope: "1" },
    round.dependencies,
  )
  assert.equal(initial.status, "awaiting-ruling")
  const [finding] = initial.account.findings
  assert.ok(finding)
  const ruled = (reviews: RoundFinding["reviews"]) =>
    storedEntry(
      {
        commits: [],
        account: {
          ...initial.account,
          findings: [
            {
              ...finding,
              reviews,
              ruling: {
                winner: "report",
                reason: "The report quotes the owning contract.",
                namedBy: "user",
              },
            },
          ],
        },
      },
      "awaiting-ruling",
    )
  const asked = round.rulings.length

  // The stored reviews and winner stand, so the fix finishes without asking again.
  round.results.fix = {
    status: "finished",
    sessionId: "fix-session",
    settling: null,
  }
  const kept = await runRoundWithAccount(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      stored: ruled(finding.reviews),
    },
    round.dependencies,
  )
  assert.equal(kept.status, "finished")
  assert.equal(round.rulings.length, asked)
  assert.deepEqual(openInCall(round.calls.at(-1) as PhaseInput), [])

  // The missing report needs a new verdict and rebuttal. The old winner
  // judged a drop, so the user rules on the new review.
  round.kept.delete(vetReport)
  const calls = round.calls.length
  const changed = await runRoundWithAccount(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      stored: ruled([{ vet: vetTag, verdict: "drop", answer: "contest" }]),
    },
    round.dependencies,
  )
  assert.equal(changed.status, "awaiting-ruling")
  assert.deepEqual(round.rulings.at(-1)?.questions, [
    { finding: 1, needs: "winner" },
  ])
  assert.deepEqual(
    round.calls.slice(calls).map(({ phase }) => phase),
    ["vet", "rebut"],
  )
})
test("a continued vet runs only the vetters of the current panel without a kept vet report", async () => {
  const round = controlledRound()
  round.evidence.accepted = true
  round.kept.add(files.documents.report)
  round.kept.add(panelReports[0] as string)
  const result = await runRoundOn(
    {
      ...files,
      documents: { ...files.documents, vets: panelReports },
      plan: "example.md",
      scope: "1",
      stored: storedEntry({
        commits: [],
        account: {
          settling: "",
          judgedRepos: ["repo-edu"],
          findings: [
            {
              ...reviewedFinding,
              reviews: [{ vet: "abh", verdict: "accept", answer: null }],
            },
          ],
          reports: { audit: true, vets: ["abh"], rebut: false, rule: false },
        },
      }),
    },
    round.dependencies,
    releases,
    panelSettings,
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(
    round.calls.map((call) => [
      call.phase,
      call.phase === "vet" ? call.arguments[1] : null,
    ]),
    [
      ["vet", panelReports[1]],
      ["fix", null],
    ],
  )
})
test("a missing vet report reruns the vet and its dependent rebuttal", async () => {
  const round = controlledRound()
  for (const file of [files.documents.report, vetReport, files.documents.rebut])
    round.kept.add(file)
  round.kept.delete(vetReport)
  const result = await runRoundWithAccount(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      stored: storedEntry({
        commits: [],
        account: {
          settling: "",
          judgedRepos: ["repo-edu"],
          findings: [reviewedFinding],
        },
      }),
    },
    round.dependencies,
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(
    round.calls.map((call) => [call.phase, call.sessionId]),
    [
      ["vet", null],
      ["rebut", null],
      ["fix", null],
    ],
  )
})
test("the commits a stopped fix landed count for the fresh fix that finishes the round", async () => {
  const round = controlledRound()
  for (const file of [files.documents.report, vetReport, files.documents.rebut])
    round.kept.add(file)
  // The stopped fix landed the record; the fresh fix finds nothing left to land.
  const [record] = landedRecords("repo-edu", [
    "example/impl-audit-1 oth clean: settled",
  ])
  assert.ok(record)
  round.storedRecords.set(record.sha, record)
  round.evidence.subjects = []
  const landed = [{ repository: "repo-edu", sha: record.sha }] as const
  const result = await runRoundWithAccount(
    {
      ...files,
      plan: "example.md",
      scope: "1",
      stored: storedEntry({
        commits: landed,
        account: {
          settling: "",
          judgedRepos: ["repo-edu"],
          findings: [reviewedFinding],
        },
      }),
    },
    round.dependencies,
  )
  assert.equal(result.status, "finished")
  assert.deepEqual(result.commits, landed)
  assert.deepEqual(
    round.calls.map((call) => call.phase),
    ["fix"],
  )
})
for (const ended of ["fix", "clean completion"] as const) {
  test(`a continued round whose ${ended} ended runs only what follows it`, async () => {
    const round = controlledRound()
    const landed = [{ repository: "repo-edu", sha: "2".repeat(40) }] as const
    const account: RoundAccount = {
      settling: "",
      judgedRepos: ["repo-edu"],
      findings:
        ended === "fix" ? [{ ...reviewedFinding, outcome: "kept" }] : [],
      reports: {
        audit: true,
        vets: ended === "fix" ? [vetTag] : [],
        rebut: ended === "fix",
        rule: false,
      },
    }
    const result = await runRoundWithAccount(
      {
        ...files,
        plan: "example.md",
        scope: "1",
        stored: storedEntry({ commits: landed, account }),
      },
      round.dependencies,
    )
    assert.equal(result.status, "finished")
    assert.ok(result.status === "finished")
    assert.equal(result.cleanAudit, ended === "clean completion")
    assert.deepEqual(result.commits, landed)
    assert.deepEqual(round.calls, [])
    assert.deepEqual(round.completions, [])
    // The settled account is published again before the watch and series rules read it.
    assert.deepEqual(round.settledWrites, [{ commits: landed, account }])
    assert.equal(round.glances.length, ended === "fix" ? 1 : 0)
  })
}
test("a continued round's setup takes the stored audit's launched selection and a chained round's stored deferrals", () => {
  const deferral = {
    deferringRepository: "repo-edu",
    sha: "a".repeat(40),
    position: 1,
    tier: "c",
    destination: "../plan/example.md#decisions",
    title: "Defer the decision",
  } as const
  const {
    scope: _scope,
    judgedRepos: _judged,
    ...common
  } = implementationRead("claude", 1)
  const chained: PlanningRoundData = {
    ...common,
    target: "example-plan-audit",
    auditor: {
      assistant: "claude",
      model: "claude-fable-5-2",
      effort: "high",
      chosenBy: "command-line",
    },
    phases: [
      {
        phase: "audit",
        assistant: "claude",
        model: "claude-fable-5-2",
        effort: "high",
        launched: { model: "fable", effort: "xhigh" },
        milliseconds: 1,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    phase: "detailing",
    settling: "",
    deferrals: [deferral],
  }
  assert.deepEqual(continuedSetup(chained), {
    auditor: "claude",
    auditorSelectionSource: "--auditor",
    override: { listed: { model: "fable", effort: "xhigh" } },
    deferrals: [deferral],
  })
  // An ordinary round stores no list, so the call's own deferrals stay.
  const { deferrals: _deferrals, ...ordinary } = chained
  assert.equal("deferrals" in continuedSetup(ordinary), false)
})
test("a continued round asks again for the choice stored with the ruler's winner", async () => {
  const round = controlledRound()
  round.ruler.choice = "Which option should land?"
  const initial = await panelSplit(round, "C")
  assert.equal(initial.status, "awaiting-ruling")
  assert.equal(initial.account.findings[0]?.ruling?.withChoice, true)
  const calls = round.calls.length
  const continued = await runRoundOn(
    {
      ...files,
      documents: { ...files.documents, vets: panelReports },
      plan: "example.md",
      scope: "1",
      stored: storedEntry(initial, "awaiting-ruling"),
    },
    round.dependencies,
    releases,
    panelSettings,
  )
  assert.equal(continued.status, "awaiting-ruling")
  assert.equal(round.calls.length, calls)
  assert.deepEqual(
    round.rulings.map(({ questions }) => questions),
    [[{ finding: 1, needs: "choice" }], [{ finding: 1, needs: "choice" }]],
  )
})

test("roundRun names the kept audit on continuation and RoundOutput emits slot-kept right after round-started", async (t) => {
  const f = await fixture(t)
  const setup = testSetup(f.root)
  const fresh = await roundRun(
    { ...setup, plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  assert.equal(fresh.keptAudits, undefined)

  // Save a stopped round 1 with its audit report on disk so the next roundRun continues it.
  await writeFile(fresh.documents.report, "# Audit report\n")
  const { auditorIndex: _auditorIndex, ...stoppedEntry } = storedEntry(
    {
      commits: [],
      account: {
        settling: "",
        judgedRepos: ["repo-edu"],
        findings: [reviewedFinding],
        reports: { audit: true, vets: [], rebut: false, rule: false },
      },
    },
    "interrupted",
  )
  writeRoundData(
    join(setup.roundRoot, roundDataFilename("example", "implementation")),
    stoppedEntry,
  )

  const continued = await roundRun(
    { ...setup, plan: "example.md", scope: "1" },
    Date.now(),
    releases,
  )
  assert.deepEqual(continued.keptAudits, [
    {
      assistant: "codex",
      model: "gpt-5.6-sol",
      effort: "high",
      tag: "obh",
      reportPath: continued.documents.report,
    },
  ])

  const events: ViewerEvent[] = []
  const viewer = new ViewerRunEmitter("run-continue-kept", Date.now, {
    emit: (event) => events.push(viewerEventSchema.parse(event)),
  })
  const output = new RoundOutput(continued, {
    clock: new RunClock(Date.now),
    terminal: { write() {}, status() {}, clear() {} },
    viewer,
  })
  output.close()
  const roundIndex = events.findIndex((event) => event.type === "round-started")
  assert.ok(roundIndex >= 0)
  const kept = events[roundIndex + 1]
  assert.ok(kept && kept.type === "slot-kept")
  assert.equal(kept.slotKey, "audit")
  assert.equal(kept.phaseGroupKey, "audit")
  assert.equal(kept.selection.tag, "obh")
  assert.equal(kept.reportPath, continued.documents.report)
})
