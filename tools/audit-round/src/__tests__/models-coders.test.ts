import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { readModelEvidence } from "../model-evidence.js"
import { modelKey } from "../model-evidence-records.js"
import { modelsReport } from "../models.js"
import type {
  ImplementationMergeRoundData,
  ImplementationRoundData,
} from "../round-data.js"
import {
  writeDisprovedFinding,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import type { RoundFinding } from "../round-data-findings.js"
import { testSettings } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import { fixture } from "./helpers.js"
import {
  archivePlan,
  coderSection,
  commit,
  finding,
  findings,
  modelFixture,
  phase,
  round,
  type StepHost,
  selection,
  settings,
} from "./models-fixture.js"

test("implementation findings count only against the named coder in admitted plans", async (t) => {
  const f = await modelFixture(t)
  const stem = "implemented"
  await commit(
    f.planRoot,
    `${stem}/ready: ready`,
    "Coder: codex coder-alpha xhigh",
    "2026-11-01T08:00:00Z",
  )
  await commit(
    f.root,
    `${stem}/impl-1 obx feat(audit-round): fixture step`,
    "coder-alpha xhigh\nImplementation took 10 min.",
    "2026-11-01T09:00:00Z",
  )
  const audit = await commit(
    f.root,
    `${stem}/impl-audit-1 obx clean: whole-plan audit`,
    "coder-alpha xhigh",
    "2026-11-01T10:00:00Z",
  )
  await commit(
    f.planRoot,
    `${stem}/closed obx: close the plan`,
    "coder-alpha xhigh",
    "2026-11-01T11:00:00Z",
  )
  const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
  const path = join(archive, `${stem}-impl-rounds.json`)
  writeRoundData(path, {
    ...round(
      `${stem}-impl-audit-01..01`,
      1,
      "2026-11-01T10:00:00Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "claude", "audit-alpha", 60000)],
      [{ repository: "repo-edu", sha: audit }],
      [],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })
  for (const [model, effort, tier] of [
    ["coder-alpha", "xhigh", "A"],
    ["coder-alpha", "xhigh", "C"],
    ["coder-alpha", "xhigh", "D"],
    ["coder-alpha", "high", "A"],
    ["coder-beta", "xhigh", "A"],
  ] as const)
    writeDisprovedFinding(path, {
      date: "2026-11-26",
      coder: { model, effort },
      tier,
      reason: `${model} ${effort} ${tier} fault.`,
    })
  writeDisprovedFinding(join(f.roundRoot, "other-impl-rounds.json"), {
    date: "2026-11-26",
    coder: { model: "coder-alpha", effort: "xhigh" },
    tier: "A",
    reason: "Another plan failed.",
  })
  const identity = {
    assistant: "codex" as const,
    model: "coder-alpha",
    effort: "xhigh",
  }
  const evidence = await readModelEvidence(f.runtime)
  assert.deepEqual(evidence.coders.get(modelKey(identity))?.samples, [
    {
      stem,
      steps: 1,
      kept: { "A/B": 1, C: 1 },
      minutes: 10,
    },
  ])
  const allEvidence = await readModelEvidence(f.runtime, { allModels: true })
  assert.deepEqual(allEvidence.coders.get(modelKey(identity))?.samples, [
    {
      stem,
      steps: 1,
      kept: { "A/B": 1, C: 1 },
      minutes: 10,
    },
  ])
  const auditor = evidence.auditors.get(
    JSON.stringify(["audit-alpha", "xhigh"]),
  )
  assert.equal(auditor?.samples[0]?.counts["A/B"].kept, 0)
  const filtered = await readModelEvidence(f.runtime, {
    from: new Date("2026-11-01T00:00:00Z"),
  })
  assert.deepEqual(filtered.coders.get(modelKey(identity))?.samples[0]?.kept, {
    "A/B": 0,
    C: 0,
  })
})
test("a closed plan whose archive holds no plan file names the missing plan", async (t) => {
  const f = await modelFixture(t)
  const stem = "lost-plan"
  const audit = await commit(
    f.root,
    `${stem}/impl-audit-1 obx clean: record the whole-plan audit`,
    "coder-alpha xhigh",
  )
  await commit(
    f.planRoot,
    `${stem}/closed obx: close the fixture plan`,
    "coder-alpha xhigh",
  )
  const archive = join(f.planRoot, "archive", stem)
  await mkdir(archive, { recursive: true })
  writeRoundData(join(archive, `${stem}-impl-rounds.json`), {
    ...round(
      `${stem}-impl-audit-01..01`,
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("fix", "codex", "coder-alpha", 60000)],
      [{ repository: "repo-edu", sha: audit }],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const evidence = await readModelEvidence(f.runtime)
  const row = evidence.coders.get(
    modelKey({ assistant: "codex", model: "coder-alpha", effort: "xhigh" }),
  )
  assert.ok(row)
  assert.equal(row.excluded.get(stem), "archived plan unavailable")
})
test("an archived plan written before the step grammar is unreadable, not missing", async (t) => {
  const f = await modelFixture(t)
  const stem = "old-plan"
  const audit = await commit(
    f.root,
    `${stem}/impl-audit-1 obx clean: record the whole-plan audit`,
    "coder-alpha xhigh",
  )
  await commit(
    f.planRoot,
    `${stem}/closed obx: close the fixture plan`,
    "coder-alpha xhigh",
  )
  const archive = join(f.planRoot, "archive", stem)
  await mkdir(archive, { recursive: true })
  await writeFile(
    join(archive, "plan.md"),
    "# Old plan\n\n## Implementation plan\n\n1. **Old step.** Repo Edu and plan repo.\n",
  )
  writeRoundData(join(archive, `${stem}-impl-rounds.json`), {
    ...round(
      `${stem}-impl-audit-01..01`,
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("fix", "codex", "coder-alpha", 60000)],
      [{ repository: "repo-edu", sha: audit }],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const evidence = await readModelEvidence(f.runtime)
  const row = evidence.coders.get(
    modelKey({ assistant: "codex", model: "coder-alpha", effort: "xhigh" }),
  )
  assert.ok(row)
  assert.equal(row.excluded.get(stem), "archived step list unreadable")
})
test("a closed plan without implementation round data names the missing evidence", async (t) => {
  const f = await modelFixture(t)
  const stem = "no-round-data"
  await commit(
    f.root,
    `${stem}/impl-1 obx feat(audit-round): fixture step`,
    "coder-alpha xhigh\nImplementation took 5 min.",
  )
  await commit(
    f.planRoot,
    `${stem}/closed obx: close the fixture plan`,
    "coder-alpha xhigh",
  )
  await archivePlan(f.planRoot, stem, ["repo-edu"])

  const evidence = await readModelEvidence(f.runtime)
  const row = evidence.coders.get(
    modelKey({ assistant: "codex", model: "coder-alpha", effort: "xhigh" }),
  )
  assert.ok(row)
  assert.equal(row.excluded.get(stem), "no implementation round data")
})
test("a plan whose step time cannot be read is excluded from coder evidence", async (t) => {
  const f = await modelFixture(t)
  const stem = "untimed"
  await commit(
    f.root,
    `${stem}/impl-1 obx feat(audit-round): fixture step`,
    "coder-alpha xhigh",
  )
  const audit = await commit(
    f.root,
    `${stem}/impl-audit-1 obx clean: record the whole-plan audit`,
    "coder-alpha xhigh",
  )
  await commit(
    f.planRoot,
    `${stem}/closed obx: close the fixture plan`,
    "coder-alpha xhigh",
  )
  const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
  writeRoundData(join(archive, `${stem}-impl-rounds.json`), {
    ...round(
      `${stem}-impl-audit-01..01`,
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "codex", "audit-alpha", 60000)],
      [{ repository: "repo-edu", sha: audit }],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const evidence = await readModelEvidence(f.runtime)
  const row = evidence.coders.get(
    modelKey({ assistant: "codex", model: "coder-alpha", effort: "xhigh" }),
  )
  assert.ok(row)
  assert.deepEqual(row.samples, [])
  assert.equal(row.excluded.get(stem), "implementation time unreadable")
})
test("coder admission matches the ready assignment on assistant and effort, not on the release name", async (t) => {
  const f = await modelFixture(t)
  const addPlan = async (
    stem: string,
    assignment: string,
    record: string,
    tag: string,
    at: string,
  ) => {
    await commit(
      f.planRoot,
      `${stem}/ready: declare the plan ready for implementation`,
      `Coder: ${assignment}`,
      `${at}T08:00:00Z`,
    )
    await commit(
      f.root,
      `${stem}/impl-1 ${tag} feat(audit-round): fixture step`,
      `${record}\nImplementation took 10 min.`,
      `${at}T09:00:00Z`,
    )
    const audit = await commit(
      f.root,
      `${stem}/impl-audit-1 ${tag} clean: record the whole-plan audit`,
      record,
      `${at}T10:00:00Z`,
    )
    await commit(
      f.planRoot,
      `${stem}/closed ${tag}: close the fixture plan`,
      record,
      `${at}T11:00:00Z`,
    )
    const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
    writeRoundData(join(archive, `${stem}-impl-rounds.json`), {
      ...round(
        `${stem}-impl-audit-01..01`,
        1,
        `${at}T10:00:00.000Z`,
        {
          assistant: "codex",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-alpha", 60000)],
        [{ repository: "repo-edu", sha: audit }],
      ),
      scope: "1",
      judgedRepos: ["repo-edu"],
    })
  }
  await addPlan(
    "alias",
    "claude opus xhigh",
    "claude-opus-5-5 xhigh",
    "abx",
    "2026-10-01",
  )
  await addPlan(
    "other-effort",
    "codex coder-alpha low",
    "coder-alpha high",
    "obh",
    "2026-10-02",
  )
  await addPlan(
    "neon",
    "gemini gemini-4-neon high",
    "gemini-4-neon high",
    "gbh",
    "2026-10-03",
  )

  const evidence = await readModelEvidence(f.runtime, { allModels: true })
  assert.deepEqual(
    evidence.coders
      .get(
        modelKey({
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "high",
        }),
      )
      ?.samples.map((sample) => sample.stem),
    ["neon"],
  )
  const alias = evidence.coders.get(
    modelKey({
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "xhigh",
    }),
  )
  assert.ok(alias)
  assert.deepEqual(
    alias.samples.map((sample) => sample.stem),
    ["alias"],
  )
  assert.equal(alias.excluded.has("alias"), false)
  const otherEffort = evidence.coders.get(
    modelKey({ assistant: "codex", model: "coder-alpha", effort: "high" }),
  )
  assert.ok(otherEffort)
  assert.deepEqual(otherEffort.samples, [])
  assert.equal(
    otherEffort.excluded.get("other-effort"),
    "coder differs from the ready assignment",
  )
})
test("an active plan remains excluded without a step count", async (t) => {
  const f = await modelFixture(t)
  const audit = await commit(
    f.root,
    "active/impl-audit-1 obx clean: record the current audit",
    "coder-alpha xhigh",
  )
  writeRoundData(join(f.roundRoot, "active-impl-rounds.json"), {
    ...round(
      "active-impl-audit-01..01",
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("fix", "codex", "coder-alpha", 60000)],
      [{ repository: "repo-edu", sha: audit }],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const evidence = await readModelEvidence(f.runtime)
  const row = evidence.coders.get(
    modelKey({ assistant: "codex", model: "coder-alpha", effort: "xhigh" }),
  )
  assert.ok(row)
  assert.equal(row.excluded.get("active"), "not closed")
})
test("coder spread and worst plan do not block an otherwise clear lead, and each tier range gives its own verdict", async (t) => {
  const f = await modelFixture(t)
  let planIndex = 0
  const addPlan = async (
    stem: string,
    model: string,
    stepCount: number,
    acceptedFindings: number,
    minutesPerStep: number,
    acceptedCFindings = 0,
  ) => {
    planIndex += 1
    await commit(
      f.planRoot,
      `${stem}/ready: declare the plan ready for implementation`,
      `Coder: codex ${model} xhigh`,
    )
    for (let step = 1; step <= stepCount; step += 1)
      await commit(
        f.root,
        `${stem}/impl-${step} obx feat(audit-round): fixture step`,
        `${model} xhigh\nImplementation took ${minutesPerStep} min.`,
      )
    const scope = stepCount === 1 ? "1" : `1-${stepCount}`
    const audit = await commit(
      f.root,
      `${stem}/impl-audit-${scope} obx clean: record the whole-plan audit`,
      `${model} xhigh`,
    )
    await commit(
      f.planRoot,
      `${stem}/closed obx: close the fixture plan`,
      `${model} xhigh`,
    )
    const archive = await archivePlan(
      f.planRoot,
      stem,
      Array.from({ length: stepCount }, () => "repo-edu" as const),
    )
    writeRoundData(join(archive, `${stem}-impl-rounds.json`), {
      ...round(
        `${stem}-impl-audit-${scope.replace("-", "..")}`,
        1,
        `2026-10-${String(planIndex).padStart(2, "0")}T10:00:00.000Z`,
        {
          assistant: "codex",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-alpha", 60000)],
        [{ repository: "repo-edu", sha: audit }],
        [
          ...findings(acceptedFindings, `${stem} defect`),
          ...findings(acceptedCFindings, `${stem} narrow defect`).map(
            (narrow, index) => ({
              ...narrow,
              number: acceptedFindings + index + 1,
              tier: "C" as const,
            }),
          ),
        ],
      ),
      scope,
      judgedRepos: ["repo-edu"],
    })
  }

  await addPlan("alpha-low-1", "coder-alpha", 1, 0, 1, 2)
  await addPlan("alpha-low-2", "coder-alpha", 1, 0, 1)
  await addPlan("alpha-variable", "coder-alpha", 2, 1, 4)
  await addPlan("beta-steady-1", "coder-beta", 6, 1, 10)
  await addPlan("beta-steady-2", "coder-beta", 6, 1, 10)
  await addPlan("beta-steady-3", "coder-beta", 6, 1, 10)

  const report = await modelsReport(f.runtime, {
    ...testSettings,
    coders: [
      { assistant: "codex", model: "coder-alpha", effort: "xhigh" },
      { assistant: "codex", model: "coder-beta", effort: "xhigh" },
    ],
  })
  assert.doesNotMatch(report, /spread|worst plan|reliability blocks/)
  const serious = coderSection(report, "A/B")
  assert.match(
    serious,
    /\| coder-alpha xhigh \| 3 \| 4 \| 1 \| 0\.17 \| 2\.5 \|/,
  )
  assert.match(serious, /records clearly support running coder-alpha xhigh/)
  const cFindings = coderSection(report, "C")
  assert.match(
    cFindings,
    /\| coder-alpha xhigh \| 3 \| 4 \| 2 \| 0\.67 \| 2\.5 \|/,
  )
  assert.match(cFindings, /The records do not separate one coder clearly\./)
})
test("coder admission needs every archived plan share and a current whole-plan audit", async (t) => {
  const f = await fixture(t)
  await writeFile(join(f.root, "pnpm-workspace.yaml"), "packages: []\n")
  await commitFixture(f.root, undefined, "2026-09-29T10:00:00Z")
  const planRoot = join(f.root, "../plan")
  await commitFixture(planRoot, undefined, "2026-09-29T10:00:00Z")

  const coder = {
    assistant: "codex" as const,
    model: "coder-alpha",
    effort: "xhigh",
  }
  const addReady = (stem: string, at: string) =>
    commit(
      planRoot,
      `${stem}/ready: declare the plan ready for implementation`,
      "Coder: codex coder-alpha xhigh",
      at,
    )
  const addStep = (stem: string, stepNumber: number, at: string) =>
    commit(
      planRoot,
      `${stem}/impl-${stepNumber} obx docs(audit-round): fixture step`,
      "coder-alpha xhigh\nImplementation took 10 min.",
      at,
    )
  const addAudit = (stem: string, scope: string, at: string) =>
    commit(
      planRoot,
      `${stem}/impl-audit-${scope} obx clean: record the audit`,
      "coder-alpha xhigh",
      at,
    )
  const addClose = (stem: string, at: string) =>
    commit(
      planRoot,
      `${stem}/closed obx: close the fixture plan`,
      "coder-alpha xhigh",
      at,
    )
  const writeImplementationRound = async (
    stem: string,
    scope: string,
    audit: string,
    started: string,
    findings: RoundFinding[] = [finding(`${stem} yield`)],
    hosts: readonly StepHost[] = ["plan"],
    splitPeer = false,
  ) => {
    const archive = await archivePlan(planRoot, stem, hosts, splitPeer)
    writeRoundData(join(archive, `${stem}-impl-rounds.json`), {
      ...round(
        `${stem}-impl-audit-${scope.replace("-", "..")}`,
        1,
        started,
        {
          assistant: "codex",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-alpha", 60000)],
        [{ repository: "plan", sha: audit }],
        findings,
      ),
      scope,
      judgedRepos: ["plan"],
    })
  }

  await addReady("plan-only", "2026-10-01T08:00:00Z")
  await addStep("plan-only", 1, "2026-10-01T09:00:00Z")
  const planOnlyAudit = await addAudit("plan-only", "1", "2026-10-01T09:00:00Z")
  await addClose("plan-only", "2026-10-01T11:00:00Z")
  await writeImplementationRound(
    "plan-only",
    "1",
    planOnlyAudit,
    "2026-10-01T10:00:00.000Z",
    [finding("accepted defect"), finding("unmatched work", "unmatched")],
    ["plan"],
    true,
  )

  await addReady("partial", "2026-10-02T08:00:00Z")
  await addStep("partial", 1, "2026-10-02T09:00:00Z")
  await addStep("partial", 2, "2026-10-02T10:00:00Z")
  const partialAudit = await addAudit("partial", "1-2", "2026-10-02T11:00:00Z")
  await addClose("partial", "2026-10-02T12:00:00Z")
  await writeImplementationRound(
    "partial",
    "1-2",
    partialAudit,
    "2026-10-02T11:00:00.000Z",
    undefined,
    ["plan", "plan", "plan"],
  )

  await addReady("missing-share", "2026-10-02T13:00:00Z")
  await addStep("missing-share", 1, "2026-10-02T14:00:00Z")
  const missingShareAudit = await addAudit(
    "missing-share",
    "1",
    "2026-10-02T15:00:00Z",
  )
  await addClose("missing-share", "2026-10-02T16:00:00Z")
  await writeImplementationRound(
    "missing-share",
    "1",
    missingShareAudit,
    "2026-10-02T15:00:00.000Z",
    undefined,
    ["both"],
  )

  await addReady("unreadable-share", "2026-10-02T16:30:00Z")
  await addStep("unreadable-share", 1, "2026-10-02T17:00:00Z")
  await commit(
    f.root,
    "unreadable-share/impl-1 obl feat(audit-round): fixture step",
    "Unreadable model record",
    "2026-10-02T17:30:00Z",
  )
  const unreadableShareAudit = await addAudit(
    "unreadable-share",
    "1",
    "2026-10-02T18:00:00Z",
  )
  await addClose("unreadable-share", "2026-10-02T19:00:00Z")
  await writeImplementationRound(
    "unreadable-share",
    "1",
    unreadableShareAudit,
    "2026-10-02T18:00:00.000Z",
    undefined,
    ["both"],
  )

  await addReady("stale", "2026-10-03T08:00:00Z")
  await addStep("stale", 1, "2026-10-03T09:00:00Z")
  await addStep("stale", 2, "2026-10-03T10:00:00Z")
  const staleAudit = await addAudit("stale", "1-2", "2026-10-03T11:00:00Z")
  await addStep("stale", 2, "2026-10-03T12:00:00Z")
  await addClose("stale", "2026-10-03T13:00:00Z")
  await writeImplementationRound(
    "stale",
    "1-2",
    staleAudit,
    "2026-10-03T11:00:00.000Z",
  )

  const evidence = await readModelEvidence(f.runtime)
  const row = evidence.coders.get(modelKey(coder))
  assert.ok(row)
  assert.deepEqual(
    row.samples.map((sample) => ({
      stem: sample.stem,
      kept: sample.kept,
      steps: sample.steps,
    })),
    [{ stem: "plan-only", kept: { "A/B": 1, C: 0 }, steps: 1 }],
  )
  assert.equal(row.excluded.get("partial"), "implementation shares missing")
  assert.equal(
    row.excluded.get("missing-share"),
    "implementation shares missing",
  )
  assert.equal(
    row.excluded.get("unreadable-share"),
    "step model record unreadable",
  )
  assert.equal(
    row.excluded.get("stale"),
    "no complete whole-plan audit after the final step",
  )
})

test("effort filtering keeps high implementation audits and their later rulings for xhigh-coded plans", async (t) => {
  const f = await modelFixture(t)
  const stem = "high-audited"
  await commit(
    f.planRoot,
    `${stem}/ready: declare the plan ready for implementation`,
    "Coder: codex coder-xhigh xhigh",
    "2026-10-05T08:00:00Z",
  )
  await commit(
    f.root,
    `${stem}/impl-1 obx feat(audit-round): fixture step`,
    "coder-xhigh xhigh\nImplementation took 12 min.",
    "2026-10-05T09:00:00Z",
  )
  const audit = await commit(
    f.root,
    `${stem}/impl-audit-1 obh clean: whole-plan high audit`,
    "audit-high high",
    "2026-10-05T10:00:00Z",
  )
  await commit(
    f.planRoot,
    `${stem}/closed obx: close the fixture plan`,
    "coder-xhigh xhigh",
    "2026-10-05T11:00:00Z",
  )
  const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
  const path = join(archive, `${stem}-impl-rounds.json`)
  writeRoundData(path, {
    ...round(
      `${stem}-impl-audit-01..01`,
      1,
      "2026-10-05T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-high", "high"),
        chosenBy: "settings",
      },
      settings,
      [phase("audit", "claude", "audit-high", 60_000, "high")],
      [{ repository: "repo-edu", sha: audit }],
      [
        { ...finding("kept high claim"), number: 1 },
        { ...finding("disproved high claim"), number: 2 },
        {
          ...finding("restored high claim"),
          number: 3,
          tier: "C",
          reviews: [{ vet: "aul", verdict: "drop", answer: "agree" }],
          outcome: "dropped",
        },
      ],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })
  writeDisprovedFinding(path, {
    date: "2026-11-01",
    target: `${stem}-impl-audit-01..01`,
    round: 1,
    finding: 2,
    reason: "Finding 2 did not hold.",
  })
  writeDisprovedFinding(path, {
    date: "2026-11-02",
    target: `${stem}-impl-audit-01..01`,
    round: 1,
    finding: 3,
    side: "vet",
    reason: "Finding 3 stood as written.",
  })

  const coderKey = modelKey({
    assistant: "codex",
    model: "coder-xhigh",
    effort: "xhigh",
  })
  for (const options of [
    undefined,
    { from: new Date("2026-10-01T00:00:00Z") },
  ]) {
    const evidence = await readModelEvidence(f.runtime, options)
    assert.deepEqual(evidence.coders.get(coderKey)?.samples, [
      { stem, steps: 1, kept: { "A/B": 1, C: 1 }, minutes: 12 },
    ])
    assert.equal(evidence.auditors.size, 0)
    assert.deepEqual(evidence.disproved, [])
  }

  const defaultReport = await modelsReport(f.runtime, testSettings, {
    all: true,
  })
  assert.match(
    coderSection(defaultReport, "A/B"),
    /\| coder-xhigh xhigh \| 1 \| 1 \| 1 \| 1\.00 \| 12\.0 \|/,
  )
  assert.match(
    coderSection(defaultReport, "C"),
    /\| coder-xhigh xhigh \| 1 \| 1 \| 1 \| 1\.00 \| 12\.0 \|/,
  )
  assert.doesNotMatch(defaultReport, /audit-high high|Finding 2 did not hold/)

  const allReport = await modelsReport(f.runtime, testSettings, {
    all: true,
    allModels: true,
  })
  assert.match(
    coderSection(allReport, "A/B"),
    /\| coder-xhigh xhigh \| 1 \| 1 \| 1 \| 1\.00 \| 12\.0 \|/,
  )
  assert.match(
    coderSection(allReport, "C"),
    /\| coder-xhigh xhigh \| 1 \| 1 \| 1 \| 1\.00 \| 12\.0 \|/,
  )
  assert.match(allReport, /audit-high high/)
  assert.match(allReport, /Finding 2 did not hold\./)
  assert.match(allReport, /Finding 3 stood as written\./)
})

test("effort filtering drops pure non-xhigh plans while keeping mixed xhigh+high plans in Excluded plans", async (t) => {
  const f = await modelFixture(t)
  const addClosedPlan = async (
    stem: string,
    stepEffort: "xhigh" | "high",
    stepTag: string,
    fixEffort?: "high",
  ) => {
    const coderModel = stepEffort === "xhigh" ? "coder-xhigh" : "coder-high"
    await commit(
      f.planRoot,
      `${stem}/ready: ready`,
      `Coder: codex ${coderModel} ${stepEffort}`,
      "2026-10-01T08:00:00Z",
    )
    await commit(
      f.root,
      `${stem}/impl-1 ${stepTag} feat(audit-round): fixture step`,
      `${coderModel} ${stepEffort}\nImplementation took 10 min.`,
      "2026-10-01T09:00:00Z",
    )
    const audit = await commit(
      f.root,
      `${stem}/impl-audit-1 obx clean: whole-plan audit`,
      `${coderModel} ${stepEffort}`,
      "2026-10-01T10:00:00Z",
    )
    await commit(
      f.planRoot,
      `${stem}/closed ${stepTag}: close`,
      `${coderModel} ${stepEffort}`,
      "2026-10-01T11:00:00Z",
    )
    const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
    writeRoundData(join(archive, `${stem}-impl-rounds.json`), {
      ...round(
        `${stem}-impl-audit-01..01`,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [
          phase("audit", "claude", "audit-alpha", 60_000),
          ...(fixEffort === undefined
            ? []
            : [phase("fix", "codex", coderModel, 60_000, fixEffort)]),
        ],
        [{ repository: "repo-edu", sha: audit }],
      ),
      scope: "1",
      judgedRepos: ["repo-edu"],
    })
  }

  await addClosedPlan("pure-high", "high", "obh")
  await addClosedPlan("mixed-efforts", "xhigh", "obx", "high")
  const openAudit = await commit(
    f.root,
    "pure-high-open/impl-audit-1 obh clean: open audit",
    "coder-high high",
  )
  writeRoundData(join(f.roundRoot, "pure-high-open-impl-rounds.json"), {
    ...round(
      "pure-high-open-impl-audit-01..01",
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      settings,
      [phase("fix", "codex", "coder-high", 60_000, "high")],
      [{ repository: "repo-edu", sha: openAudit }],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const defaultReport = await modelsReport(f.runtime, testSettings, {
    all: true,
  })
  assert.match(
    coderSection(defaultReport, "A/B"),
    /No coder records are available\./,
  )
  const defaultExcluded = defaultReport.split("## Excluded plans\n\n")[1]
  assert.match(defaultExcluded, /### Mixed model records/)
  assert.match(
    defaultExcluded,
    /- mixed-efforts: coder-xhigh high, coder-xhigh xhigh/,
  )
  assert.doesNotMatch(defaultExcluded, /pure-high|coder-high/)

  const allReport = await modelsReport(f.runtime, testSettings, {
    all: true,
    allModels: true,
  })
  assert.match(
    coderSection(allReport, "A/B"),
    /\| coder-high high \| 1 \| 1 \| 1 \| 1\.00 \| 10\.0 \|/,
  )
  const allExcluded = allReport.split("## Excluded plans\n\n")[1]
  assert.match(allExcluded, /- pure-high-open: coder-high high/)
  assert.match(
    allExcluded,
    /- mixed-efforts: coder-xhigh high, coder-xhigh xhigh/,
  )
})

test("modelReadOutExclusions drops pure excluded coders while keeping mixed plans in Excluded plans and keeping excluded-audited findings on included coders", async (t) => {
  const f = await modelFixture(t)
  const addClosedPlan = async (
    stem: string,
    stepModel: string,
    auditorModel: string,
    roundFindings: RoundFinding[],
    fixModel?: string,
  ) => {
    await commit(
      f.planRoot,
      `${stem}/ready: ready`,
      `Coder: codex ${stepModel} xhigh`,
      "2026-10-01T08:00:00Z",
    )
    await commit(
      f.root,
      `${stem}/impl-1 obx feat(audit-round): fixture step`,
      `${stepModel} xhigh\nImplementation took 10 min.`,
      "2026-10-01T09:00:00Z",
    )
    const audit = await commit(
      f.root,
      `${stem}/impl-audit-1 obx clean: whole-plan audit`,
      `${auditorModel} xhigh`,
      "2026-10-01T10:00:00Z",
    )
    await commit(
      f.planRoot,
      `${stem}/closed obx: close`,
      `${stepModel} xhigh`,
      "2026-10-01T11:00:00Z",
    )
    const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
    const path = join(archive, `${stem}-impl-rounds.json`)
    writeRoundData(path, {
      ...round(
        `${stem}-impl-audit-01..01`,
        1,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection(auditorModel, "xhigh"),
          chosenBy: "settings",
        },
        settings,
        [
          phase("audit", "claude", auditorModel, 60_000, "xhigh"),
          ...(fixModel === undefined
            ? []
            : [phase("fix", "codex", fixModel, 60_000, "xhigh")]),
        ],
        [{ repository: "repo-edu", sha: audit }],
        roundFindings,
      ),
      scope: "1",
      judgedRepos: ["repo-edu"],
    })
    return path
  }

  await addClosedPlan("pure-excluded", "coder-excluded", "audit-alpha", [])
  await addClosedPlan(
    "mixed-excluded",
    "coder-xhigh",
    "audit-alpha",
    [],
    "coder-excluded",
  )
  const includedPath = await addClosedPlan(
    "included-audited-by-excluded",
    "coder-xhigh",
    "audit-excluded",
    [
      { ...finding("kept claim"), number: 1 },
      {
        ...finding("restored claim"),
        number: 2,
        tier: "C",
        reviews: [{ vet: "aul", verdict: "drop", answer: "agree" }],
        outcome: "dropped",
      },
    ],
  )
  writeDisprovedFinding(includedPath, {
    date: "2026-11-02",
    target: "included-audited-by-excluded-impl-audit-01..01",
    round: 1,
    finding: 2,
    side: "vet",
    reason: "Excluded auditor C claim stood.",
  })

  const openAudit = await commit(
    f.root,
    "excluded-open/impl-audit-1 obx clean: open audit",
    "coder-excluded xhigh",
  )
  writeRoundData(join(f.roundRoot, "excluded-open-impl-rounds.json"), {
    ...round(
      "excluded-open-impl-audit-01..01",
      1,
      "2026-10-02T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha", "xhigh"),
        chosenBy: "settings",
      },
      settings,
      [phase("fix", "codex", "coder-excluded", 60_000, "xhigh")],
      [{ repository: "repo-edu", sha: openAudit }],
    ),
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  const excludedSettings = {
    ...testSettings,
    modelReadOutExclusions: ["coder-excluded", "audit-excluded"],
  }
  const defaultReport = await modelsReport(f.runtime, excludedSettings, {
    all: true,
  })
  assert.match(
    coderSection(defaultReport, "A/B"),
    /\| coder-xhigh xhigh \| 1 \| 1 \| 1 \| 1\.00 \| 10\.0 \|/,
  )
  assert.match(
    coderSection(defaultReport, "C"),
    /\| coder-xhigh xhigh \| 1 \| 1 \| 1 \| 1\.00 \| 10\.0 \|/,
  )
  assert.doesNotMatch(
    coderSection(defaultReport, "A/B"),
    /coder-excluded xhigh/,
  )
  assert.doesNotMatch(
    defaultReport.split("## Planning auditors")[1],
    /audit-excluded xhigh|Excluded auditor C claim stood\./,
  )
  const defaultExcluded = defaultReport.split("## Excluded plans\n\n")[1]
  assert.match(
    defaultExcluded,
    /- mixed-excluded: coder-excluded xhigh, coder-xhigh xhigh/,
  )
  assert.doesNotMatch(defaultExcluded, /pure-excluded|excluded-open/)

  const allReport = await modelsReport(f.runtime, excludedSettings, {
    all: true,
    allModels: true,
  })
  assert.match(
    coderSection(allReport, "A/B"),
    /\| coder-excluded xhigh \| 1 \| 1 \| 0 \| 0\.00 \| 10\.0 \|/,
  )
  assert.match(allReport, /audit-excluded xhigh/)
  assert.match(allReport, /Excluded auditor C claim stood\./)
  assert.match(
    allReport.split("## Excluded plans\n\n")[1],
    /- excluded-open: coder-excluded xhigh/,
  )
})

test("coderRows counts merged faults once, reads fix time from allPhases, skips failed merges and reflects merged disprovals", async (t) => {
  const f = await modelFixture(t)
  const addMergedPlan = async (stem: string, includeFinishedMerge: boolean) => {
    await commit(
      f.planRoot,
      `${stem}/ready: ready`,
      "Coder: codex coder-alpha xhigh",
      "2026-10-01T08:00:00Z",
    )
    await commit(
      f.root,
      `${stem}/impl-1 obx feat(audit-round): step 1`,
      "coder-alpha xhigh\nImplementation took 10 min.",
      "2026-10-01T09:00:00Z",
    )
    await commit(
      f.root,
      `${stem}/impl-2 obx feat(audit-round): step 2`,
      "coder-alpha xhigh\nImplementation took 10 min.",
      "2026-10-01T09:30:00Z",
    )
    const auditCommit = await commit(
      f.root,
      `${stem}/impl-audit-1-2 obx growth-none B2 fix(audit-round): whole-plan audit`,
      "coder-alpha xhigh",
      "2026-10-01T10:00:00Z",
    )
    await commit(
      f.planRoot,
      `${stem}/closed obx: close`,
      "coder-alpha xhigh",
      "2026-10-01T11:00:00Z",
    )
    const archive = await archivePlan(f.planRoot, stem, [
      "repo-edu",
      "repo-edu",
    ])
    const path = join(archive, `${stem}-impl-rounds.json`)
    const target = `${stem}-impl-audit-01..02`
    const mergerSelection = {
      assistant: "claude" as const,
      model: "claude-merger",
      effort: "xhigh",
    }
    const baseLane1: ImplementationRoundData = {
      ...round(
        target,
        1,
        "2026-10-01T09:45:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "claude", "audit-alpha", 60_000)],
        [],
        [
          {
            ...finding("unmerged alpha finding"),
            number: 1,
            outcome: null,
          },
        ],
      ),
      status: "failed",
      auditorIndex: 1,
      scope: "1-2",
      judgedRepos: ["repo-edu"],
    }
    const baseLane2: ImplementationRoundData = {
      ...round(
        target,
        1,
        "2026-10-01T09:45:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        settings,
        [phase("audit", "codex", "audit-beta", 60_000)],
        [],
        [
          {
            ...finding("unmerged beta finding"),
            number: 1,
            outcome: null,
          },
        ],
      ),
      status: "failed",
      auditorIndex: 2,
      scope: "1-2",
      judgedRepos: ["repo-edu"],
    }
    const failedMerge: ImplementationMergeRoundData = {
      entryKind: "merge",
      target,
      round: 1,
      tag: "abx",
      started: "2026-10-01T09:45:00.000Z",
      status: "failed",
      scope: "1-2",
      judgedRepos: ["repo-edu"],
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
    writeRoundEntries(path, [baseLane1, baseLane2, failedMerge])
    if (!includeFinishedMerge) return { path, target }

    const lane1: ImplementationRoundData = {
      ...round(
        target,
        2,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "claude",
          ...selection("audit-alpha"),
          chosenBy: "settings",
        },
        {
          ...settings,
          vetters: [
            { assistant: "claude", model: "vet-alpha", effort: "xhigh" },
          ],
        },
        [
          phase("audit", "claude", "audit-alpha", 60_000),
          phase("vet", "claude", "vet-alpha", 60_000, "xhigh", "atl"),
        ],
        [{ repository: "repo-edu", sha: auditCommit }],
        [
          {
            ...finding("shared fault alpha"),
            number: 1,
            tier: "B",
            reviews: [
              {
                vet: "atl",
                verdict: "revise",
                revisedTier: "C",
                answer: "agree",
              },
            ],
            outcome: "kept",
          },
          {
            ...finding("solo alpha fault"),
            number: 2,
            tier: "B",
            reviews: [{ vet: "atl", verdict: "accept", answer: null }],
            outcome: "kept",
          },
          {
            ...finding("dropped shared fault alpha"),
            number: 3,
            tier: "B",
            reviews: [{ vet: "atl", verdict: "drop", answer: "agree" }],
            outcome: "dropped",
          },
        ],
      ),
      auditorIndex: 1,
      scope: "1-2",
      judgedRepos: ["repo-edu"],
    }
    const lane2: ImplementationRoundData = {
      ...round(
        target,
        2,
        "2026-10-01T10:00:00.000Z",
        {
          assistant: "codex",
          ...selection("audit-beta"),
          chosenBy: "settings",
        },
        {
          ...settings,
          vetters: [{ assistant: "codex", model: "vet-beta", effort: "xhigh" }],
        },
        [
          phase("audit", "codex", "audit-beta", 60_000),
          phase("vet", "codex", "vet-beta", 60_000, "xhigh", "obl"),
        ],
        [{ repository: "repo-edu", sha: auditCommit }],
        [
          {
            ...finding("shared fault beta"),
            number: 1,
            tier: "C",
            reviews: [{ vet: "obl", verdict: "accept", answer: null }],
            outcome: "kept",
          },
          {
            ...finding("dropped shared fault beta"),
            number: 2,
            tier: "C",
            reviews: [{ vet: "obl", verdict: "drop", answer: "agree" }],
            outcome: "dropped",
          },
        ],
      ),
      auditorIndex: 2,
      scope: "1-2",
      judgedRepos: ["repo-edu"],
    }
    const finishedMerge: ImplementationMergeRoundData = {
      entryKind: "merge",
      target,
      round: 2,
      tag: "abx",
      started: "2026-10-01T10:00:00.000Z",
      status: "finished",
      scope: "1-2",
      judgedRepos: ["repo-edu"],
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
        {
          phase: "fix",
          assistant: "codex",
          model: "coder-alpha",
          effort: "xhigh",
          milliseconds: 600_000,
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
          reason: "Both lanes report the same root cause.",
        },
        {
          number: 2,
          sources: [{ auditor: 1, finding: 2 }],
          chosen: { auditor: 1, finding: 2 },
        },
        {
          number: 3,
          sources: [
            { auditor: 1, finding: 3 },
            { auditor: 2, finding: 2 },
          ],
          chosen: { auditor: 1, finding: 3 },
          reason: "Both lanes raised the dropped check.",
        },
      ],
      findings: [
        { ...finding("shared fault alpha"), number: 1, tier: "B", reviews: [] },
        { ...finding("solo alpha fault"), number: 2, tier: "B", reviews: [] },
        {
          ...finding("dropped shared fault alpha"),
          number: 3,
          tier: "B",
          reviews: [],
          outcome: "dropped",
        },
      ],
      commits: [{ repository: "repo-edu", sha: auditCommit }],
      judge: null,
    }
    writeRoundEntries(path, [lane1, lane2, finishedMerge])
    return { path, target }
  }

  const { path, target } = await addMergedPlan("merged-coder", true)
  await addMergedPlan("failed-only", false)

  const coderKey = modelKey({
    assistant: "codex",
    model: "coder-alpha",
    effort: "xhigh",
  })
  const before = await readModelEvidence(f.runtime)
  const beforeCoder = before.coders.get(coderKey)
  assert.ok(beforeCoder)
  // Merged #1 counted once, solo #2 counted once -> 2 A/B kept (not 3). Fix time 10 min read from merge entry.
  assert.deepEqual(beforeCoder.samples, [
    { stem: "merged-coder", steps: 2, kept: { "A/B": 2, C: 0 }, minutes: 15 },
  ])
  // Failed-only plan has no complete whole-plan audit because its merge failed.
  assert.equal(
    beforeCoder.excluded.get("failed-only"),
    "no complete whole-plan audit after the final step",
  )
  // Merge entries never enter auditor tables, and failed merges add no auditor sample.
  assert.equal(
    before.auditors.has(JSON.stringify(["claude-merger", "xhigh"])),
    false,
  )
  assert.equal(
    before.auditors.get(JSON.stringify(["audit-alpha", "xhigh"]))?.samples
      .length,
    1,
  )
  assert.equal(
    before.auditors.get(JSON.stringify(["audit-beta", "xhigh"]))?.samples
      .length,
    1,
  )

  // Plain disprove on merged #2 drops it from coder counts and marks Lane 1 disproved.
  writeDisprovedFinding(path, {
    date: "2026-11-01",
    target,
    round: 2,
    finding: 2,
    reason: "Solo merged fault did not hold.",
  })
  // --revision atl downgrades merged #1 to C for coder and Lane 1, while Lane 2 keeps its stored C kept result.
  writeDisprovedFinding(path, {
    date: "2026-11-02",
    target,
    round: 2,
    finding: 1,
    revision: "atl",
    reason: "The C revision was enough.",
  })
  // --vet restores dropped merged #3; joined lanes reported B and C so merged takes highest tier B.
  writeDisprovedFinding(path, {
    date: "2026-11-03",
    target,
    round: 2,
    finding: 3,
    side: "vet",
    reason: "The dropped shared fault stood as written.",
  })

  const after = await readModelEvidence(f.runtime)
  const afterCoder = after.coders.get(coderKey)
  assert.deepEqual(afterCoder?.samples, [
    { stem: "merged-coder", steps: 2, kept: { "A/B": 1, C: 0 }, minutes: 15 },
  ])
  assert.deepEqual(
    after.auditors.get(JSON.stringify(["audit-alpha", "xhigh"]))?.samples[0]
      ?.counts,
    {
      "A/B": { kept: 1, dropped: 0, downgraded: 1, disproved: 1 },
      C: { kept: 0, dropped: 0, downgraded: 0, disproved: 0 },
    },
  )
  // Lane 2 was untouched by --revision atl (kept its stored C) and restored by --vet on finding 2.
  assert.deepEqual(
    after.auditors.get(JSON.stringify(["audit-beta", "xhigh"]))?.samples[0]
      ?.counts,
    {
      "A/B": { kept: 0, dropped: 0, downgraded: 0, disproved: 0 },
      C: { kept: 2, dropped: 0, downgraded: 0, disproved: 0 },
    },
  )
})

test("a merged --revision keeps the highest final tier across every joined kept report for coder counts", async (t) => {
  const f = await modelFixture(t)
  const stem = "merged-revision-tier"
  await commit(
    f.planRoot,
    `${stem}/ready: ready`,
    "Coder: codex coder-alpha xhigh",
    "2026-10-01T08:00:00Z",
  )
  await commit(
    f.root,
    `${stem}/impl-1 obx feat(audit-round): step 1`,
    "coder-alpha xhigh\nImplementation took 10 min.",
    "2026-10-01T09:00:00Z",
  )
  const auditCommit = await commit(
    f.root,
    `${stem}/impl-audit-1 obx growth-none B2 fix(audit-round): whole-plan audit`,
    "coder-alpha xhigh",
    "2026-10-01T10:00:00Z",
  )
  await commit(
    f.planRoot,
    `${stem}/closed obx: close`,
    "coder-alpha xhigh",
    "2026-10-01T11:00:00Z",
  )
  const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
  const path = join(archive, `${stem}-impl-rounds.json`)
  const target = `${stem}-impl-audit-01..01`
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-merger",
    effort: "xhigh",
  }
  const lane1: ImplementationRoundData = {
    ...round(
      target,
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "claude",
        ...selection("audit-alpha"),
        chosenBy: "settings",
      },
      {
        ...settings,
        vetters: [{ assistant: "claude", model: "vet-alpha", effort: "xhigh" }],
      },
      [
        phase("audit", "claude", "audit-alpha", 60_000),
        phase("vet", "claude", "vet-alpha", 60_000, "xhigh", "atl"),
      ],
      [{ repository: "repo-edu", sha: auditCommit }],
      [
        // Merged #1: revised to C on lane 1, kept B on lane 2 -> coder keeps 1 A/B fault.
        {
          ...finding("retained B lane 1"),
          number: 1,
          tier: "B",
          reviews: [
            {
              vet: "atl",
              verdict: "revise",
              revisedTier: "C",
              answer: "agree",
            },
          ],
          outcome: "kept",
        },
        // Merged #2: revised to C on lane 1, dropped B on lane 2 -> dropped lane does not hold B.
        {
          ...finding("dropped B lane 1"),
          number: 2,
          tier: "B",
          reviews: [
            {
              vet: "atl",
              verdict: "revise",
              revisedTier: "C",
              answer: "agree",
            },
          ],
          outcome: "dropped",
        },
        // Merged #3: revised to C on lane 1, kept B with stored finalTier C on lane 2 -> stays C.
        {
          ...finding("stored C lane 1"),
          number: 3,
          tier: "B",
          reviews: [
            {
              vet: "atl",
              verdict: "revise",
              revisedTier: "C",
              answer: "agree",
            },
          ],
          outcome: "kept",
          finalTier: "C",
        },
      ],
    ),
    auditorIndex: 1,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
  const lane2: ImplementationRoundData = {
    ...round(
      target,
      1,
      "2026-10-01T10:00:00.000Z",
      {
        assistant: "codex",
        ...selection("audit-beta"),
        chosenBy: "settings",
      },
      {
        ...settings,
        vetters: [{ assistant: "codex", model: "vet-beta", effort: "xhigh" }],
      },
      [
        phase("audit", "codex", "audit-beta", 60_000),
        phase("vet", "codex", "vet-beta", 60_000, "xhigh", "obl"),
      ],
      [{ repository: "repo-edu", sha: auditCommit }],
      [
        {
          ...finding("retained B lane 2"),
          number: 1,
          tier: "B",
          reviews: [{ vet: "obl", verdict: "accept", answer: null }],
          outcome: "kept",
        },
        {
          ...finding("dropped B lane 2"),
          number: 2,
          tier: "B",
          reviews: [{ vet: "obl", verdict: "drop", answer: "agree" }],
          outcome: "dropped",
        },
        {
          ...finding("stored C lane 2"),
          number: 3,
          tier: "B",
          reviews: [{ vet: "obl", verdict: "accept", answer: null }],
          outcome: "kept",
          finalTier: "C",
        },
      ],
    ),
    auditorIndex: 2,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
  const finishedMerge: ImplementationMergeRoundData = {
    entryKind: "merge",
    target,
    round: 1,
    tag: "abx",
    started: "2026-10-01T10:00:00.000Z",
    status: "finished",
    scope: "1",
    judgedRepos: ["repo-edu"],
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
      {
        phase: "fix",
        assistant: "codex",
        model: "coder-alpha",
        effort: "xhigh",
        milliseconds: 300_000,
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
        reason: "Both lanes report the kept B fault.",
      },
      {
        number: 2,
        sources: [
          { auditor: 1, finding: 2 },
          { auditor: 2, finding: 2 },
        ],
        chosen: { auditor: 1, finding: 2 },
        reason: "Both lanes report the dropped B fault.",
      },
      {
        number: 3,
        sources: [
          { auditor: 1, finding: 3 },
          { auditor: 2, finding: 3 },
        ],
        chosen: { auditor: 1, finding: 3 },
        reason: "Both lanes report the downgraded B fault.",
      },
    ],
    findings: [
      { ...finding("retained B lane 1"), number: 1, tier: "B", reviews: [] },
      {
        ...finding("dropped B lane 1"),
        number: 2,
        tier: "B",
        reviews: [],
        outcome: "dropped",
      },
      {
        ...finding("stored C lane 1"),
        number: 3,
        tier: "B",
        reviews: [],
        outcome: "kept",
        finalTier: "C",
      },
    ],
    commits: [{ repository: "repo-edu", sha: auditCommit }],
    judge: null,
  }
  writeRoundEntries(path, [lane1, lane2, finishedMerge])

  for (const number of [1, 2, 3])
    writeDisprovedFinding(path, {
      date: `2026-11-0${number}`,
      target,
      round: 1,
      finding: number,
      revision: "atl",
      reason: `Lane 1 revision on merged #${number} held.`,
    })

  const evidence = await readModelEvidence(f.runtime)
  const coder = evidence.coders.get(
    modelKey({
      assistant: "codex",
      model: "coder-alpha",
      effort: "xhigh",
    }),
  )
  assert.deepEqual(coder?.samples, [
    { stem, steps: 1, kept: { "A/B": 1, C: 0 }, minutes: 15 },
  ])
  assert.deepEqual(
    evidence.auditors.get(JSON.stringify(["audit-alpha", "xhigh"]))?.samples[0]
      ?.counts,
    {
      "A/B": { kept: 0, dropped: 0, downgraded: 3, disproved: 0 },
      C: { kept: 0, dropped: 0, downgraded: 0, disproved: 0 },
    },
  )
  assert.deepEqual(
    evidence.auditors.get(JSON.stringify(["audit-beta", "xhigh"]))?.samples[0]
      ?.counts,
    {
      "A/B": { kept: 1, dropped: 1, downgraded: 1, disproved: 0 },
      C: { kept: 0, dropped: 0, downgraded: 0, disproved: 0 },
    },
  )
})

test("a B-to-C downgrade gives the same zero coder total on no-merge and merged rounds, and joined findings use the highest reported tier", async (t) => {
  const f = await modelFixture(t)
  const coderKey = modelKey({
    assistant: "codex",
    model: "coder-alpha",
    effort: "xhigh",
  })
  const mergerSelection = {
    assistant: "claude" as const,
    model: "claude-merger",
    effort: "xhigh",
  }
  const setupPlan = async (stem: string, date: string) => {
    await commit(
      f.planRoot,
      `${stem}/ready: ready`,
      "Coder: codex coder-alpha xhigh",
      `${date}T08:00:00Z`,
    )
    await commit(
      f.root,
      `${stem}/impl-1 obx feat(audit-round): step 1`,
      "coder-alpha xhigh\nImplementation took 10 min.",
      `${date}T09:00:00Z`,
    )
    const auditCommit = await commit(
      f.root,
      `${stem}/impl-audit-1 obx growth-none c1 fix(audit-round): whole-plan audit`,
      "coder-alpha xhigh",
      `${date}T10:00:00Z`,
    )
    await commit(
      f.planRoot,
      `${stem}/closed obx: close`,
      "coder-alpha xhigh",
      `${date}T11:00:00Z`,
    )
    const archive = await archivePlan(f.planRoot, stem, ["repo-edu"])
    return {
      path: join(archive, `${stem}-impl-rounds.json`),
      target: `${stem}-impl-audit-01..01`,
      auditCommit,
    }
  }
  const downgradedB: RoundFinding = {
    ...finding("downgraded B fault"),
    number: 1,
    tier: "B",
    reviews: [
      {
        vet: "atl",
        verdict: "revise",
        revisedTier: "C",
        answer: "agree",
      },
    ],
    outcome: "kept",
    finalTier: "C",
  }
  const makeLane = (
    target: string,
    started: string,
    auditorIndex: number,
    assistant: "claude" | "codex",
    model: string,
    vetTag: string,
    auditCommit: string,
    laneFindings: RoundFinding[],
  ): ImplementationRoundData => ({
    ...round(
      target,
      1,
      started,
      { assistant, ...selection(model), chosenBy: "settings" },
      {
        ...settings,
        vetters: [{ assistant, model: `vet-${auditorIndex}`, effort: "xhigh" }],
      },
      [
        phase("audit", assistant, model, 60_000),
        phase("vet", assistant, `vet-${auditorIndex}`, 60_000, "xhigh", vetTag),
      ],
      [{ repository: "repo-edu", sha: auditCommit }],
      laneFindings,
    ),
    auditorIndex,
    scope: "1",
    judgedRepos: ["repo-edu"],
  })

  // Plan 1: no-merge parallel round (Lane 1 reports B->C downgrade, Lane 2 is empty).
  const noMerge = await setupPlan("downgrade-no-merge", "2026-10-01")
  writeRoundEntries(noMerge.path, [
    makeLane(
      noMerge.target,
      "2026-10-01T10:00:00.000Z",
      1,
      "claude",
      "audit-alpha",
      "atl",
      noMerge.auditCommit,
      [downgradedB],
    ),
    makeLane(
      noMerge.target,
      "2026-10-01T10:00:00.000Z",
      2,
      "codex",
      "audit-beta",
      "obl",
      noMerge.auditCommit,
      [],
    ),
  ])

  // Plan 2: merged parallel round (Lane 1 reports the same B->C downgrade, Lane 2 reports an unrelated D).
  // The merger stores tier "C" on merged #1 because review reduced it to C.
  const merged = await setupPlan("downgrade-merged", "2026-10-02")
  const mergedEntry: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: merged.target,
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
    commits: [{ repository: "repo-edu", sha: merged.auditCommit }],
    judge: null,
  }
  writeRoundEntries(merged.path, [
    makeLane(
      merged.target,
      "2026-10-02T10:00:00.000Z",
      1,
      "claude",
      "audit-alpha",
      "atl",
      merged.auditCommit,
      [downgradedB],
    ),
    makeLane(
      merged.target,
      "2026-10-02T10:00:00.000Z",
      2,
      "codex",
      "audit-beta",
      "obl",
      merged.auditCommit,
      [{ ...finding("unrelated D wording"), number: 1, tier: "D" }],
    ),
    mergedEntry,
  ])

  // Plan 3: merged findings reported at different tiers use the highest reported tier.
  const mixed = await setupPlan("merged-mixed-reported", "2026-10-03")
  const mixedMerge: ImplementationMergeRoundData = {
    entryKind: "merge",
    target: mixed.target,
    round: 1,
    tag: "abx",
    started: "2026-10-03T10:00:00.000Z",
    status: "finished",
    scope: "1",
    judgedRepos: ["repo-edu"],
    settings: { merger: mergerSelection, fix: settings.fix },
    merger: mergerSelection,
    phases: [],
    reports: { merge: true },
    groups: [
      // #1: Lane 1 reported B (revised to C), Lane 2 reported C (kept at C) -> highest reported B, settled C -> 0 kept.
      {
        number: 1,
        sources: [
          { auditor: 1, finding: 1 },
          { auditor: 2, finding: 1 },
        ],
        chosen: { auditor: 1, finding: 1 },
        reason: "Both lanes found the same downgraded fault.",
      },
      // #2: Lane 1 reported C, Lane 2 reported B -> highest reported B, settled B -> 1 A/B kept.
      {
        number: 2,
        sources: [
          { auditor: 1, finding: 2 },
          { auditor: 2, finding: 2 },
        ],
        chosen: { auditor: 2, finding: 2 },
        reason: "Both lanes found the same B fault.",
      },
      // #3: Lane 1 alone reported C (raised to B by review) -> reported C, settled B -> 1 C kept.
      {
        number: 3,
        sources: [{ auditor: 1, finding: 3 }],
        chosen: { auditor: 1, finding: 3 },
      },
    ],
    findings: [
      {
        ...finding("shared downgraded fault"),
        number: 1,
        tier: "C",
        reviews: [],
        outcome: "kept",
        finalTier: null,
      },
      {
        ...finding("shared mixed B fault"),
        number: 2,
        tier: "B",
        reviews: [],
        outcome: "kept",
        finalTier: null,
      },
      {
        ...finding("raised C fault"),
        number: 3,
        tier: "B",
        reviews: [],
        outcome: "kept",
        finalTier: null,
      },
    ],
    commits: [{ repository: "repo-edu", sha: mixed.auditCommit }],
    judge: null,
  }
  writeRoundEntries(mixed.path, [
    makeLane(
      mixed.target,
      "2026-10-03T10:00:00.000Z",
      1,
      "claude",
      "audit-alpha",
      "atl",
      mixed.auditCommit,
      [
        downgradedB,
        {
          ...finding("shared mixed B fault"),
          number: 2,
          tier: "C",
          reviews: [{ vet: "atl", verdict: "accept", answer: null }],
          outcome: "kept",
          finalTier: "B",
        },
        {
          ...finding("raised C fault"),
          number: 3,
          tier: "C",
          reviews: [
            {
              vet: "atl",
              verdict: "revise",
              revisedTier: "B",
              answer: "agree",
            },
          ],
          outcome: "kept",
          finalTier: "B",
        },
      ],
    ),
    makeLane(
      mixed.target,
      "2026-10-03T10:00:00.000Z",
      2,
      "codex",
      "audit-beta",
      "obl",
      mixed.auditCommit,
      [
        {
          ...finding("shared downgraded fault"),
          number: 1,
          tier: "C",
          reviews: [{ vet: "obl", verdict: "accept", answer: null }],
          outcome: "kept",
          finalTier: null,
        },
        {
          ...finding("shared mixed B fault"),
          number: 2,
          tier: "B",
          reviews: [{ vet: "obl", verdict: "accept", answer: null }],
          outcome: "kept",
          finalTier: null,
        },
      ],
    ),
    mixedMerge,
  ])

  const before = await readModelEvidence(f.runtime)
  const samplesByStem = (
    evidence: Awaited<ReturnType<typeof readModelEvidence>>,
  ) =>
    new Map(
      (evidence.coders.get(coderKey)?.samples ?? []).map((sample) => [
        sample.stem,
        sample.kept,
      ]),
    )
  const beforeKept = samplesByStem(before)
  assert.deepEqual(beforeKept.get("downgrade-no-merge"), { "A/B": 0, C: 0 })
  assert.deepEqual(beforeKept.get("downgrade-merged"), { "A/B": 0, C: 0 })
  assert.deepEqual(beforeKept.get("merged-mixed-reported"), { "A/B": 1, C: 1 })

  // A --vetters ruling on the merged B->C downgrade preserves its stored C settled tier (still 0 kept).
  writeDisprovedFinding(merged.path, {
    date: "2026-11-01",
    target: merged.target,
    round: 1,
    finding: 1,
    vetters: ["atl"],
    reason: "The C revision verdict stood.",
  })
  // A --vet ruling on mixed #1 restores Lane 1 to B, turning the merged fault into 1 A/B kept.
  writeDisprovedFinding(mixed.path, {
    date: "2026-11-02",
    target: mixed.target,
    round: 1,
    finding: 1,
    side: "vet",
    reason: "The original B finding stood as written.",
  })

  const after = await readModelEvidence(f.runtime)
  const afterKept = samplesByStem(after)
  assert.deepEqual(afterKept.get("downgrade-no-merge"), { "A/B": 0, C: 0 })
  assert.deepEqual(afterKept.get("downgrade-merged"), { "A/B": 0, C: 0 })
  assert.deepEqual(afterKept.get("merged-mixed-reported"), { "A/B": 2, C: 1 })
})
