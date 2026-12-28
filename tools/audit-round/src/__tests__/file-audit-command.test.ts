import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { type TestContext, test } from "node:test"
import { execa } from "execa"
import {
  type FileAuditRecord,
  readFileAuditRecords,
  writeFileAuditRecord,
} from "../file-audit-records.js"
import { fileAuditFolder, fileAuditLabel } from "../file-target.js"
import { readFileAuditRoundData } from "../round-data-files.js"
import { runCommand, testSettings } from "./configured-runner.js"
import {
  evidencePending,
  evidenceSubjects,
  finishedFix,
  phaseStream,
} from "./helpers.js"
import { auditFixture, roundFixture, vetFixture } from "./round-fixture.js"
import { linesOf, withoutRunTime, writeSources } from "./split-next-fixture.js"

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
      id: "cover-shared",
      name: "Shared cover",
      kind: "cover" as const,
      members: [
        { type: "pattern" as const, path: "^packages/alpha/src/cover-" },
        { type: "pattern" as const, path: "^packages/beta/src/cover-" },
      ],
    },
  ],
}

async function fileAuditCliFixture(
  t: TestContext,
  files: Readonly<Record<string, string>>,
) {
  const f = await roundFixture(
    t,
    "claude",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    true,
    true,
  )
  await writeFile(
    join(f.repoRoot, "tsconfig.base.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext" } }),
  )
  await writeFile(
    join(f.repoRoot, "tools/architecture-check/src/area-model.json"),
    JSON.stringify(testAreaModel, null, 2),
  )
  if (Object.keys(files).length > 0) await writeSources(f.repoRoot, files)
  const command = (args: readonly string[], settings = testSettings) =>
    runCommand(["file-audit", ...args], f.runtime, {
      ...f.options,
      settings,
    })
  const phase = (name: string) => f.phases[name] as Record<string, unknown>
  return { f, command, phase }
}

test("file-audit help covers all forms, due rules and caveats within 88 columns", async (t) => {
  const { f, command } = await fileAuditCliFixture(t, {})
  const helpFrom = async (args: readonly string[]) => {
    const before = f.visible.length
    assert.equal(await command(args), 0, f.errors.join("\n"))
    return f.visible.slice(before).join("\n")
  }
  const overview = await helpFrom(["--help"])
  assert.equal(await helpFrom([]), overview)
  for (const form of [
    "file-audit run <source>",
    "file-audit run next [n] [--area <area>]",
    "file-audit build <seed>",
    "file-audit build next [n]",
    "file-audit keep <seed> <coder>",
    "file-audit pass <seed>",
    "file-audit fixed <seed> <commit>...",
    "file-audit print next [n] [--area <area>]",
    "file-audit print areas",
    "file-audit print pending",
    "file-audit print seeds [n] [--all]",
    "file-audit print",
  ]) {
    assert.ok(overview.includes(form), form)
  }
  assert.ok(overview.includes("plan-evidence/file-audits/<source>/"))
  assert.ok(overview.includes("plan-evidence/file-audits/records.json"))
  assert.ok(
    overview.includes("plan-evidence/file-audits/tries/<seed>/try-<n>/"),
  )
  assert.ok(overview.includes("After a file audit:"))
  assert.ok(overview.includes("audit-round round-commits <commit>"))
  assert.doesNotMatch(overview, /Commands:/)
  assert.doesNotMatch(overview, /Run audit-round file-audit -h/)

  const runHelp = await helpFrom(["run", "--help"])
  assert.ok(
    runHelp.startsWith(
      "Usage: audit-round file-audit run [options] <source>\n       audit-round file-audit run [options] next [n] [--area <area>]\n\n",
    ),
    runHelp,
  )
  assert.match(runHelp, /--area <area>/)
  assert.match(runHelp, /-v, --verbose/)
  assert.match(runHelp, /--plain/)
  assert.match(runHelp, /Run audit-round file-audit -h/)

  const buildHelp = await helpFrom(["build", "--help"])
  assert.ok(
    buildHelp.startsWith(
      "Usage: audit-round file-audit build [options] <seed>\n       audit-round file-audit build [options] next [n]\n\n",
    ),
    buildHelp,
  )
  assert.match(buildHelp, /-v, --verbose/)
  assert.match(buildHelp, /--plain/)
  assert.doesNotMatch(buildHelp, /^Arguments:/m)
  assert.match(buildHelp, /Run audit-round file-audit -h/)

  const keepHelp = await helpFrom(["keep", "--help"])
  assert.ok(
    keepHelp.startsWith(
      "Usage: audit-round file-audit keep <seed> <coder>\n\n",
    ),
    keepHelp,
  )
  assert.doesNotMatch(keepHelp, /--verbose/)
  assert.doesNotMatch(keepHelp, /--plain/)
  assert.match(keepHelp, /Run audit-round file-audit -h/)

  const passHelp = await helpFrom(["pass", "--help"])
  assert.ok(
    passHelp.startsWith("Usage: audit-round file-audit pass <seed>\n\n"),
  )
  assert.doesNotMatch(passHelp, /--verbose|--plain/)

  const fixedHelp = await helpFrom(["fixed", "--help"])
  assert.ok(
    fixedHelp.startsWith(
      "Usage: audit-round file-audit fixed <seed> <commit>...\n\n",
    ),
    fixedHelp,
  )
  assert.doesNotMatch(fixedHelp, /--verbose/)
  assert.doesNotMatch(fixedHelp, /--plain/)
  assert.match(fixedHelp, /Run audit-round file-audit -h/)

  const printHelp = await helpFrom(["print", "--help"])
  assert.ok(
    printHelp.startsWith(
      "Usage: audit-round file-audit print next [n] [--area <area>]\n       audit-round file-audit print areas\n       audit-round file-audit print pending\n       audit-round file-audit print seeds [n] [--all]\n       audit-round file-audit print\n\n",
    ),
    printHelp,
  )
  assert.match(printHelp, /--area <area>/)
  assert.match(printHelp, /--all includes fixed seeds/)
  assert.doesNotMatch(printHelp, /--verbose/)
  assert.doesNotMatch(printHelp, /--plain/)
  assert.match(printHelp, /Run audit-round file-audit -h/)
  assert.ok(
    [overview, runHelp, buildHelp, keepHelp, passHelp, fixedHelp, printHelp]
      .join("\n")
      .split("\n")
      .every((line) => line.length <= 88),
  )
})

test("file-audit print forms start no assistant, look up no release and commit nothing", async (t) => {
  const alphaCoord = "packages/alpha/src/coord.ts"
  const alphaLeaf = "packages/alpha/src/leaf.ts"
  const betaOne = "packages/beta/src/one.ts"
  const { f, command } = await fileAuditCliFixture(t, {
    [alphaLeaf]: linesOf(20),
    [alphaCoord]: `import { v0 } from "./leaf.js"\nexport const sum = v0\n${linesOf(10, "export const c")}`,
    [betaOne]: linesOf(15),
  })
  await writeFile(
    join(f.roundRoot, "pending-hand-run.md"),
    "Uncommitted hand-run note\n",
  )

  assert.equal(await command(["print"]), 0, f.errors.join("\n"))
  assert.equal(f.visible.at(-1), "No file audits have been recorded yet.")
  assert.equal(await command(["print", "seeds"]), 0, f.errors.join("\n"))
  assert.equal(f.visible.at(-1), "No open seeds.")
  assert.equal(
    await command(["print", "seeds", "--all"]),
    0,
    f.errors.join("\n"),
  )
  assert.equal(f.visible.at(-1), "No seeds recorded.")
  assert.equal(await command(["print", "pending"]), 0, f.errors.join("\n"))
  assert.equal(f.visible.at(-1), "No pending keep decisions.")

  assert.equal(await command(["print", "next", "3"]), 0, f.errors.join("\n"))
  const lines = (f.visible.at(-1) ?? "").split("\n")
  assert.equal(lines.length, 3)
  assert.match(
    lines[0],
    /^packages\/beta\/src\/one\.ts\s+pkg-beta\s+other\s+15 lines$/,
  )
  assert.match(
    lines[1],
    /^packages\/alpha\/src\/coord\.ts\s+pkg-alpha\s+coordinator\s+12 lines$/,
  )
  assert.match(
    lines[2],
    /^packages\/alpha\/src\/leaf\.ts\s+pkg-alpha\s+other\s+20 lines$/,
  )

  assert.equal(
    await command(["print", "next", "5", "--area", "pkg-alpha"]),
    0,
    f.errors.join("\n"),
  )
  const alphaLines = (f.visible.at(-1) ?? "").split("\n")
  assert.equal(alphaLines.length, 2)
  assert.ok(alphaLines[0].startsWith(alphaCoord))
  assert.ok(alphaLines[1].startsWith(alphaLeaf))

  const settings = structuredClone(testSettings)
  settings.fileAudit.excludedAreas = ["pkg-b*"]
  assert.equal(await command(["print", "areas"], settings), 0)
  assert.equal(f.visible.at(-1), "cover-shared\npkg-alpha\npkg-beta")
  assert.equal(
    await command(["print", "next", "3", "--area", "pkg-*"], settings),
    0,
  )
  assert.deepEqual(f.visible.at(-1)?.split("\n"), alphaLines)

  // Unknown area exits 2 without starting assistants or committing evidence.
  assert.equal(await command(["print", "next", "--area", "nope"]), 2)
  assert.match(f.errors.at(-1) ?? "", /Unknown area "nope"/)
  assert.equal(await command(["print", "next", "--area", "pkg-*-a"]), 2)
  assert.match(f.errors.at(-1) ?? "", /Unknown area "pkg-\*-a" in --area/)
  settings.fileAudit.excludedAreas = ["no-such-*"]
  assert.equal(await command(["print", "next"], settings), 2)
  assert.match(
    f.errors.at(-1) ?? "",
    /Unknown area "no-such-\*" in fileAudit\.excludedAreas/,
  )

  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  assert.equal(f.releaseLookup.mock.callCount(), 0)
  assert.deepEqual(await evidenceSubjects(f.evidenceRoot), [])
  assert.ok(
    (await evidencePending(f.evidenceRoot)).some((line) =>
      line.endsWith("pending-hand-run.md"),
    ),
  )
})

test("file-audit print seeds limits the ranked list after filtering fixed seeds", async (t) => {
  const source = "packages/alpha/src/one.ts"
  const { f, command } = await fileAuditCliFixture(t, {})
  const seed = {
    scope: "Alpha ownership",
    files: [source],
    rarity: "ordinary" as const,
  }
  await writeFileAuditRecord(f.evidenceRoot, source, {
    result: "findings",
    head: "a".repeat(40),
    lines: 30,
    fixedFindings: 0,
    commits: [],
    seeds: [
      { ...seed, name: "alpha", tier: "B", rarity: "rare", harm: "high" },
      { ...seed, name: "delta", tier: "B" },
      { ...seed, name: "fixed", tier: "A", fixedBy: ["b".repeat(40)] },
      { ...seed, name: "beta", tier: "B" },
      { ...seed, name: "urgent", tier: "A" },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5-5",
        effort: "high",
        reported: 5,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 2, B: 3, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })
  const print = async (...args: string[]) => {
    assert.equal(
      await command(["print", "seeds", ...args]),
      0,
      f.errors.join("\n"),
    )
    const text = f.visible.at(-1) ?? ""
    assert.doesNotMatch(text, /## Per |## Tries|Total:/)
    return text
  }
  const names = (text: string) =>
    Array.from(
      text.matchAll(/^(\d+)\. \*\*(.+?)\*\*/gm),
      ([, n, name]) => `${n}. ${name}`,
    )

  const open = await print()
  assert.deepEqual(names(open), [
    "1. urgent",
    "2. beta",
    "3. delta",
    "4. alpha",
  ])
  assert.match(open, /Showing 4 of 4 open seeds\.$/)
  const first = await print("2")
  assert.deepEqual(names(first), ["1. urgent", "2. beta"])
  assert.match(first, /Showing 2 of 4 open seeds\.$/)
  const all = await print("--all")
  assert.deepEqual(names(all), [
    "1. fixed",
    "2. urgent",
    "3. beta",
    "4. delta",
    "5. alpha",
  ])
  assert.match(all, /fixed by commit bbbbbb/)
  assert.match(all, /Showing 5 of 5 seeds\.$/)
  assert.deepEqual(names(await print("1", "--all")), ["1. fixed"])
})

test("file-audit fixed stores the fixing commits, prints the seed as fixed, replaces the list on a rerun and refuses an unknown seed or commit", async (t) => {
  const entry = "packages/alpha/src/entry.ts"
  const leaf = "packages/alpha/src/leaf.ts"
  const one = "packages/beta/src/one.ts"
  const { f, command } = await fileAuditCliFixture(t, {
    [entry]: linesOf(5),
    [leaf]: linesOf(4),
    [one]: linesOf(3),
  })
  const head = async () =>
    (await execa("git", ["rev-parse", "HEAD"], { cwd: f.repoRoot })).stdout
  const audited = await head()
  await writeSources(
    f.repoRoot,
    { [entry]: linesOf(6) },
    "fix the entry owner by hand",
  )
  const handFix = await head()
  await writeSources(
    f.repoRoot,
    { [entry]: linesOf(7) },
    "finish the entry owner fix",
  )
  const followUp = await head()
  const seedRecord = (name: string, files: string[]): FileAuditRecord => ({
    result: "findings",
    head: audited,
    lines: 5,
    fixedFindings: 0,
    commits: [],
    seeds: [
      {
        name,
        scope: "which file owns the entry state",
        files,
        tier: "B",
        rarity: "rare",
        harm: "high",
      },
    ],
    auditors: [
      {
        assistant: "claude",
        model: "claude-opus-5-5",
        effort: "high",
        reported: 1,
        keptFix: { A: 0, B: 0, C: 0, D: 0 },
        keptSeed: { A: 0, B: 1, C: 0, D: 0 },
        dropped: { A: 0, B: 0, C: 0, D: 0 },
        milliseconds: 60_000,
      },
    ],
  })
  await writeFileAuditRecord(
    f.evidenceRoot,
    entry,
    seedRecord("entry-state-owner", [entry, one]),
  )
  await writeFileAuditRecord(
    f.evidenceRoot,
    one,
    seedRecord("one-cache-owner", [one]),
  )
  const print = async () => {
    assert.equal(await command(["print"]), 0, f.errors.join("\n"))
    return f.visible.at(-1) ?? ""
  }
  const stateOf = (printed: string, name: string) => {
    const lines = printed.split("\n")
    return lines[lines.findIndex((line) => line.includes(`**${name}**`)) + 1]
  }
  const areaTable = (printed: string) =>
    printed.slice(
      printed.indexOf("## Per primary area"),
      printed.indexOf("Total:"),
    )
  const fixedBy = async () =>
    (await readFileAuditRecords(f.evidenceRoot))[entry]?.seeds[0]?.fixedBy

  const before = await print()
  assert.equal(stateOf(before, "entry-state-owner"), "   - State: not tried")
  assert.ok(before.includes("2 seeds (2 open, 0 fixed)."), before)

  // A short commit ID is stored as the full one and the command commits the evidence checkout.
  assert.equal(
    await command(["fixed", "entry-state-owner", handFix.slice(0, 8)]),
    0,
    f.errors.join("\n"),
  )
  assert.equal(
    f.visible.at(-1),
    `Marked entry-state-owner (${entry}) as fixed by:\n1. ${handFix.slice(0, 6)} fix the entry owner by hand`,
  )
  assert.deepEqual(await fixedBy(), [handFix])
  assert.ok(
    (await evidenceSubjects(f.evidenceRoot)).some((subject) =>
      subject.includes("file-audit fixed entry-state-owner"),
    ),
  )
  assert.deepEqual(await evidencePending(f.evidenceRoot), [])

  // The seed prints as fixed and counts as fixed, and stays in the area counts.
  const marked = await print()
  assert.equal(
    stateOf(marked, "entry-state-owner"),
    `   - State: fixed by commit ${handFix.slice(0, 6)}`,
  )
  assert.equal(stateOf(marked, "one-cache-owner"), "   - State: not tried")
  assert.ok(marked.includes("2 seeds (1 open, 1 fixed)."), marked)
  assert.equal(areaTable(marked), areaTable(before))
  assert.ok(
    areaTable(marked).includes("| `pkg-beta` | 1 | 0 | 0 | 2 |"),
    marked,
  )

  // A rerun replaces the list, keeping the typed order and each commit once.
  assert.equal(
    await command(["fixed", "entry-state-owner", followUp, handFix, "HEAD"]),
    0,
    f.errors.join("\n"),
  )
  assert.equal(
    f.visible.at(-1),
    [
      `Marked entry-state-owner (${entry}) as fixed by:`,
      `1. ${followUp.slice(0, 6)} finish the entry owner fix`,
      `2. ${handFix.slice(0, 6)} fix the entry owner by hand`,
      `Replaced the earlier mark: ${handFix.slice(0, 6)}.`,
    ].join("\n"),
  )
  assert.deepEqual(await fixedBy(), [followUp, handFix])
  assert.equal(
    stateOf(await print(), "entry-state-owner"),
    `   - State: fixed by commits ${followUp.slice(0, 6)}, ${handFix.slice(0, 6)}`,
  )

  // A commit Repo Edu does not hold is refused as a bad argument and changes nothing.
  assert.equal(
    await command(["fixed", "entry-state-owner", "no-such-commit"]),
    2,
  )
  assert.match(
    f.errors.at(-1) ?? "",
    /no-such-commit names no commit in the repo-edu checkout/,
  )
  assert.deepEqual(await fixedBy(), [followUp, handFix])

  // An unknown seed name and a name stored under two sources are refused.
  assert.equal(await command(["fixed", "missing-seed", "HEAD"]), 1)
  assert.match(f.errors.at(-1) ?? "", /No stored seed named missing-seed/)
  await writeFileAuditRecord(
    f.evidenceRoot,
    leaf,
    seedRecord("one-cache-owner", [leaf]),
  )
  assert.equal(await command(["fixed", "one-cache-owner", "HEAD"]), 1)
  assert.match(
    f.errors.at(-1) ?? "",
    /Multiple stored seeds are named one-cache-owner/,
  )

  // The command starts no assistant and looks up no release.
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  assert.equal(f.releaseLookup.mock.callCount(), 0)
})

test("file-audit run refuses uncommitted file, prints no notice for a sound run, a seed notice for a seed-only run and a direct-fix notice on a fix commit", async (t) => {
  const target = "packages/alpha/src/entry.ts"
  const { f, command, phase } = await fileAuditCliFixture(t, {
    [target]: linesOf(10),
  })

  // Uncommitted edits refuse before starting any assistant.
  await writeFile(join(f.repoRoot, target), `${linesOf(10)}// dirty\n`)
  assert.equal(await command(["run", target]), 1)
  assert.match(f.errors.at(-1) ?? "", /is not committed as it stands/)
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })

  // Restore committed content and run a clean audit (sound: no direct-fix notice).
  await writeFile(join(f.repoRoot, target), linesOf(10))
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...phase("audit"),
        result: auditFixture([], "Nothing dropped."),
      },
    },
  })
  const beforeSound = f.visible.length
  assert.equal(
    await command(["run", target]),
    0,
    [...f.errors, ...f.visible.slice(-10)].join("\n"),
  )
  const soundVisible = f.visible.slice(beforeSound)
  assert.ok(
    soundVisible.some((text) =>
      text.includes(`File audit result: sound — ${target}.`),
    ),
  )
  assert.ok(
    !soundVisible.some(
      (text) =>
        text.includes("Direct fix landed:") || text.includes("Seed stored:"),
    ),
    soundVisible.join("\n"),
  )
  const firstRecords = await readFileAuditRecords(f.evidenceRoot)
  assert.equal(firstRecords[target]?.result, "sound")
  assert.equal(firstRecords[target]?.lines, 10)
  assert.ok((await evidenceSubjects(f.evidenceRoot)).length > 0)

  // Named re-read replaces the record with a seed-only result (still no direct-fix notice).
  const seedAudit = auditFixture(
    [
      {
        title: "Entry owns duplicate state",
        tier: "B",
        growthPattern: "none",
        reach: "end-user",
        rarity: "rare",
        harm: "high",
        complexity: null,
        needsPlan: true,
        planReason: "Fixing changes which module owns state.",
        correction: null,
        seed: {
          name: "entry-state-owner",
          scope: "single owner for entry state",
          files: [target],
        },
        location: { kind: "repo-edu", area: "pkg-alpha", covers: [] },
        evidence: "Trigger and wrong outcome.",
      },
    ],
    "Dropped nothing.",
  )
  await f.configure({
    phases: {
      ...f.phases,
      audit: { ...phase("audit"), result: seedAudit },
      vet: { ...phase("vet"), result: vetFixture("accept") },
      fix: {
        ...phase("fix"),
        commits: [],
        result: {
          ...finishedFix,
          seeds: [
            {
              finding: 1,
              outcome: "seed",
              seed: {
                tier: "B",
                name: "entry-state-owner",
                scope: "single owner for entry state",
                files: [target],
              },
            },
          ],
        },
      },
    },
  })
  const beforeSeed = f.visible.length
  assert.equal(
    await command(["run", target]),
    0,
    [...f.errors, ...f.visible.slice(-10)].join("\n"),
  )
  const seedVisible = f.visible.slice(beforeSeed)
  assert.ok(
    seedVisible.some((text) =>
      text.includes(`File audit result: findings — ${target} (1 seed).`),
    ),
  )
  assert.ok(
    !seedVisible.some((text) => text.includes("Direct fix landed:")),
    seedVisible.join("\n"),
  )
  assert.ok(
    seedVisible.some(
      (text) =>
        text.includes(`Seed stored: ${target}`) &&
        text.includes("1. [B] entry-state-owner (rare, high harm)") &&
        text.includes(
          "Try: pnpm audit-round file-audit build entry-state-owner",
        ),
    ),
    seedVisible.join("\n"),
  )
  const replaced = await readFileAuditRecords(f.evidenceRoot)
  assert.equal(replaced[target]?.result, "findings")
  assert.equal(replaced[target]?.seeds.length, 1)
  assert.equal(replaced[target]?.seeds[0]?.name, "entry-state-owner")

  // `file-audit print` now displays the recorded seed, area row, closing total and per-auditor table.
  assert.equal(await command(["print"]), 0, f.errors.join("\n"))
  const printed = f.visible.at(-1) ?? ""
  assert.ok(
    printed.includes("**entry-state-owner** (`B`, `rare`, `high` harm)"),
    printed,
  )
  assert.ok(printed.includes("- State: not tried"), printed)
  assert.ok(printed.includes("- Finding: Entry owns duplicate state"), printed)
  assert.ok(
    printed.includes(
      `- Round files: \`${fileAuditFolder(f.evidenceRoot, target)}\` (round 2)`,
    ),
    printed,
  )
  const targetLabel = fileAuditLabel(target)
  assert.ok(
    printed.includes(
      `- Audit #1: \`${targetLabel}-02-2-audit.abh.md\` (vet: \`${targetLabel}-02-3-vet.abh.md\`)`,
    ),
    printed,
  )
  assert.ok(printed.includes("| `pkg-alpha` | 1 | 0 | 0 | 1 |"), printed)
  assert.ok(
    printed.includes(
      "Total: 1 file read, 0 sound, 0 findings fixed, 1 seed (1 open, 0 fixed).",
    ),
    printed,
  )
  assert.ok(printed.includes("## Per auditor"), printed)
  assert.match(
    printed,
    /\| claude claude-opus-5-5 high \| 1 \| 0 \| 1 \| 0\/0\/0\/0 \| 0\/1\/0\/0 \| 0\/0\/0\/0 \| — \| — \| — \| — \|/,
  )
  assert.ok(!printed.includes("Estimated faults missed by both"), printed)

  // Named re-read that lands a Repo Edu fix commit ends after one round (no second read)
  // and prints the standalone direct-fix notice with commit, applied finding and audit command.
  const fixableAudit = auditFixture(
    [
      {
        title: "Entry skips null check",
        tier: "B",
        growthPattern: "none",
        reach: "end-user",
        rarity: "ordinary",
        harm: null,
        complexity: "low",
        needsPlan: false,
        planReason: "Guard stays inside entry.ts.",
        correction: "Check for null before reading.",
        seed: null,
        location: { kind: "repo-edu", area: "pkg-alpha", covers: [] },
        evidence: "Trigger and wrong outcome.",
      },
    ],
    "Dropped nothing.",
  )
  await f.configure({
    phases: {
      ...f.phases,
      audit: { ...phase("audit"), result: fixableAudit },
      vet: { ...phase("vet"), result: vetFixture("accept") },
      fix: {
        ...phase("fix"),
        commits: [
          {
            cwd: f.repoRoot,
            subject: "abh growth-none !B1 fix(pkg-alpha): guard null entry",
            body: "- [B] [finding:1] [area:pkg-alpha] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Entry skips null check: Check for null before reading.",
          },
        ],
        result: { ...finishedFix, seeds: [] },
      },
    },
  })
  const promptsBeforeFix = (await f.prompts()).length
  const beforeFix = f.visible.length
  assert.equal(
    await command(["run", target]),
    0,
    [...f.errors, ...f.visible.slice(-10)].join("\n"),
  )
  // Exactly one audit, one vet and one fix ran (no second audit after the tier B fix).
  assert.equal((await f.prompts()).length - promptsBeforeFix, 3)
  const fixedRecords = await readFileAuditRecords(f.evidenceRoot)
  const fixSha = fixedRecords[target]?.commits[0]
  assert.ok(fixSha !== undefined)
  const shortCommit = fixSha.slice(0, 6)
  const fixVisible = f.visible.slice(beforeFix)
  assert.ok(
    fixVisible.some((text) =>
      text.includes(
        `File audit result: findings — ${target} (1 finding fixed).`,
      ),
    ),
  )
  const notice = fixVisible.find((text) =>
    text.includes(`Direct fix landed: ${target}`),
  )
  assert.ok(notice !== undefined, fixVisible.join("\n"))
  assert.match(
    notice,
    /Code changed in Repo Edu with no plan, and no audit has read this commit\./,
  )
  assert.match(notice, new RegExp(`Commit: ${shortCommit}`))
  assert.match(notice, /1\. \[B\] Entry skips null check/)
  assert.match(
    notice,
    new RegExp(
      `Audit this commit: pnpm audit-round round-commits ${shortCommit}`,
    ),
  )
  const rounds = await readFileAuditRoundData(f.evidenceRoot, target)
  assert.equal(rounds.length, 3)
  assert.equal(rounds.at(-1)?.answer, null)
})

test("file-audit run next repeats each landed direct-fix commit and audit command in its closing list", async (t) => {
  const alphaFile = "packages/alpha/src/fixme.ts"
  const betaFile = "packages/beta/src/sound.ts"
  const { f, command, phase } = await fileAuditCliFixture(t, {
    [alphaFile]: linesOf(20),
    [betaFile]: linesOf(10),
  })

  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...phase("audit"),
        result: auditFixture(
          [
            {
              title: "Alpha drops state",
              tier: "A",
              growthPattern: "none",
              reach: "end-user",
              rarity: "ordinary",
              harm: null,
              complexity: "low",
              needsPlan: false,
              planReason: "Fix stays inside fixme.ts.",
              correction: "Keep state before returning.",
              seed: null,
              location: { kind: "repo-edu", area: "pkg-alpha", covers: [] },
              evidence: "Trigger and wrong outcome.",
            },
          ],
          "Dropped nothing.",
        ),
      },
      vet: { ...phase("vet"), result: vetFixture("accept") },
      fix: {
        ...phase("fix"),
        commits: [
          {
            cwd: f.repoRoot,
            subject: "abh growth-none !A1 fix(pkg-alpha): keep state",
            body: "- [A] [finding:1] [area:pkg-alpha] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Alpha drops state: Keep state before returning.",
          },
        ],
        result: { ...finishedFix, seeds: [] },
      },
    },
  })

  // The refreshed list after a direct fix still excludes beta.
  const settings = structuredClone(testSettings)
  settings.fileAudit.excludedAreas = ["pkg-beta"]
  assert.equal(
    await command(["run", "next", "2", "--area", "pkg-*"], settings),
    0,
    [...f.errors, ...f.visible.slice(-10)].join("\n"),
  )
  const recordsAfterOne = await readFileAuditRecords(f.evidenceRoot)
  assert.equal(recordsAfterOne[betaFile], undefined)
  const fixSha = recordsAfterOne[alphaFile]?.commits[0]
  assert.ok(fixSha !== undefined)
  const shortCommit = fixSha.slice(0, 6)
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    [
      `1. findings — ${alphaFile} (1 finding fixed)`,
      `   Direct fix commit: ${shortCommit} (no plan, not audited)`,
      `   Audit: pnpm audit-round round-commits ${shortCommit}`,
      "",
      "1 file read: 1 with findings (1 finding fixed).",
    ].join("\n"),
  )

  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...phase("audit"),
        result: auditFixture([], "Nothing dropped."),
      },
    },
  })
  const beforeSecond = f.visible.length
  assert.equal(await command(["run", "next", "1"]), 0, f.errors.join("\n"))
  assert.ok(
    !f.visible
      .slice(beforeSecond)
      .some((text) => text.includes("Direct fix landed:")),
  )
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    `1. sound — ${betaFile}\n\n1 file read: 1 sound.`,
  )
})

test("both next commands exclude matching primary and cover areas while named audits remain available", async (t) => {
  const alpha = "packages/alpha/src/one.ts"
  const covered = "packages/alpha/src/cover-two.ts"
  const beta = "packages/beta/src/three.ts"
  const { f, command, phase } = await fileAuditCliFixture(t, {
    [alpha]: linesOf(5),
    [covered]: linesOf(10),
    [beta]: linesOf(15),
  })
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...phase("audit"),
        result: auditFixture([], "Nothing dropped."),
      },
    },
  })
  const settings = structuredClone(testSettings)
  settings.fileAudit.excludedAreas = ["pkg-beta", "cover-*"]
  assert.equal(await command(["print", "next", "3"], settings), 0)
  assert.deepEqual(
    f.visible
      .at(-1)
      ?.split("\n")
      .map((line) => line.split(/\s+/)[0]),
    [alpha],
  )
  assert.equal(
    await command(["run", "next", "3", "--area", "pkg-*"], settings),
    0,
    f.errors.join("\n"),
  )
  assert.deepEqual(Object.keys(await readFileAuditRecords(f.evidenceRoot)), [
    alpha,
  ])

  const calls = (await f.calls()).length
  assert.equal(
    await command(["run", "next", "--area", "pkg-beta"], settings),
    0,
  )
  assert.equal((await f.calls()).length, calls)
  assert.equal(await command(["run", beta], settings), 0, f.errors.join("\n"))
  assert.equal(
    (await readFileAuditRecords(f.evidenceRoot))[beta]?.result,
    "sound",
  )
})

test("file-audit run next on a cover area runs every due file in order and reports an empty list", async (t) => {
  const alphaOne = "packages/alpha/src/cover-a.ts"
  const betaOne = "packages/beta/src/cover-b.ts"
  const { f, command, phase } = await fileAuditCliFixture(t, {
    [alphaOne]: linesOf(14),
    [betaOne]: linesOf(10),
  })

  // Cover-area run next 2 runs both files, titles each (file k of 2, round 1),
  // records both and prints the multi-file summary.
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...phase("audit"),
        result: auditFixture([], "Nothing dropped."),
      },
    },
  })
  assert.equal(
    await command(["run", "next", "5", "--area", "cover-shared"]),
    0,
    f.errors.join("\n"),
  )
  assert.ok(
    f.visible.some((text) =>
      text.includes(`File audit of ${alphaOne} (file 1 of 2, round 1)`),
    ),
  )
  assert.ok(
    f.visible.some((text) =>
      text.includes(`File audit of ${betaOne} (file 2 of 2, round 1)`),
    ),
  )
  assert.equal(
    f.visible.at(-2),
    "No more source files in cover-shared are due.",
  )
  assert.equal(
    withoutRunTime(f.visible.at(-1)),
    `1. sound — ${alphaOne}\n2. sound — ${betaOne}\n\n2 files read: 2 sound.`,
  )

  // Now no files are due: starts nothing and prints the empty message.
  const callsBefore = (await f.calls()).length
  assert.equal(await command(["run", "next"]), 0, f.errors.join("\n"))
  assert.equal(f.visible.at(-1), "No source files are due for a file audit.")
  assert.equal((await f.calls()).length, callsBefore)
})

test("file-audit run next stops on a failed round and continues that stopped file audit first on rerun", async (t) => {
  const alphaFile = "packages/alpha/src/alpha.ts"
  const betaFile = "packages/beta/src/beta.ts"
  const { f, command, phase } = await fileAuditCliFixture(t, {
    [alphaFile]: linesOf(16),
    [betaFile]: linesOf(8),
  })

  const fixableFinding = {
    title: "Alpha guard bug",
    tier: "B",
    growthPattern: "none",
    reach: "end-user",
    rarity: "ordinary",
    harm: null,
    complexity: "low",
    needsPlan: false,
    planReason: "Fix stays inside alpha.ts.",
    correction: "Add the missing guard.",
    seed: null,
    location: { kind: "repo-edu", area: "pkg-alpha", covers: [] },
    evidence: "Trigger and wrong outcome.",
  }

  // Round 1 on alphaFile saves its audit report and then fails in vet.
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...phase("audit"),
        result: auditFixture([fixableFinding], "Nothing dropped."),
      },
      vet: {
        ...phase("vet"),
        stream: await phaseStream(
          "claude",
          { status: "failed", reason: "Transient vet failure", report: null },
          "vet-fail",
        ),
        result: undefined,
      },
    },
  })
  assert.equal(await command(["run", "next", "2"]), 1)
  // Alpha wrote no record yet and beta did not start.
  assert.deepEqual(await readFileAuditRecords(f.evidenceRoot), {})
  const stoppedRounds = await readFileAuditRoundData(f.evidenceRoot, alphaFile)
  assert.equal(stoppedRounds.length, 1)
  assert.equal(stoppedRounds[0]?.status, "failed")
  assert.ok(
    f.visible.some((text) =>
      text.includes(`Rerun: pnpm audit-round file-audit run ${alphaFile}`),
    ),
  )

  // Print next shows alphaFile first as continuing.
  assert.equal(await command(["print", "next", "2"]), 0, f.errors.join("\n"))
  const nextLines = (f.visible.at(-1) ?? "").split("\n")
  assert.match(nextLines[0], new RegExp(`^${alphaFile}.*continuing$`))

  // On rerun, alphaFile's round 1 continues from its kept audit report (vet drops the finding -> sound),
  // writes its record, and then moves on to betaFile!
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        ...phase("audit"),
        result: auditFixture([], "Nothing dropped."),
      },
      vet: {
        ...phase("vet"),
        result: vetFixture("drop", "Trace ships same behaviour."),
      },
      fix: {
        ...phase("fix"),
        commits: [],
        result: { ...finishedFix, seeds: [] },
      },
    },
  })
  assert.equal(
    await command(["run", "next", "2"]),
    0,
    [...f.errors, ...f.visible.slice(-10)].join("\n"),
  )
  assert.ok(
    f.visible.some((text) =>
      text.includes(
        "Continuing round 1, which ended failed, on its kept audit report",
      ),
    ),
  )
  const finalRecords = await readFileAuditRecords(f.evidenceRoot)
  assert.equal(finalRecords[alphaFile]?.result, "sound")
  assert.equal(finalRecords[betaFile]?.result, "sound")
  const alphaRoundsAfter = await readFileAuditRoundData(
    f.evidenceRoot,
    alphaFile,
  )
  assert.equal(alphaRoundsAfter.length, 1)
  assert.equal(alphaRoundsAfter[0]?.status, "finished")
  assert.equal(alphaRoundsAfter[0]?.target, fileAuditLabel(alphaFile))
})

test("file-audit run with two listed auditors runs audits side by side, merges, stamps merger tag and both audits and commits evidence", async (t) => {
  const target = "packages/alpha/src/parallel.ts"
  const { f, command, phase } = await fileAuditCliFixture(t, {
    [target]: linesOf(14),
  })
  const multiSettings = structuredClone(testSettings)
  multiSettings.fileAudit = {
    ...multiSettings.fileAudit,
    auditors: [
      { assistant: "claude", model: "opus", effort: "high" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    vetters: [{ assistant: "claude", model: "opus", effort: "high" }],
    merger: { assistant: "claude", model: "opus", effort: "high" },
  }

  const claudeAudit = auditFixture(
    [
      {
        title: "Parallel guard missing",
        tier: "B",
        growthPattern: "none",
        reach: "end-user",
        rarity: "ordinary",
        harm: null,
        complexity: "low",
        needsPlan: false,
        planReason: "Guard stays inside parallel.ts.",
        correction: "Check empty input before reading.",
        seed: null,
        location: { kind: "repo-edu", area: "pkg-alpha", covers: [] },
        evidence: "Trigger at parallel.ts:4.",
      },
    ],
    "Nothing dropped.",
  )
  const geminiAudit = auditFixture(
    [
      {
        title: "Missing empty guard",
        tier: "B",
        growthPattern: "none",
        reach: "end-user",
        rarity: "ordinary",
        harm: null,
        complexity: "low",
        needsPlan: false,
        planReason: "Guard stays inside parallel.ts.",
        correction: "Guard empty input.",
        seed: null,
        location: { kind: "repo-edu", area: "pkg-alpha", covers: [] },
        evidence: "Trigger at parallel.ts:4.",
      },
    ],
    "Nothing dropped.",
  )

  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", claudeAudit, "claude-audit"),
          },
          gemini: {
            stream: await phaseStream("gemini", geminiAudit, "gemini-audit"),
          },
        },
      },
      vet: {
        ...phase("vet"),
        result: vetFixture("accept"),
      },
      merge: {
        stream: await phaseStream(
          "claude",
          {
            status: "finished",
            reason: null,
            report: {
              entries: [
                {
                  sources: [
                    { auditor: 1, finding: 1 },
                    { auditor: 2, finding: 1 },
                  ],
                  chosen: { auditor: 1, finding: 1 },
                  tier: "B",
                  reason:
                    "Both findings name parallel.ts:4 where empty input passes unguarded.",
                },
              ],
            },
          },
          "merge-session",
        ),
      },
      fix: {
        ...phase("fix"),
        commits: [
          {
            cwd: f.repoRoot,
            subject: "obh growth-none !B1 fix(pkg-alpha): guard parallel input",
            body: "- [B] [finding:1] [area:pkg-alpha] [growth-pattern:none] [reach:end-user] [rarity:ordinary] [complexity:low] Parallel guard missing: Check empty input before reading.",
          },
        ],
        result: { ...finishedFix, seeds: [] },
      },
    },
  })

  assert.equal(
    await command(["run", target], multiSettings),
    0,
    [...f.errors, ...f.visible.slice(-15)].join("\n"),
  )

  const records = await readFileAuditRecords(f.evidenceRoot)
  assert.equal(records[target]?.result, "findings")
  assert.equal(records[target]?.fixedFindings, 1)
  const fixSha = records[target]?.commits[0]
  assert.ok(fixSha !== undefined)

  // Verify the real Repo Edu commit carries the merger's tag and both audits' models (and no `merge` phase word).
  const { stdout: commitMessage } = await execa(
    "git",
    ["log", "-1", "--format=%B", fixSha],
    { cwd: f.repoRoot },
  )
  const label = fileAuditLabel(target)
  assert.ok(commitMessage.startsWith(`${label}/file-audit `), commitMessage)
  assert.match(commitMessage, /audit.*claude/i)
  assert.match(commitMessage, /audit.*gemini/i)
  assert.doesNotMatch(commitMessage, /\bmerge\b/)

  const stored = await readFileAuditRoundData(f.evidenceRoot, target)
  assert.equal(stored.length, 1)
  assert.equal(stored[0]?.lanes.length, 2)
  assert.equal(stored[0]?.lanes[0].auditorIndex, 1)
  assert.equal(stored[0]?.lanes[1]?.auditorIndex, 2)
  assert.equal(stored[0]?.merge.kind, "finished")
  assert.equal(records[target]?.auditors.length, 2)
  assert.equal(records[target]?.auditors[0]?.comparison?.shared, 1)
  assert.equal(records[target]?.auditors[1]?.comparison?.shared, 1)

  // `file-audit print` aggregates both auditors and prints the two-auditor estimate.
  assert.equal(await command(["print"], multiSettings), 0, f.errors.join("\n"))
  const multiPrinted = f.visible.at(-1) ?? ""
  assert.ok(multiPrinted.includes("## Per auditor"), multiPrinted)
  assert.match(
    multiPrinted,
    /\| claude claude-opus-5-5 high \| 1 \| 1 \| 1 \| 0\/1\/0\/0 \| 0\/0\/0\/0 \| 0\/0\/0\/0 \| 0 \| 1 \| 0 \| 0\/0\/0\/0 \|/,
  )
  assert.match(
    multiPrinted,
    /\| gemini gemini-4-neon high \| 1 \| 1 \| 1 \| 0\/1\/0\/0 \| 0\/0\/0\/0 \| 0\/0\/0\/0 \| 0 \| 1 \| 0 \| 0\/0\/0\/0 \|/,
  )
  assert.ok(
    multiPrinted.includes(
      "Estimated faults missed by both (claude claude-opus-5-5 high and gemini gemini-4-neon high, 1 shared file): 0.0 (1.0 estimated total vs 1 found: 1 by claude claude-opus-5-5 high, 1 by gemini gemini-4-neon high, 1 by both). Assumes independent misses; a floor if both models share misses.",
    ),
    multiPrinted,
  )

  // Clean two-auditor re-read runs completeClean without demanding single-audit commit stamps.
  const emptyAudit = auditFixture([], "Nothing dropped.")
  await f.configure({
    phases: {
      ...f.phases,
      audit: {
        assistants: {
          claude: {
            stream: await phaseStream("claude", emptyAudit, "claude-clean"),
          },
          gemini: {
            stream: await phaseStream("gemini", emptyAudit, "gemini-clean"),
          },
        },
      },
    },
  })
  const beforeClean = f.visible.length
  assert.equal(
    await command(["run", target], multiSettings),
    0,
    [...f.errors, ...f.visible.slice(-15)].join("\n"),
  )
  const cleanVisible = f.visible.slice(beforeClean)
  assert.ok(
    cleanVisible.some((text) =>
      text.includes(
        "Clean file audit completed with no commit. Audit reports retained:",
      ),
    ),
    cleanVisible.join("\n"),
  )
})
