import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { type TestContext, test } from "node:test"
import { InvalidArgumentError } from "commander"
import { execa } from "execa"
import {
  formatDueFileAuditFiles,
  inspectReExportOnlySource,
  isReExportOnlySource,
  listDueFileAuditFiles,
  readFileAuditSummary,
  selectDueFileAuditFiles,
} from "../file-audit-due.js"
import {
  type FileAuditRecords,
  writeFileAuditRecord,
} from "../file-audit-records.js"
import { fileAuditFolder, fileAuditLabel } from "../file-target.js"
import {
  roundDataFilename,
  writeRoundData,
  writeRoundEntries,
} from "../round-data-files.js"
import {
  type SeedTryRecord,
  seedTryFolder,
  writeSeedTryRecord,
} from "../seed-try-records.js"
import { fixtureRepository } from "./git-fixture.js"

const testAreaModel = {
  schemaVersion: 1 as const,
  areas: [
    {
      id: "pkg-alpha",
      name: "Alpha package",
      kind: "partition" as const,
      members: [{ type: "pattern" as const, path: "^packages/alpha/src/" }],
    },
    {
      id: "pkg-beta",
      name: "Beta package",
      kind: "partition" as const,
      members: [{ type: "pattern" as const, path: "^packages/beta/src/" }],
    },
    {
      id: "pkg-gamma",
      name: "Gamma package",
      kind: "partition" as const,
      members: [{ type: "pattern" as const, path: "^packages/gamma/src/" }],
    },
    {
      id: "cover-shared",
      name: "Shared workflow",
      kind: "cover" as const,
      members: [
        { type: "pattern" as const, path: "^packages/alpha/src/cover-" },
        { type: "pattern" as const, path: "^packages/beta/src/cover-" },
      ],
    },
    {
      id: "cover-alpha",
      name: "Alpha workflow",
      kind: "cover" as const,
      members: [
        {
          type: "pattern" as const,
          path: "^packages/alpha/src/(cover-|leaf-a)",
        },
      ],
    },
  ],
}

async function dueFixture(
  t: TestContext,
  files: Readonly<Record<string, string>>,
) {
  const root = await mkdtemp(join(tmpdir(), "audit-round-file-due-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repoEduRoot = join(root, "repo-edu")
  const evidenceRoot = join(root, "plan-evidence")
  await mkdir(join(repoEduRoot, "tools/architecture-check/src"), {
    recursive: true,
  })
  await mkdir(join(evidenceRoot, "active"), { recursive: true })
  await writeFile(
    join(repoEduRoot, "tsconfig.base.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext" } }),
  )
  await writeFile(
    join(repoEduRoot, "tools/architecture-check/src/area-model.json"),
    JSON.stringify(testAreaModel, null, 2),
  )
  for (const [path, text] of Object.entries(files)) {
    const full = join(repoEduRoot, path)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, text)
  }
  await fixtureRepository(repoEduRoot)
  await execa("git", ["add", "--all"], { cwd: repoEduRoot })
  await execa("git", ["commit", "--quiet", "-m", "init"], { cwd: repoEduRoot })
  return { repoEduRoot, evidenceRoot }
}

function padLines(prefix: string, extraLines: number): string {
  return `${prefix}${Array.from({ length: extraLines }, (_, i) => `export const pad${i} = ${i}\n`).join("")}`
}

test("inspectReExportOnlySource detects pure barrels, package-metadata barrels and real code", () => {
  assert.equal(
    isReExportOnlySource('export * from "./a.js"\n', "index.ts"),
    true,
  )
  assert.equal(
    isReExportOnlySource(
      'export { Foo, type Bar } from "./a.js"\nexport const packageId = "@repo-edu/ui"\n',
      "index.ts",
    ),
    true,
  )
  const withMetadata = inspectReExportOnlySource(
    [
      'import { packageId as depId } from "@repo-edu/dep"',
      'export const packageId = "@repo-edu/host"',
      "export const workspaceDependencies = [depId] as const",
      'export { createPort } from "./port.js"',
    ].join("\n"),
    "index.ts",
  )
  assert.equal(withMetadata.reExportOnly, true)
  assert.deepEqual([...withMetadata.metadataOnlyModules], ["@repo-edu/dep"])

  assert.equal(
    isReExportOnlySource(
      'import { helper } from "./helper.js"\nexport { helper }\n',
      "index.ts",
    ),
    true,
  )
  assert.equal(
    isReExportOnlySource(
      'import "./polyfill.js"\nexport * from "./a.js"\n',
      "index.ts",
    ),
    false,
  )
  assert.equal(
    isReExportOnlySource(
      'export const packageId = "@repo-edu/desktop"\nexport const workspaceDependencies = [] as const\n',
      "index.ts",
    ),
    false,
  )
  assert.equal(
    isReExportOnlySource(
      'export * from "./a.js"\nexport function run() { return 1 }\n',
      "index.ts",
    ),
    false,
  )
  assert.equal(
    isReExportOnlySource(
      "export type Foo = { readonly x: number }\n",
      "types.ts",
    ),
    false,
  )
  assert.equal(isReExportOnlySource("export {}\n", "empty.ts"), false)
  assert.equal(isReExportOnlySource("", "empty.ts"), false)
})

test("due list excludes tests and barrels, passes barrel imports through and orders width, depth and covers", async (t) => {
  // Alpha area:
  // - barrel.ts (re-export-only with packageId): passes leaf-a and leaf-b through
  // - coord-big.ts (20 lines): imports barrel.ts (reaches 2 area files, imported by 0) -> coordinator, place 1
  // - coord-type.ts (10 lines): type-only import of leaf-a.ts (out=1, in=0) -> coordinator, place 2
  // - balanced.ts (30 lines): imports leaf-a (out=1) and imported by coord-big? No, let's test in===out=1:
  //   leaf-a.ts (25 lines): imported by coord-big (via barrel) and coord-type -> in=2, out=0 -> other, place 3
  //   leaf-b.ts (15 lines): imported by coord-big (via barrel) -> in=1, out=0 -> other, place 4
  // - __tests__/alpha.test.ts and helper.test.ts: excluded as test files
  const alphaBarrel = "packages/alpha/src/index.ts"
  const alphaCoordBig = "packages/alpha/src/coord-big.ts"
  const alphaCoordType = "packages/alpha/src/coord-type.ts"
  const alphaLeafA = "packages/alpha/src/leaf-a.ts"
  const alphaLeafB = "packages/alpha/src/leaf-b.ts"
  const alphaTest1 = "packages/alpha/src/__tests__/alpha.test.ts"
  const alphaTest2 = "packages/alpha/src/helper.test.ts"

  // Beta area:
  // - beta-coord.ts (12 lines): imports beta-helper.ts -> coordinator, place 1
  // - beta-helper.ts (40 lines): imported by beta-coord.ts -> other, place 2
  const betaCoord = "packages/beta/src/beta-coord.ts"
  const betaHelper = "packages/beta/src/beta-helper.ts"

  // Cover-shared spans alpha/cover-entry.ts (imports beta/cover-worker.ts) and
  // beta/cover-worker.ts (imports nothing).
  // In primary areas: cover-entry.ts imports 0 files in alpha -> other in alpha!
  // In cover-shared: cover-entry.ts imports cover-worker.ts (in cover) -> coordinator in cover-shared!
  const coverEntry = "packages/alpha/src/cover-entry.ts"
  const coverWorker = "packages/beta/src/cover-worker.ts"

  const context = await dueFixture(t, {
    [alphaBarrel]: [
      'export const packageId = "@repo-edu/alpha"',
      'export { aVal, type AType } from "./leaf-a.js"',
      'export { bVal } from "./leaf-b.js"',
      "",
    ].join("\n"),
    [alphaLeafA]: padLines(
      "export type AType = number\nexport const aVal = 1\n",
      23,
    ),
    [alphaLeafB]: padLines("export const bVal = 2\n", 14),
    [alphaCoordBig]: padLines(
      'import { aVal, bVal } from "./index.js"\nexport const big = aVal + bVal\n',
      18,
    ),
    [alphaCoordType]: padLines(
      'import type { AType } from "./leaf-a.js"\nexport const typed: AType = 1\n',
      8,
    ),
    [alphaTest1]: padLines(
      'import { aVal } from "../leaf-a.js"\nexport const t = aVal\n',
      50,
    ),
    [alphaTest2]: padLines("export const t2 = 1\n", 50),
    [betaHelper]: padLines("export const bh = 1\n", 39),
    [betaCoord]: padLines(
      'import { bh } from "./beta-helper.js"\nexport const bc = bh\n',
      10,
    ),
    [coverWorker]: padLines("export const cw = 1\n", 18),
    [coverEntry]: padLines(
      'import { cw } from "../../beta/src/cover-worker.js"\nexport const ce = cw\n',
      5,
    ),
  })

  // Width order:
  // Primary places in alpha:
  //   1. coord-big (coordinator, 20 lines)
  //   2. coord-type (coordinator, 10 lines)
  //   3. leaf-a (other, 25 lines)
  //   4. leaf-b (other, 15 lines)
  //   5. cover-entry (other, 7 lines)
  // Primary places in beta:
  //   1. beta-coord (coordinator, 12 lines)
  //   2. beta-helper (other, 40 lines)
  //   3. cover-worker (other, 19 lines)
  const width = await listDueFileAuditFiles(context)
  assert.deepEqual(
    await listDueFileAuditFiles(context, { area: "pkg-*" }),
    width,
  )
  assert.deepEqual(
    width.map((f) => [f.path, f.primaryArea, f.coordinator, f.place]),
    [
      // Place 1 across areas, biggest first:
      [alphaCoordBig, "pkg-alpha", true, 1],
      [betaCoord, "pkg-beta", true, 1],
      // Place 2 across areas, biggest first:
      [betaHelper, "pkg-beta", false, 2],
      [alphaCoordType, "pkg-alpha", true, 2],
      // Place 3 across areas, biggest first:
      [alphaLeafA, "pkg-alpha", false, 3],
      [coverWorker, "pkg-beta", false, 3],
      // Place 4:
      [alphaLeafB, "pkg-alpha", false, 4],
      // Place 5:
      [coverEntry, "pkg-alpha", false, 5],
    ],
  )
  // Barrels and test files never appear.
  for (const excluded of [alphaBarrel, alphaTest1, alphaTest2]) {
    assert.ok(!width.some((f) => f.path === excluded), excluded)
  }

  // Depth order on primary area pkg-alpha:
  const depthAlpha = await listDueFileAuditFiles(context, { area: "pkg-alpha" })
  assert.deepEqual(
    depthAlpha.map((f) => f.path),
    [alphaCoordBig, alphaCoordType, alphaLeafA, alphaLeafB, coverEntry],
  )

  // Depth order on cover area cover-shared:
  // cover-entry (7 lines) imports cover-worker (19 lines), so cover-entry is
  // the coordinator inside cover-shared and ranks BEFORE the bigger cover-worker!
  const depthCover = await listDueFileAuditFiles(context, {
    area: "cover-shared",
  })
  assert.deepEqual(
    await listDueFileAuditFiles(context, { area: "cover-sh*" }),
    depthCover,
  )
  assert.deepEqual(
    depthCover.map((f) => [f.path, f.coordinator, f.place]),
    [
      [coverEntry, true, 1],
      [coverWorker, false, 2],
    ],
  )

  // Overlapping covers give each file one place in its primary area.
  const covers = await listDueFileAuditFiles(context, { area: "cover-*" })
  assert.deepEqual(
    covers.map((file) => [file.path, file.place]),
    [
      [alphaLeafA, 1],
      [coverWorker, 1],
      [coverEntry, 2],
    ],
  )
  const withoutShared = await listDueFileAuditFiles(context, {
    area: "cover-*",
    excludedAreas: ["cover-shared"],
  })
  assert.deepEqual(
    withoutShared.map((file) => file.path),
    [alphaLeafA],
  )

  // Fixed places: once alphaCoordBig (place 1) is recorded, alphaCoordType
  // stays at place 2, so betaCoord (place 1) comes before alphaCoordType!
  await writeFileAuditRecord(context.evidenceRoot, alphaCoordBig, {
    result: "sound",
    head: "a".repeat(40),
    lines: 20,
    fixedFindings: 0,
    commits: [],
    seeds: [],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5",
        effort: "xhigh",
        reported: 0,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 0, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })
  const widthAfterOne = await listDueFileAuditFiles(context)
  assert.deepEqual(
    widthAfterOne.slice(0, 3).map((f) => [f.path, f.place]),
    [
      [betaCoord, 1],
      [betaHelper, 2],
      [alphaCoordType, 2],
    ],
  )

  // Continuing a stopped file audit: an unrecorded file with a stopped round
  // comes FIRST in both width and depth orders even if it is place 4!
  const stoppedPath = join(
    fileAuditFolder(context.evidenceRoot, alphaLeafB),
    roundDataFilename(fileAuditLabel(alphaLeafB), "file"),
  )
  writeRoundData(stoppedPath, {
    target: fileAuditLabel(alphaLeafB),
    round: 1,
    tag: "abh",
    status: "awaiting-ruling",
    started: "2026-12-09T02:00:00.000Z",
    source: alphaLeafB,
    judgedRepos: ["repo-edu"],
    knownSeeds: [],
    settings: {
      vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
      fix: { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
    },
    auditor: {
      assistant: "claude",
      model: "opus",
      effort: "high",
      chosenBy: "settings",
      seat: { model: "opus", effort: "high" },
    },
    phases: [],
    commits: [],
    findings: [],
    judge: null,
  })
  const widthWithStopped = await listDueFileAuditFiles(context)
  assert.equal(widthWithStopped[0]?.path, alphaLeafB)
  assert.equal(widthWithStopped[0]?.continuing, true)
  assert.equal(widthWithStopped[1]?.path, betaCoord)
  assert.equal(widthWithStopped[1]?.continuing, false)
  assert.deepEqual(
    await listDueFileAuditFiles(context, {
      area: "pkg-*",
      excludedAreas: ["pkg-a*"],
    }),
    width.filter((file) => file.primaryArea === "pkg-beta"),
  )
  assert.match(
    formatDueFileAuditFiles(widthWithStopped.slice(0, 2)),
    new RegExp(`${alphaLeafB}.*pkg-alpha\\s+other\\s+15 lines\\s+continuing`),
  )

  // Unknown area is refused with InvalidArgumentError naming valid primary and cover areas.
  await assert.rejects(
    () => listDueFileAuditFiles(context, { area: "nope" }),
    (error: unknown) => {
      assert.ok(error instanceof InvalidArgumentError)
      assert.match(error.message, /Unknown area "nope"/)
      assert.match(error.message, /pkg-alpha/)
      assert.match(error.message, /pkg-beta/)
      assert.match(error.message, /cover-shared/)
      return true
    },
  )
})

test("readFileAuditSummary lists seeds once, counts cross-area seeds per primary area without covers and totals once", async (t) => {
  const alphaOne = "packages/alpha/src/one.ts"
  const alphaTwo = "packages/alpha/src/two.ts"
  const betaOne = "packages/beta/src/one.ts"
  const gammaOne = "packages/gamma/src/one.ts"

  const context = await dueFixture(t, {
    [alphaOne]: "export const a1 = 1\n",
    [alphaTwo]: "export const a2 = 2\n",
    [betaOne]: "export const b1 = 1\n",
    [gammaOne]: "export const g1 = 1\n",
  })

  // Empty records message.
  assert.equal(
    await readFileAuditSummary(context),
    "No file audits have been recorded yet.",
  )

  const records: FileAuditRecords = {
    [alphaOne]: {
      result: "findings",
      head: "a".repeat(40),
      lines: 50,
      fixedFindings: 2,
      commits: ["b".repeat(40)],
      seeds: [
        {
          name: "cross-area-state",
          scope: "ownership of shared state between alpha and gamma",
          files: [alphaOne, alphaTwo, gammaOne],
          tier: "B",
          rarity: "rare",
          harm: "high",
        },
        {
          name: "alpha-core-bug",
          scope: "single owner for alpha validation",
          files: [alphaOne],
          tier: "A",
          rarity: "ordinary",
        },
      ],
      auditors: [
        {
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "xhigh",
          reported: 3,
          keptFix: { A: 0, B: 1, C: 0, D: 0 },
          keptSeed: { A: 1, B: 1, C: 0, D: 0 },
          dropped: { A: 0, B: 0, C: 0, D: 0 },
          comparison: {
            alone: 1,
            shared: 2,
            missed: 1,
            planDisagreements: {
              planTakenSeed: 1,
              planTakenFix: 0,
              noPlanTakenFix: 0,
              noPlanTakenSeed: 0,
            },
          },
          milliseconds: 480_000,
        },
        {
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "xhigh",
          reported: 4,
          keptFix: { A: 0, B: 2, C: 0, D: 0 },
          keptSeed: { A: 0, B: 1, C: 0, D: 0 },
          dropped: { A: 0, B: 1, C: 0, D: 0 },
          comparison: {
            alone: 1,
            shared: 2,
            missed: 1,
            planDisagreements: {
              planTakenSeed: 0,
              planTakenFix: 0,
              noPlanTakenFix: 0,
              noPlanTakenSeed: 1,
            },
          },
          milliseconds: 360_000,
        },
      ],
    },
    [betaOne]: {
      result: "sound",
      head: "a".repeat(40),
      lines: 30,
      fixedFindings: 0,
      commits: [],
      seeds: [],
      auditors: [
        {
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "xhigh",
          reported: 0,
          keptFix: { A: 0, B: 0, C: 0, D: 0 },
          keptSeed: { A: 0, B: 0, C: 0, D: 0 },
          dropped: { A: 0, B: 0, C: 0, D: 0 },
          comparison: {
            alone: 0,
            shared: 0,
            missed: 0,
            planDisagreements: {
              planTakenSeed: 0,
              planTakenFix: 0,
              noPlanTakenFix: 0,
              noPlanTakenSeed: 0,
            },
          },
          milliseconds: 240_000,
        },
        {
          assistant: "gemini",
          model: "gemini-4-neon",
          effort: "xhigh",
          reported: 0,
          keptFix: { A: 0, B: 0, C: 0, D: 0 },
          keptSeed: { A: 0, B: 0, C: 0, D: 0 },
          dropped: { A: 0, B: 0, C: 0, D: 0 },
          comparison: {
            alone: 0,
            shared: 0,
            missed: 0,
            planDisagreements: {
              planTakenSeed: 0,
              planTakenFix: 0,
              noPlanTakenFix: 0,
              noPlanTakenSeed: 0,
            },
          },
          milliseconds: 180_000,
        },
      ],
    },
  }

  await writeFileAuditRecord(context.evidenceRoot, alphaOne, records[alphaOne])
  await writeFileAuditRecord(context.evidenceRoot, betaOne, records[betaOne])
  const summary = await readFileAuditSummary(context)

  // Tier A ordinary seed appears before tier B rare seed.
  const indexA = summary.indexOf("1. **alpha-core-bug** (`A`, `ordinary`)")
  const indexB = summary.indexOf(
    "2. **cross-area-state** (`B`, `rare`, `high` harm)",
  )
  assert.ok(indexA !== -1, summary)
  assert.ok(indexB > indexA, summary)
  assert.ok(
    summary.includes(
      `- Files: \`${alphaOne}\`, \`${alphaTwo}\`, \`${gammaOne}\``,
    ),
    summary,
  )

  // Per primary area:
  // - pkg-alpha: 1 read, 0 sound, 2 fixed, 2 seeds (cross-area-state counted once for alpha despite 2 alpha files!)
  // - pkg-gamma: 0 read, 0 sound, 0 fixed, 1 seed (cross-area-state reaches gamma even with 0 read files!)
  // - pkg-beta:  1 read, 1 sound, 0 fixed, 0 seeds
  // - cover-shared never appears as a table row!
  assert.ok(summary.includes("| `pkg-alpha` | 1 | 0 | 2 | 2 |"), summary)
  assert.ok(summary.includes("| `pkg-gamma` | 0 | 0 | 0 | 1 |"), summary)
  assert.ok(summary.includes("| `pkg-beta` | 1 | 1 | 0 | 0 |"), summary)
  assert.ok(!summary.includes("cover-shared"), summary)

  // Total counts each seed once (2 total, even though area table sums to 3), with open and fixed counts,
  // followed by the per-auditor table and two-auditor capture-recapture estimate.
  assert.ok(summary.includes("- State: not tried"), summary)
  assert.ok(
    summary.includes(
      "Total: 2 files read, 1 sound, 2 findings fixed, 2 seeds (2 open, 0 fixed).",
    ),
    summary,
  )
  assert.ok(summary.includes("## Per auditor"), summary)
  assert.ok(
    summary.includes(
      "| claude claude-opus-5-5 xhigh | 2 | 2 | 3 | 0/1/0/0 | 1/1/0/0 | 0/0/0/0 | 1 | 2 | 1 | 1/0/0/0 | 12.0 / 6.0 |",
    ),
    summary,
  )
  assert.ok(
    summary.includes(
      "| gemini gemini-4-neon xhigh | 2 | 2 | 4 | 0/2/0/0 | 0/1/0/0 | 0/1/0/0 | 1 | 2 | 1 | 0/0/0/1 | 9.0 / 4.5 |",
    ),
    summary,
  )
  assert.ok(
    summary.includes(
      "Estimated faults missed by both (claude claude-opus-5-5 xhigh and gemini gemini-4-neon xhigh, 2 shared files): 0.5 (4.5 estimated total vs 4 found: 3 by claude claude-opus-5-5 xhigh, 3 by gemini gemini-4-neon xhigh, 2 by both). Assumes independent misses; a floor if both models share misses.",
    ),
    summary,
  )

  // With a tried seed (no chain kept) and a kept seed (fixed by a kept build),
  // print shows all three states, open vs fixed counts, each try's report and the per-coder table.
  const shaBase = "a".repeat(40)
  const sha1 = "b".repeat(40)
  const sha2 = "c".repeat(40)
  const shaKept = "d".repeat(40)
  const makeTry = (name: string, kept: boolean): SeedTryRecord => ({
    started: "2026-12-09T10:00:00.000Z",
    status: "finished",
    startCommit: shaBase,
    seed: {
      source: alphaOne,
      name,
      scope: "test scope",
      files: [alphaOne],
      tier: "A",
      rarity: "ordinary",
      brief: `Name: ${name}`,
    },
    chains: [
      {
        index: 1,
        coder: { assistant: "gemini", model: "gemini-4-neon", effort: "xhigh" },
        release: "gemini-4-neon",
        tag: "gbx",
        copy: `repo-edu-try-${name}-1`,
        build: {
          status: "built",
          commit: sha1,
          lines: { source: 20, test: 30 },
          sessionId: "s1",
          reason: null,
          rulingFile: null,
          milliseconds: 120_000,
        },
        series: {
          status: "finished",
          label: `commit-${sha1.slice(0, 6)}`,
          ending: "complete",
          commits: [],
          rounds: 1,
          findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
          lines: { source: 20, test: 30 },
          milliseconds: 60_000,
          reason: "Rule 2: stop.",
        },
        report: {
          seedSteps: { wrongResultGone: true, basis: "ran", trace: "Gone." },
          seriousFindings: [],
          productChoices: [],
          beyondScope: [],
          testCases: [
            {
              file: "packages/alpha/src/__tests__/one.test.ts",
              name: "handles fault",
              kind: "behaviour",
              basis: "ran",
              note: "",
            },
          ],
          untestedFixedParts: [],
        },
        keptCommits: kept ? [shaKept] : null,
      },
      {
        index: 2,
        coder: { assistant: "claude", model: "opus", effort: "xhigh" },
        release: "claude-opus-5-5",
        tag: "abx",
        copy: `repo-edu-try-${name}-2`,
        build: {
          status: "built",
          commit: sha2,
          lines: { source: 15, test: 10 },
          sessionId: "s2",
          reason: null,
          rulingFile: null,
          milliseconds: 180_000,
        },
        series: {
          status: "finished",
          label: `commit-${sha2.slice(0, 6)}`,
          ending: "complete",
          commits: [],
          rounds: 1,
          findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
          lines: { source: 15, test: 10 },
          milliseconds: 90_000,
          reason: "Rule 2: stop.",
        },
        report: {
          seedSteps: { wrongResultGone: true, basis: "read", trace: "Gone." },
          seriousFindings: [],
          productChoices: [],
          beyondScope: [],
          testCases: [],
          untestedFixedParts: [1],
        },
        keptCommits: null,
      },
    ],
    report: {
      file: "report.md",
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "xhigh",
      tag: "abx",
      milliseconds: 30_000,
      parts: [
        {
          description: "Main fault part",
          states: [
            {
              build: 1,
              afterBuild: "fixed",
              atEnd: "fixed",
              basis: "ran",
              note: "",
            },
            {
              build: 2,
              afterBuild: "fixed",
              atEnd: "fixed",
              basis: "read",
              note: "",
            },
          ],
        },
      ],
    },
  })

  // Numeric order still picks the kept try after the ninth try.
  await writeSeedTryRecord(
    seedTryFolder(context.evidenceRoot, "alpha-core-bug", 9),
    makeTry("alpha-core-bug", false),
  )
  await writeSeedTryRecord(
    seedTryFolder(context.evidenceRoot, "alpha-core-bug", 10),
    makeTry("alpha-core-bug", true),
  )
  await writeSeedTryRecord(
    seedTryFolder(context.evidenceRoot, "cross-area-state", 1),
    makeTry("cross-area-state", false),
  )

  const withTries = await readFileAuditSummary(context)
  const open = await readFileAuditSummary(context, {
    mode: "seeds",
    all: false,
  })
  assert.match(open, /1\. \*\*cross-area-state\*\*/)
  assert.match(open, /tried with no chain kept/)
  assert.match(open, /Showing 1 of 1 open seed\.$/)
  assert.doesNotMatch(open, /alpha-core-bug|## Tries|## Per /)
  const all = await readFileAuditSummary(context, { mode: "seeds", all: true })
  assert.match(all, /fixed by a kept build/)
  assert.doesNotMatch(all, /## Tries|## Per /)
  assert.ok(
    withTries.includes(
      `- Round files: \`${fileAuditFolder(context.evidenceRoot, alphaOne)}\``,
    ),
    withTries,
  )
  assert.ok(
    withTries.includes(
      "- State: fixed by a kept build (chain 1: gemini gemini-4-neon xhigh, 1 commit)",
    ),
    withTries,
  )
  assert.ok(withTries.includes("- State: tried with no chain kept"), withTries)
  assert.ok(
    withTries.includes(
      "Total: 2 files read, 1 sound, 2 findings fixed, 2 seeds (1 open, 1 fixed).",
    ),
    withTries,
  )
  assert.ok(withTries.includes("## Tries"), withTries)
  assert.ok(
    withTries.includes("### Seed try report: alpha-core-bug"),
    withTries,
  )
  assert.ok(
    withTries.includes("### Seed try report: cross-area-state"),
    withTries,
  )
  assert.ok(withTries.includes("## Per coder"), withTries)
  assert.ok(
    withTries.includes(
      "| gemini gemini-4-neon xhigh | 2 | 2 | 1 | 1.0 | 0/0/0/0 | 2/2 -> 2/2 | 0 | 2/0/0/0/0 | 2.0 / 1.0 |",
    ),
    withTries,
  )
  assert.ok(
    withTries.includes(
      "| claude claude-opus-5-5 xhigh | 2 | 2 | 0 | 1.0 | 0/0/0/0 | 2/2 -> 2/2 | 0 | 0/0/0/0/0 | 3.0 / 1.5 |",
    ),
    withTries,
  )
})

test("readFileAuditSummary matches stored tries by both seed name and source file", async (t) => {
  const alphaOne = "packages/alpha/src/one.ts"
  const betaOne = "packages/beta/src/one.ts"
  const context = await dueFixture(t, {
    [alphaOne]: "export const a1 = 1\n",
    [betaOne]: "export const b1 = 1\n",
  })
  const shaBase = "a".repeat(40)
  const sha1 = "b".repeat(40)
  const shaKept = "d".repeat(40)

  const records: FileAuditRecords = {
    [alphaOne]: {
      result: "findings",
      head: shaBase,
      lines: 20,
      fixedFindings: 0,
      commits: [],
      seeds: [
        {
          name: "shared-seed-name",
          scope: "alpha ownership bug",
          files: [alphaOne],
          tier: "B",
          rarity: "rare",
          harm: "high",
        },
      ],
      auditors: [
        {
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "xhigh",
          reported: 1,
          keptFix: { A: 0, B: 0, C: 0, D: 0 },
          keptSeed: { A: 0, B: 1, C: 0, D: 0 },
          dropped: { A: 0, B: 0, C: 0, D: 0 },
          milliseconds: 60_000,
        },
      ],
    },
    [betaOne]: {
      result: "findings",
      head: shaBase,
      lines: 25,
      fixedFindings: 0,
      commits: [],
      seeds: [
        {
          name: "shared-seed-name",
          scope: "beta ownership bug",
          files: [betaOne],
          tier: "B",
          rarity: "rare",
          harm: "high",
        },
      ],
      auditors: [
        {
          assistant: "claude",
          model: "claude-opus-5-5",
          effort: "xhigh",
          reported: 1,
          keptFix: { A: 0, B: 0, C: 0, D: 0 },
          keptSeed: { A: 0, B: 1, C: 0, D: 0 },
          dropped: { A: 0, B: 0, C: 0, D: 0 },
          milliseconds: 60_000,
        },
      ],
    },
  }

  const alphaTry: SeedTryRecord = {
    started: "2026-12-09T10:00:00.000Z",
    status: "finished",
    startCommit: shaBase,
    seed: {
      source: alphaOne,
      name: "shared-seed-name",
      scope: "alpha ownership bug",
      files: [alphaOne],
      tier: "B",
      rarity: "rare",
      harm: "high",
      brief: "Name: shared-seed-name",
    },
    chains: [
      {
        index: 1,
        coder: { assistant: "gemini", model: "gemini-4-neon", effort: "xhigh" },
        release: "gemini-4-neon",
        tag: "gbx",
        copy: "repo-edu-try-shared-seed-name-1",
        build: {
          status: "built",
          commit: sha1,
          lines: { source: 10, test: 20 },
          sessionId: "s1",
          reason: null,
          rulingFile: null,
          milliseconds: 60_000,
        },
        series: {
          status: "finished",
          label: `commit-${sha1.slice(0, 6)}`,
          ending: "complete",
          commits: [],
          rounds: 1,
          findingsByRound: [{ round: 1, kept: { A: 0, B: 0, C: 0, D: 0 } }],
          lines: { source: 10, test: 20 },
          milliseconds: 30_000,
          reason: "Rule 2: stop.",
        },
        report: {
          seedSteps: { wrongResultGone: true, basis: "ran", trace: "Gone." },
          seriousFindings: [],
          productChoices: [],
          beyondScope: [],
          testCases: [],
          untestedFixedParts: [],
        },
        keptCommits: [shaKept],
      },
    ],
    report: {
      file: "report.md",
      assistant: "claude",
      model: "claude-opus-5-5",
      effort: "xhigh",
      tag: "abx",
      milliseconds: 10_000,
      parts: [
        {
          description: "Main fault part",
          states: [
            {
              build: 1,
              afterBuild: "fixed",
              atEnd: "fixed",
              basis: "ran",
              note: "",
            },
          ],
        },
      ],
    },
  }

  await writeFileAuditRecord(context.evidenceRoot, alphaOne, records[alphaOne])
  await writeFileAuditRecord(context.evidenceRoot, betaOne, records[betaOne])
  await writeSeedTryRecord(
    seedTryFolder(context.evidenceRoot, "shared-seed-name", 1),
    alphaTry,
  )
  const summary = await readFileAuditSummary(context)
  const open = await readFileAuditSummary(context, {
    mode: "seeds",
    all: false,
  })
  assert.match(open, /beta ownership bug/)
  assert.doesNotMatch(open, /alpha ownership bug/)

  const alphaEntry = summary.indexOf("1. **shared-seed-name**")
  const betaEntry = summary.indexOf("2. **shared-seed-name**")
  assert.ok(alphaEntry !== -1 && betaEntry > alphaEntry, summary)
  const alphaBlock = summary.slice(alphaEntry, betaEntry)
  const betaBlock = summary.slice(
    betaEntry,
    summary.indexOf("## Per primary area"),
  )
  assert.ok(alphaBlock.includes(`- Files: \`${alphaOne}\``), alphaBlock)
  assert.ok(
    alphaBlock.includes(
      "- State: fixed by a kept build (chain 1: gemini gemini-4-neon xhigh, 1 commit)",
    ),
    alphaBlock,
  )
  assert.ok(betaBlock.includes(`- Files: \`${betaOne}\``), betaBlock)
  assert.ok(betaBlock.includes("- State: not tried"), betaBlock)
  assert.ok(
    summary.includes(
      "Total: 2 files read, 0 sound, 0 findings fixed, 2 seeds (1 open, 1 fixed).",
    ),
    summary,
  )
})

test("readFileAuditSummary shows finding titles, round folder paths and report pointers from finished rounds", async (t) => {
  const alphaOne = "packages/alpha/src/one.ts"
  const betaOne = "packages/beta/src/one.ts"
  const gammaOne = "packages/gamma/src/one.ts"
  const context = await dueFixture(t, {
    [alphaOne]: "export const a1 = 1\n",
    [betaOne]: "export const b1 = 1\n",
    [gammaOne]: "export const g1 = 1\n",
  })

  const sha = "a".repeat(40)
  const alphaLabel = fileAuditLabel(alphaOne)
  const betaLabel = fileAuditLabel(betaOne)
  const claude = {
    assistant: "claude" as const,
    model: "claude-opus-5-5",
    effort: "xhigh" as const,
  }
  const gemini = {
    assistant: "gemini" as const,
    model: "gemini-4-neon",
    effort: "xhigh" as const,
  }
  const codex = {
    assistant: "codex" as const,
    model: "gpt-6.2-astra",
    effort: "xhigh" as const,
  }
  const alphaLocation = {
    kind: "repo-edu" as const,
    area: "pkg-alpha",
    covers: [],
  }
  const betaLocation = {
    kind: "repo-edu" as const,
    area: "pkg-beta",
    covers: [],
  }
  const seatOf = (entry: {
    readonly model: string
    readonly effort: "xhigh"
  }) => ({
    model: entry.model,
    effort: entry.effort,
  })

  await writeFileAuditRecord(context.evidenceRoot, alphaOne, {
    result: "findings",
    head: sha,
    lines: 40,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "alpha-shared-seed",
        scope: "Shared state between alpha modules.",
        files: [alphaOne],
        tier: "A",
        rarity: "ordinary",
      },
      {
        name: "alpha-solo-seed",
        scope: "Connection handling in alpha.",
        files: [alphaOne],
        tier: "B",
        rarity: "rare",
        harm: "low",
      },
    ],
    auditors: [
      {
        ...gemini,
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 1, B: 0, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 0,
          shared: 1,
          missed: 1,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
        milliseconds: 60_000,
      },
      {
        ...codex,
        reported: 2,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 1, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        comparison: {
          alone: 1,
          shared: 1,
          missed: 0,
          planDisagreements: {
            planTakenSeed: 0,
            planTakenFix: 0,
            noPlanTakenFix: 0,
            noPlanTakenSeed: 0,
          },
        },
        milliseconds: 60_000,
      },
    ],
  })

  writeRoundEntries(
    join(
      fileAuditFolder(context.evidenceRoot, alphaOne),
      roundDataFilename(alphaLabel, "file"),
    ),
    [
      {
        target: alphaLabel,
        round: 1,
        tag: "gbx",
        started: "2026-12-10T17:24:55.948Z",
        status: "finished",
        settings: { vetters: [codex, claude], fix: gemini },
        auditor: { ...gemini, chosenBy: "settings", seat: seatOf(gemini) },
        phases: [],
        reports: {
          audit: true,
          vets: ["otx", "abx"],
          rebut: true,
          rule: false,
        },
        commits: [],
        findings: [
          {
            number: 1,
            title: "Shared state ownership breaks across tabs",
            tier: "A",
            reach: "end-user",
            rarity: "ordinary",
            seed: {
              name: "alpha-shared-seed",
              scope: "Shared state between alpha modules.",
              files: [alphaOne],
            },
            growthPattern: "none",
            location: alphaLocation,
            reviews: [
              { vet: "otx", verdict: "accept", answer: null },
              { vet: "abx", verdict: "accept", answer: null },
            ],
            outcome: null,
            finalTier: null,
            finalReach: null,
            finalRarity: null,
          },
        ],
        judge: null,
        source: alphaOne,
        judgedRepos: ["repo-edu"],
        auditorIndex: 1,
        knownSeeds: [],
      },
      {
        target: alphaLabel,
        round: 1,
        tag: "otx",
        started: "2026-12-10T17:24:55.948Z",
        status: "finished",
        settings: { vetters: [gemini, claude], fix: gemini },
        auditor: { ...codex, chosenBy: "settings", seat: seatOf(codex) },
        phases: [],
        reports: {
          audit: true,
          vets: ["gbx", "abx"],
          rebut: true,
          rule: false,
        },
        commits: [],
        findings: [
          {
            number: 1,
            title: "B — Connection loss hides loaded questions",
            tier: "B",
            reach: "end-user",
            rarity: "rare",
            harm: "low",
            seed: {
              name: "alpha-solo-seed",
              scope: "Connection handling in alpha.",
              files: [alphaOne],
            },
            growthPattern: "none",
            location: alphaLocation,
            reviews: [
              { vet: "gbx", verdict: "revise", answer: "agree" },
              { vet: "abx", verdict: "accept", answer: null },
            ],
            outcome: null,
            finalTier: null,
            finalReach: null,
            finalRarity: null,
          },
          {
            number: 2,
            title: "A — Shared state across alpha",
            tier: "A",
            reach: "end-user",
            rarity: "ordinary",
            seed: {
              name: "alpha-shared-seed",
              scope: "Shared state between alpha modules.",
              files: [alphaOne],
            },
            growthPattern: "none",
            location: alphaLocation,
            reviews: [
              { vet: "gbx", verdict: "accept", answer: null },
              { vet: "abx", verdict: "accept", answer: null },
            ],
            outcome: null,
            finalTier: null,
            finalReach: null,
            finalRarity: null,
          },
        ],
        judge: null,
        source: alphaOne,
        judgedRepos: ["repo-edu"],
        auditorIndex: 2,
        knownSeeds: [],
      },
      {
        entryKind: "merge",
        target: alphaLabel,
        round: 1,
        tag: "abx",
        started: "2026-12-10T17:24:55.948Z",
        status: "finished",
        source: alphaOne,
        judgedRepos: ["repo-edu"],
        settings: { merger: claude, fix: gemini },
        merger: claude,
        phases: [],
        reports: { merge: true },
        groups: [
          {
            number: 1,
            sources: [
              { auditor: 1, finding: 1 },
              { auditor: 2, finding: 2 },
            ],
            chosen: { auditor: 1, finding: 1 },
            reason: "Both findings name the same shared alpha state.",
          },
          {
            number: 2,
            sources: [{ auditor: 2, finding: 1 }],
            chosen: { auditor: 2, finding: 1 },
          },
        ],
        findings: [
          {
            number: 1,
            title: "Shared state ownership breaks across tabs",
            tier: "A",
            reach: "end-user",
            rarity: "ordinary",
            seed: {
              name: "alpha-shared-seed",
              scope: "Shared state between alpha modules.",
              files: [alphaOne],
            },
            growthPattern: "none",
            location: alphaLocation,
            reviews: [],
            outcome: "seed",
            finalTier: null,
            finalReach: null,
            finalRarity: null,
          },
          {
            number: 2,
            title: "B — Connection loss hides loaded questions",
            tier: "B",
            reach: "end-user",
            rarity: "rare",
            harm: "low",
            seed: {
              name: "alpha-solo-seed",
              scope: "Connection handling in alpha.",
              files: [alphaOne],
            },
            growthPattern: "none",
            location: alphaLocation,
            reviews: [],
            outcome: "seed",
            finalTier: null,
            finalReach: null,
            finalRarity: null,
          },
        ],
        commits: [],
        judge: null,
      },
    ],
  )

  await writeFileAuditRecord(context.evidenceRoot, betaOne, {
    result: "findings",
    head: sha,
    lines: 25,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "beta-single-seed",
        scope: "Summary count in beta.",
        files: [betaOne],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      {
        ...claude,
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })

  const betaRoundPath = join(
    fileAuditFolder(context.evidenceRoot, betaOne),
    roundDataFilename(betaLabel, "file"),
  )
  writeRoundData(betaRoundPath, {
    target: betaLabel,
    round: 1,
    tag: "abx",
    started: "2026-12-10T17:24:55.948Z",
    status: "finished",
    settings: { vetters: [gemini], fix: gemini },
    auditor: { ...claude, chosenBy: "settings", seat: seatOf(claude) },
    phases: [],
    reports: { audit: true, vets: ["gbx"], rebut: true, rule: false },
    commits: [],
    findings: [
      {
        number: 1,
        title: "A shorter replacement keeps stale count",
        tier: "B",
        reach: "end-user",
        rarity: "ordinary",
        seed: {
          name: "beta-single-seed",
          scope: "Summary count in beta.",
          files: [betaOne],
        },
        growthPattern: "none",
        location: betaLocation,
        reviews: [{ vet: "gbx", verdict: "revise", answer: "agree" }],
        outcome: "seed",
        finalTier: null,
        finalReach: null,
        finalRarity: null,
      },
    ],
    judge: null,
    source: betaOne,
    judgedRepos: ["repo-edu"],
    knownSeeds: [],
  })
  // Newer stopped re-read must not shadow the finished round behind records.json.
  writeRoundData(betaRoundPath, {
    target: betaLabel,
    round: 2,
    tag: "gbx",
    started: "2026-12-11T10:00:00.000Z",
    status: "failed",
    settings: { vetters: [claude], fix: gemini },
    auditor: { ...gemini, chosenBy: "settings", seat: seatOf(gemini) },
    phases: [],
    commits: [],
    findings: [],
    judge: null,
    source: betaOne,
    judgedRepos: ["repo-edu"],
    knownSeeds: [],
  })

  await writeFileAuditRecord(context.evidenceRoot, gammaOne, {
    result: "findings",
    head: sha,
    lines: 18,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "gamma-missing-rounds",
        scope: "Missing round data fallback.",
        files: [gammaOne],
        tier: "B",
        rarity: "very-rare",
        harm: "medium",
      },
    ],
    auditors: [
      {
        ...claude,
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })

  const summary = await readFileAuditSummary(context)
  const first = await readFileAuditSummary(context, {
    mode: "seeds",
    all: false,
    count: 1,
  })
  assert.equal(
    first,
    `${summary.split("2. **beta-single-seed**")[0]}\nShowing 1 of 4 open seeds.`,
  )
  const blockBetween = (startHeading: string, endHeading: string) => {
    const start = summary.indexOf(startHeading)
    const end = summary.indexOf(endHeading, start)
    assert.ok(start !== -1 && end > start, summary)
    return summary.slice(start, end)
  }

  const sharedBlock = blockBetween(
    "1. **alpha-shared-seed**",
    "2. **beta-single-seed**",
  )
  assert.ok(
    sharedBlock.includes(
      "   - Finding: Shared state ownership breaks across tabs",
    ),
    sharedBlock,
  )
  assert.ok(
    sharedBlock.includes(
      `   - Round files: \`${fileAuditFolder(context.evidenceRoot, alphaOne)}\` (round 1)`,
    ),
    sharedBlock,
  )
  assert.ok(
    sharedBlock.includes(
      `     - Merge #1: \`${alphaLabel}-01-5-merge.abx.md\``,
    ),
    sharedBlock,
  )
  assert.ok(
    sharedBlock.includes(
      `     - Audit 1 #1: \`${alphaLabel}-01-2-audit-1.gbx.md\` (vets: \`${alphaLabel}-01-3-vet-1.otx.md\`, \`${alphaLabel}-01-3-vet-1.abx.md\`)`,
    ),
    sharedBlock,
  )
  assert.ok(
    sharedBlock.includes(
      `     - Audit 2 #2: \`${alphaLabel}-01-2-audit-2.otx.md\` (vets: \`${alphaLabel}-01-3-vet-2.gbx.md\`, \`${alphaLabel}-01-3-vet-2.abx.md\`)`,
    ),
    sharedBlock,
  )
  assert.ok(!sharedBlock.includes("rebut:"), sharedBlock)

  const betaBlock = blockBetween(
    "2. **beta-single-seed**",
    "3. **alpha-solo-seed**",
  )
  assert.ok(
    betaBlock.includes("   - Finding: A shorter replacement keeps stale count"),
    betaBlock,
  )
  assert.ok(
    betaBlock.includes(
      `   - Round files: \`${fileAuditFolder(context.evidenceRoot, betaOne)}\` (round 1)`,
    ),
    betaBlock,
  )
  assert.ok(
    betaBlock.includes(
      `     - Audit #1: \`${betaLabel}-01-2-audit.abx.md\` (vet: \`${betaLabel}-01-3-vet.gbx.md\`; rebut: \`${betaLabel}-01-4-rebut.abx.md\`)`,
    ),
    betaBlock,
  )
  assert.ok(!betaBlock.includes("(round 2)"), betaBlock)

  const soloBlock = blockBetween(
    "3. **alpha-solo-seed**",
    "4. **gamma-missing-rounds**",
  )
  assert.ok(
    soloBlock.includes("   - Finding: Connection loss hides loaded questions"),
    soloBlock,
  )
  assert.ok(
    soloBlock.includes(`     - Merge #2: \`${alphaLabel}-01-5-merge.abx.md\``),
    soloBlock,
  )
  assert.ok(
    soloBlock.includes(
      `     - Audit 2 #1: \`${alphaLabel}-01-2-audit-2.otx.md\` (vets: \`${alphaLabel}-01-3-vet-2.gbx.md\`, \`${alphaLabel}-01-3-vet-2.abx.md\`; rebut: \`${alphaLabel}-01-4-rebut-2.otx.md\`)`,
    ),
    soloBlock,
  )
  assert.ok(!soloBlock.includes("Audit 1"), soloBlock)

  const gammaBlock = blockBetween(
    "4. **gamma-missing-rounds**",
    "## Per primary area",
  )
  assert.ok(
    gammaBlock.includes(
      `   - Round files: \`${fileAuditFolder(context.evidenceRoot, gammaOne)}\``,
    ),
    gammaBlock,
  )
  assert.ok(!gammaBlock.includes("- Finding:"), gammaBlock)
  assert.ok(!gammaBlock.includes("(round"), gammaBlock)
})

test("readFileAuditSummary skips failed merges when resolving seed details and selectDueFileAuditFiles prioritizes failed-merge rounds", async (t) => {
  const alphaOne = "packages/alpha/src/one.ts"
  const betaOne = "packages/beta/src/one.ts"
  const context = await dueFixture(t, {
    [alphaOne]: "export const a = 1\n",
    [betaOne]: "export const b = 1\n",
  })
  const alphaLabel = fileAuditLabel(alphaOne)
  const betaLabel = fileAuditLabel(betaOne)
  const claude = {
    assistant: "claude" as const,
    model: "claude-opus-5",
    effort: "xhigh",
  }
  const gemini = {
    assistant: "gemini" as const,
    model: "gemini-4-neon",
    effort: "xhigh",
  }
  const location = {
    kind: "repo-edu" as const,
    area: "pkg-alpha",
    covers: [],
  }

  // Alpha finished round 1 with a single-auditor seed, then round 2 failed during merge.
  await writeFileAuditRecord(context.evidenceRoot, alphaOne, {
    result: "findings",
    head: "a".repeat(40),
    lines: 100,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name: "alpha-seed",
        scope: "Alpha ownership.",
        files: [alphaOne],
        tier: "B",
        rarity: "ordinary",
      },
    ],
    auditors: [
      {
        ...claude,
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })
  const alphaDataPath = join(
    fileAuditFolder(context.evidenceRoot, alphaOne),
    roundDataFilename(alphaLabel, "file"),
  )
  writeRoundEntries(alphaDataPath, [
    {
      target: alphaLabel,
      round: 1,
      tag: "abx",
      started: "2026-12-10T10:00:00.000Z",
      status: "finished",
      settings: { vetters: [gemini], fix: claude },
      auditor: { ...claude, chosenBy: "settings" },
      phases: [],
      reports: { audit: true, vets: ["gbx"], rebut: false, rule: false },
      commits: [],
      findings: [
        {
          number: 1,
          title: "Alpha seed finding",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          seed: {
            name: "alpha-seed",
            scope: "Alpha ownership.",
            files: [alphaOne],
          },
          growthPattern: "none",
          location,
          reviews: [{ vet: "gbx", verdict: "accept", answer: null }],
          outcome: "seed",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
      judge: null,
      source: alphaOne,
      judgedRepos: ["repo-edu"],
    },
  ])
  writeRoundEntries(alphaDataPath, [
    {
      target: alphaLabel,
      round: 2,
      tag: "abx",
      started: "2026-12-10T11:00:00.000Z",
      status: "failed",
      settings: { vetters: [gemini], fix: claude },
      auditor: { ...claude, chosenBy: "settings" },
      phases: [],
      reports: { audit: true, vets: ["gbx"], rebut: false, rule: false },
      commits: [],
      findings: [
        {
          number: 1,
          title: "Unmerged finding 1",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          complexity: "low",
          growthPattern: "none",
          location,
          reviews: [{ vet: "gbx", verdict: "accept", answer: null }],
          outcome: null,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
      judge: null,
      source: alphaOne,
      judgedRepos: ["repo-edu"],
      auditorIndex: 1,
    },
    {
      target: alphaLabel,
      round: 2,
      tag: "gbx",
      started: "2026-12-10T11:00:00.000Z",
      status: "failed",
      settings: { vetters: [claude], fix: claude },
      auditor: { ...gemini, chosenBy: "settings" },
      phases: [],
      reports: { audit: true, vets: ["abx"], rebut: false, rule: false },
      commits: [],
      findings: [
        {
          number: 1,
          title: "Unmerged finding 2",
          tier: "B",
          reach: "end-user",
          rarity: "ordinary",
          complexity: "low",
          growthPattern: "none",
          location,
          reviews: [{ vet: "abx", verdict: "accept", answer: null }],
          outcome: null,
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
      ],
      judge: null,
      source: alphaOne,
      judgedRepos: ["repo-edu"],
      auditorIndex: 2,
    },
    {
      entryKind: "merge",
      target: alphaLabel,
      round: 2,
      tag: "abx",
      started: "2026-12-10T11:00:00.000Z",
      status: "failed",
      source: alphaOne,
      judgedRepos: ["repo-edu"],
      settings: { merger: claude, fix: claude },
      merger: claude,
      phases: [],
      reports: { merge: false },
      groups: [],
      findings: [],
      commits: [],
      judge: null,
    },
  ])

  const summary = await readFileAuditSummary(context)
  assert.ok(summary.includes("   - Finding: Alpha seed finding"), summary)
  assert.ok(summary.includes("(round 1)"), summary)
  assert.ok(!summary.includes("Merge #"), summary)

  // Beta has no record yet and round 1 ended with a failed merge: selectDueFileAuditFiles marks it continuing.
  const betaDataPath = join(
    fileAuditFolder(context.evidenceRoot, betaOne),
    roundDataFilename(betaLabel, "file"),
  )
  writeRoundEntries(betaDataPath, [
    {
      target: betaLabel,
      round: 1,
      tag: "abx",
      started: "2026-12-10T12:00:00.000Z",
      status: "failed",
      settings: { vetters: [gemini], fix: claude },
      auditor: { ...claude, chosenBy: "settings" },
      phases: [],
      reports: { audit: true, vets: ["gbx"], rebut: false, rule: false },
      commits: [],
      findings: [],
      judge: null,
      source: betaOne,
      judgedRepos: ["repo-edu"],
      auditorIndex: 1,
    },
    {
      target: betaLabel,
      round: 1,
      tag: "gbx",
      started: "2026-12-10T12:00:00.000Z",
      status: "failed",
      settings: { vetters: [claude], fix: claude },
      auditor: { ...gemini, chosenBy: "settings" },
      phases: [],
      reports: { audit: true, vets: ["abx"], rebut: false, rule: false },
      commits: [],
      findings: [],
      judge: null,
      source: betaOne,
      judgedRepos: ["repo-edu"],
      auditorIndex: 2,
    },
    {
      entryKind: "merge",
      target: betaLabel,
      round: 1,
      tag: "abx",
      started: "2026-12-10T12:00:00.000Z",
      status: "failed",
      source: betaOne,
      judgedRepos: ["repo-edu"],
      settings: { merger: claude, fix: claude },
      merger: claude,
      phases: [],
      reports: { merge: false },
      groups: [],
      findings: [],
      commits: [],
      judge: null,
    },
  ])
  const due = await selectDueFileAuditFiles(context.evidenceRoot, [
    {
      path: betaOne,
      primaryArea: "pkg-beta",
      lines: 20,
      coordinator: false,
      place: 1,
    },
  ])
  assert.equal(due.length, 1)
  assert.equal(due[0]?.continuing, true)
})
