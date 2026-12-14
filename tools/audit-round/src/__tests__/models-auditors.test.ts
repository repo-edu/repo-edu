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
import type {
  ImplementationMergeRoundData,
  ImplementationRoundData,
  PlanningMergeRoundData,
  PlanningRoundData,
} from "../round-data.js"
import {
  writeDisprovedFinding,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import type { RoundFinding } from "../round-data-findings.js"
import type { Assistant } from "../selection.js"
import { testSettings } from "./configured-runner.js"
import {
  commit,
  finding,
  findings,
  fixtureVetTag,
  implementationAuditors,
  implementationPairedAuditors,
  modelFixture,
  panelSettings,
  panelVets,
  phase,
  planningAuditors,
  planningPairedAuditors,
  review,
  round,
  ruledFinding,
  selection,
  settings,
} from "./models-fixture.js"

const samePlanHeader = [
  "| Model | Plans | Own findings in reads | Own per read | Others on same plans | Others per read | Minutes per read | Wrong claims |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
] as const

const pairedHeader = [
  "| Model | Reads | Alone | Shared | Missed | Vet survival | Ruling wins | Minutes per read |",
  "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
] as const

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
      ...samePlanHeader,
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
      ...samePlanHeader,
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
  const planning = planningAuditors(report, "A/B")
  assert.equal(
    planning,
    [
      ...samePlanHeader,
      "| main-strong xhigh | 5 | 10 in 5 | 2.00 | 36 in 9 | 4.00 | 1.0 | 0% |",
      "| main-weak xhigh | 5 | 0 in 5 | 0.00 | 46 in 9 | 5.11 | 1.0 | 0% |",
      "",
      "Fewer than 5 shared plans:",
      "",
      ...samePlanHeader,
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
      ...samePlanHeader,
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
      "| Plan | Model | Reads | A/B kept | Dropped | Downgraded | Disproved | Minutes per read |",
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
      "| Plan | Model | Reads | C kept | Dropped | Downgraded | Disproved | Minutes per read |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| beta | model-a xhigh | 1 | 0 | 0 | 0 | 0 | 2.0 |",
      "|  | model-b xhigh | 2 | 0 | 0 | 0 | 0 | 4.0 |",
      "| alpha | model-a xhigh | 2 | 0 | 0 | 0 | 0 | 2.0 |",
      "|  | model-b xhigh | 1 | 0 | 0 | 0 | 0 | 4.0 |",
    ].join("\n"),
  )
  assert.match(
    report,
    /## Implementation rounds by plan, A\/B findings\n\n\| Plan \| Model \| Reads \| A\/B kept \|/,
  )
  assert.match(
    report,
    /## Implementation rounds by plan, C findings\n\n\| Plan \| Model \| Reads \| C kept \|/,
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

test("plans whose first complete planning round ran several lanes have no opener while single-lane first rounds still count", async (t) => {
  const f = await modelFixture(t)
  const auditCommit = await commit(
    f.root,
    "opener/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-merger",
    effort: "xhigh",
  }

  // Six plans whose first complete planning round ran two lanes side by side,
  // followed by a single-lane follow-up round by audit-alpha.
  // None of those six plans should mark an opener or trigger uneven opener notices.
  for (let plan = 1; plan <= 6; plan += 1) {
    const planPath = join(f.roundRoot, `parallel-${plan}-plan-rounds.json`)
    const target = `parallel-${plan}-plan-audit`
    const lane1: PlanningRoundData = {
      ...round(
        target,
        1,
        `2026-10-0${plan}T10:00:00.000Z`,
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
    }
    const lane2: PlanningRoundData = {
      ...round(
        target,
        1,
        `2026-10-0${plan}T10:00:00.000Z`,
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
    }
    writeRoundEntries(planPath, [lane1, lane2])
    // A later single-lane round on the same plan must also stay `first: false`.
    writeRoundData(planPath, {
      ...round(
        target,
        2,
        `2026-10-0${plan}T11:00:00.000Z`,
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [],
      ),
      phase: "detailing",
      settling: "",
    })
  }

  // One plan whose round 1 was a failed merge (incomplete) followed by a complete
  // single-lane round 2 by audit-alpha (for example via a one-entry --auditor queue).
  const singleAfterFailPath = join(
    f.roundRoot,
    "single-after-fail-plan-rounds.json",
  )
  const failTarget = "single-after-fail-plan-audit"
  const failedLane1: PlanningRoundData = {
    ...round(
      failTarget,
      1,
      "2026-10-07T09:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "claude", "audit-alpha", 60_000)],
      [],
      [{ ...finding("unmerged alpha"), number: 1, outcome: null }],
    ),
    status: "failed",
    auditorIndex: 1,
    phase: "detailing",
    settling: "",
  }
  const failedLane2: PlanningRoundData = {
    ...round(
      failTarget,
      1,
      "2026-10-07T09:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-beta", 60_000)],
      [],
      [{ ...finding("unmerged beta"), number: 1, outcome: null }],
    ),
    status: "failed",
    auditorIndex: 2,
    phase: "detailing",
    settling: "",
  }
  const failedMerge: PlanningMergeRoundData = {
    entryKind: "merge",
    target: failTarget,
    round: 1,
    tag: "abx",
    started: "2026-10-07T09:00:00.000Z",
    status: "failed",
    phase: "detailing",
    settling: "",
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [],
    reports: { merge: false },
    groups: [],
    findings: [],
    commits: [],
    judge: null,
  }
  writeRoundEntries(singleAfterFailPath, [
    failedLane1,
    failedLane2,
    failedMerge,
  ])
  writeRoundData(singleAfterFailPath, {
    ...round(
      failTarget,
      2,
      "2026-10-07T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "--auditor",
      },
      settings,
      [phase("audit", "claude", "audit-alpha", 60_000)],
      commits,
      [],
    ),
    phase: "detailing",
    settling: "",
  })
  writeRoundData(singleAfterFailPath, {
    ...round(
      failTarget,
      3,
      "2026-10-07T11:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-beta", 60_000)],
      commits,
      [],
    ),
    phase: "detailing",
    settling: "",
  })

  const evidence = await readModelEvidence(f.runtime)
  const alphaSamples =
    evidence.auditors.get(JSON.stringify(["audit-alpha", "xhigh"]))?.samples ??
    []
  const betaSamples =
    evidence.auditors.get(JSON.stringify(["audit-beta", "xhigh"]))?.samples ??
    []
  for (let plan = 1; plan <= 6; plan += 1) {
    assert.ok(
      alphaSamples
        .filter((sample) => sample.plan === `parallel-${plan}`)
        .every((sample) => !sample.first),
    )
    assert.ok(
      betaSamples
        .filter((sample) => sample.plan === `parallel-${plan}`)
        .every((sample) => !sample.first),
    )
  }
  assert.equal(
    alphaSamples.find((sample) => sample.plan === "single-after-fail")?.first,
    true,
  )
  assert.equal(
    betaSamples.find((sample) => sample.plan === "single-after-fail")?.first,
    false,
  )

  const report = await modelsReport(f.runtime, {
    ...testSettings,
    planningAudit: {
      ...testSettings.planningAudit,
      auditors: [
        { assistant: "claude", model: "audit-alpha", effort: "xhigh" },
        { assistant: "codex", model: "audit-beta", effort: "xhigh" },
      ],
    },
  })
  const planning = planningAuditors(report, "A/B")
  // Only 1 of 7 shared plans had a single-lane opener (1 vs 0.5 even share),
  // so no opener bullet or unlisted opener line appears.
  assert.doesNotMatch(planning, /opened \d+ of|uneven share/)
})

test("paired models tables separate parallel rounds from sequential rounds and report catches, misses, vet survival, ruling wins and Lincoln-Petersen estimates", async (t) => {
  const f = await modelFixture(t)
  const { alpha, beta } = panelVets
  const auditCommit = await commit(
    f.root,
    "paired/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-merger",
    effort: "xhigh",
  }

  // Sequential single-lane planning round: must stay out of paired tables.
  writeRoundData(join(f.roundRoot, "sequential-plan-rounds.json"), {
    ...round(
      "sequential-plan-audit",
      1,
      "2026-10-01T10:00:00.000Z",
      { assistant: "claude", ...selection("audit-solo"), chosenBy: "settings" },
      settings,
      [phase("audit", "claude", "audit-solo", 60_000)],
      commits,
      findings(4, "sequential claim"),
    ),
    phase: "detailing",
    settling: "",
  })

  // Planning parallel round 1 (merged):
  // - Merged #1 (B, kept): shared by audit-alpha (#1, ruled for report -> win) and audit-beta (#1, accepted)
  // - Merged #2 (B, kept): alone by audit-alpha (#2, accepted)
  // - Merged #3 (B, kept): alone by audit-beta (#2, accepted)
  // - Merged #4 (B, dropped): alone by audit-beta (#3, ruled for dropping vetter -> loss, lowers vet survival)
  // - Merged #5 (C, kept): shared by audit-alpha (#3, ruler ruled for report -> win) and audit-beta (#4, accepted)
  // - Merged #6 (B, downgraded to C): alone by audit-alpha (#4, settled at C -> C Alone for alpha / C Missed for beta, lowers A/B vet survival)
  const planPath = join(f.roundRoot, "paired-plan-rounds.json")
  const planTarget = "paired-plan-audit"
  const planR1Lane1: PlanningRoundData = {
    ...round(
      planTarget,
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta]),
      [
        phase("audit", "claude", "audit-alpha", 300_000),
        phase("rebut", "claude", "audit-alpha", 60_000),
        alpha,
        beta,
        phase("rule", "claude", "rule-model", 60_000),
      ],
      commits,
      [
        ruledFinding(
          1,
          "shared B fault alpha",
          "B",
          [review("atl", "accept"), review("obl", "drop")],
          { winner: "report", reason: "Finding holds." },
        ),
        { ...finding("alpha alone B"), number: 2, tier: "B", outcome: "kept" },
        {
          ...ruledFinding(3, "shared C fault alpha", "C", [
            review("atl", "accept"),
            review("obl", "drop"),
          ]),
          ruling: {
            winner: "report",
            reason: "Ruler kept alpha C claim.",
            namedBy: "ruler",
          },
        },
        {
          ...finding("alpha downgraded B"),
          number: 4,
          tier: "B",
          outcome: "kept",
          finalTier: "C",
        },
      ],
    ),
    auditorIndex: 1,
    phase: "detailing",
    settling: "",
  }
  const planR1Lane2: PlanningRoundData = {
    ...round(
      planTarget,
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      panelSettings([alpha, beta]),
      [phase("audit", "codex", "audit-beta", 180_000), alpha, beta],
      commits,
      [
        { ...finding("shared B fault beta"), number: 1, tier: "B" },
        { ...finding("beta alone B"), number: 2, tier: "B" },
        {
          ...ruledFinding(
            3,
            "beta dropped B",
            "B",
            [review("atl", "drop"), review("obl", "accept")],
            { winner: ["atl"], reason: "Drop holds." },
          ),
          outcome: "dropped",
        },
        { ...finding("shared C fault beta"), number: 4, tier: "C" },
      ],
    ),
    auditorIndex: 2,
    phase: "detailing",
    settling: "",
  }
  const planR1Merge: PlanningMergeRoundData = {
    entryKind: "merge",
    target: planTarget,
    round: 1,
    tag: "abx",
    started: "2026-10-02T10:00:00.000Z",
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
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Same B root cause.",
      },
      {
        number: 2,
        sources: [{ auditor: 1, finding: 2 }],
        chosen: { auditor: 1, finding: 2 },
      },
      {
        number: 3,
        sources: [{ auditor: 2, finding: 2 }],
        chosen: { auditor: 2, finding: 2 },
      },
      {
        number: 4,
        sources: [{ auditor: 2, finding: 3 }],
        chosen: { auditor: 2, finding: 3 },
      },
      {
        number: 5,
        sources: [
          { auditor: 1, finding: 3 },
          { auditor: 2, finding: 4 },
        ],
        chosen: { auditor: 1, finding: 3 },
        reason: "Same C issue.",
      },
      {
        number: 6,
        sources: [{ auditor: 1, finding: 4 }],
        chosen: { auditor: 1, finding: 4 },
      },
    ],
    findings: [
      { ...finding("shared B fault alpha"), number: 1, tier: "B", reviews: [] },
      { ...finding("alpha alone B"), number: 2, tier: "B", reviews: [] },
      { ...finding("beta alone B"), number: 3, tier: "B", reviews: [] },
      {
        ...finding("beta dropped B"),
        number: 4,
        tier: "B",
        reviews: [],
        outcome: "dropped",
      },
      { ...finding("shared C fault alpha"), number: 5, tier: "C", reviews: [] },
      {
        ...finding("alpha downgraded B"),
        number: 6,
        tier: "B",
        reviews: [],
        outcome: "kept",
        finalTier: "C",
      },
    ],
    commits,
    judge: null,
  }
  writeRoundEntries(planPath, [planR1Lane1, planR1Lane2, planR1Merge])

  // Planning parallel round 2 (no merge: only audit-alpha found 1 kept B fault, audit-beta empty).
  writeRoundEntries(planPath, [
    {
      ...round(
        planTarget,
        2,
        "2026-10-03T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 120_000)],
        commits,
        [{ ...finding("alpha round 2 solo B"), number: 1, tier: "B" }],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
    },
    {
      ...round(
        planTarget,
        2,
        "2026-10-03T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
    },
  ])

  // Planning parallel round 3 (mixed efforts: xhigh + high; excluded under default filter, included under --all-models).
  writeRoundEntries(planPath, [
    {
      ...round(
        planTarget,
        3,
        "2026-10-04T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha", "xhigh"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000, "xhigh")],
        commits,
        [{ ...finding("mixed effort solo"), number: 1, tier: "B" }],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
    },
    {
      ...round(
        planTarget,
        3,
        "2026-10-04T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-high", "high"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-high", 60_000, "high")],
        commits,
        [],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
    },
  ])

  // Implementation parallel round (all empty clean round -> counts as 1 paired round, 0/0/0, no estimate).
  const implPath = join(f.roundRoot, "paired-impl-rounds.json")
  const implTarget = "paired-impl-audit-01..01"
  const implLane1: ImplementationRoundData = {
    ...round(
      implTarget,
      1,
      "2026-10-05T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "claude", "audit-alpha", 240_000)],
      commits,
      [],
    ),
    auditorIndex: 1,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
  const implLane2: ImplementationRoundData = {
    ...round(
      implTarget,
      1,
      "2026-10-05T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-beta", 120_000)],
      commits,
      [],
    ),
    auditorIndex: 2,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
  // Plus a failed merge implementation round 2 that must not enter paired tables.
  const implFailedMerge: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: implTarget,
    round: 2,
    tag: "abx",
    started: "2026-10-05T11:00:00.000Z",
    status: "failed",
    scope: "1",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [],
    reports: { merge: false },
    groups: [],
    findings: [],
    commits: [],
    judge: null,
  }
  writeRoundEntries(implPath, [implLane1, implLane2])
  writeRoundEntries(implPath, [
    {
      ...implLane1,
      round: 2,
      started: "2026-10-05T11:00:00.000Z",
      status: "failed",
      commits: [],
      findings: [{ ...finding("failed alpha"), number: 1, outcome: null }],
    },
    {
      ...implLane2,
      round: 2,
      started: "2026-10-05T11:00:00.000Z",
      status: "failed",
      commits: [],
      findings: [{ ...finding("failed beta"), number: 1, outcome: null }],
    },
    implFailedMerge,
  ])

  const defaultReport = await modelsReport(f.runtime, testSettings)
  // audit-alpha A/B across 2 included paired rounds:
  //   Alone 2 (r1 #2, r2 #1), Shared 1 (r1 #1), Missed 1 (r1 #3) -> net +1 / 2 = +0.5
  //   Vet survival: 3 kept out of 4 reported A/B (r1 #1, #2, #4 downgraded; r2 #1) = 3/4 (75%)
  //   Ruling wins: 1/1 (100%)
  //   Minutes: (6 + 2) / 2 = 4.0
  // audit-beta A/B across 2 included paired rounds:
  //   Alone 1 (r1 #3), Shared 1 (r1 #1), Missed 2 -> net -1 / 2 = -0.5
  //   Vet survival: 2 kept out of 3 reported A/B (r1 #1, #2; #3 dropped) = 2/3 (67%)
  //   Ruling wins: 0/1 (0%)
  //   Minutes: (3 + 1) / 2 = 2.0
  // Lincoln-Petersen A/B: keptFirst=3, keptSecond=2, shared=1 => total=6.0, found=4, missedByBoth=2.0
  assert.equal(
    planningPairedAuditors(defaultReport, "A/B"),
    [
      ...pairedHeader,
      "| audit-alpha xhigh | 2 | 2 | 1 | 1 | 3/4 (75%) | 1/1 (100%) | 4.0 |",
      "| audit-beta xhigh | 2 | 1 | 1 | 2 | 2/3 (67%) | 0/1 (0%) | 2.0 |",
      "",
      "Estimated faults missed by both (audit-alpha xhigh and audit-beta xhigh, 2 shared rounds): 2.0 (6.0 estimated total vs 4 found: 3 by audit-alpha xhigh, 2 by audit-beta xhigh, 1 by both). Assumes independent misses; a floor if both models share misses.",
    ].join("\n"),
  )
  // C table: alpha has Alone 1 (merged #6, downgraded B->C), Shared 1 (#5), Missed 0 -> net +0.5;
  //   beta has Alone 0, Shared 1 (#5), Missed 1 (#6) -> net -0.5. Vet survival stays 1/1 (100%) on reported C findings.
  // Lincoln-Petersen C: keptFirst=2, keptSecond=1, shared=1 => total=2.0, found=2, missedByBoth=0.0
  assert.equal(
    planningPairedAuditors(defaultReport, "C"),
    [
      ...pairedHeader,
      "| audit-alpha xhigh | 2 | 1 | 1 | 0 | 1/1 (100%) | 1/1 (100%) | 4.0 |",
      "| audit-beta xhigh | 2 | 0 | 1 | 1 | 1/1 (100%) | — | 2.0 |",
      "",
      "Estimated faults missed by both (audit-alpha xhigh and audit-beta xhigh, 2 shared rounds): 0.0 (2.0 estimated total vs 2 found: 2 by audit-alpha xhigh, 1 by audit-beta xhigh, 1 by both). Assumes independent misses; a floor if both models share misses.",
    ].join("\n"),
  )
  // Implementation clean paired round: 0 shared -> no estimate line; faster audit-beta sorts first.
  assert.equal(
    implementationPairedAuditors(defaultReport, "A/B"),
    [
      ...pairedHeader,
      "| audit-beta xhigh | 1 | 0 | 0 | 0 | — | — | 2.0 |",
      "| audit-alpha xhigh | 1 | 0 | 0 | 0 | — | — | 4.0 |",
    ].join("\n"),
  )
  // Sequential-only and filtered-out auditors stay out of default paired tables.
  assert.doesNotMatch(
    planningPairedAuditors(defaultReport, "A/B"),
    /audit-solo|audit-high/,
  )

  // Under --all-models, round 3 (audit-alpha xhigh + audit-high high) enters the paired table.
  const allModelsReport = await modelsReport(f.runtime, testSettings, {
    allModels: true,
  })
  assert.match(
    planningPairedAuditors(allModelsReport, "A/B"),
    /\| audit-alpha xhigh \| 3 \| 3 \| 1 \| 1 \| 4\/5 \(80%\) \| 1\/1 \(100%\) \| 3\.0 \|/,
  )
  assert.match(
    planningPairedAuditors(allModelsReport, "A/B"),
    /\| audit-high high \| 1 \| 0 \| 0 \| 1 \| — \| — \| 1\.0 \|/,
  )

  // A later disprove on merged #1 (shared B fault) removes it from Shared, lowers Vet survival
  // and flips audit-alpha's ruling win to a loss, dropping the Lincoln-Petersen estimate (shared = 0).
  writeDisprovedFinding(planPath, {
    date: "2026-11-10",
    target: planTarget,
    round: 1,
    finding: 1,
    reason: "Shared B fault did not hold.",
  })
  const afterDisprove = await modelsReport(f.runtime, testSettings)
  assert.equal(
    planningPairedAuditors(afterDisprove, "A/B"),
    [
      ...pairedHeader,
      "| audit-alpha xhigh | 2 | 2 | 0 | 1 | 2/4 (50%) | 0/1 (0%) | 4.0 |",
      "| audit-beta xhigh | 2 | 1 | 0 | 2 | 1/3 (33%) | 0/2 (0%) | 2.0 |",
    ].join("\n"),
  )

  // A later --vet ruling on merged #4 restores audit-beta's dropped solo B fault,
  // turning its lost ruling into a win and adding 1 Alone for beta / 1 Missed for alpha.
  writeDisprovedFinding(planPath, {
    date: "2026-11-11",
    target: planTarget,
    round: 1,
    finding: 4,
    side: "vet",
    reason: "Beta's dropped B finding stood as written.",
  })
  const afterVet = await modelsReport(f.runtime, testSettings)
  assert.equal(
    planningPairedAuditors(afterVet, "A/B"),
    [
      ...pairedHeader,
      "| audit-beta xhigh | 2 | 2 | 0 | 2 | 2/3 (67%) | 1/2 (50%) | 2.0 |",
      "| audit-alpha xhigh | 2 | 2 | 0 | 2 | 2/4 (50%) | 0/1 (0%) | 4.0 |",
    ].join("\n"),
  )

  // Date filtering excludes earlier paired rounds and shows the empty message when none remain.
  const filteredReport = await modelsReport(f.runtime, testSettings, {
    from: new Date("2026-10-06T00:00:00.000Z"),
  })
  assert.equal(
    planningPairedAuditors(filteredReport, "A/B"),
    "No planning rounds qualify for this paired comparison.",
  )
  assert.equal(
    implementationPairedAuditors(filteredReport, "A/B"),
    "No implementation rounds qualify for this paired comparison.",
  )
})

test("paired tables count a B-to-C downgrade as one C catch on both no-merge and merged rounds", async (t) => {
  const f = await modelFixture(t)
  const auditCommit = await commit(
    f.root,
    "downgrade/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-merger",
    effort: "xhigh",
  }
  const downgradedFinding: RoundFinding = {
    ...finding("downgraded B fault"),
    number: 1,
    tier: "B",
    reviews: [review("atl", "revise", { revisedTier: "C" })],
    outcome: "kept",
    finalTier: "C",
  }

  // No-merge parallel planning round: alpha reports the B->C fault, beta is empty.
  const planPath = join(f.roundRoot, "downgrade-plan-rounds.json")
  const planTarget = "downgrade-plan-audit"
  writeRoundEntries(planPath, [
    {
      ...round(
        planTarget,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [downgradedFinding],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
    },
    {
      ...round(
        planTarget,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 120_000)],
        commits,
        [],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
    },
  ])

  // Merged parallel implementation round: alpha reports the same B->C fault and beta reports an unrelated D finding.
  const implPath = join(f.roundRoot, "downgrade-impl-rounds.json")
  const implTarget = "downgrade-impl-audit-01..01"
  const implLane1: ImplementationRoundData = {
    ...round(
      implTarget,
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "claude", "audit-alpha", 60_000)],
      commits,
      [downgradedFinding],
    ),
    auditorIndex: 1,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
  const implLane2: ImplementationRoundData = {
    ...round(
      implTarget,
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-beta", 120_000)],
      commits,
      [{ ...finding("unrelated D wording"), number: 1, tier: "D" }],
    ),
    auditorIndex: 2,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
  const implMerge: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: implTarget,
    round: 1,
    tag: "abx",
    started: "2026-10-02T10:00:00.000Z",
    status: "finished",
    scope: "1",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [{ auditor: 1, finding: 1 }],
        chosen: { auditor: 1, finding: 1 },
      },
      {
        number: 2,
        sources: [{ auditor: 2, finding: 1 }],
        chosen: { auditor: 2, finding: 1 },
      },
    ],
    findings: [
      {
        ...finding("downgraded B fault"),
        number: 1,
        tier: "C",
        reviews: [],
        outcome: "kept",
        finalTier: null,
      },
      {
        ...finding("unrelated D wording"),
        number: 2,
        tier: "D",
        reviews: [],
        outcome: "kept",
        finalTier: null,
      },
    ],
    commits,
    judge: null,
  }
  writeRoundEntries(implPath, [implLane1, implLane2, implMerge])

  const report = await modelsReport(f.runtime, testSettings)
  const expectedAB = [
    ...pairedHeader,
    "| audit-alpha xhigh | 1 | 0 | 0 | 0 | 0/1 (0%) | — | 1.0 |",
    "| audit-beta xhigh | 1 | 0 | 0 | 0 | — | — | 2.0 |",
  ].join("\n")
  const expectedC = [
    ...pairedHeader,
    "| audit-alpha xhigh | 1 | 1 | 0 | 0 | — | — | 1.0 |",
    "| audit-beta xhigh | 1 | 0 | 0 | 1 | — | — | 2.0 |",
  ].join("\n")
  assert.equal(planningPairedAuditors(report, "A/B"), expectedAB)
  assert.equal(implementationPairedAuditors(report, "A/B"), expectedAB)
  assert.equal(planningPairedAuditors(report, "C"), expectedC)
  assert.equal(implementationPairedAuditors(report, "C"), expectedC)
})

test("paired tables exclude parallel rounds whose lanes hold differing or partial auditedHeads while keeping them in ordinary auditor tables", async (t) => {
  const f = await modelFixture(t)
  const auditCommit = await commit(
    f.root,
    "heads/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const headA = "a".repeat(40)
  const headB = "b".repeat(40)
  const repoHeadA = "c".repeat(40)
  const repoHeadB = "d".repeat(40)

  const planPath = join(f.roundRoot, "heads-plan-rounds.json")
  const planTarget = "heads-plan-audit"
  // Round 1: matching auditedHeads -> included in paired tables (alpha alone 1, beta missed 1).
  writeRoundEntries(planPath, [
    {
      ...round(
        planTarget,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [{ ...finding("matching head fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: headA }],
    },
    {
      ...round(
        planTarget,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: headA }],
    },
  ])
  // Round 2: mismatched auditedHeads (resumed after plan edit) -> excluded from paired tables, kept in ordinary tables.
  writeRoundEntries(planPath, [
    {
      ...round(
        planTarget,
        2,
        "2026-10-02T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: headA }],
    },
    {
      ...round(
        planTarget,
        2,
        "2026-10-02T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [{ ...finding("edited-plan fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: headB }],
    },
  ])
  // Round 3: partial auditedHeads (only one lane recorded heads) -> excluded from paired tables.
  writeRoundEntries(planPath, [
    {
      ...round(
        planTarget,
        3,
        "2026-10-03T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
    },
    {
      ...round(
        planTarget,
        3,
        "2026-10-03T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [{ ...finding("partial-heads fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: headB }],
    },
  ])

  // Implementation round with mismatched repo-edu head across lanes -> excluded from paired tables.
  const implPath = join(f.roundRoot, "heads-impl-rounds.json")
  const implTarget = "heads-impl-audit-01..01"
  writeRoundEntries(implPath, [
    {
      ...round(
        implTarget,
        1,
        "2026-10-04T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 1,
      scope: "1",
      judgedRepos: ["plan", "repo-edu"],
      auditedHeads: [
        { repository: "plan", head: headA },
        { repository: "repo-edu", head: repoHeadA },
      ],
    },
    {
      ...round(
        implTarget,
        1,
        "2026-10-04T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [{ ...finding("moved-repo-edu fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 2,
      scope: "1",
      judgedRepos: ["plan", "repo-edu"],
      auditedHeads: [
        { repository: "plan", head: headA },
        { repository: "repo-edu", head: repoHeadB },
      ],
    },
  ])

  const report = await modelsReport(f.runtime, testSettings)
  // Only planning round 1 enters the paired table (1 round, alpha 1 alone / 0 missed, beta 0 alone / 1 missed).
  assert.equal(
    planningPairedAuditors(report, "A/B"),
    [
      ...pairedHeader,
      "| audit-alpha xhigh | 1 | 1 | 0 | 0 | 1/1 (100%) | — | 1.0 |",
      "| audit-beta xhigh | 1 | 0 | 0 | 1 | — | — | 1.0 |",
    ].join("\n"),
  )
  // Mismatched implementation round does not enter paired implementation tables.
  assert.equal(
    implementationPairedAuditors(report, "A/B"),
    "No implementation rounds qualify for this paired comparison.",
  )
  // Ordinary per-auditor tables still count all 3 planning rounds and the implementation round.
  assert.match(
    planningAuditors(report, "A/B"),
    /\| audit-beta xhigh \| 1 \| 2 in 3 \| 0\.67 \| 1 in 3 \| 0\.33 \|/,
  )
  assert.match(
    implementationAuditors(report, "A/B"),
    /\| audit-beta xhigh \| 1 \| 1 in 1 \| 1\.00 \| 0 in 1 \| 0\.00 \|/,
  )
})

test("paired tables exclude parallel rounds whose lanes hold differing or partial planHash while keeping them in ordinary auditor tables", async (t) => {
  const f = await modelFixture(t)
  const auditCommit = await commit(
    f.root,
    "hashes/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const planHead = "a".repeat(40)
  const repoHead = "b".repeat(40)
  const hashA = "1".repeat(64)
  const hashAUpper = "1".repeat(64).toUpperCase()
  const hashB = "2".repeat(64)

  const implPath = join(f.roundRoot, "hashes-impl-rounds.json")
  const implTarget = "hashes-impl-audit-01..01"
  // Implementation round 1: Repo Edu-only step with matching repo-edu head and matching planHash -> included.
  writeRoundEntries(implPath, [
    {
      ...round(
        implTarget,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [{ ...finding("matching plan hash fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 1,
      scope: "1",
      judgedRepos: ["repo-edu"],
      auditedHeads: [{ repository: "repo-edu", head: repoHead }],
      planHash: hashA,
    },
    {
      ...round(
        implTarget,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 2,
      scope: "1",
      judgedRepos: ["repo-edu"],
      auditedHeads: [{ repository: "repo-edu", head: repoHead }],
      planHash: hashAUpper,
    },
  ])
  // Implementation round 2: same repo-edu head, differing planHash (plan changed during stop) -> excluded.
  writeRoundEntries(implPath, [
    {
      ...round(
        implTarget,
        2,
        "2026-10-02T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 1,
      scope: "1",
      judgedRepos: ["repo-edu"],
      auditedHeads: [{ repository: "repo-edu", head: repoHead }],
      planHash: hashA,
    },
    {
      ...round(
        implTarget,
        2,
        "2026-10-02T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [{ ...finding("changed-plan fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 2,
      scope: "1",
      judgedRepos: ["repo-edu"],
      auditedHeads: [{ repository: "repo-edu", head: repoHead }],
      planHash: hashB,
    },
  ])
  // Implementation round 3: partial planHash (only one lane recorded it) -> excluded.
  writeRoundEntries(implPath, [
    {
      ...round(
        implTarget,
        3,
        "2026-10-03T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 1,
      scope: "1",
      judgedRepos: ["repo-edu"],
      auditedHeads: [{ repository: "repo-edu", head: repoHead }],
    },
    {
      ...round(
        implTarget,
        3,
        "2026-10-03T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [{ ...finding("partial-hash fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 2,
      scope: "1",
      judgedRepos: ["repo-edu"],
      auditedHeads: [{ repository: "repo-edu", head: repoHead }],
      planHash: hashB,
    },
  ])

  const planPath = join(f.roundRoot, "hashes-plan-rounds.json")
  const planTarget = "hashes-plan-audit"
  // Planning round 1: same plan head, differing planHash (uncommitted plan edit) -> excluded.
  writeRoundEntries(planPath, [
    {
      ...round(
        planTarget,
        1,
        "2026-10-04T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: planHead }],
      planHash: hashA,
    },
    {
      ...round(
        planTarget,
        1,
        "2026-10-04T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [{ ...finding("uncommitted-plan fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: planHead }],
      planHash: hashB,
    },
  ])
  // Planning round 2: older entry without planHash on either lane -> included.
  writeRoundEntries(planPath, [
    {
      ...round(
        planTarget,
        2,
        "2026-10-05T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        commits,
        [{ ...finding("legacy-entry fault"), number: 1, tier: "B" }],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: planHead }],
    },
    {
      ...round(
        planTarget,
        2,
        "2026-10-05T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        commits,
        [],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
      auditedHeads: [{ repository: "plan", head: planHead }],
    },
  ])

  const report = await modelsReport(f.runtime, testSettings)
  assert.equal(
    implementationPairedAuditors(report, "A/B"),
    [
      ...pairedHeader,
      "| audit-alpha xhigh | 1 | 1 | 0 | 0 | 1/1 (100%) | — | 1.0 |",
      "| audit-beta xhigh | 1 | 0 | 0 | 1 | — | — | 1.0 |",
    ].join("\n"),
  )
  assert.equal(
    planningPairedAuditors(report, "A/B"),
    [
      ...pairedHeader,
      "| audit-alpha xhigh | 1 | 1 | 0 | 0 | 1/1 (100%) | — | 1.0 |",
      "| audit-beta xhigh | 1 | 0 | 0 | 1 | — | — | 1.0 |",
    ].join("\n"),
  )
  // Ordinary per-auditor tables still count all 3 implementation rounds and both planning rounds.
  assert.match(
    implementationAuditors(report, "A/B"),
    /\| audit-beta xhigh \| 1 \| 2 in 3 \| 0\.67 \| 1 in 3 \| 0\.33 \|/,
  )
  assert.match(
    planningAuditors(report, "A/B"),
    /\| audit-alpha xhigh \| 1 \| 1 in 2 \| 0\.50 \| 1 in 2 \| 0\.50 \|/,
  )
})

test("all three auditor tables label duplicate-lane observations in reads while Lincoln-Petersen keeps shared rounds", async (t) => {
  const f = await modelFixture(t)
  const auditCommit = await commit(
    f.root,
    "dup-reads/impl-audit-1 obx clean: fixture audit",
    "coder-alpha xhigh",
  )
  const commits = [{ repository: "repo-edu" as const, sha: auditCommit }]
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-merger",
    effort: "xhigh",
  }

  // Plan 1: one parallel round where both lanes resolve to audit-same xhigh (2 reads from 1 round).
  const dupPath = join(f.roundRoot, "dup-lane-plan-rounds.json")
  const dupTarget = "dup-lane-plan-audit"
  writeRoundEntries(dupPath, [
    {
      ...round(
        dupTarget,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-same"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-same", 60_000)],
        commits,
        [{ ...finding("lane one finding"), number: 1, tier: "B" }],
      ),
      auditorIndex: 1,
      phase: "detailing",
      settling: "",
    },
    {
      ...round(
        dupTarget,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-same"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-same", 180_000)],
        commits,
        [],
      ),
      auditorIndex: 2,
      phase: "detailing",
      settling: "",
    },
  ])

  // Plan 2: distinct parallel round so audit-same and audit-other share a plan and a kept B fault.
  const sharedPath = join(f.roundRoot, "shared-plan-rounds.json")
  const sharedTarget = "shared-plan-audit"
  const sharedLane1: PlanningRoundData = {
    ...round(
      sharedTarget,
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-same"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "claude", "audit-same", 120_000)],
      commits,
      [{ ...finding("shared fault same"), number: 1, tier: "B" }],
    ),
    auditorIndex: 1,
    phase: "detailing",
    settling: "",
  }
  const sharedLane2: PlanningRoundData = {
    ...round(
      sharedTarget,
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-other"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-other", 120_000)],
      commits,
      [{ ...finding("shared fault other"), number: 1, tier: "B" }],
    ),
    auditorIndex: 2,
    phase: "detailing",
    settling: "",
  }
  const sharedMerge: PlanningMergeRoundData = {
    entryKind: "merge",
    target: sharedTarget,
    round: 1,
    tag: "abx",
    started: "2026-10-02T10:00:00.000Z",
    status: "finished",
    phase: "detailing",
    settling: "",
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [],
    reports: { merge: true },
    groups: [
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Both auditors caught the same fault.",
      },
    ],
    findings: [
      {
        ...finding("shared fault same"),
        number: 1,
        tier: "B",
        reviews: [],
        outcome: "kept",
        finalTier: null,
      },
    ],
    commits,
    judge: null,
  }
  writeRoundEntries(sharedPath, [sharedLane1, sharedLane2, sharedMerge])

  const report = await modelsReport(f.runtime, testSettings, { all: true })
  assert.equal(
    planningPairedAuditors(report, "A/B"),
    [
      ...pairedHeader,
      "| audit-other xhigh | 1 | 0 | 1 | 0 | 1/1 (100%) | — | 2.0 |",
      "| audit-same xhigh | 3 | 1 | 1 | 1 | 2/2 (100%) | — | 2.0 |",
      "",
      "Estimated faults missed by both (audit-other xhigh and audit-same xhigh, 1 shared round): 0.0 (1.0 estimated total vs 1 found: 1 by audit-other xhigh, 1 by audit-same xhigh, 1 by both). Assumes independent misses; a floor if both models share misses.",
    ].join("\n"),
  )
  assert.ok(planningAuditors(report, "A/B").includes(samePlanHeader.join("\n")))
  assert.match(
    report,
    /Auditor rows sort by the gap between the two per-read figures, then by time\..*divides the kept findings by the reads in the count cell beside it/,
  )
  assert.match(
    report,
    /Rows sort by net solo catches minus misses per paired read, then by time\./,
  )
  assert.equal(
    report
      .split("## Planning rounds by plan, A/B findings\n\n")[1]
      .split("\n\n## Planning rounds by plan, C findings")[0],
    [
      "| Plan | Model | Reads | A/B kept | Dropped | Downgraded | Disproved | Minutes per read |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      "| shared | audit-other xhigh | 1 | 1 | 0 | 0 | 0 | 2.0 |",
      "|  | audit-same xhigh | 1 | 1 | 0 | 0 | 0 | 2.0 |",
      "| dup-lane | audit-same xhigh | 2 | 1 | 0 | 0 | 0 | 2.0 |",
    ].join("\n"),
  )
})
