import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { readModelEvidence } from "../model-evidence.js"
import { modelKey } from "../model-evidence-records.js"
import { modelsReport } from "../models.js"
import { writeDisprovedFinding, writeRoundData } from "../round-data-files.js"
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
