import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { readModelEvidence } from "../model-evidence.js"
import { modelKey } from "../model-evidence-records.js"
import { modelsReport } from "../models.js"
import type {
  PlanningMergeRoundData,
  PlanningRoundData,
} from "../round-data.js"
import {
  writeDisprovedFinding,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import type { RoundFinding } from "../round-data-findings.js"
import { testSettings } from "./configured-runner.js"
import {
  archivePlan,
  coderSection,
  commit,
  finding,
  findings,
  fixtureVetTag,
  implementationAuditors,
  modelFixture,
  panelSettings,
  panelVets,
  phase,
  type Review,
  review,
  round,
  ruledFinding,
  selection,
  settings,
} from "./models-fixture.js"

test("disproved rulings separate finding and vet sides with one numbering sequence", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const path = join(f.roundRoot, "evidence-plan-rounds.json")
  const commits = [{ repository: "repo-edu" as const, sha: audit }]
  for (const [assistant, model] of [
    ["claude", "audit-alpha"],
    ["codex", "audit-beta"],
  ] as const)
    writeRoundData(path, {
      ...round(
        `${model}-plan-audit`,
        1,
        `2026-10-01T${assistant === "claude" ? "10" : "11"}:00:00.000Z`,
        { assistant, ...selection(model), chosenBy: "settings" },
        settings,
        [
          phase("audit", assistant, model, 60000),
          phase(
            "vet",
            assistant === "claude" ? "codex" : "claude",
            "vet-model",
            60000,
          ),
        ],
        commits,
        findings(3, `${model} claim`).map((entry, index) =>
          index === 2 || (model === "audit-beta" && index === 0)
            ? {
                ...entry,
                reviews: [
                  { vet: fixtureVetTag, verdict: "drop", answer: "agree" },
                ],
                outcome: "dropped",
              }
            : entry,
        ),
      ),
      phase: "detailing",
      settling: "",
    })
  writeDisprovedFinding(path, {
    date: "2026-11-01",
    reason:
      "The claim misread the guard. The guard runs before the write, so no race exists.",
    target: "audit-alpha-plan-audit",
    round: 1,
    finding: 1,
  })
  writeDisprovedFinding(path, {
    date: "2026-11-02",
    reason: "The vet accepted a stale reading",
    target: "audit-alpha-plan-audit",
    round: 1,
    finding: 2,
  })
  writeDisprovedFinding(path, {
    date: "2026-11-03",
    reason: "It predates the data! No retained round holds it.",
    auditor: { model: "audit-alpha", effort: "xhigh" },
  })
  writeDisprovedFinding(path, {
    date: "2026-11-04",
    reason: "Version 1.2 | the guard? It already handles this.",
    target: "audit-beta-plan-audit",
    round: 1,
    finding: 2,
  })
  writeDisprovedFinding(path, {
    date: "2026-11-05",
    reason: "The dropped beta finding was right. Its defect still reproduces.",
    target: "audit-beta-plan-audit",
    round: 1,
    finding: 1,
    side: "vet",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-06",
    reason: "The dropped alpha finding was right.",
    target: "audit-alpha-plan-audit",
    round: 1,
    finding: 3,
    side: "vet",
  })

  const report = await modelsReport(f.runtime, testSettings)
  assert.equal(
    report.split("## Later rulings\n\n")[1],
    [
      "### Planning auditor findings",
      "",
      "| # | Date | Plan and round | Finding | Tier | Wrong | Right | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | 2026-11-03 | evidence; no retained round data holds this finding | — | — | auditor audit-alpha xhigh | — | It predates the data! |",
      "| 2 | 2026-11-02 | evidence; audit-alpha-plan-audit round 1 | #2 audit-alpha claim 2 | B | auditor audit-alpha xhigh; vetter vet-model xhigh (accept) | — | The vet accepted a stale reading |",
      "| 3 | 2026-11-01 | evidence; audit-alpha-plan-audit round 1 | #1 audit-alpha claim 1 | B | auditor audit-alpha xhigh; vetter vet-model xhigh (accept) | — | The claim misread the guard. |",
      "| 4 | 2026-11-04 | evidence; audit-beta-plan-audit round 1 | #2 audit-beta claim 2 | B | auditor audit-beta xhigh; vetter vet-model xhigh (accept) | — | Version 1.2 \\| the guard? |",
      "",
      "1. It predates the data! No retained round holds it.",
      "2. The vet accepted a stale reading",
      "3. The claim misread the guard. The guard runs before the write, so no race exists.",
      "4. Version 1.2 | the guard? It already handles this.",
      "",
      "### Planning vetter verdicts",
      "",
      "| # | Date | Plan and round | Finding | Tier | Wrong | Right | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 5 | 2026-11-06 | evidence; audit-alpha-plan-audit round 1 | #3 audit-alpha claim 3 | B | vetter vet-model xhigh (drop) | auditor audit-alpha xhigh | The dropped alpha finding was right. |",
      "| 6 | 2026-11-05 | evidence; audit-beta-plan-audit round 1 | #1 audit-beta claim 1 | B | vetter vet-model xhigh (drop) | auditor audit-beta xhigh | The dropped beta finding was right. |",
      "",
      "5. The dropped alpha finding was right.",
      "6. The dropped beta finding was right. Its defect still reproduces.",
      "",
    ].join("\n"),
  )
})
test("implementation findings have their own numbered table without attributing audit work", async (t) => {
  const f = await modelFixture(t)
  const path = join(f.roundRoot, "example-impl-rounds.json")
  writeDisprovedFinding(path, {
    date: "2026-11-25",
    reason: "The audit claim was wrong.",
    auditor: { model: "audit-alpha", effort: "low" },
  })
  for (const [model, effort, date, tier, reason] of [
    [
      "coder-beta",
      "xhigh",
      "2026-11-26",
      "A",
      "The audit stalled. The saved response contains only whitespace after its first finding.",
    ],
    [
      "coder-alpha",
      "low",
      "2026-11-24",
      "C",
      "A separate implementation fault.",
    ],
    [
      "coder-beta",
      "xhigh",
      "2026-11-27",
      "B",
      "A later fault on the same coder.",
    ],
  ] as const)
    writeDisprovedFinding(path, {
      date,
      coder: { model, effort },
      tier,
      reason,
    })
  const evidence = await readModelEvidence(f.runtime, { allModels: true })
  assert.equal(evidence.auditors.size, 1)
  assert.equal(evidence.coders.size, 0)
  assert.deepEqual(evidence.vetPairs, [])
  const report = await modelsReport(f.runtime, testSettings, {
    allModels: true,
  })
  assert.equal(
    report.split("### Implementation findings\n\n")[1],
    [
      "| # | Date | Plan | Tier | Coder | Reason |",
      "| ---: | --- | --- | --- | --- | --- |",
      "| 2 | 2026-11-24 | example | C | coder-alpha low | A separate implementation fault. |",
      "| 3 | 2026-11-27 | example | B | coder-beta xhigh | A later fault on the same coder. |",
      "| 4 | 2026-11-26 | example | A | coder-beta xhigh | The audit stalled. |",
      "",
      "2. A separate implementation fault.",
      "3. A later fault on the same coder.",
      "4. The audit stalled. The saved response contains only whitespace after its first finding.",
      "",
    ].join("\n"),
  )
  const filtered = await readModelEvidence(f.runtime, {
    from: new Date("2026-11-01T00:00:00Z"),
    allModels: true,
  })
  assert.deepEqual(filtered.disproved, [])
})
test("restoring a unanimously accepted finding leaves the Wrong column empty", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const path = join(f.roundRoot, "evidence-plan-rounds.json")
  writeRoundData(path, {
    ...round(
      "audit-alpha-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [
        phase("audit", "claude", "audit-alpha", 60000),
        phase("vet", "codex", "vet-model", 60000),
      ],
      [{ repository: "repo-edu", sha: audit }],
      [finding("accepted claim")],
    ),
    phase: "detailing",
    settling: "",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-01",
    reason: "The finding stood as written.",
    target: "audit-alpha-plan-audit",
    round: 1,
    finding: 1,
    side: "vet",
  })

  const report = await modelsReport(f.runtime, testSettings)
  assert.equal(
    report.split("## Later rulings\n\n")[1],
    [
      "### Planning vetter verdicts",
      "",
      "| # | Date | Plan and round | Finding | Tier | Wrong | Right | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | 2026-11-01 | evidence; audit-alpha-plan-audit round 1 | #1 accepted claim | B | — | auditor audit-alpha xhigh; vetter vet-model xhigh (accept) | The finding stood as written. |",
      "",
      "1. The finding stood as written.",
      "",
    ].join("\n"),
  )
})
test("a disproved row names every vetter of the round on its side with its verdict", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const path = join(f.roundRoot, "evidence-plan-rounds.json")
  writeRoundData(path, {
    ...round(
      "audit-alpha-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [
        phase("audit", "claude", "audit-alpha", 60000),
        phase("vet", "claude", "vet-alpha", 60000, "xhigh", "atl"),
        phase("vet", "codex", "vet-model", 60000, "xhigh", "obl"),
      ],
      [{ repository: "repo-edu", sha: audit }],
      [
        {
          ...finding("dropped claim"),
          reviews: [
            { vet: "atl", verdict: "drop", answer: "agree" },
            { vet: "obl", verdict: "accept", answer: null },
          ],
          outcome: "dropped",
        },
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-01",
    reason: "The dropped finding was right.",
    target: "audit-alpha-plan-audit",
    round: 1,
    finding: 1,
    side: "vet",
  })

  const report = await modelsReport(f.runtime, testSettings)
  assert.match(
    report,
    /\| #1 dropped claim \| B \| vetter vet-alpha xhigh \(drop\) \| auditor audit-alpha xhigh; vetter vet-model xhigh \(accept\) \| The dropped finding was right\. \|/,
  )
})
test("a ruling against a ruler's winner prints in the ruler table of its work class", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta } = panelVets
  const ruled = (
    number: number,
    verdicts: readonly [Review["verdict"], Review["verdict"]],
    winner: NonNullable<RoundFinding["ruling"]>["winner"],
  ): RoundFinding => ({
    ...ruledFinding(number, `claim ${number}`, "C", [
      review("atl", verdicts[0]),
      review("obl", verdicts[1]),
    ]),
    ruling: { winner, reason: "fixture ruling", namedBy: "ruler" },
  })
  const path = join(f.roundRoot, "ruled-impl-rounds.json")
  writeRoundData(path, {
    ...round(
      "ruled-impl-audit-01..01",
      1,
      "2026-10-02T10:00:00.000Z",
      { assistant: "codex", ...selection("audit-beta"), chosenBy: "settings" },
      panelSettings([alpha, beta]),
      [
        phase("audit", "codex", "audit-beta", 60000),
        alpha,
        beta,
        phase("rule", "claude", "rule-model", 60000, "xhigh"),
      ],
      [],
      [
        ruled(1, ["accept", "drop"], ["obl"]),
        ruled(2, ["accept", "drop"], "report"),
        ruled(3, ["accept", "drop"], ["obl"]),
        ruled(4, ["needs-user-ruling", "revise"], "neither"),
      ],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })
  const disprove = (finding: number, side: "finding" | "vet") =>
    writeDisprovedFinding(path, {
      date: `2026-11-0${finding}`,
      reason: `Ruling ${finding}.`,
      target: "ruled-impl-audit-01..01",
      round: 1,
      finding,
      side,
    })
  disprove(1, "vet")
  disprove(2, "finding")
  disprove(3, "finding")
  disprove(4, "finding")

  const report = await modelsReport(f.runtime, testSettings)
  assert.equal(
    report.split("## Later rulings\n\n")[1],
    [
      "### Implementation auditor findings",
      "",
      "| # | Date | Plan and round | Finding | Tier | Wrong | Right | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | 2026-11-04 | ruled; ruled-impl-audit-01..01 round 1 | #4 claim 4 | C | auditor audit-beta xhigh; vetter vet-beta xhigh (revise) | ruler rule-model xhigh (named neither) | Ruling 4. |",
      "| 2 | 2026-11-03 | ruled; ruled-impl-audit-01..01 round 1 | #3 claim 3 | C | auditor audit-beta xhigh; vetter vet-alpha xhigh (accept) | vetter vet-beta xhigh (drop); ruler rule-model xhigh (named vet-beta xhigh) | Ruling 3. |",
      "",
      "1. Ruling 4.",
      "2. Ruling 3.",
      "",
      "### Implementation ruler winners",
      "",
      "| # | Date | Plan and round | Finding | Tier | Wrong | Right | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 3 | 2026-11-02 | ruled; ruled-impl-audit-01..01 round 1 | #2 claim 2 | C | auditor audit-beta xhigh; vetter vet-alpha xhigh (accept); ruler rule-model xhigh (named report) | vetter vet-beta xhigh (drop) | Ruling 2. |",
      "| 4 | 2026-11-01 | ruled; ruled-impl-audit-01..01 round 1 | #1 claim 1 | C | vetter vet-beta xhigh (drop); ruler rule-model xhigh (named vet-beta xhigh) | auditor audit-beta xhigh; vetter vet-alpha xhigh (accept) | Ruling 1. |",
      "",
      "3. Ruling 2.",
      "4. Ruling 1.",
      "",
    ].join("\n"),
  )
})
test("ruling and ruler winner tables show changed winners and keep the round's reason and order", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta } = panelVets
  const planPath = join(f.roundRoot, "ruled-plan-rounds.json")
  writeRoundData(planPath, {
    ...round(
      "ruled-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([beta]),
      [phase("audit", "claude", "audit-alpha", 60000), beta],
      [],
      [
        ruledFinding(
          1,
          "old contest",
          "B",
          [review("obl", "drop", { answer: "contest" })],
          {
            winner: ["obl"],
            reason: "The vet was right. The guard already holds.",
          },
        ),
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  writeRoundData(planPath, {
    ...round(
      "ruled-plan-audit",
      2,
      "2026-10-03T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta]),
      [
        phase("audit", "claude", "audit-alpha", 60000),
        beta,
        alpha,
        phase("rule", "codex", "plan-ruler", 60000, "high"),
      ],
      [],
      [
        ruledFinding(
          1,
          "ruled split",
          "A",
          [review("atl", "accept"), review("obl", "drop")],
          { winner: "report", reason: "The finding stood as written." },
        ),
        ruledFinding(2, "agreed claim", "B", [
          review("atl", "accept"),
          review("obl", "accept"),
        ]),
        ruledFinding(
          3,
          "two corrections",
          "B",
          [review("atl", "revise"), review("obl", "drop")],
          { winner: ["atl", "obl"], reason: "Both corrections hold." },
        ),
        {
          ...ruledFinding(4, "plan wording", "C", [
            review("atl", "accept"),
            review("obl", "revise"),
          ]),
          ruling: {
            winner: "report",
            reason: "The plan uses both terms.",
            namedBy: "ruler",
          },
        },
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  const implPath = join(f.roundRoot, "ruled-impl-rounds.json")
  writeRoundData(implPath, {
    ...round(
      "ruled-impl-audit-01..01",
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta]),
      [
        phase("audit", "codex", "audit-beta", 60000),
        beta,
        alpha,
        phase("rule", "claude", "rule-model", 60000, "xhigh"),
      ],
      [],
      [
        {
          ...ruledFinding(1, "ruled C split", "C", [
            review("atl", "accept"),
            review("obl", "drop"),
          ]),
          ruling: {
            winner: ["atl"],
            reason: "The ruler opened the cited test. It covers the case.",
            namedBy: "ruler",
          },
        },
        ruledFinding(
          2,
          "ruled contest",
          "B",
          [review("atl", "drop"), review("obl", "drop", { answer: "contest" })],
          {
            winner: "neither",
            reason: "Neither side held; a third correction landed.",
          },
        ),
      ],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const later = { target: "ruled-plan-audit", date: "2026-11-01" }
  writeDisprovedFinding(planPath, {
    ...later,
    round: 1,
    finding: 1,
    reason: "The guard was already in place.",
  })
  writeDisprovedFinding(planPath, {
    ...later,
    round: 2,
    finding: 3,
    revision: "atl",
    reason: "Only the revision held.",
  })
  writeDisprovedFinding(planPath, {
    ...later,
    round: 2,
    finding: 4,
    reason: "The original wording was correct.",
  })
  writeDisprovedFinding(implPath, {
    target: "ruled-impl-audit-01..01",
    date: later.date,
    round: 1,
    finding: 2,
    reason: "Both vetters correctly dropped the finding.",
  })

  const report = await modelsReport(f.runtime, testSettings, { winners: true })
  assert.equal(
    report
      .split("## Planning ruling winners\n\n")[1]
      .split("\n\n## Later rulings")[0],
    [
      "| # | Plan and round | Finding | Tier | Auditor | Vetters | Winners | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | ruled; ruled-plan-audit round 2 | #1 ruled split | A | audit-alpha xhigh | vet-beta xhigh: drop; vet-alpha xhigh: accept | auditor audit-alpha xhigh; vetter vet-alpha xhigh | The finding stood as written. |",
      "| 2 | ruled; ruled-plan-audit round 2 | #3 two corrections | B | audit-alpha xhigh | vet-beta xhigh: drop; vet-alpha xhigh: revise | **Disproved** vetter vet-alpha xhigh; vetter vet-beta xhigh **Winning** vetter vet-alpha xhigh | Both corrections hold. |",
      "| 3 | ruled; ruled-plan-audit round 1 | #1 old contest | B | audit-alpha xhigh | vet-beta xhigh: drop | vetter vet-beta xhigh | The vet was right. |",
      "",
      "1. The finding stood as written.",
      "2. Both corrections hold.",
      "3. The vet was right. The guard already holds.",
      "",
      "## Implementation ruling winners",
      "",
      "| # | Plan and round | Finding | Tier | Auditor | Vetters | Winners | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | ruled; ruled-impl-audit-01..01 round 1 | #2 ruled contest | B | audit-beta xhigh | vet-beta xhigh: drop; vet-alpha xhigh: drop | **Disproved** none **Winning** vetter vet-alpha xhigh; vetter vet-beta xhigh | Neither side held; a third correction landed. |",
      "",
      "1. Neither side held; a third correction landed.",
      "",
      "## Planning ruler winners",
      "",
      "| # | Plan and round | Finding | Tier | Auditor | Vetters | Ruler | Winners | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | ruled; ruled-plan-audit round 2 | #4 plan wording | C | audit-alpha xhigh | vet-beta xhigh: revise; vet-alpha xhigh: accept | plan-ruler high | **Disproved** auditor audit-alpha xhigh; vetter vet-alpha xhigh **Winning** none | The plan uses both terms. |",
      "",
      "1. The plan uses both terms.",
      "",
      "## Implementation ruler winners",
      "",
      "| # | Plan and round | Finding | Tier | Auditor | Vetters | Ruler | Winners | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | ruled; ruled-impl-audit-01..01 round 1 | #1 ruled C split | C | audit-beta xhigh | vet-beta xhigh: drop; vet-alpha xhigh: accept | rule-model xhigh | auditor audit-beta xhigh; vetter vet-alpha xhigh | The ruler opened the cited test. |",
      "",
      "1. The ruler opened the cited test. It covers the case.",
    ].join("\n"),
  )
})
test("a winner that names one vetter also proves right each vetter with the same accept, drop or referral, and the auditor when it accepted", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta, gamma } = panelVets
  const named = (
    number: number,
    title: string,
    verdicts: readonly [
      Review["verdict"],
      Review["verdict"],
      Review["verdict"],
    ],
    winner: string,
  ) =>
    ruledFinding(
      number,
      title,
      "B",
      [
        review("atl", verdicts[0]),
        review("obl", verdicts[1]),
        review("abm", verdicts[2]),
      ],
      { winner: [winner], reason: "fixture ruling" },
    )
  writeRoundData(join(f.roundRoot, "same-plan-rounds.json"), {
    ...round(
      "same-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta, gamma]),
      [phase("audit", "claude", "audit-alpha", 60000), alpha, beta, gamma],
      [],
      [
        named(1, "named accept", ["accept", "revise", "accept"], "atl"),
        named(2, "named drop", ["accept", "drop", "drop"], "obl"),
        named(3, "named revision", ["revise", "revise", "accept"], "obl"),
        named(
          4,
          "named referral",
          ["needs-user-ruling", "needs-user-ruling", "drop"],
          "atl",
        ),
      ],
    ),
    phase: "detailing",
    settling: "",
  })

  const report = await modelsReport(f.runtime, testSettings, {
    winners: true,
    allModels: true,
  })
  assert.equal(
    report
      .split("## Planning ruling winners\n\n")[1]
      .split("\n\n## Implementation ruling winners")[0],
    [
      "| # | Plan and round | Finding | Tier | Auditor | Vetters | Winners | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | same; same-plan-audit round 1 | #1 named accept | B | audit-alpha xhigh | vet-alpha xhigh: accept; vet-beta xhigh: revise; vet-gamma medium: accept | auditor audit-alpha xhigh; vetter vet-alpha xhigh; vetter vet-gamma medium | fixture ruling |",
      "| 2 | same; same-plan-audit round 1 | #2 named drop | B | audit-alpha xhigh | vet-alpha xhigh: accept; vet-beta xhigh: drop; vet-gamma medium: drop | vetter vet-beta xhigh; vetter vet-gamma medium | fixture ruling |",
      "| 3 | same; same-plan-audit round 1 | #3 named revision | B | audit-alpha xhigh | vet-alpha xhigh: revise; vet-beta xhigh: revise; vet-gamma medium: accept | vetter vet-beta xhigh | fixture ruling |",
      "| 4 | same; same-plan-audit round 1 | #4 named referral | B | audit-alpha xhigh | vet-alpha xhigh: needs-user-ruling; vet-beta xhigh: needs-user-ruling; vet-gamma medium: drop | vetter vet-alpha xhigh; vetter vet-beta xhigh | fixture ruling |",
      "",
      "1. fixture ruling",
      "2. fixture ruling",
      "3. fixture ruling",
      "4. fixture ruling",
    ].join("\n"),
  )
  assert.equal(
    report
      .split("## Planning vetter pairs, A/B findings\n\n")[1]
      .split("\n\n## Planning vetter pairs, C findings")[0],
    [
      "| Vetter 1 | Vetter 2 | Shared A/B findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-alpha xhigh | vet-beta xhigh | 4 | 2 | 1 | 1 | 0 | 0 |",
      "| vet-alpha xhigh | vet-gamma medium | 4 | 3 | 1 | 1 | 0 | 1 |",
      "| vet-beta xhigh | vet-gamma medium | 4 | 3 | 2 | 1 | 0 | 0 |",
    ].join("\n"),
  )
})
test("vet rulings restore dropped and downgraded findings for auditor and coder evidence", async (t) => {
  const f = await modelFixture(t)
  const stem = "commit-span"
  await commit(
    f.planRoot,
    `${stem}/ready: declare the plan ready for implementation`,
    "Coder: codex coder-alpha xhigh",
    "2026-10-01T10:00:00Z",
  )
  await commit(
    f.root,
    `${stem}/impl-1 obx feat(audit-round): fixture Repo Edu share`,
    "coder-alpha xhigh",
    "2026-10-01T10:10:00Z",
  )
  await commit(
    f.planRoot,
    `${stem}/impl-1 obx docs(audit-round): fixture plan share`,
    "coder-alpha xhigh",
    "2026-10-01T10:20:00Z",
  )
  await commit(
    f.root,
    `${stem}/impl-2 obx feat(audit-round): fixture second step`,
    "coder-alpha xhigh",
    "2026-10-01T10:50:00Z",
  )
  const audit = await commit(
    f.root,
    `${stem}/impl-audit-1-2 obx clean: record the whole-plan audit`,
    "coder-alpha xhigh",
    "2026-10-01T11:00:00Z",
  )
  await commit(
    f.planRoot,
    `${stem}/closed obx: close the fixture plan`,
    "coder-alpha xhigh",
    "2026-10-01T11:10:00Z",
  )
  const archive = await archivePlan(f.planRoot, stem, ["both", "repo-edu"])
  const path = join(archive, `${stem}-impl-rounds.json`)
  writeRoundData(path, {
    ...round(
      `${stem}-impl-audit-01..02`,
      1,
      "2026-10-01T11:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [
        phase("audit", "claude", "audit-alpha", 60000),
        phase("fix", "codex", "coder-alpha", 600000),
      ],
      [{ repository: "repo-edu", sha: audit }],
      [
        {
          ...finding("dropped implementation claim"),
          number: 1,
          reviews: [{ vet: fixtureVetTag, verdict: "drop", answer: "agree" }],
          outcome: "dropped",
        },
        {
          ...finding("downgraded implementation claim"),
          number: 2,
          reviews: [
            {
              vet: fixtureVetTag,

              verdict: "revise",

              revisedTier: "C",

              answer: "agree",
            },
          ],
          finalTier: "C",
        },
        { ...finding("disproved implementation claim"), number: 3 },
        {
          ...finding("C claim raised to B"),
          number: 4,
          tier: "C",
          finalTier: "B",
        },
        {
          ...finding("C claim that ended at D"),
          number: 5,
          tier: "C",
          finalTier: "D",
        },
        {
          ...finding("dropped C claim"),
          number: 6,
          tier: "C",
          reviews: [{ vet: fixtureVetTag, verdict: "drop", answer: "agree" }],
          outcome: "dropped",
        },
        { ...finding("kept D claim"), number: 7, tier: "D" },
        { ...finding("disproved C claim"), number: 8, tier: "C" },
      ],
    ),
    scope: "1-2",
    judgedRepos: ["repo-edu", "plan"],
  })
  writeDisprovedFinding(path, {
    date: "2026-11-01",
    reason: "The C claim was wrong.",
    target: `${stem}-impl-audit-01..02`,
    round: 1,
    finding: 8,
    side: "finding",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-01",
    reason: "The implementation claim was wrong.",
    target: `${stem}-impl-audit-01..02`,
    round: 1,
    finding: 3,
    side: "finding",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-02",
    reason: "The dropped finding was right.",
    target: `${stem}-impl-audit-01..02`,
    round: 1,
    finding: 1,
    side: "vet",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-03",
    reason: "The downgraded finding was right.",
    target: `${stem}-impl-audit-01..02`,
    round: 1,
    finding: 2,
    side: "vet",
  })

  const evidence = await readModelEvidence(f.runtime)
  const row = evidence.coders.get(
    modelKey({ assistant: "codex", model: "coder-alpha", effort: "xhigh" }),
  )
  assert.ok(row)
  assert.deepEqual(row.samples, [
    { stem, steps: 2, kept: { "A/B": 2, C: 1 }, minutes: 30 },
  ])

  const auditor = evidence.auditors.get(
    JSON.stringify(["audit-alpha", "xhigh"]),
  )
  assert.ok(auditor)
  assert.deepEqual(auditor.samples[0]?.counts, {
    "A/B": { kept: 2, dropped: 0, downgraded: 0, disproved: 1 },
    C: { kept: 1, dropped: 1, downgraded: 1, disproved: 1 },
  })
  assert.deepEqual(
    evidence.disproved
      .filter((entry) => entry.kind === "attached")
      .map((entry) => ({ finding: entry.finding, claim: entry.claim }))
      .sort((first, second) => first.finding - second.finding),
    [
      { finding: 1, claim: "vetter" },
      { finding: 2, claim: "vetter" },
      { finding: 3, claim: "auditor" },
      { finding: 8, claim: "auditor" },
    ],
  )

  const report = await modelsReport(f.runtime, testSettings, { all: true })
  assert.match(
    coderSection(report, "A/B"),
    /\| coder-alpha xhigh \| 1 \| 2 \| 2 \| 1\.00 \| 30\.0 \|/,
  )
  assert.match(
    coderSection(report, "C"),
    /\| coder-alpha xhigh \| 1 \| 2 \| 1 \| 0\.50 \| 30\.0 \|/,
  )
  assert.match(
    implementationAuditors(report, "A/B"),
    /\| audit-alpha xhigh \| 0 \| 0 in 0 \| — \| 0 in 0 \| — \| 1\.0 \| 33% \|/,
  )
  assert.match(
    implementationAuditors(report, "C"),
    /\| audit-alpha xhigh \| 0 \| 0 in 0 \| — \| 0 in 0 \| — \| 1\.0 \| 75% \|/,
  )
  assert.match(
    report,
    /## Implementation rounds by plan, A\/B findings\n\n.*\n.*\n\| commit-span \| audit-alpha xhigh \| 1 \| 2 \| 0 \| 0 \| 1 \| 1\.0 \|/,
  )
  assert.match(
    report,
    /## Implementation rounds by plan, C findings\n\n.*\n.*\n\| commit-span \| audit-alpha xhigh \| 1 \| 1 \| 1 \| 1 \| 1 \| 1\.0 \|/,
  )
  assert.match(report, /The implementation claim was wrong\./)
})
test("one winning revision supplies the grade for auditor and coder counts and the winner for a vetter pair", async (t) => {
  const f = await modelFixture(t)
  const stem = "revised"
  const target = "revised-impl-audit-01..01"
  await commit(
    f.root,
    "revised/impl-1 obx feat(audit-round): fixture step",
    "coder-alpha xhigh\nImplementation took 1 min.",
  )
  const audit = await commit(
    f.root,
    "revised/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  await commit(
    f.planRoot,
    "revised/closed obx: close the fixture plan",
    "coder-alpha xhigh",
  )
  const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
  const path = join(archive, "revised-impl-rounds.json")
  const { alpha, beta } = panelVets
  writeRoundData(path, {
    ...round(
      target,
      1,
      "2026-11-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta]),
      [alpha, beta],
      [{ repository: "repo-edu", sha: audit }],
      [
        {
          ...ruledFinding(1, "two revisions", "B", [
            review("atl", "revise", { revisedTier: "C", answer: "contest" }),
            review("obl", "revise"),
          ]),
          finalTier: "D",
        },
      ],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })
  const entry = {
    target,
    round: 1,
    finding: 1,
    date: "2026-11-03",
    reason: "The named revision was right.",
  }
  for (const [revision, kept, ending] of [
    ["atl", 0, "first"],
    ["obl", 1, "second"],
  ] as const) {
    writeDisprovedFinding(path, { ...entry, revision })
    const evidence = await readModelEvidence(f.runtime)
    const auditor = evidence.auditors.get(
      JSON.stringify(["audit-alpha", "xhigh"]),
    )
    assert.deepEqual(auditor?.samples[0]?.counts, {
      "A/B": { kept, downgraded: 1 - kept, dropped: 0, disproved: 0 },
      C: { kept: 0, downgraded: 0, dropped: 0, disproved: 0 },
    })
    const coder = evidence.coders.get(
      modelKey({ assistant: "codex", model: "coder-alpha", effort: "xhigh" }),
    )
    assert.deepEqual(coder?.samples[0]?.kept, { "A/B": kept, C: 0 })
    assert.equal(evidence.vetPairs.length, 1)
    assert.deepEqual(evidence.vetPairs[0]?.ruling, {
      judge: { kind: "user" },
      ending,
    })
    const row = evidence.disproved[0]
    assert.ok(row?.kind === "attached")
    assert.equal(row.claim, "auditor")
    assert.deepEqual(
      row.right.map((party) => party.identity?.model),
      [revision === "atl" ? "vet-alpha" : "vet-beta"],
    )
  }
})
test("a later ruling that names vetters credits them as a round's winner list and keeps the round's outcome and tier", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta, gamma } = panelVets
  const path = join(f.roundRoot, "both-plan-rounds.json")
  writeRoundData(path, {
    ...round(
      "both-plan-audit",
      1,
      "2026-11-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta, gamma]),
      [phase("audit", "claude", "audit-alpha", 60000), alpha, beta, gamma],
      [{ repository: "plan", sha: "a".repeat(40) }],
      [
        ruledFinding(
          1,
          "two grades",
          "C",
          [
            review("atl", "accept"),
            review("obl", "revise", { revisedTier: "A" }),
            review("abm", "accept"),
          ],
          { winner: ["atl"], reason: "Grade C holds." },
        ),
        {
          ...ruledFinding(
            2,
            "revise and drop",
            "B",
            [
              review("atl", "revise", { revisedTier: "C" }),
              review("obl", "drop"),
              review("abm", "needs-user-ruling"),
            ],
            { winner: ["atl"], reason: "The revision holds." },
          ),
          finalTier: "C",
        },
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  const later = {
    target: "both-plan-audit",
    round: 1,
    date: "2026-11-03",
    vetters: ["atl", "obl"],
  }
  writeDisprovedFinding(path, {
    ...later,
    finding: 1,
    reason: "Two doctrine texts gave two grades.",
  })
  writeDisprovedFinding(path, {
    ...later,
    finding: 2,
    reason: "Both corrections held.",
  })

  const evidence = await readModelEvidence(f.runtime, { allModels: true })
  // The round kept finding 1 at C and landed finding 2 at C, below its A/B range.
  assert.deepEqual(
    evidence.auditors.get(JSON.stringify(["audit-alpha", "xhigh"]))?.samples[0]
      ?.counts,
    {
      "A/B": { kept: 0, downgraded: 1, dropped: 0, disproved: 0 },
      C: { kept: 1, downgraded: 0, dropped: 0, disproved: 0 },
    },
  )

  const report = await modelsReport(f.runtime, testSettings, {
    winners: true,
    allModels: true,
  })
  assert.equal(
    report
      .split("## Planning vetter pairs, A/B findings\n\n")[1]
      .split("\n\n## Planning vetter pairs, C findings")[0],
    [
      "| Vetter 1 | Vetter 2 | Shared A/B findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-alpha xhigh | vet-beta xhigh | 2 | 2 | 0 | 0 | 2 | 0 |",
      "| vet-alpha xhigh | vet-gamma medium | 2 | 1 | 1 | 0 | 0 | 0 |",
      "| vet-beta xhigh | vet-gamma medium | 2 | 2 | 1 | 0 | 1 | 0 |",
    ].join("\n"),
  )
  assert.ok(
    report.includes(
      "**Disproved** auditor audit-alpha xhigh; vetter vet-alpha xhigh; vetter vet-gamma medium **Winning** auditor audit-alpha xhigh; vetter vet-alpha xhigh; vetter vet-beta xhigh; vetter vet-gamma medium",
    ),
  )
  assert.ok(
    report.includes(
      "**Disproved** vetter vet-alpha xhigh **Winning** vetter vet-alpha xhigh; vetter vet-beta xhigh",
    ),
  )
  assert.equal(
    report.split("## Later rulings\n\n")[1],
    [
      "### Planning auditor findings",
      "",
      "| # | Date | Plan and round | Finding | Tier | Wrong | Right | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 1 | 2026-11-03 | both; both-plan-audit round 1 | #2 revise and drop | B | auditor audit-alpha xhigh; vetter vet-gamma medium (needs-user-ruling) | vetter vet-alpha xhigh (revise); vetter vet-beta xhigh (drop) | Both corrections held. |",
      "",
      "1. Both corrections held.",
      "",
      "### Planning vetter verdicts",
      "",
      "| # | Date | Plan and round | Finding | Tier | Wrong | Right | Reason |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
      "| 2 | 2026-11-03 | both; both-plan-audit round 1 | #1 two grades | C | — | auditor audit-alpha xhigh; vetter vet-alpha xhigh (accept); vetter vet-beta xhigh (revise); vetter vet-gamma medium (accept) | Two doctrine texts gave two grades. |",
      "",
      "2. Two doctrine texts gave two grades.",
      "",
    ].join("\n"),
  )
})

test("effort filtering excludes high-audited rounds from winner tables and attached rulings while keeping all panel vetters on included rounds", async (t) => {
  const f = await modelFixture(t)
  const vetX = phase("vet", "claude", "vet-xhigh", 60_000, "xhigh", "atx")
  const vetH = phase("vet", "codex", "vet-high", 60_000, "high", "obh")
  const planPath = join(f.roundRoot, "winners-plan-rounds.json")
  writeRoundData(planPath, {
    ...round(
      "winners-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-xhigh", "xhigh"),
        chosenBy: "settings",
      },
      panelSettings([vetX, vetH]),
      [
        phase("audit", "claude", "audit-xhigh", 60_000, "xhigh"),
        vetX,
        vetH,
        phase("rule", "claude", "rule-xhigh", 60_000, "xhigh"),
      ],
      [],
      [
        ruledFinding(
          1,
          "xhigh user split",
          "B",
          [review("atx", "accept"), review("obh", "drop")],
          { winner: ["obh"], reason: "High vetter caught the bug." },
        ),
        {
          ...ruledFinding(2, "xhigh ruler split", "C", [
            review("atx", "accept"),
            review("obh", "drop"),
          ]),
          ruling: {
            winner: ["atx"],
            reason: "Ruler kept xhigh claim.",
            namedBy: "ruler",
          },
        },
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  writeRoundData(planPath, {
    ...round(
      "winners-plan-audit",
      2,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-high", "high"),
        chosenBy: "settings",
      },
      panelSettings([vetX]),
      [
        phase("audit", "codex", "audit-high", 60_000, "high"),
        vetX,
        phase("rule", "claude", "rule-xhigh", 60_000, "xhigh"),
      ],
      [],
      [
        ruledFinding(
          1,
          "high user split",
          "B",
          [review("atx", "drop", { answer: "contest" })],
          { winner: ["atx"], reason: "High audit claim dropped." },
        ),
        {
          ...ruledFinding(2, "high ruler split", "C", [
            review("atx", "drop", { answer: "contest" }),
          ]),
          ruling: {
            winner: "report",
            reason: "Ruler kept high claim.",
            namedBy: "ruler",
          },
        },
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-01",
    target: "winners-plan-audit",
    round: 1,
    finding: 1,
    reason: "Attached xhigh ruling.",
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-02",
    target: "winners-plan-audit",
    round: 2,
    finding: 1,
    reason: "Attached high ruling.",
  })

  const defaultReport = await modelsReport(f.runtime, testSettings, {
    winners: true,
  })
  assert.match(defaultReport, /#1 xhigh user split/)
  assert.match(defaultReport, /#2 xhigh ruler split/)
  // Included xhigh-audited round still lists its high panel vetter so winners stay intelligible.
  assert.match(
    defaultReport,
    /vet-xhigh xhigh: accept; vet-high high: drop \| vetter vet-high high/,
  )
  assert.match(defaultReport, /Attached xhigh ruling\./)
  assert.match(defaultReport, /vetter vet-high high \(drop\)/)
  assert.doesNotMatch(
    defaultReport,
    /\bhigh user split|\bhigh ruler split|Attached high ruling/,
  )

  const allReport = await modelsReport(f.runtime, testSettings, {
    winners: true,
    allModels: true,
  })
  assert.match(allReport, /#1 xhigh user split/)
  assert.match(allReport, /#1 high user split/)
  assert.match(allReport, /#2 high ruler split/)
  assert.match(allReport, /Attached high ruling\./)
})

test("effort filtering keeps xhigh detached and implementation later rulings without --from and drops non-xhigh ones", async (t) => {
  const f = await modelFixture(t)
  const planPath = join(f.roundRoot, "undated-plan-rounds.json")
  writeDisprovedFinding(planPath, {
    date: "2026-11-01",
    auditor: { model: "detached-xhigh", effort: "xhigh" },
    reason: "Detached xhigh finding.",
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-02",
    auditor: { model: "detached-high", effort: "high" },
    reason: "Detached high finding.",
  })
  const implPath = join(f.roundRoot, "undated-impl-rounds.json")
  writeDisprovedFinding(implPath, {
    date: "2026-11-03",
    coder: { model: "coder-xhigh", effort: "xhigh" },
    tier: "B",
    reason: "Implementation xhigh fault.",
  })
  writeDisprovedFinding(implPath, {
    date: "2026-11-04",
    coder: { model: "coder-high", effort: "high" },
    tier: "A",
    reason: "Implementation high fault.",
  })

  const defaultEvidence = await readModelEvidence(f.runtime)
  assert.deepEqual(
    [...defaultEvidence.auditors.keys()],
    [JSON.stringify(["detached-xhigh", "xhigh"])],
  )
  assert.deepEqual(
    defaultEvidence.disproved.map((entry) => entry.reason).sort(),
    ["Detached xhigh finding.", "Implementation xhigh fault."],
  )

  const defaultReport = await modelsReport(f.runtime, testSettings)
  assert.match(defaultReport, /Detached xhigh finding\./)
  assert.match(defaultReport, /Implementation xhigh fault\./)
  assert.doesNotMatch(
    defaultReport,
    /detached-high|Detached high finding|coder-high|Implementation high fault/,
  )

  const allEvidence = await readModelEvidence(f.runtime, { allModels: true })
  assert.equal(allEvidence.disproved.length, 4)

  const fromDefault = await readModelEvidence(f.runtime, {
    from: new Date("2026-11-01T00:00:00Z"),
  })
  assert.deepEqual(fromDefault.disproved, [])

  const fromAll = await readModelEvidence(f.runtime, {
    from: new Date("2026-11-01T00:00:00Z"),
    allModels: true,
  })
  assert.deepEqual(fromAll.disproved, [])
})

test("modelReadOutExclusions excludes named xhigh winners and later rulings while keeping excluded panel vetters on included rounds", async (t) => {
  const f = await modelFixture(t)
  const vetX = phase("vet", "claude", "vet-xhigh", 60_000, "xhigh", "atx")
  const vetEx = phase("vet", "codex", "vet-excluded", 60_000, "xhigh", "otx")
  const planPath = join(f.roundRoot, "excluded-winners-plan-rounds.json")
  writeRoundData(planPath, {
    ...round(
      "excluded-winners-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-xhigh", "xhigh"),
        chosenBy: "settings",
      },
      panelSettings([vetX, vetEx]),
      [
        phase("audit", "claude", "audit-xhigh", 60_000, "xhigh"),
        vetX,
        vetEx,
        phase("rule", "claude", "rule-xhigh", 60_000, "xhigh"),
      ],
      [],
      [
        ruledFinding(
          1,
          "included user split",
          "B",
          [review("atx", "accept"), review("otx", "drop")],
          { winner: ["otx"], reason: "Excluded vetter caught the bug." },
        ),
        {
          ...ruledFinding(2, "included ruler split", "C", [
            review("atx", "accept"),
            review("otx", "drop"),
          ]),
          ruling: {
            winner: ["atx"],
            reason: "Ruler kept included claim.",
            namedBy: "ruler",
          },
        },
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  writeRoundData(planPath, {
    ...round(
      "excluded-winners-plan-audit",
      2,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-excluded", "xhigh"),
        chosenBy: "settings",
      },
      panelSettings([vetX]),
      [
        phase("audit", "codex", "audit-excluded", 60_000, "xhigh"),
        vetX,
        phase("rule", "claude", "rule-xhigh", 60_000, "xhigh"),
      ],
      [],
      [
        ruledFinding(
          1,
          "excluded user split",
          "B",
          [review("atx", "drop", { answer: "contest" })],
          { winner: ["atx"], reason: "Excluded audit claim dropped." },
        ),
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-01",
    target: "excluded-winners-plan-audit",
    round: 1,
    finding: 1,
    reason: "Attached included ruling.",
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-02",
    target: "excluded-winners-plan-audit",
    round: 2,
    finding: 1,
    reason: "Attached excluded ruling.",
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-03",
    auditor: { model: "detached-xhigh", effort: "xhigh" },
    reason: "Detached included finding.",
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-04",
    auditor: { model: "detached-excluded", effort: "xhigh" },
    reason: "Detached excluded finding.",
  })
  const implPath = join(f.roundRoot, "excluded-winners-impl-rounds.json")
  writeDisprovedFinding(implPath, {
    date: "2026-11-05",
    coder: { model: "coder-xhigh", effort: "xhigh" },
    tier: "B",
    reason: "Implementation included fault.",
  })
  writeDisprovedFinding(implPath, {
    date: "2026-11-06",
    coder: { model: "coder-excluded", effort: "xhigh" },
    tier: "A",
    reason: "Implementation excluded fault.",
  })

  const excludedSettings = {
    ...testSettings,
    modelReadOutExclusions: [
      "audit-excluded",
      "vet-excluded",
      "detached-excluded",
      "coder-excluded",
    ],
  }
  const defaultReport = await modelsReport(f.runtime, excludedSettings, {
    winners: true,
  })
  assert.match(defaultReport, /#1 included user split/)
  assert.match(defaultReport, /#2 included ruler split/)
  // Included round retains its excluded vetter in winner and attached later-ruling rows.
  assert.match(
    defaultReport,
    /vet-xhigh xhigh: accept; vet-excluded xhigh: drop \| vetter vet-excluded xhigh/,
  )
  assert.match(defaultReport, /Attached included ruling\./)
  assert.match(defaultReport, /vetter vet-excluded xhigh \(drop\)/)
  assert.match(defaultReport, /Detached included finding\./)
  assert.match(defaultReport, /Implementation included fault\./)
  assert.doesNotMatch(
    defaultReport.split("## Planning auditors")[1],
    /excluded user split|Attached excluded ruling|Detached excluded finding|Implementation excluded fault/,
  )

  const allReport = await modelsReport(f.runtime, excludedSettings, {
    winners: true,
    allModels: true,
  })
  assert.match(allReport, /excluded user split/)
  assert.match(allReport, /Attached excluded ruling\./)
  assert.match(allReport, /Detached excluded finding\./)
  assert.match(allReport, /Implementation excluded fault\./)
})

test("ruling and ruler winner tables print merged numbers on merged rounds and apply later rulings across joined lanes", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta } = panelVets
  const planPath = join(f.roundRoot, "merged-plan-rounds.json")
  const target = "merged-plan-audit"
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-merger",
    effort: "xhigh",
  }
  const lane1: PlanningRoundData = {
    ...round(
      target,
      1,
      "2026-10-05T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta]),
      [
        phase("audit", "claude", "audit-alpha", 60_000),
        alpha,
        beta,
        phase("rule", "claude", "rule-model", 60_000, "xhigh"),
      ],
      [{ repository: "plan", sha: "a".repeat(40) }],
      [
        // Lane 1 finding #1 maps to merged #2.
        ruledFinding(
          1,
          "alpha user split",
          "B",
          [review("atl", "accept"), review("obl", "drop")],
          { winner: ["obl"], reason: "User dropped alpha split." },
        ),
        // Lane 1 finding #2 joins Lane 2 finding #1 into merged #1.
        {
          ...ruledFinding(2, "alpha ruler split", "C", [
            review("atl", "accept"),
            review("obl", "drop"),
          ]),
          ruling: {
            winner: "report",
            reason: "Ruler kept alpha claim.",
            namedBy: "ruler",
          },
        },
      ],
    ),
    auditorIndex: 1,
    phase: "detailing",
    settling: "",
  }
  const lane2: PlanningRoundData = {
    ...round(
      target,
      1,
      "2026-10-05T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      panelSettings([alpha]),
      [
        phase("audit", "codex", "audit-beta", 60_000),
        alpha,
        phase("rule", "claude", "rule-model", 60_000, "xhigh"),
      ],
      [{ repository: "plan", sha: "a".repeat(40) }],
      [
        // Lane 2 finding #1 joins Lane 1 finding #2 into merged #1 (note: only vetter atl judged Lane 2).
        {
          ...ruledFinding(1, "beta ruler split", "C", [
            review("atl", "drop", { answer: "contest" }),
          ]),
          ruling: {
            winner: ["atl"],
            reason: "Ruler dropped beta claim.",
            namedBy: "ruler",
          },
        },
      ],
    ),
    auditorIndex: 2,
    phase: "detailing",
    settling: "",
  }
  const finishedMerge: PlanningMergeRoundData = {
    entryKind: "merge",
    target,
    round: 1,
    tag: "abx",
    started: "2026-10-05T10:00:00.000Z",
    status: "finished",
    phase: "detailing",
    settling: "",
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [
      {
        phase: "merge",
        assistant: "claude",
        model: "claude-merger",
        effort: "xhigh",
        milliseconds: 60_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 2 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 2 },
        reason: "Same C issue.",
      },
      {
        number: 2,
        sources: [{ auditor: 1, finding: 1 }],
        chosen: { auditor: 1, finding: 1 },
      },
    ],
    findings: [
      { ...finding("alpha ruler split"), number: 1, tier: "C", reviews: [] },
      { ...finding("alpha user split"), number: 2, tier: "B", reviews: [] },
    ],
    commits: [{ repository: "plan", sha: "a".repeat(40) }],
    judge: null,
  }
  writeRoundEntries(planPath, [lane1, lane2, finishedMerge])

  const before = await modelsReport(f.runtime, testSettings, { winners: true })
  // Ruling winners prints merged #2 (not lane 1's #1).
  assert.match(before, /\| #2 alpha user split \| B \| audit-alpha xhigh \|/)
  // Ruler winners prints merged #1 for both joined findings (not lane 1's #2).
  assert.match(before, /\| #1 alpha ruler split \| C \| audit-alpha xhigh \|/)
  assert.match(before, /\| #1 beta ruler split \| C \| audit-beta xhigh \|/)

  // A plain disprove on merged #1 applies to both joined lanes.
  writeDisprovedFinding(planPath, {
    date: "2026-11-10",
    target,
    round: 1,
    finding: 1,
    reason: "Merged #1 was wrong across both lanes.",
  })
  const afterPlain = await modelsReport(f.runtime, testSettings, {
    winners: true,
  })
  assert.match(
    afterPlain,
    /\| #1 alpha ruler split \|.*\| \*\*Disproved\*\* auditor audit-alpha xhigh; vetter vet-alpha xhigh \*\*Winning\*\* vetter vet-beta xhigh \|/,
  )
  // Beta's ruler already dropped it (matching the plain disprove), so its Later rulings row credits ruler & vet-alpha.
  assert.match(
    afterPlain,
    /\| #1 beta ruler split \| C \| auditor audit-beta xhigh \| vetter vet-alpha xhigh \(drop\); ruler rule-model xhigh \(named vet-alpha xhigh\) \|/,
  )

  // Replacing with --vetters obl targets only Lane 1 (which has vetter obl); Lane 2 keeps its stored result.
  writeDisprovedFinding(planPath, {
    date: "2026-11-11",
    target,
    round: 1,
    finding: 1,
    vetters: ["obl"],
    reason: "Only vet-beta on lane 1 was right.",
  })
  const afterVetters = await readModelEvidence(f.runtime)
  assert.equal(afterVetters.disproved.length, 1)
  assert.equal(
    afterVetters.disproved[0]?.kind === "attached" &&
      afterVetters.disproved[0].auditor.model,
    "audit-alpha",
  )
})

test("failed merges in model-evidence are excluded from auditor samples, retain lane vetter times and refuse later rulings", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta } = panelVets
  const planPath = join(f.roundRoot, "failed-merge-plan-rounds.json")
  const target = "failed-merge-plan-audit"
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-merger",
    effort: "xhigh",
  }
  const lane1: PlanningRoundData = {
    ...round(
      target,
      1,
      "2026-10-06T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta]),
      [phase("audit", "claude", "audit-alpha", 60_000), alpha, beta],
      [],
      [
        {
          ...ruledFinding(
            1,
            "lane 1 unmerged split",
            "B",
            [review("atl", "accept"), review("obl", "drop")],
            { winner: ["obl"], reason: "User ruled lane 1." },
          ),
          outcome: null,
        },
      ],
    ),
    status: "failed",
    auditorIndex: 1,
    phase: "detailing",
    settling: "",
  }
  const lane2: PlanningRoundData = {
    ...round(
      target,
      1,
      "2026-10-06T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      panelSettings([alpha]),
      [
        phase("audit", "codex", "audit-beta", 60_000),
        { ...alpha, milliseconds: 180_000 },
      ],
      [],
      [{ ...finding("lane 2 unmerged"), number: 1, outcome: null }],
    ),
    status: "failed",
    auditorIndex: 2,
    phase: "detailing",
    settling: "",
  }
  const failedMerge: PlanningMergeRoundData = {
    entryKind: "merge",
    target,
    round: 1,
    tag: "abx",
    started: "2026-10-06T10:00:00.000Z",
    status: "failed",
    phase: "detailing",
    settling: "",
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [
      {
        phase: "merge",
        assistant: "claude",
        model: "claude-merger",
        effort: "xhigh",
        milliseconds: 60_000,
        tokens: [],
        peakContext: null,
        compactions: 0,
      },
    ],
    reports: { merge: false },
    groups: [],
    findings: [],
    commits: [],
    judge: null,
  }
  writeRoundEntries(planPath, [lane1, lane2, failedMerge])

  const evidence = await readModelEvidence(f.runtime)
  assert.deepEqual(
    evidence.auditors.get(JSON.stringify(["audit-alpha", "xhigh"]))?.samples,
    [],
  )
  assert.deepEqual(
    evidence.auditors.get(JSON.stringify(["audit-beta", "xhigh"]))?.samples,
    [],
  )
  const vetAlpha = evidence.vetterTimes.planning.get(
    JSON.stringify(["vet-alpha", "xhigh"]),
  )
  const vetBeta = evidence.vetterTimes.planning.get(
    JSON.stringify(["vet-beta", "xhigh"]),
  )
  assert.equal(vetAlpha?.rounds, 1)
  assert.equal(vetAlpha?.ownRuns, 2)
  assert.equal(vetAlpha?.ownMilliseconds, 240_000)
  assert.equal(vetAlpha?.panelVetters, 2)
  assert.equal(vetAlpha?.panelRuns, 3)
  assert.equal(vetAlpha?.panelMilliseconds, 300_000)
  assert.equal(vetBeta?.rounds, 1)
  assert.equal(vetBeta?.ownRuns, 1)
  assert.equal(vetBeta?.ownMilliseconds, 60_000)
  assert.equal(vetBeta?.panelVetters, 2)
  assert.equal(vetBeta?.panelRuns, 3)
  assert.equal(vetBeta?.panelMilliseconds, 300_000)
  const report = await modelsReport(f.runtime, testSettings)
  assert.deepEqual(
    report
      .split("## Planning vetter times\n\n")[1]
      .split("\n\n")[0]
      .split("\n"),
    [
      "| Vetter | Rounds | Average number of vetters in those rounds | Own average (min) | All vetters in those rounds (min) |",
      "| --- | ---: | ---: | ---: | ---: |",
      "| vet-alpha xhigh | 1 | 2.0 | 2.0 | 1.7 |",
      "| vet-beta xhigh | 1 | 2.0 | 1.0 | 1.7 |",
    ],
  )
  // Excluding lane 2's auditor keeps lane 2's vet run out of the pooled round.
  const filtered = await readModelEvidence(f.runtime, {
    excludedModels: ["audit-beta"],
  })
  const filteredAlpha = filtered.vetterTimes.planning.get(
    JSON.stringify(["vet-alpha", "xhigh"]),
  )
  const filteredBeta = filtered.vetterTimes.planning.get(
    JSON.stringify(["vet-beta", "xhigh"]),
  )
  assert.equal(filteredAlpha?.rounds, 1)
  assert.equal(filteredAlpha?.ownRuns, 1)
  assert.equal(filteredAlpha?.ownMilliseconds, 60_000)
  assert.equal(filteredAlpha?.panelVetters, 2)
  assert.equal(filteredAlpha?.panelRuns, 2)
  assert.equal(filteredAlpha?.panelMilliseconds, 120_000)
  assert.equal(filteredBeta?.rounds, 1)
  assert.equal(filteredBeta?.ownRuns, 1)
  assert.equal(filteredBeta?.ownMilliseconds, 60_000)
  assert.equal(filteredBeta?.panelVetters, 2)
  assert.equal(filteredBeta?.panelRuns, 2)
  assert.equal(filteredBeta?.panelMilliseconds, 120_000)
  assert.equal(evidence.vetPairs.length, 1)
  // Without a finished merge, ruling tables keep the lane's own finding number.
  assert.equal(evidence.rulings[0]?.finding, 1)

  // Adding a later ruling targeting a failed merge fails explicitly.
  writeDisprovedFinding(planPath, {
    date: "2026-11-12",
    target,
    round: 1,
    finding: 1,
    reason: "Should fail on failed merge.",
  })
  await assert.rejects(
    readModelEvidence(f.runtime),
    /merge failed without settled merged numbering/,
  )
})
