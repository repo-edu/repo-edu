import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import {
  type AuditorPlanComparison,
  type AuditorPlanSample,
  clearlyPreferred,
  compareAuditorPlans,
  hasUnevenOpeners,
} from "../model-comparison.js"
import { readModelEvidence } from "../model-evidence.js"
import { modelsReport } from "../models.js"
import { writeDisprovedFinding, writeRoundData } from "../round-data-files.js"
import type { RoundFinding } from "../round-data-findings.js"
import type { Assistant } from "../selection.js"
import { testSettings } from "./configured-runner.js"
import {
  commit,
  finding,
  findings,
  fixtureVetTag,
  implementationAuditors,
  modelFixture,
  phase,
  planningAuditors,
  round,
  selection,
  settings,
} from "./models-fixture.js"

export const modelSamples = (
  yields: readonly number[],
  minutes = 10,
): { readonly yield: number; readonly minutes: number }[] =>
  yields.map((yieldValue) => ({ yield: yieldValue, minutes }))
export const planSample = (
  plan: string,
  yieldValue: number,
  options: { readonly first?: boolean; readonly minutes?: number } = {},
): AuditorPlanSample => ({
  plan,
  yield: yieldValue,
  first: options.first ?? false,
  minutes: options.minutes ?? 10,
})
test("constant rows can lead while overlapping ranges and yield-against-time trades cannot", () => {
  assert.equal(
    clearlyPreferred(modelSamples([1, 1, 1]), modelSamples([0, 0, 0]), true),
    true,
  )
  assert.equal(
    clearlyPreferred(modelSamples([1, 1, 1]), modelSamples([0, 0, 1]), true),
    false,
  )
  assert.equal(
    clearlyPreferred(
      modelSamples([1, 1, 1], 20),
      modelSamples([0, 0, 0], 5),
      true,
    ),
    false,
  )
  assert.equal(clearlyPreferred(modelSamples([0, 0, 0]), [], false), false)
})
test("auditor tables compare the same plans and sort by the per-round gap", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obl clean: fixture audit",
    "coder-alpha low",
  )
  const commits = [{ repository: "repo-edu" as const, sha: audit }]
  const path = join(f.roundRoot, "ranking-plan-rounds.json")
  const auditors = [
    ["claude", "audit-strong", 2, 120000, "10"],
    ["codex", "audit-middle", 1, 60000, "11"],
    ["codex", "audit-weak", 0, 180000, "12"],
  ] as const
  for (const [assistant, model, accepted, duration, hour] of auditors)
    for (let index = 1; index <= 5; index += 1)
      writeRoundData(path, {
        ...round(
          `${model}-plan-audit`,
          index,
          `2026-10-${String(index).padStart(2, "0")}T${hour}:00:00.000Z`,
          { assistant, ...selection(model), chosenBy: "settings" },
          settings,
          [phase("audit", assistant, model, duration)],
          commits,
          findings(accepted, `${model} claim`),
        ),
        phase: "detailing",
        settling: "",
      })

  const report = await modelsReport(f.runtime, testSettings)
  const planning = planningAuditors(report, "A/B")
  assert.equal(
    planning,
    [
      "Fewer than 5 shared plans:",
      "",
      "| Model | Plans | Own findings in rounds | Own per round | Others on same plans | Others per round | Minutes per round | Wrong claims |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| audit-strong xhigh | 1 | 10 in 5 | 2.00 | 5 in 10 | 0.50 | 2.0 | 0% |",
      "| audit-middle xhigh | 1 | 5 in 5 | 1.00 | 10 in 10 | 1.00 | 1.0 | 0% |",
      "| audit-weak xhigh | 1 | 0 in 5 | 0.00 | 15 in 10 | 1.50 | 3.0 | 0% |",
    ].join("\n"),
  )
  const implementation = implementationAuditors(report, "A/B")
  assert.equal(
    implementation,
    [
      "No implementation auditor records are available.",
      "",
      "| Model | Plans | Own findings in rounds | Own per round | Others on same plans | Others per round | Minutes per round | Wrong claims |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ].join("\n"),
  )
})
test("same-plan gap sorting does not reward a model for auditing harder plans", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obl clean: fixture audit",
    "coder-alpha low",
  )
  const commits = [{ repository: "repo-edu" as const, sha: audit }]
  for (let plan = 1; plan <= 5; plan += 1) {
    const hardPath = join(f.roundRoot, `hard-${plan}-plan-rounds.json`)
    for (const [model, kept, hour] of [
      ["hard-model", 2, "10"],
      ["hard-peer", 3, "11"],
    ] as const)
      writeRoundData(hardPath, {
        ...round(
          `${model}-planning`,
          1,
          `2026-10-${String(plan).padStart(2, "0")}T${hour}:00:00.000Z`,
          {
            assistant: model === "hard-model" ? "claude" : "codex",
            ...selection(model),
            chosenBy: "settings",
          },
          settings,
          [
            phase(
              "audit",
              model === "hard-model" ? "claude" : "codex",
              model,
              60000,
            ),
          ],
          commits,
          findings(kept, `${model} claim`),
        ),
        phase: "detailing",
        settling: "",
      })

    const easyPath = join(f.roundRoot, `easy-${plan}-plan-rounds.json`)
    for (let roundNumber = 1; roundNumber <= 5; roundNumber += 1)
      writeRoundData(easyPath, {
        ...round(
          "easy-model-planning",
          roundNumber,
          `2026-10-${String(plan).padStart(2, "0")}T12:0${roundNumber}:00.000Z`,
          {
            assistant: "claude",
            ...selection("easy-model"),
            chosenBy: "settings",
          },
          settings,
          [phase("audit", "claude", "easy-model", 60000)],
          commits,
          roundNumber === 1 ? findings(1, "easy claim") : [],
        ),
        phase: "detailing",
        settling: "",
      })
    writeRoundData(easyPath, {
      ...round(
        "easy-peer-planning",
        1,
        `2026-10-${String(plan).padStart(2, "0")}T13:00:00.000Z`,
        {
          assistant: "codex",
          ...selection("easy-peer"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "easy-peer", 60000)],
        commits,
        [],
      ),
      phase: "detailing",
      settling: "",
    })
  }

  const report = await modelsReport(f.runtime, testSettings)
  const planning = planningAuditors(report, "A/B")
  assert.ok(
    planning.indexOf("| easy-model xhigh |") <
      planning.indexOf("| hard-model xhigh |"),
  )
  assert.match(
    planning,
    /\| easy-model xhigh \| 5 \| 5 in 25 \| 0\.20 \| 0 in 5 \| 0\.00/,
  )
  assert.match(
    planning,
    /\| hard-model xhigh \| 5 \| 10 in 5 \| 2\.00 \| 15 in 5 \| 3\.00/,
  )
})
test("auditor classes print no evaluation and move models below the floor to a second table", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obl clean: fixture audit",
    "coder-alpha low",
  )
  const commits = [{ repository: "repo-edu" as const, sha: audit }]

  for (const [assistant, model, kept, hour, plans] of [
    ["claude", "main-strong", 2, "10", 5],
    ["codex", "main-weak", 0, "11", 5],
    ["claude", "thin-top", 9, "12", 4],
  ] as const)
    for (let plan = 1; plan <= plans; plan += 1)
      writeRoundData(join(f.roundRoot, `split-${plan}-plan-rounds.json`), {
        ...round(
          `${model}-planning`,
          1,
          `2026-10-${String(plan).padStart(2, "0")}T${hour}:00:00.000Z`,
          { assistant, ...selection(model), chosenBy: "settings" },
          settings,
          [phase("audit", assistant, model, 60000)],
          commits,
          findings(kept, `${model} claim`),
        ),
        phase: "detailing",
        settling: "",
      })
  writeRoundData(join(f.roundRoot, "split-solo-plan-rounds.json"), {
    ...round(
      "solo-planning",
      1,
      "2026-10-06T10:00:00.000Z",
      { assistant: "codex", ...selection("solo"), chosenBy: "settings" },
      settings,
      [phase("audit", "codex", "solo", 60000)],
      commits,
      findings(1, "solo claim"),
    ),
    phase: "detailing",
    settling: "",
  })
  for (const [assistant, model, kept, hour] of [
    ["claude", "impl-strong", 1, "13"],
    ["codex", "impl-weak", 0, "14"],
  ] as const)
    for (let plan = 1; plan <= 5; plan += 1)
      writeRoundData(join(f.roundRoot, `split-${plan}-impl-rounds.json`), {
        ...round(
          `${model}-implementation`,
          1,
          `2026-10-${String(plan).padStart(2, "0")}T${hour}:00:00.000Z`,
          { assistant, ...selection(model), chosenBy: "settings" },
          settings,
          [phase("audit", assistant, model, 60000)],
          commits,
          findings(kept, `${model} claim`),
        ),
        scope: "1",
        judgedRepos: ["repo-edu"],
      })

  const report = await modelsReport(f.runtime, testSettings)
  const header = [
    "| Model | Plans | Own findings in rounds | Own per round | Others on same plans | Others per round | Minutes per round | Wrong claims |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ]
  const planning = planningAuditors(report, "A/B")
  assert.equal(
    planning,
    [
      ...header,
      "| main-strong xhigh | 5 | 10 in 5 | 2.00 | 36 in 9 | 4.00 | 1.0 | 0% |",
      "| main-weak xhigh | 5 | 0 in 5 | 0.00 | 46 in 9 | 5.11 | 1.0 | 0% |",
      "",
      "Fewer than 5 shared plans:",
      "",
      ...header,
      "| thin-top xhigh | 4 | 36 in 4 | 9.00 | 8 in 8 | 1.00 | 1.0 | 0% |",
      "| solo xhigh | 0 | 0 in 0 | — | 0 in 0 | — | 1.0 | 0% |",
      "",
      "Not in the current `planningAudit.auditors` list, opened an uneven share: `main-strong xhigh` 5 of 5.",
    ].join("\n"),
  )
  const implementation = implementationAuditors(report, "A/B")
  assert.equal(
    implementation,
    [
      ...header,
      "| impl-strong xhigh | 5 | 5 in 5 | 1.00 | 0 in 5 | 0.00 | 1.0 | 0% |",
      "| impl-weak xhigh | 5 | 0 in 5 | 0.00 | 5 in 5 | 1.00 | 1.0 | 0% |",
    ].join("\n"),
  )
})
test("same-plan comparison divides each side's findings by its rounds over all shared plans", () => {
  const comparison = compareAuditorPlans(
    [
      planSample("alpha", 2, { first: true }),
      planSample("alpha", 0),
      planSample("beta", 0),
      planSample("solo", 9, { first: true }),
    ],
    [
      [planSample("alpha", 1), planSample("beta", 2, { first: true })],
      [planSample("beta", 0), planSample("beta", 1)],
    ],
  )

  assert.deepEqual(comparison, {
    plans: 2,
    ownFindings: 2,
    ownRounds: 3,
    ownPerRound: 2 / 3,
    otherFindings: 4,
    otherRounds: 4,
    otherPerRound: 1,
    openedPlans: 1,
    evenOpenedPlans: 1 / 3 + 1 / 2,
  })
})
test("opener bounds require both a tenth of the shared plans and two opened plans", () => {
  const comparison = (
    plans: number,
    openedPlans: number,
    evenOpenedPlans: number,
  ): AuditorPlanComparison => ({
    plans,
    ownFindings: 0,
    ownRounds: 0,
    ownPerRound: 0,
    otherFindings: 0,
    otherRounds: 0,
    otherPerRound: 0,
    openedPlans,
    evenOpenedPlans,
  })
  assert.equal(hasUnevenOpeners(comparison(8, 2, 4.5)), true)
  assert.equal(hasUnevenOpeners(comparison(8, 3, 4.5)), false)
  assert.equal(hasUnevenOpeners(comparison(22, 9, 11)), false)
  assert.equal(hasUnevenOpeners(comparison(12, 6, 4)), true)
})
test("planning opener notes frame both tables, separate current and unlisted auditors and stay out of implementation", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obl clean: fixture audit",
    "coder-alpha low",
  )
  const commits = [{ repository: "repo-edu" as const, sha: audit }]
  const auditors = [
    ["claude", "listed", 2, "10"],
    ["codex", "old-one", 1, "11"],
    ["claude", "old-two", 0, "12"],
  ] as const
  for (let plan = 1; plan <= 6; plan += 1)
    for (const workClass of ["planning", "implementation"] as const)
      for (const [assistant, model, kept, hour] of auditors)
        writeRoundData(
          join(
            f.roundRoot,
            `opener-${plan}-${workClass === "planning" ? "plan" : "impl"}-rounds.json`,
          ),
          {
            ...round(
              `${model}-${workClass}`,
              1,
              `2026-10-${String(plan).padStart(2, "0")}T${hour}:00:00.000Z`,
              { assistant, ...selection(model), chosenBy: "settings" },
              settings,
              [phase("audit", assistant, model, 60000)],
              commits,
              findings(kept, `${model} claim`),
            ),
            ...(workClass === "planning"
              ? { phase: "detailing" as const, settling: "" }
              : { scope: "1", judgedRepos: ["repo-edu" as const] }),
          },
        )

  for (const [assistant, model, hour] of [
    ["claude", "thin-one", "10"],
    ["codex", "thin-two", "11"],
  ] as const)
    writeRoundData(join(f.roundRoot, "opener-thin-plan-rounds.json"), {
      ...round(
        `${model}-planning`,
        1,
        `2026-10-07T${hour}:00:00.000Z`,
        { assistant, ...selection(model), chosenBy: "settings" },
        settings,
        [phase("audit", assistant, model, 60000)],
        commits,
        findings(1, `${model} claim`),
      ),
      phase: "detailing",
      settling: "",
    })

  const report = await modelsReport(f.runtime, {
    ...testSettings,
    planningAudit: {
      ...testSettings.planningAudit,
      auditors: [{ assistant: "claude", model: "listed", effort: "xhigh" }],
    },
  })
  const planning = planningAuditors(report, "A/B")
  const unlistedLine =
    "Not in the current `planningAudit.auditors` list, opened an uneven share: `old-one xhigh` 0 of 6; `old-two xhigh` 0 of 6."
  const mainTable = planning.indexOf("| Model |")
  const caption = planning.indexOf("Fewer than 5 shared plans:")
  assert.ok(
    planning.startsWith("- `listed xhigh` opened 6 of 6 plans.\n\n| Model |"),
  )
  assert.ok(mainTable < caption)
  assert.ok(caption < planning.indexOf(unlistedLine))
  assert.ok(planning.endsWith(unlistedLine))
  assert.match(
    planning,
    /Not in the current `planningAudit\.auditors` list, opened an uneven share: `old-one xhigh` 0 of 6; `old-two xhigh` 0 of 6\./,
  )
  // Openers count plans, not findings, so the C section prints the same lines.
  const cPlanning = planningAuditors(report, "C")
  assert.ok(
    cPlanning.startsWith("- `listed xhigh` opened 6 of 6 plans.\n\n| Model |"),
  )
  assert.ok(cPlanning.endsWith(unlistedLine))
  const implementation = implementationAuditors(report, "A/B")
  assert.doesNotMatch(implementation, /opened|uneven share/)
})
test("all complete rounds count, a model without shared plans moves to the second table and disproved claims stay visible", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obl clean: fixture audit",
    "coder-alpha low",
  )
  const path = join(f.roundRoot, "evidence-1-plan-rounds.json")
  const commits = [{ repository: "repo-edu" as const, sha: audit }]
  const special = [
    { ...finding("kept claim"), number: 1 },
    {
      ...finding("dropped claim"),
      number: 2,
      reviews: [{ vet: fixtureVetTag, verdict: "drop" as const, answer: null }],
      outcome: "dropped" as const,
    },
    { ...finding("downgraded claim"), number: 3, finalTier: "C" as const },
    { ...finding("later disproved claim"), number: 4 },
  ]
  for (const [assistant, model] of [
    ["claude", "audit-strong"],
    ["codex", "audit-weak"],
  ] as const)
    for (let index = 1; index <= 5; index += 1)
      writeRoundData(join(f.roundRoot, `evidence-${index}-plan-rounds.json`), {
        ...round(
          `${model}-plan-audit`,
          index,
          `2026-10-${String(index).padStart(2, "0")}T${assistant === "claude" ? "10" : "11"}:00:00.000Z`,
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
          model === "audit-strong"
            ? index === 1
              ? special
              : findings(1, `later claim ${index}`)
            : [],
        ),
        phase: "detailing",
        settling: "",
      })
  const implementationPath = join(f.roundRoot, "evidence-impl-rounds.json")
  for (const [assistant, model] of [
    ["claude", "audit-strong"],
    ["codex", "audit-weak"],
  ] as const)
    for (let index = 1; index <= 5; index += 1)
      writeRoundData(implementationPath, {
        ...round(
          `${model}-implementation`,
          index,
          `2026-10-${String(index).padStart(2, "0")}T${assistant === "claude" ? "13" : "14"}:00:00.000Z`,
          { assistant, ...selection(model), chosenBy: "settings" },
          settings,
          [phase("audit", assistant, model, 60000)],
          commits,
          model === "audit-strong"
            ? findings(1, `implementation claim ${index}`)
            : [],
        ),
        scope: "1",
        judgedRepos: ["repo-edu"],
      })
  writeRoundData(join(f.roundRoot, "audit-thin-plan-rounds.json"), {
    ...round(
      "audit-thin-plan",
      1,
      "2026-10-06T12:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-thin"),
        chosenBy: "command-line",
      },
      settings,
      [phase("audit", "codex", "audit-thin", 60000)],
      commits,
      findings(10, "thin claim"),
    ),
    phase: "detailing",
    settling: "",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-01",
    reason: "The retained claim did not hold.",
    target: "audit-strong-plan-audit",
    round: 1,
    finding: 4,
  })
  writeDisprovedFinding(path, {
    date: "2026-11-02",
    reason: "No retained round held this finding.",
    auditor: { model: "audit-strong", effort: "xhigh" },
  })

  const report = await modelsReport(f.runtime, testSettings)
  assert.match(
    report,
    /\| audit-strong xhigh \| 5 \| 5 in 5 \| 1\.00 \| 0 in 5 \| 0\.00 \| 1\.0 \| 44% \|/,
  )
  assert.match(
    report,
    /Fewer than 5 shared plans:\n\n\| Model [^\n]+\n\| --- [^\n]+\n\| audit-thin xhigh \| 0 \| 0 in 0 \| — \| 0 in 0 \| — \| 1\.0 \| 0% \|/,
  )
  assert.doesNotMatch(report, /finds (more|fewer) than|more shared plan/)
  assert.match(report, /## Later rulings/)
  assert.match(report, /#4 later disproved claim/)
  assert.match(report, /vetter vet-model xhigh \(accept\)/)
  assert.match(report, /The retained claim did not hold\./)
  assert.match(report, /no retained round data holds this finding/)
  assert.match(report, /No retained round held this finding\./)
})
test("--all prints measured rows that rebuild the per-round figures and wrong-claim totals", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "evidence/impl-audit-1 obl clean: fixture audit",
    "coder-alpha low",
  )
  const commits = [{ repository: "repo-edu" as const, sha: audit }]
  const alphaPath = join(f.roundRoot, "alpha-plan-rounds.json")
  const alphaFindings = [
    { ...finding("kept claim"), number: 1 },
    {
      ...finding("dropped claim"),
      number: 2,
      reviews: [{ vet: fixtureVetTag, verdict: "drop" as const, answer: null }],
      outcome: "dropped" as const,
    },
    { ...finding("downgraded claim"), number: 3, finalTier: "C" as const },
    { ...finding("later disproved claim"), number: 4 },
  ]
  const addPlanningRound = (
    path: string,
    target: string,
    roundNumber: number,
    started: string,
    assistant: Assistant,
    model: string,
    milliseconds: number,
    roundFindings: RoundFinding[],
  ) =>
    writeRoundData(path, {
      ...round(
        target,
        roundNumber,
        started,
        { assistant, ...selection(model), chosenBy: "settings" },
        settings,
        [phase("audit", assistant, model, milliseconds)],
        commits,
        roundFindings,
      ),
      phase: "detailing",
      settling: "",
    })

  addPlanningRound(
    alphaPath,
    "model-a-alpha",
    1,
    "2026-10-01T10:00:00.000Z",
    "claude",
    "model-a",
    60000,
    alphaFindings,
  )
  addPlanningRound(
    alphaPath,
    "model-a-alpha",
    2,
    "2026-10-01T11:00:00.000Z",
    "claude",
    "model-a",
    180000,
    findings(1, "second kept claim"),
  )
  addPlanningRound(
    alphaPath,
    "model-b-alpha",
    3,
    "2026-10-01T12:00:00.000Z",
    "codex",
    "model-b",
    240000,
    [],
  )

  const betaPath = join(f.roundRoot, "beta-plan-rounds.json")
  addPlanningRound(
    betaPath,
    "model-a-beta",
    1,
    "2026-10-02T10:00:00.000Z",
    "claude",
    "model-a",
    120000,
    [],
  )
  for (const [roundNumber, milliseconds] of [
    [2, 120000],
    [3, 360000],
  ] as const)
    addPlanningRound(
      betaPath,
      "model-b-beta",
      roundNumber,
      `2026-10-02T1${roundNumber}:00:00.000Z`,
      "codex",
      "model-b",
      milliseconds,
      findings(2, `model-b beta ${roundNumber}`),
    )

  writeDisprovedFinding(alphaPath, {
    date: "2026-11-01",
    reason: "The attached claim did not hold.",
    target: "model-a-alpha",
    round: 1,
    finding: 4,
  })
  writeDisprovedFinding(join(f.roundRoot, "gamma-plan-rounds.json"), {
    date: "2026-11-02",
    reason: "The detached claim did not hold.",
    auditor: { model: "model-a", effort: "xhigh" },
  })

  const context = f.runtime
  const report = await modelsReport(context, testSettings, { all: true })
  assert.match(
    report,
    /\| model-a xhigh \| 2 \| 2 in 3 \| 0\.67 \| 4 in 3 \| 1\.33 \| 2\.0 \| 67% \|/,
  )
  assert.equal(
    report
      .split("## Planning rounds by plan, A/B findings\n\n")[1]
      .split("\n\n## Planning rounds by plan, C findings")[0],
    [
      "| Plan | Model | Rounds | A/B kept | Dropped | Downgraded | Disproved | Minutes per round |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| beta | model-a xhigh | 1 | 0 | 0 | 0 | 0 | 2.0 |",
      "|  | model-b xhigh | 2 | 4 | 0 | 0 | 0 | 4.0 |",
      "| alpha | model-a xhigh | 2 | 2 | 1 | 1 | 1 | 2.0 |",
      "|  | model-b xhigh | 1 | 0 | 0 | 0 | 0 | 4.0 |",
      "| gamma | model-a xhigh | 0 | 0 | 0 | 0 | 1 | — |",
    ].join("\n"),
  )
  assert.match(
    planningAuditors(report, "C"),
    /\| model-a xhigh \| 2 \| 0 in 3 \| 0\.00 \| 0 in 3 \| 0\.00 \| 2\.0 \| 0% \|/,
  )
  assert.equal(
    report
      .split("## Planning rounds by plan, C findings\n\n")[1]
      .split("\n\n## Implementation rounds by plan")[0],
    [
      "| Plan | Model | Rounds | C kept | Dropped | Downgraded | Disproved | Minutes per round |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| beta | model-a xhigh | 1 | 0 | 0 | 0 | 0 | 2.0 |",
      "|  | model-b xhigh | 2 | 0 | 0 | 0 | 0 | 4.0 |",
      "| alpha | model-a xhigh | 2 | 0 | 0 | 0 | 0 | 2.0 |",
      "|  | model-b xhigh | 1 | 0 | 0 | 0 | 0 | 4.0 |",
    ].join("\n"),
  )
  assert.match(
    report,
    /## Implementation rounds by plan, A\/B findings\n\n\| Plan \| Model \| Rounds \| A\/B kept \|/,
  )
  assert.match(
    report,
    /## Implementation rounds by plan, C findings\n\n\| Plan \| Model \| Rounds \| C kept \|/,
  )
  assert.ok(
    report.indexOf("## Planning rounds by plan") <
      report.indexOf("## Implementation rounds by plan"),
  )
  assert.ok(
    report.indexOf("## Implementation rounds by plan") <
      report.indexOf("## Excluded plans"),
  )

  const shortReport = await modelsReport(context, testSettings)
  assert.doesNotMatch(shortReport, /rounds by plan/)
})

test("effort filtering removes non-xhigh auditors from rows and same-plan pools while keeping actual opener tracking and high-vetted xhigh rounds", async (t) => {
  const f = await modelFixture(t)
  const auditCommit = await commit(
    f.root,
    "effort/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const addRound = (
    stem: string,
    roundNumber: number,
    started: string,
    assistant: Assistant,
    model: string,
    effort: string | null,
    kept: number,
    vetEffort = "xhigh",
  ) =>
    writeRoundData(join(f.roundRoot, `${stem}-plan-rounds.json`), {
      ...round(
        `${stem}-plan-audit`,
        roundNumber,
        started,
        { assistant, ...selection(model, effort), chosenBy: "settings" },
        settings,
        [
          phase("audit", assistant, model, 60_000, effort ?? "xhigh"),
          phase("vet", "codex", "vet-check", 60_000, vetEffort),
        ],
        commits,
        findings(kept, `${model} claim`),
      ),
      phase: "detailing",
      settling: "",
    })

  // Plan 1: opened by a high auditor, then audited by two xhigh auditors (one vetted at high).
  addRound(
    "shared",
    1,
    "2026-10-01T10:00:00.000Z",
    "claude",
    "audit-high",
    "high",
    5,
  )
  addRound(
    "shared",
    2,
    "2026-10-01T11:00:00.000Z",
    "claude",
    "audit-x1",
    "xhigh",
    2,
    "high",
  )
  addRound(
    "shared",
    3,
    "2026-10-01T12:00:00.000Z",
    "codex",
    "audit-x2",
    "xhigh",
    1,
  )

  // Plan 2: shared only by audit-x1 (xhigh) and non-xhigh auditors (high + null effort).
  addRound(
    "mixed-only",
    1,
    "2026-10-02T10:00:00.000Z",
    "claude",
    "audit-x1",
    "xhigh",
    4,
  )
  addRound(
    "mixed-only",
    2,
    "2026-10-02T11:00:00.000Z",
    "claude",
    "audit-high",
    "high",
    3,
  )
  addRound(
    "mixed-only",
    3,
    "2026-10-02T12:00:00.000Z",
    "codex",
    "audit-null",
    null,
    2,
  )

  const defaultEvidence = await readModelEvidence(f.runtime)
  assert.deepEqual([...defaultEvidence.auditors.keys()].sort(), [
    JSON.stringify(["audit-x1", "xhigh"]),
    JSON.stringify(["audit-x2", "xhigh"]),
  ])
  const x1Samples =
    defaultEvidence.auditors.get(JSON.stringify(["audit-x1", "xhigh"]))
      ?.samples ?? []
  assert.equal(x1Samples.length, 2)
  assert.equal(
    x1Samples.find((sample) => sample.plan === "shared")?.first,
    false,
  )
  assert.equal(
    x1Samples.find((sample) => sample.plan === "mixed-only")?.first,
    true,
  )

  const defaultReport = await modelsReport(f.runtime, testSettings, {
    all: true,
  })
  const defaultPlanning = planningAuditors(defaultReport, "A/B")
  assert.match(
    defaultPlanning,
    /\| audit-x1 xhigh \| 1 \| 2 in 1 \| 2\.00 \| 1 in 1 \| 1\.00 \| 1\.0 \| 0% \|/,
  )
  assert.match(
    defaultPlanning,
    /\| audit-x2 xhigh \| 1 \| 1 in 1 \| 1\.00 \| 2 in 1 \| 2\.00 \| 1\.0 \| 0% \|/,
  )
  assert.doesNotMatch(defaultReport, /audit-high high|audit-null/)

  const allReport = await modelsReport(f.runtime, testSettings, {
    all: true,
    allModels: true,
  })
  const allPlanning = planningAuditors(allReport, "A/B")
  assert.match(
    allPlanning,
    /\| audit-x1 xhigh \| 2 \| 6 in 2 \| 3\.00 \| 11 in 4 \| 2\.75 \| 1\.0 \| 0% \|/,
  )
  assert.match(allPlanning, /\| audit-high high \| 2 \|/)
  assert.match(allPlanning, /\| audit-null effort unavailable \| 1 \|/)

  const allEvidence = await readModelEvidence(f.runtime, { allModels: true })
  assert.equal(
    allEvidence.auditors
      .get(JSON.stringify(["audit-high", "high"]))
      ?.samples.find((sample) => sample.plan === "shared")?.first,
    true,
  )
})

test("modelReadOutExclusions removes excluded xhigh auditors while keeping actual opener tracking and restoring them under --all-models", async (t) => {
  const f = await modelFixture(t)
  const auditCommit = await commit(
    f.root,
    "excluded/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const addRound = (
    stem: string,
    roundNumber: number,
    started: string,
    assistant: Assistant,
    model: string,
    kept: number,
  ) =>
    writeRoundData(join(f.roundRoot, `${stem}-plan-rounds.json`), {
      ...round(
        `${stem}-plan-audit`,
        roundNumber,
        started,
        { assistant, ...selection(model, "xhigh"), chosenBy: "settings" },
        settings,
        [
          phase("audit", assistant, model, 60_000, "xhigh"),
          phase("vet", "codex", "vet-check", 60_000, "xhigh"),
        ],
        commits,
        findings(kept, `${model} claim`),
      ),
      phase: "detailing",
      settling: "",
    })

  addRound(
    "shared",
    1,
    "2026-10-01T10:00:00.000Z",
    "codex",
    "audit-excluded",
    5,
  )
  addRound("shared", 2, "2026-10-01T11:00:00.000Z", "claude", "audit-x1", 2)
  addRound("shared", 3, "2026-10-01T12:00:00.000Z", "codex", "audit-x2", 1)
  addRound(
    "excluded-only",
    1,
    "2026-10-02T10:00:00.000Z",
    "claude",
    "audit-x1",
    4,
  )
  addRound(
    "excluded-only",
    2,
    "2026-10-02T11:00:00.000Z",
    "codex",
    "audit-excluded",
    3,
  )

  const defaultEvidence = await readModelEvidence(f.runtime, {
    excludedModels: ["audit-excluded"],
  })
  assert.deepEqual([...defaultEvidence.auditors.keys()].sort(), [
    JSON.stringify(["audit-x1", "xhigh"]),
    JSON.stringify(["audit-x2", "xhigh"]),
  ])
  const x1Samples =
    defaultEvidence.auditors.get(JSON.stringify(["audit-x1", "xhigh"]))
      ?.samples ?? []
  assert.equal(
    x1Samples.find((sample) => sample.plan === "shared")?.first,
    false,
  )
  assert.equal(
    x1Samples.find((sample) => sample.plan === "excluded-only")?.first,
    true,
  )

  const excludedSettings = {
    ...testSettings,
    modelReadOutExclusions: ["audit-excluded"],
  }
  const defaultReport = await modelsReport(f.runtime, excludedSettings, {
    all: true,
  })
  assert.match(
    defaultReport,
    /Comparing xhigh effort models, excluding audit-excluded \(pass --all-models to include all models and efforts\)\./,
  )
  const defaultPlanning = planningAuditors(defaultReport, "A/B")
  assert.match(
    defaultPlanning,
    /\| audit-x1 xhigh \| 1 \| 2 in 1 \| 2\.00 \| 1 in 1 \| 1\.00 \| 1\.0 \| 0% \|/,
  )
  assert.match(
    defaultPlanning,
    /\| audit-x2 xhigh \| 1 \| 1 in 1 \| 1\.00 \| 2 in 1 \| 2\.00 \| 1\.0 \| 0% \|/,
  )
  assert.doesNotMatch(
    defaultReport.split("## Planning auditors")[1],
    /audit-excluded/,
  )

  const allReport = await modelsReport(f.runtime, excludedSettings, {
    all: true,
    allModels: true,
  })
  assert.doesNotMatch(allReport, /Comparing xhigh effort models/)
  const allPlanning = planningAuditors(allReport, "A/B")
  assert.match(
    allPlanning,
    /\| audit-excluded xhigh \| 2 \| 8 in 2 \| 4\.00 \| 7 in 3 \| 2\.33 \| 1\.0 \| 0% \|/,
  )
  assert.match(allPlanning, /\| audit-x1 xhigh \| 2 \| 6 in 2 \|/)
})
