import assert from "node:assert/strict"
import { test } from "node:test"
import { RoundOutput } from "../output.js"
import type { RoundAccount } from "../round-data.js"
import { RunClock } from "../run-clock.js"
import { pinned, pinnedCoder, releases, roundRun } from "./configured-runner.js"
import { fixture, testContext, testSetup } from "./helpers.js"

test("a round stopped without a ruling prints its session and the rerun", async (t) => {
  const f = await fixture(t)
  const written: string[] = []
  const output = new RoundOutput(
    await roundRun(
      { ...testSetup(f.root), plan: "example.md", scope: "1" },
      Date.now(),
      releases,
    ),
    {
      clock: new RunClock(Date.now),
      terminal: {
        write(text) {
          written.push(text)
        },
        status() {},
        clear() {},
      },
    },
  )
  t.after(() => output.close())
  output.finish({
    status: "awaiting-ruling",
    report: "REPORT.md",
    sessionId: "fix-session",
    commits: [],
    account: { settling: "", judgedRepos: ["repo-edu"], findings: [] },
  })
  const text = written.join("\n")
  assert.match(text, /^Session: fix-session$/m)
  assert.match(text, /^Rerun: pnpm audit-round run example$/m)
  assert.doesNotMatch(text, /Resume:/)
})

/** A B finding on which the panel's two vetters split, so its winner is the user's. */
const splitFinding: RoundAccount["findings"][number] = {
  number: 1,
  title: "Serious split",
  tier: "B",
  reach: "developer",
  rarity: "ordinary",
  complexity: "none",
  growthPattern: "none",
  location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
  reviews: [
    { vet: "abh", verdict: "accept", answer: null },
    { vet: "obh", verdict: "drop", answer: "agree" },
  ],
  outcome: "kept",
  finalTier: "B",
  finalReach: "developer",
  finalRarity: null,
}

for (const phase of [
  "audit",
  "vet",
  "rebut",
  "rule",
  "fix",
  "watch",
] as const) {
  test(`a failed ${phase} prints its session and the rerun, never a resumed session`, async (t) => {
    const f = await fixture(t)
    const written: string[] = []
    const output = new RoundOutput(
      await roundRun(
        {
          ...testSetup(f.root),
          auditor: "claude",
          plan: "example.md",
          scope: "1",
        },
        Date.now(),
        releases,
      ),
      {
        clock: new RunClock(Date.now),
        terminal: {
          write(text) {
            written.push(text)
          },
          status() {},
          clear() {},
        },
      },
    )
    t.after(() => output.close())
    output.finish({
      status: "failed",
      phase,
      reason: "Selected model is at capacity.",
      sessionId: `${phase}-session`,
      ...(phase === "fix"
        ? { assistant: "codex", model: pinnedCoder() }
        : { assistant: "claude", model: pinned("claude") }),
      ...testContext(f.root),
      commits: [],
      account: {
        settling: "",
        judgedRepos: ["repo-edu"],
        findings: [splitFinding],
      },
    })
    const text = written.join("\n")
    assert.match(text, new RegExp(`^Session: ${phase}-session$`, "m"))
    assert.match(text, /^Rerun: pnpm audit-round run example$/m)
    assert.doesNotMatch(text, /Resume:|by hand|resume-fix/)
  })
}

for (const [label, side, line] of [
  ["auditor", "auditor", "The fix runs on the auditor's model."],
  ["vetter oth", { vet: "oth" }, "The fix runs on vetter oth's model."],
  [
    "auditor and vetter oth",
    { auditor: true, vet: "oth" },
    "The fix runs on the auditor's and vetter oth's model.",
  ],
  ["auditor 3", { auditors: [3] }, "The fix runs on auditor 3's model."],
  [
    "auditor 3 and vetter gbx",
    { auditors: [3], vet: "gbx" },
    "The fix runs on auditor 3's and vetter gbx's model.",
  ],
  [
    "auditors 1 and 3 with vetter gbx",
    { auditors: [1, 3], vet: "gbx" },
    "The fix runs on auditor 1's, auditor 3's and vetter gbx's model.",
  ],
  ["neither", "neither", "The fix runs on neither side's model."],
] as const) {
  test(`a ruling notice names the ${label} fix model, the ruling and both chat commands`, async (t) => {
    const f = await fixture(t)
    const written: string[] = []
    const output = new RoundOutput(
      await roundRun(
        { ...testSetup(f.root), plan: "example.md", scope: "1" },
        Date.now(),
        releases,
      ),
      {
        clock: new RunClock(Date.now),
        terminal: {
          write(text) {
            written.push(text)
          },
          status() {},
          clear() {},
        },
      },
    )
    t.after(() => output.close())
    output.beginRuling(
      {
        target: "example",
        title: output.title,
        ruling: null,
        reports: ["/active/AUDIT.md", "/active/VET.abh.md"],
        fixerSide: side,
        questions: [
          { finding: 1, needs: "winner" },
          { finding: 2, needs: "choice" },
          { finding: 3, needs: "winner" },
        ],
        panel: ["abh", "oth"],
      },
      null,
    )
    output.endRuling(null)
    const text = written.join("\n")
    assert.match(text, /Your ruling is needed: Implementation audit of example/)
    // Questions asked before the fix have no ruling document.
    assert.doesNotMatch(text, /^Ruling:/m)
    assert.match(
      text,
      /^Round reports:\n {2}\/active\/AUDIT\.md\n {2}\/active\/VET\.abh\.md$/m,
    )
    assert.match(text, /^Findings that need a winner: 1, 3$/m)
    assert.match(text, /^Findings that need a choice: 2$/m)
    assert.match(
      text,
      /^Winner words: report, neither or one or more of the vetter tags abh, oth$/m,
    )
    assert.ok(text.includes(line))
    // The notice gives the target's command for each app.
    assert.ok(
      text.includes(
        "In a chat on the Repo Edu or plan checkout, type:\nClaude: /ruling example\nCodex: $ruling example\nAntigravity: /ruling example\n",
      ),
    )
  })
}
