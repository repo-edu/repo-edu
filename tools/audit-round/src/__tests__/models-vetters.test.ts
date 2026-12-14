import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { modelsReport } from "../models.js"
import type { RoundData } from "../round-data.js"
import { writeDisprovedFinding, writeRoundData } from "../round-data-files.js"
import type { RoundFinding, TierRange } from "../round-data-findings.js"
import { testSettings } from "./configured-runner.js"
import {
  modelFixture,
  panelSettings,
  panelVets,
  phase,
  type Review,
  review,
  round,
  ruledFinding,
  selection,
} from "./models-fixture.js"

test("vetter-pair tables count each class's shared findings per tier range, ruled splits and their endings", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta, gamma } = panelVets
  const auditor = {
    assistant: "claude" as const,
    ...selection("audit-alpha"),
    chosenBy: "settings" as const,
  }
  const reason = "fixture ruling"
  const trio = (
    number: number,
    tier: RoundFinding["tier"],
    verdicts: readonly [
      Review["verdict"],
      Review["verdict"],
      Review["verdict"],
    ],
    winner?: NonNullable<RoundFinding["ruling"]>["winner"],
  ) =>
    ruledFinding(
      number,
      `claim ${number}`,
      tier,
      [
        review("atl", verdicts[0]),
        review("obl", verdicts[1]),
        review("abm", verdicts[2]),
      ],
      winner === undefined ? undefined : { winner, reason },
    )
  const planPath = join(f.roundRoot, "panel-plan-rounds.json")
  writeRoundData(planPath, {
    ...round(
      "panel-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      auditor,
      panelSettings([alpha, beta, gamma]),
      [phase("audit", "claude", "audit-alpha", 60000), alpha, beta, gamma],
      [],
      [
        trio(1, "B", ["accept", "accept", "accept"]),
        trio(2, "B", ["drop", "accept", "accept"], ["atl"]),
        trio(3, "B", ["revise", "revise", "accept"], ["atl", "obl"]),
        {
          ...trio(4, "C", ["drop", "accept", "accept"]),
          ruling: {
            winner: ["obl", "abm"],
            reason: "The ruler read the cited rule.",
            namedBy: "ruler",
          },
        },
        ruledFinding(5, "claim 5", "C", [
          review("atl", "accept"),
          review("obl", "revise", { revisedTier: "B" }),
          review("abm", "accept"),
        ]),
        trio(6, "B", ["drop", "needs-user-ruling", "drop"], "neither"),
        trio(7, "A", ["accept", "drop", "revise"], "report"),
        trio(8, "B", ["revise", "accept", "drop"], ["atl", "abm"]),
        trio(9, "B", ["accept", "drop", "accept"], "report"),
        trio(10, "B", ["accept", "drop", "drop"]),
      ],
    ),
    phase: "detailing",
    settling: "",
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-01",
    reason: "The claim did not hold.",
    target: "panel-plan-audit",
    round: 1,
    finding: 9,
  })
  writeDisprovedFinding(planPath, {
    date: "2026-11-02",
    reason: "The dropped claim was right.",
    target: "panel-plan-audit",
    round: 1,
    finding: 10,
    side: "vet",
  })
  const implementationPath = join(f.roundRoot, "panel-impl-rounds.json")
  writeRoundData(implementationPath, {
    ...round(
      "panel-impl-audit-01..01",
      1,
      "2026-10-02T10:00:00.000Z",
      auditor,
      panelSettings([alpha, beta]),
      [phase("audit", "claude", "audit-alpha", 60000), alpha, beta],
      [],
      [
        ruledFinding(
          1,
          "contested revision",
          "B",
          [
            review("atl", "accept"),
            review("obl", "revise", { answer: "contest" }),
          ],
          { winner: ["obl"], reason },
        ),
        ruledFinding(
          2,
          "ruled C split",
          "C",
          [review("atl", "accept"), review("obl", "drop")],
          { winner: ["atl"], reason },
        ),
        ruledFinding(3, "agreed C claim", "C", [
          review("atl", "accept"),
          review("obl", "accept"),
        ]),
        ruledFinding(4, "D split", "D", [
          review("atl", "accept"),
          review("obl", "drop"),
        ]),
        ruledFinding(5, "C split without a ruling", "C", [
          review("atl", "revise"),
          review("obl", "accept"),
        ]),
      ],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })
  writeRoundData(implementationPath, {
    ...round(
      "panel-impl-audit-01..01",
      2,
      "2026-10-03T10:00:00.000Z",
      auditor,
      panelSettings([gamma]),
      [phase("audit", "claude", "audit-alpha", 60000), gamma],
      [],
      [ruledFinding(1, "lone claim", "B", [review("abm", "drop")])],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const report = await modelsReport(f.runtime, testSettings, {
    allModels: true,
  })
  assert.equal(
    report
      .split("## Planning vetter pairs, A/B findings\n\n")[1]
      .split("\n\nA vetter is")[0],
    [
      "| Vetter 1 | Vetter 2 | Shared A/B findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-alpha xhigh | vet-beta xhigh | 9 | 6 | 4 | 1 | 0 | 1 |",
      "| vet-alpha xhigh | vet-gamma medium | 9 | 5 | 4 | 0 | 1 | 0 |",
      "| vet-beta xhigh | vet-gamma medium | 9 | 5 | 2 | 1 | 0 | 2 |",
      "",
      "## Planning vetter pairs, C findings",
      "",
      "| Vetter 1 | Vetter 2 | Shared C findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-alpha xhigh | vet-beta xhigh | 1 | 1 | 0 | 1 | 0 | 0 |",
      "| vet-alpha xhigh | vet-gamma medium | 1 | 1 | 0 | 1 | 0 | 0 |",
      "| vet-beta xhigh | vet-gamma medium | 1 | 0 | 0 | 0 | 0 | 0 |",
      "",
      "## Implementation vetter pairs, A/B findings",
      "",
      "| Vetter 1 | Vetter 2 | Shared A/B findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-alpha xhigh | vet-beta xhigh | 1 | 1 | 0 | 1 | 0 | 0 |",
      "",
      "## Implementation vetter pairs, C findings",
      "",
      "| Vetter 1 | Vetter 2 | Shared C findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-alpha xhigh | vet-beta xhigh | 3 | 1 | 1 | 0 | 0 | 0 |",
    ].join("\n"),
  )
})
test("a read-out without a panel of two vetters prints no vetter pairs", async (t) => {
  const f = await modelFixture(t)
  writeRoundData(join(f.roundRoot, "lone-plan-rounds.json"), {
    ...round(
      "lone-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([panelVets.alpha]),
      [phase("audit", "claude", "audit-alpha", 60000), panelVets.alpha],
      [],
      [ruledFinding(1, "lone claim", "A", [review("atl", "drop")])],
    ),
    phase: "detailing",
    settling: "",
  })

  const report = await modelsReport(f.runtime, testSettings)
  assert.match(report, /No implementation vetter times are recorded\./)
  assert.match(
    report,
    /## Planning vetter pairs, A\/B findings\n\nNo two planning vetters have judged the same A or B finding\.\n\n## Planning vetter pairs, C findings\n\nNo two planning vetters have judged the same C finding\.\n\n## Implementation vetter pairs, A\/B findings\n\nNo two implementation vetters have judged the same A or B finding\.\n\n## Implementation vetter pairs, C findings\n\nNo two implementation vetters have judged the same C finding\.\n/,
  )
})
test("vetters by auditor compare the vetter on the auditor's exact model with each other vetter, per class and range", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta, gamma } = panelVets
  const auditedBy = (
    vet: RoundData["phases"][number],
    effort = vet.effort,
  ): RoundData["auditor"] => ({
    assistant: vet.assistant,
    model: vet.model,
    effort,
    chosenBy: "settings",
  })
  const audit = (vet: RoundData["phases"][number]) =>
    phase("audit", vet.assistant, vet.model, 60000, vet.effort ?? "xhigh")
  const reason = "fixture ruling"
  const byRuler = (
    entry: RoundFinding,
    winner: NonNullable<RoundFinding["ruling"]>["winner"],
  ): RoundFinding => ({
    ...entry,
    ruling: { winner, reason, namedBy: "ruler" },
  })
  const planPath = join(f.roundRoot, "byauditor-plan-rounds.json")
  const planRound = (
    roundNumber: number,
    auditor: RoundData["auditor"],
    phases: RoundData["phases"],
    findings: RoundFinding[],
  ) =>
    writeRoundData(planPath, {
      ...round(
        "byauditor-plan-audit",
        roundNumber,
        `2026-10-0${roundNumber}T10:00:00.000Z`,
        auditor,
        panelSettings(phases.filter((entry) => entry.phase === "vet")),
        phases,
        [],
        findings,
      ),
      phase: "detailing",
      settling: "",
    })
  planRound(
    1,
    auditedBy(alpha),
    [
      audit(alpha),
      alpha,
      beta,
      gamma,
      phase("rule", "claude", "rule-model", 60000, "xhigh"),
    ],
    [
      ruledFinding(
        1,
        "user-ruled B split",
        "B",
        [
          review("atl", "accept"),
          review("obl", "drop"),
          review("abm", "accept"),
        ],
        { winner: ["atl", "abm"], reason },
      ),
      ruledFinding(2, "open B split", "B", [
        review("atl", "revise"),
        review("obl", "revise"),
        review("abm", "accept"),
      ]),
      byRuler(
        ruledFinding(3, "ruler-ruled C split", "C", [
          review("atl", "accept"),
          review("obl", "drop"),
          review("abm", "drop"),
        ]),
        ["obl", "abm"],
      ),
      byRuler(
        ruledFinding(4, "later-disproved C split", "C", [
          review("atl", "drop"),
          review("obl", "accept"),
          review("abm", "accept"),
        ]),
        "report",
      ),
    ],
  )
  planRound(
    2,
    auditedBy(beta),
    [audit(beta), alpha, beta],
    [
      byRuler(
        ruledFinding(1, "C split without a recorded ruler", "C", [
          review("atl", "accept"),
          review("obl", "drop"),
        ]),
        ["obl"],
      ),
      ruledFinding(
        2,
        "B split nobody won",
        "B",
        [review("atl", "drop"), review("obl", "accept")],
        { winner: "neither", reason },
      ),
    ],
  )
  planRound(
    3,
    auditedBy(gamma, "low"),
    [audit(gamma), alpha, gamma],
    [
      ruledFinding(
        1,
        "other effort",
        "B",
        [review("atl", "accept"), review("abm", "drop")],
        { winner: ["abm"], reason },
      ),
    ],
  )
  writeDisprovedFinding(planPath, {
    date: "2026-11-01",
    reason: "The claim did not hold.",
    target: "byauditor-plan-audit",
    round: 1,
    finding: 4,
  })
  writeRoundData(join(f.roundRoot, "byauditor-impl-rounds.json"), {
    ...round(
      "byauditor-impl-audit-01..01",
      1,
      "2026-10-04T10:00:00.000Z",
      auditedBy(alpha),
      panelSettings([alpha, beta]),
      [audit(alpha), alpha, beta],
      [],
      [
        ruledFinding(
          1,
          "implementation B split",
          "B",
          [review("atl", "drop"), review("obl", "accept")],
          { winner: ["atl"], reason },
        ),
      ],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const pairHead = (range: TierRange) => [
    `| Vetter 1 | Vetter 2 | Shared ${range} findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |`,
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ]
  const byAuditorHead = [
    "| Auditor as vetter | Other vetter | Shared findings | Challenges by auditor as vetter | Challenges by other vetter | Ruled splits | Auditor as vetter only right | Other only right | Both right | Neither right |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ]
  const byJudgeHead = [
    "| Auditor as vetter | Other vetter | Judge | Ruled splits | Auditor as vetter only right | Other only right | Both right | Neither right |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |",
  ]
  const pairs = [
    "## Planning vetter pairs, A/B findings",
    "",
    ...pairHead("A/B"),
    "| vet-alpha xhigh | vet-beta xhigh | 3 | 2 | 1 | 0 | 0 | 1 |",
    "| vet-alpha xhigh | vet-gamma medium | 3 | 1 | 0 | 1 | 0 | 0 |",
    "| vet-beta xhigh | vet-gamma medium | 2 | 1 | 0 | 1 | 0 | 0 |",
    "",
    "## Planning vetter pairs, C findings",
    "",
    ...pairHead("C"),
    "| vet-alpha xhigh | vet-beta xhigh | 3 | 3 | 1 | 2 | 0 | 0 |",
    "| vet-alpha xhigh | vet-gamma medium | 2 | 2 | 1 | 1 | 0 | 0 |",
    "| vet-beta xhigh | vet-gamma medium | 2 | 0 | 0 | 0 | 0 | 0 |",
    "",
    "## Implementation vetter pairs, A/B findings",
    "",
    ...pairHead("A/B"),
    "| vet-alpha xhigh | vet-beta xhigh | 1 | 1 | 1 | 0 | 0 | 0 |",
    "",
    "## Implementation vetter pairs, C findings",
    "",
    "No two implementation vetters have judged the same C finding.",
  ]
  const byAuditor = [
    "## Planning vetters by auditor, A/B findings",
    "",
    ...byAuditorHead,
    "| vet-alpha xhigh | vet-beta xhigh | 2 | 1 | 2 | 1 | 1 | 0 | 0 | 0 |",
    "| vet-alpha xhigh | vet-gamma medium | 2 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |",
    "| vet-beta xhigh | vet-alpha xhigh | 1 | 0 | 1 | 1 | 0 | 0 | 0 | 1 |",
    "",
    "## Planning vetters by auditor, C findings",
    "",
    ...byAuditorHead,
    "| vet-alpha xhigh | vet-beta xhigh | 2 | 1 | 1 | 2 | 1 | 1 | 0 | 0 |",
    "| vet-alpha xhigh | vet-gamma medium | 2 | 1 | 1 | 2 | 1 | 1 | 0 | 0 |",
    "| vet-beta xhigh | vet-alpha xhigh | 1 | 1 | 0 | 1 | 1 | 0 | 0 | 0 |",
    "",
    "## Implementation vetters by auditor, A/B findings",
    "",
    ...byAuditorHead,
    "| vet-alpha xhigh | vet-beta xhigh | 1 | 1 | 0 | 1 | 1 | 0 | 0 | 0 |",
    "",
    "## Implementation vetters by auditor, C findings",
    "",
    "No implementation C finding was judged by a vetter on its auditor's model and effort beside another vetter.",
  ]
  const byJudge = [
    "## Planning vetters by auditor and judge, C findings",
    "",
    ...byJudgeHead,
    "| vet-alpha xhigh | vet-beta xhigh | ruler rule-model xhigh | 1 | 0 | 1 | 0 | 0 |",
    "| vet-alpha xhigh | vet-beta xhigh | user | 1 | 1 | 0 | 0 | 0 |",
    "| vet-alpha xhigh | vet-gamma medium | ruler rule-model xhigh | 1 | 0 | 1 | 0 | 0 |",
    "| vet-alpha xhigh | vet-gamma medium | user | 1 | 1 | 0 | 0 | 0 |",
    "| vet-beta xhigh | vet-alpha xhigh | ruler not recorded | 1 | 1 | 0 | 0 | 0 |",
    "",
    "## Implementation vetters by auditor and judge, C findings",
    "",
    "No implementation C finding judged by a vetter on its auditor's model and effort beside another vetter holds a ruled split.",
  ]
  const pairsHeading = "## Planning vetter pairs, A/B findings"
  const byAuditorHeading = "## Planning vetters by auditor, A/B findings"
  const vetterSections = (report: string) => {
    const pairsSection = `${pairsHeading}${
      report.split(pairsHeading)[1].split("\n\nA vetter is")[0]
    }`
    const byAuditorSection = `${byAuditorHeading}${
      report.split(byAuditorHeading)[1].split("\n\nAuditor as vetter ran on")[0]
    }`
    return [pairsSection, byAuditorSection] as const
  }

  const [defaultPairs, defaultByAuditor] = vetterSections(
    await modelsReport(f.runtime, testSettings, { allModels: true }),
  )
  assert.equal(defaultPairs, pairs.join("\n"))
  assert.equal(defaultByAuditor, byAuditor.join("\n"))

  const [allPairs, allByAuditor] = vetterSections(
    await modelsReport(f.runtime, testSettings, {
      all: true,
      allModels: true,
    }),
  )
  assert.equal(allPairs, defaultPairs)
  assert.equal(allByAuditor, [...byAuditor, "", ...byJudge].join("\n"))
})
test("vetter times count actual participants and pool runs only in each vetter's rounds and class", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta, gamma } = panelVets
  const audit = phase("audit", "claude", "auditor", 6000000)
  const timedRound = (
    target: string,
    number: number,
    vets: RoundData["phases"],
  ) =>
    round(
      target,
      number,
      "2026-10-01T10:00:00.000Z",
      { assistant: "claude", ...selection("auditor"), chosenBy: "settings" },
      panelSettings([alpha, beta, gamma]),
      [audit, ...vets],
      [],
      [],
    )
  const planningPanels = [
    [alpha, { ...beta, milliseconds: 180000 }],
    [
      { ...alpha, milliseconds: 420000 },
      { ...beta, milliseconds: 360000 },
      { ...gamma, milliseconds: 480000 },
    ],
    [{ ...gamma, milliseconds: 120000 }],
    [],
  ]
  for (const [index, panel] of planningPanels.entries())
    writeRoundData(join(f.roundRoot, "times-plan-rounds.json"), {
      ...timedRound("times-plan-audit", index + 1, panel),
      status: index === 2 ? "interrupted" : "finished",
      phase: "detailing",
      settling: "",
    })
  writeRoundData(join(f.roundRoot, "times-impl-rounds.json"), {
    ...timedRound("times-impl-audit-01..01", 1, [
      alpha,
      {
        ...gamma,
        model: alpha.model,
        effort: alpha.effort,
        milliseconds: 420000,
      },
      { ...beta, milliseconds: 0 },
    ]),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const report = await modelsReport(f.runtime, testSettings, {
    allModels: true,
  })
  const table = (title: string) =>
    report.split(`## ${title} vetter times\n\n`)[1].split("\n\n")[0].split("\n")
  const header = [
    "| Vetter | Rounds | Average number of vetters in those rounds | Own average (min) | All vetters in those rounds (min) |",
    "| --- | ---: | ---: | ---: | ---: |",
  ]
  assert.deepEqual(table("Planning"), [
    ...header,
    "| vet-alpha xhigh | 2 | 2.5 | 4.0 | 5.0 |",
    "| vet-beta xhigh | 2 | 2.5 | 4.5 | 5.0 |",
    "| vet-gamma medium | 2 | 2.0 | 5.0 | 5.8 |",
  ])
  assert.deepEqual(table("Implementation"), [
    ...header,
    "| vet-alpha xhigh | 1 | 2.0 | 4.0 | 2.7 |",
    "| vet-beta xhigh | 1 | 2.0 | 0.0 | 2.7 |",
  ])
})

test("effort filtering excludes high-audited rounds and non-xhigh vetters from vetter pairs, vetters by auditor and vetter time panel averages", async (t) => {
  const f = await modelFixture(t)
  const vetX1 = phase("vet", "claude", "vet-x1", 240_000, "xhigh", "atx")
  const vetX2 = phase("vet", "codex", "vet-x2", 360_000, "xhigh", "obx")
  const vetHigh = phase("vet", "claude", "vet-high", 60_000, "high", "ath")
  const planPath = join(f.roundRoot, "effort-vet-plan-rounds.json")
  const writePlanRound = (
    roundNumber: number,
    auditorEffort: "xhigh" | "high",
    vets: RoundData["phases"],
    roundFindings: RoundFinding[],
  ) =>
    writeRoundData(planPath, {
      ...round(
        "effort-vet-plan-audit",
        roundNumber,
        `2026-10-0${roundNumber}T10:00:00.000Z`,
        {
          assistant: "claude",
          ...selection("vet-x1", auditorEffort),
          chosenBy: "settings",
        },
        panelSettings(vets),
        [phase("audit", "claude", "vet-x1", 60_000, auditorEffort), ...vets],
        [],
        roundFindings,
      ),
      phase: "detailing",
      settling: "",
    })

  // Round 1: xhigh auditor with two xhigh vetters and one faster high vetter.
  writePlanRound(
    1,
    "xhigh",
    [vetX1, vetX2, vetHigh],
    [
      ruledFinding(
        1,
        "mixed panel finding",
        "B",
        [review("atx", "accept"), review("obx", "drop"), review("ath", "drop")],
        { winner: ["atx"], reason: "xhigh accept held." },
      ),
    ],
  )
  // Round 2: xhigh auditor with one xhigh vetter and one high vetter (no xhigh pair).
  writePlanRound(
    2,
    "xhigh",
    [{ ...vetX1, milliseconds: 180_000 }, vetHigh],
    [
      ruledFinding(
        1,
        "single xhigh vet finding",
        "B",
        [review("atx", "accept"), review("ath", "drop")],
        { winner: ["atx"], reason: "xhigh accept held." },
      ),
    ],
  )
  // Round 3: high auditor with two xhigh vetters (excluded by auditor effort).
  writePlanRound(
    3,
    "high",
    [
      { ...vetX1, milliseconds: 120_000 },
      { ...vetX2, milliseconds: 120_000 },
    ],
    [
      ruledFinding(
        1,
        "high-audited finding",
        "B",
        [review("atx", "drop"), review("obx", "accept")],
        { winner: ["obx"], reason: "obx held." },
      ),
    ],
  )

  const defaultReport = await modelsReport(f.runtime, testSettings)
  assert.match(
    defaultReport,
    /The last column averages every included vetter run in those rounds, including the vetter's own\./,
  )
  assert.equal(
    defaultReport
      .split("## Planning vetter pairs, A/B findings\n\n")[1]
      .split("\n\n## Planning vetter pairs, C findings")[0],
    [
      "| Vetter 1 | Vetter 2 | Shared A/B findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-x1 xhigh | vet-x2 xhigh | 1 | 1 | 1 | 0 | 0 | 0 |",
    ].join("\n"),
  )
  assert.equal(
    defaultReport
      .split("## Planning vetters by auditor, A/B findings\n\n")[1]
      .split("\n\n## Planning vetters by auditor, C findings")[0],
    [
      "| Auditor as vetter | Other vetter | Shared findings | Challenges by auditor as vetter | Challenges by other vetter | Ruled splits | Auditor as vetter only right | Other only right | Both right | Neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-x1 xhigh | vet-x2 xhigh | 1 | 0 | 1 | 1 | 1 | 0 | 0 | 0 |",
    ].join("\n"),
  )
  assert.deepEqual(
    defaultReport
      .split("## Planning vetter times\n\n")[1]
      .split("\n\n")[0]
      .split("\n"),
    [
      "| Vetter | Rounds | Average number of vetters in those rounds | Own average (min) | All vetters in those rounds (min) |",
      "| --- | ---: | ---: | ---: | ---: |",
      "| vet-x1 xhigh | 2 | 1.5 | 3.5 | 4.3 |",
      "| vet-x2 xhigh | 1 | 2.0 | 6.0 | 5.0 |",
    ],
  )
  assert.doesNotMatch(defaultReport, /vet-high high/)

  const allReport = await modelsReport(f.runtime, testSettings, {
    allModels: true,
  })
  assert.equal(
    allReport
      .split("## Planning vetter pairs, A/B findings\n\n")[1]
      .split("\n\n## Planning vetter pairs, C findings")[0],
    [
      "| Vetter 1 | Vetter 2 | Shared A/B findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-high high | vet-x1 xhigh | 2 | 2 | 0 | 2 | 0 | 0 |",
      "| vet-high high | vet-x2 xhigh | 1 | 0 | 0 | 0 | 0 | 0 |",
      "| vet-x1 xhigh | vet-x2 xhigh | 2 | 2 | 1 | 1 | 0 | 0 |",
    ].join("\n"),
  )
  assert.deepEqual(
    allReport
      .split("## Planning vetter times\n\n")[1]
      .split("\n\n")[0]
      .split("\n"),
    [
      "| Vetter | Rounds | Average number of vetters in those rounds | Own average (min) | All vetters in those rounds (min) |",
      "| --- | ---: | ---: | ---: | ---: |",
      "| vet-high high | 2 | 2.5 | 1.0 | 3.0 |",
      "| vet-x1 xhigh | 3 | 2.3 | 3.0 | 2.7 |",
      "| vet-x2 xhigh | 2 | 2.5 | 4.0 | 3.0 |",
    ],
  )
})

test("modelReadOutExclusions drops excluded xhigh vetters and rounds audited by excluded xhigh auditors from vetter pairs, vetters by auditor and panel averages", async (t) => {
  const f = await modelFixture(t)
  const vetX1 = phase("vet", "claude", "vet-x1", 240_000, "xhigh", "atx")
  const vetX2 = phase("vet", "codex", "vet-x2", 360_000, "xhigh", "obx")
  const vetExcluded = phase(
    "vet",
    "codex",
    "vet-excluded",
    60_000,
    "xhigh",
    "otx",
  )
  const planPath = join(f.roundRoot, "excluded-vet-plan-rounds.json")
  const writePlanRound = (
    roundNumber: number,
    auditorAssistant: "claude" | "codex",
    auditorModel: string,
    vets: RoundData["phases"],
    roundFindings: RoundFinding[],
  ) =>
    writeRoundData(planPath, {
      ...round(
        "excluded-vet-plan-audit",
        roundNumber,
        `2026-10-0${roundNumber}T10:00:00.000Z`,
        {
          assistant: auditorAssistant,
          ...selection(auditorModel, "xhigh"),
          chosenBy: "settings",
        },
        panelSettings(vets),
        [
          phase("audit", auditorAssistant, auditorModel, 60_000, "xhigh"),
          ...vets,
        ],
        [],
        roundFindings,
      ),
      phase: "detailing",
      settling: "",
    })

  writePlanRound(
    1,
    "claude",
    "vet-x1",
    [vetX1, vetX2, vetExcluded],
    [
      ruledFinding(
        1,
        "mixed panel finding",
        "B",
        [review("atx", "accept"), review("obx", "drop"), review("otx", "drop")],
        { winner: ["atx"], reason: "vet-x1 accept held." },
      ),
    ],
  )
  writePlanRound(
    2,
    "claude",
    "vet-x1",
    [{ ...vetX1, milliseconds: 180_000 }, vetExcluded],
    [
      ruledFinding(
        1,
        "paired with excluded vet",
        "B",
        [review("atx", "accept"), review("otx", "drop")],
        { winner: ["atx"], reason: "vet-x1 accept held." },
      ),
    ],
  )
  writePlanRound(
    3,
    "codex",
    "audit-excluded",
    [
      { ...vetX1, milliseconds: 120_000 },
      { ...vetX2, milliseconds: 120_000 },
    ],
    [
      ruledFinding(
        1,
        "excluded-audited finding",
        "B",
        [review("atx", "drop"), review("obx", "accept")],
        { winner: ["obx"], reason: "obx held." },
      ),
    ],
  )

  const excludedSettings = {
    ...testSettings,
    modelReadOutExclusions: ["vet-excluded", "audit-excluded"],
  }
  const defaultReport = await modelsReport(f.runtime, excludedSettings)
  assert.equal(
    defaultReport
      .split("## Planning vetter pairs, A/B findings\n\n")[1]
      .split("\n\n## Planning vetter pairs, C findings")[0],
    [
      "| Vetter 1 | Vetter 2 | Shared A/B findings | Ruled splits | Split: vetter 1 right | Split: vetter 2 right | Split: both right | Split: neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-x1 xhigh | vet-x2 xhigh | 1 | 1 | 1 | 0 | 0 | 0 |",
    ].join("\n"),
  )
  assert.equal(
    defaultReport
      .split("## Planning vetters by auditor, A/B findings\n\n")[1]
      .split("\n\n## Planning vetters by auditor, C findings")[0],
    [
      "| Auditor as vetter | Other vetter | Shared findings | Challenges by auditor as vetter | Challenges by other vetter | Ruled splits | Auditor as vetter only right | Other only right | Both right | Neither right |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| vet-x1 xhigh | vet-x2 xhigh | 1 | 0 | 1 | 1 | 1 | 0 | 0 | 0 |",
    ].join("\n"),
  )
  assert.deepEqual(
    defaultReport
      .split("## Planning vetter times\n\n")[1]
      .split("\n\n")[0]
      .split("\n"),
    [
      "| Vetter | Rounds | Average number of vetters in those rounds | Own average (min) | All vetters in those rounds (min) |",
      "| --- | ---: | ---: | ---: | ---: |",
      "| vet-x1 xhigh | 2 | 1.5 | 3.5 | 4.3 |",
      "| vet-x2 xhigh | 1 | 2.0 | 6.0 | 5.0 |",
    ],
  )
  assert.doesNotMatch(
    defaultReport.split("## Planning auditors")[1],
    /vet-excluded|audit-excluded/,
  )

  const allReport = await modelsReport(f.runtime, excludedSettings, {
    allModels: true,
  })
  assert.match(allReport, /\| vet-excluded xhigh \| vet-x1 xhigh \| 2 \|/)
  assert.deepEqual(
    allReport
      .split("## Planning vetter times\n\n")[1]
      .split("\n\n")[0]
      .split("\n"),
    [
      "| Vetter | Rounds | Average number of vetters in those rounds | Own average (min) | All vetters in those rounds (min) |",
      "| --- | ---: | ---: | ---: | ---: |",
      "| vet-excluded xhigh | 2 | 2.5 | 1.0 | 3.0 |",
      "| vet-x1 xhigh | 3 | 2.3 | 3.0 | 2.7 |",
      "| vet-x2 xhigh | 2 | 2.5 | 4.0 | 3.0 |",
    ],
  )
})
