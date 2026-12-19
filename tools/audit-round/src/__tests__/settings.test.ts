import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import defaults from "../../default-settings.json" with { type: "json" }
import { nextCoder } from "../lifecycle-ready"
import {
  coderRecord,
  defaultSettings,
  parseCoderRecord,
  readSettings,
  settingsSchema,
} from "../settings.js"
import {
  namedModels,
  noOverride,
  roundPhases,
  testSettings as settings,
} from "./configured-runner.js"

test("a missing settings file is generated from the built-in defaults", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-settings-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, "settings.json")
  assert.deepEqual(await readSettings(path, "read-only"), defaultSettings)
  await assert.rejects(readFile(path), { code: "ENOENT" })
  assert.deepEqual(await readSettings(path), defaultSettings)
  // The generated file keeps each list entry's `default` as the built-in copy writes it.
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), defaults)
  assert.equal(defaultSettings.defaultAuditor, "random")

  const edited = structuredClone(settings)
  edited.defaultAuditor = "random"
  edited.planningAudit.watch = {
    assistant: "claude",
    model: "custom-watch",
    effort: "low",
  }
  const contents = JSON.stringify(edited)
  await writeFile(path, contents)
  assert.deepEqual(await readSettings(path), edited)
  assert.equal(await readFile(path, "utf8"), contents)
})

test("split designers may repeat and each omitted density resolves to normal", () => {
  const role = { assistant: "codex", model: "default", effort: "default" }
  const split = {
    designers: [role, { ...role, density: "coarse" }],
    picker: role,
    lineFloor: 500,
    growthBound: 200,
  }
  const parsed = settingsSchema.parse({ ...settings, split }).split
  assert.deepEqual(parsed.picker, {
    assistant: "codex",
    ...settings.defaults.codex,
  })
  assert.deepEqual(
    parsed.designers,
    ["normal", "coarse"].map((density) => ({ ...parsed.picker, density })),
  )
  assert.equal(parsed.lineFloor, 500)
  assert.equal(parsed.growthBound, 200)
  for (const designers of [[], [{ ...role, density: "fine" }]])
    assert.equal(
      settingsSchema.safeParse({ ...settings, split: { ...split, designers } })
        .success,
      false,
    )
})

test("split requires lineFloor as a non-negative integer and growthBound as a positive integer", () => {
  assert.equal(defaultSettings.split.lineFloor, 500)
  assert.equal(defaultSettings.split.growthBound, 200)
  assert.equal(
    settingsSchema.parse({
      ...settings,
      split: { ...settings.split, lineFloor: 0, growthBound: 1 },
    }).split.lineFloor,
    0,
  )
  const { lineFloor: _, ...withoutLineFloor } = settings.split
  assert.equal(
    settingsSchema.safeParse({ ...settings, split: withoutLineFloor }).success,
    false,
  )
  const { growthBound: __, ...withoutGrowthBound } = settings.split
  assert.equal(
    settingsSchema.safeParse({ ...settings, split: withoutGrowthBound })
      .success,
    false,
  )
  for (const lineFloor of [-1, 1.5])
    assert.equal(
      settingsSchema.safeParse({
        ...settings,
        split: { ...settings.split, lineFloor },
      }).success,
      false,
    )
  for (const growthBound of [0, -1, 1.5])
    assert.equal(
      settingsSchema.safeParse({
        ...settings,
        split: { ...settings.split, growthBound },
      }).success,
      false,
    )
})

test("settings may carry comments and trailing commas", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-settings-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, "settings.json")
  const edited = structuredClone(settings)
  edited.coders = [{ assistant: "claude", model: "opus", effort: "high" }]
  edited.fileAudit.excludedAreas = ["tool-*"]
  const contents = JSON.stringify(edited, null, 2)
    .replace(
      '"coders": [',
      '"coders": [\n    // { "assistant": "codex", "model": "gpt-5.6-sol", "effort": "high" },',
    )
    .replace('"effort": "high" }\n  ]', '"effort": "high" },\n  ]')
    .replace("{\n", "{ /* local selection */\n")
  await writeFile(path, contents)
  assert.deepEqual(await readSettings(path, "read-only"), edited)
  assert.equal(await readFile(path, "utf8"), contents)
})

test("malformed and invalid settings report their path without replacing the file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-settings-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, "settings.json")
  for (const contents of ["{broken", '{"defaultAuditor":"unknown"}']) {
    await writeFile(path, contents)
    await assert.rejects(readSettings(path), (error: Error) => {
      assert.ok(error.message.includes(path))
      assert.match(error.message, /Invalid audit-round settings/)
      return true
    })
    assert.equal(await readFile(path, "utf8"), contents)
  }
})

test("an invalid setting reads as one line per issue below the path, never as a JSON list", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "audit-settings-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, "settings.json")
  await writeFile(path, '{"defaultAuditor":"unknown"}')
  await assert.rejects(readSettings(path), (error: Error) => {
    assert.match(
      error.message,
      /settings\.json: \n✖ .+\n {2}→ at defaultAuditor/,
    )
    assert.doesNotMatch(error.message, /"code":/)
    return true
  })
})

test("ready coder records parse exactly and assignment advances through the list", () => {
  const coders = [
    { assistant: "claude", model: "claude-opus-5-5", effort: "xhigh" },
    { assistant: "codex", model: "gpt-6.1-sol", effort: "high" },
  ] as const
  assert.deepEqual(parseCoderRecord(coderRecord(coders[0])), coders[0])
  assert.deepEqual(nextCoder(coders, null), coders[0])
  assert.deepEqual(nextCoder(coders, coders[0]), coders[1])
  assert.deepEqual(nextCoder(coders, coders[1]), coders[0])
  assert.deepEqual(nextCoder([coders[1]], coders[1]), coders[1])
  for (const body of [
    "",
    "Coder: codex gpt-6.1-sol",
    "Coder: unknown gpt-6.1-sol high",
    `${coderRecord(coders[0])}\nExtra: value`,
  ])
    assert.equal(parseCoderRecord(body), null)
})

test("list entries that say default read the assistant's defaults when the file loads", () => {
  const config = settingsSchema.parse({
    ...settings,
    defaults: {
      ...settings.defaults,
      claude: { model: "claude-default", effort: "xhigh" },
      codex: { model: "codex-default", effort: "medium" },
    },
    planningAudit: {
      auditors: [{ assistant: "claude", model: "default", effort: "default" }],
      vetters: [{ assistant: "claude", model: "default", effort: "default" }],
      ruler: { assistant: "claude", model: "listed-ruler", effort: "default" },
      merger: {
        assistant: "claude",
        model: "listed-planning-merger",
        effort: "default",
      },
      fixer: { assistant: "claude", model: "default", effort: "low" },
      watch: { assistant: "claude", model: "default", effort: "medium" },
    },
    coders: [{ assistant: "codex", model: "default", effort: "high" }],
    implementationAudit: {
      auditors: [
        { assistant: "claude", model: "default", effort: "default" },
        { assistant: "codex", model: "listed-auditor", effort: "default" },
      ],
      vetters: [{ assistant: "codex", model: "default", effort: "low" }],
      ruler: { assistant: "codex", model: "default", effort: "xhigh" },
      merger: { assistant: "codex", model: "default", effort: "high" },
      watch: { assistant: "codex", model: "listed-watch", effort: "default" },
    },
  })
  assert.deepEqual(Object.keys(defaults.planningAudit), [
    "auditors",
    "vetters",
    "ruler",
    "merger",
    "fixer",
    "watch",
  ])
  assert.deepEqual(Object.keys(defaults.implementationAudit), [
    "auditors",
    "vetters",
    "ruler",
    "merger",
    "watch",
  ])
  assert.deepEqual(defaultSettings.planningAudit.merger, {
    assistant: "claude",
    ...defaultSettings.defaults.claude,
  })
  assert.deepEqual(defaultSettings.implementationAudit.merger, {
    assistant: "claude",
    ...defaultSettings.defaults.claude,
  })
  // Each work class's round runs its own level's ruler.
  assert.deepEqual(config.planningAudit.ruler, {
    assistant: "claude",
    model: "listed-ruler",
    effort: "xhigh",
  })
  assert.deepEqual(config.planningAudit.merger, {
    assistant: "claude",
    model: "listed-planning-merger",
    effort: "xhigh",
  })
  assert.deepEqual(config.implementationAudit.merger, {
    assistant: "codex",
    model: "codex-default",
    effort: "high",
  })
  assert.ok(namedModels("claude", config).has("listed-planning-merger"))
  assert.ok(namedModels("codex", config).has("codex-default"))
  assert.deepEqual(
    roundPhases("codex", noOverride, config, undefined, "implementation").rule,
    {
      assistant: "codex",
      model: {
        model: {
          value: "codex-default",
          source: "audit-round implementation ruler",
        },
        effort: { value: "xhigh", source: "audit-round implementation ruler" },
      },
    },
  )
  assert.deepEqual(config.planningAudit.watch, {
    assistant: "claude",
    model: "claude-default",
    effort: "medium",
  })
  assert.deepEqual(config.implementationAudit.watch, {
    assistant: "codex",
    model: "listed-watch",
    effort: "medium",
  })
  // Each work class's round runs its own level's watch writer.
  for (const [workClass, level] of [
    ["planning", "planningAudit"],
    ["implementation", "implementationAudit"],
  ] as const) {
    const { assistant, model, effort } = config[level].watch
    const source = `audit-round ${workClass} watch`
    assert.deepEqual(
      roundPhases("codex", noOverride, config, undefined, workClass).watch,
      {
        assistant,
        model: {
          model: { value: model, source },
          effort: { value: effort, source },
        },
      },
    )
  }
  assert.deepEqual(config.planningAudit.vetters, [
    { assistant: "claude", model: "claude-default", effort: "xhigh" },
  ])
  assert.deepEqual(config.implementationAudit.vetters, [
    { assistant: "codex", model: "codex-default", effort: "low" },
  ])
  assert.deepEqual(config.implementationAudit.auditors, [
    { assistant: "claude", model: "claude-default", effort: "xhigh" },
    { assistant: "codex", model: "listed-auditor", effort: "medium" },
  ])
  assert.deepEqual(config.coders, [
    { assistant: "codex", model: "codex-default", effort: "high" },
  ])
  // A ready marker records the resolved selection, never the word default.
  assert.equal(
    coderRecord(nextCoder(config.coders, null)),
    "Coder: codex codex-default high",
  )
  assert.deepEqual(roundPhases("codex", noOverride, config).fix.model, {
    model: {
      value: "codex-default",
      source: "audit-round coders",
    },
    effort: { value: "high", source: "audit-round coders" },
  })
})

test("the planning fixer resolves its defaults and the old shape is refused", async (t) => {
  const config = settingsSchema.parse({
    ...settings,
    defaults: {
      ...settings.defaults,
      claude: { model: "claude-default", effort: "xhigh" },
      codex: { model: "codex-default", effort: "medium" },
    },
    planningAudit: {
      ...settings.planningAudit,
      fixer: { assistant: "claude", model: "default", effort: "low" },
    },
  })
  assert.deepEqual(config.planningAudit.fixer, {
    assistant: "claude",
    model: "claude-default",
    effort: "low",
  })
  assert.ok(namedModels("claude", config).has("claude-default"))
  const named = structuredClone(config)
  named.planningAudit.fixer.model = "planning-only"
  named.planningAudit.merger.model = "planning-merger-only"
  named.implementationAudit.merger.model = "implementation-merger-only"
  const planningAuditor = named.planningAudit.auditors.find(
    ({ assistant }) => assistant === "claude",
  )
  const implementationAuditor = named.implementationAudit.auditors.find(
    ({ assistant }) => assistant === "claude",
  )
  assert.ok(planningAuditor)
  assert.ok(implementationAuditor)
  planningAuditor.model = "planning-auditor"
  implementationAuditor.model = "implementation-auditor"
  named.coders[0].model = "implementation-coder"
  assert.ok(namedModels("claude", named).has("planning-only"))
  assert.ok(namedModels("claude", named).has("planning-merger-only"))
  assert.ok(namedModels("claude", named).has("implementation-merger-only"))
  assert.ok(namedModels("claude", named).has("planning-auditor"))
  assert.ok(namedModels("claude", named).has("implementation-auditor"))
  assert.ok(namedModels("codex", named).has("implementation-coder"))
  // A file in the old work-class shape stops with the validation error.
  const root = await mkdtemp(join(tmpdir(), "audit-settings-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, "settings.json")
  const { planningAudit, coders, implementationAudit, ...common } = settings
  const contents = JSON.stringify({
    ...common,
    planning: planningAudit,
    implementation: { ...implementationAudit, coders },
  })
  await writeFile(path, contents)
  await assert.rejects(readSettings(path), /Invalid audit-round settings/)
  assert.equal(await readFile(path, "utf8"), contents)
})

test("a vetter list needs one entry and refuses two entries with one tag", () => {
  for (const [workClass, level] of [
    ["planning", "planningAudit"],
    ["implementation", "implementationAudit"],
  ] as const) {
    const config = (vetters: readonly unknown[]) => ({
      ...settings,
      [level]: { ...settings[level], vetters },
    })
    assert.equal(settingsSchema.safeParse(config([])).success, false)
    // Two unlisted models at high both spell `auh`, so their vet reports would share a name.
    const repeated = settingsSchema.safeParse(
      config([
        { assistant: "claude", model: "sonnet", effort: "high" },
        { assistant: "claude", model: "haiku", effort: "high" },
      ]),
    )
    assert.equal(repeated.success, false)
    assert.match(
      repeated.error?.message ?? "",
      new RegExp(`Two ${workClass} vetters share the tag auh`),
    )
    // Another effort gives the second vetter its own tag.
    assert.equal(
      settingsSchema.safeParse(
        config([
          { assistant: "claude", model: "sonnet", effort: "high" },
          { assistant: "claude", model: "haiku", effort: "xhigh" },
        ]),
      ).success,
      true,
    )
  }
  // The old per-assistant vet selection is refused like any other invalid field.
  assert.equal(
    settingsSchema.safeParse({
      ...settings,
      phases: {
        vet: {
          claude: { model: "default", effort: "default" },
          codex: { model: "default", effort: "default" },
        },
      },
    }).success,
    false,
  )
})

test("settings reject null fields, unsupported effort, misspelt fields and independent rebuttal settings", () => {
  for (const patch of [
    { effort: "extra-high" },
    { model: " " },
    { model: null },
    { effort: null },
    { assitant: "codex" },
  ]) {
    const config = structuredClone(settings)
    Object.assign(config.implementationAudit.watch, patch)
    assert.equal(settingsSchema.safeParse(config).success, false)
  }
  // The defaults name a selection outright, so neither field may defer again.
  for (const patch of [{ model: "default" }, { effort: "default" }]) {
    const config = structuredClone(settings)
    Object.assign(config.defaults.claude, patch)
    assert.equal(settingsSchema.safeParse(config).success, false)
  }
  assert.equal(
    settingsSchema.safeParse({
      ...settings,
      planningAudit: { ...settings.planningAudit, rebut: settings.close },
    }).success,
    false,
  )
  // The old `phases` level is refused, and each audit level needs its watch.
  assert.equal(
    settingsSchema.safeParse({
      ...settings,
      phases: {
        watch: settings.implementationAudit.watch,
        close: settings.close,
      },
    }).success,
    false,
  )
  for (const level of ["planningAudit", "implementationAudit"] as const) {
    const { watch: _, ...withoutWatch } = settings[level]
    assert.equal(
      settingsSchema.safeParse({ ...settings, [level]: withoutWatch }).success,
      false,
    )
    // A file written before the ruler existed stops with the validation error.
    const { ruler: __, ...withoutRuler } = settings[level]
    assert.equal(
      settingsSchema.safeParse({ ...settings, [level]: withoutRuler }).success,
      false,
    )
    // A file written before the audit-level merger existed stops with the validation error.
    const { merger: ___, ...withoutMerger } = settings[level]
    assert.equal(
      settingsSchema.safeParse({ ...settings, [level]: withoutMerger }).success,
      false,
    )
  }
  assert.equal(
    settingsSchema.safeParse({ ...settings, coders: [] }).success,
    false,
  )
  assert.equal(
    settingsSchema.safeParse({
      ...settings,
      coders: [
        { assistant: "codex", model: "model with spaces", effort: "high" },
      ],
    }).success,
    false,
  )
  for (const maximumAutomaticRounds of [0, -1, 1.5])
    assert.equal(
      settingsSchema.safeParse({ ...settings, maximumAutomaticRounds }).success,
      false,
    )
})

test("fileAudit.excludedAreas defaults to an empty list and accepts non-blank strings", () => {
  const parse = (excludedAreas: unknown) =>
    settingsSchema.parse({
      ...settings,
      fileAudit: { ...settings.fileAudit, excludedAreas },
    }).fileAudit.excludedAreas
  assert.deepEqual(parse(undefined), [])
  assert.deepEqual(parse([" tool-audit-round ", "cover-*"]), [
    "tool-audit-round",
    "cover-*",
  ])
  for (const invalid of ["tool-*", [1], ["  "]])
    assert.throws(() => parse(invalid), /excludedAreas/)
})

test("fileAudit and fileAudit.seedTry resolve defaults in execution order, reject top-level seedTry or direct fileAudit.coders, allow duplicate try coders, reject missing or empty lists and reject duplicate vetter tags", () => {
  const defaultKeys = Object.keys(defaults)
  assert.equal(defaultKeys.includes("seedTry"), false)
  assert.deepEqual(Object.keys(defaults.fileAudit), [
    "excludedAreas",
    "auditors",
    "vetters",
    "merger",
    "seedTry",
  ])
  assert.deepEqual(Object.keys(defaults.fileAudit.seedTry), [
    "coders",
    "auditors",
    "vetters",
  ])
  assert.deepEqual(Object.keys(defaultSettings.fileAudit.seedTry), [
    "coders",
    "auditors",
    "vetters",
  ])
  assert.deepEqual(defaultSettings.fileAudit, {
    excludedAreas: [],
    auditors: [
      { assistant: "claude", ...defaultSettings.defaults.claude },
      { assistant: "gemini", ...defaultSettings.defaults.gemini },
    ],
    vetters: [{ assistant: "claude", ...defaultSettings.defaults.claude }],
    merger: { assistant: "claude", ...defaultSettings.defaults.claude },
    seedTry: {
      coders: [
        { assistant: "gemini", ...defaultSettings.defaults.gemini },
        { assistant: "claude", ...defaultSettings.defaults.claude },
      ],
      auditors: [{ assistant: "claude", ...defaultSettings.defaults.claude }],
      vetters: [{ assistant: "claude", ...defaultSettings.defaults.claude }],
    },
  })
  const { fileAudit: _fileAudit, ...withoutFileAudit } = settings
  assert.equal(settingsSchema.safeParse(withoutFileAudit).success, false)
  const { seedTry: _seedTry, ...withoutSeedTry } = settings.fileAudit
  assert.equal(
    settingsSchema.safeParse({ ...settings, fileAudit: withoutSeedTry })
      .success,
    false,
  )
  // Top-level seedTry is rejected cleanly without migration.
  assert.equal(
    settingsSchema.safeParse({
      ...settings,
      seedTry: settings.fileAudit.seedTry,
    }).success,
    false,
  )
  // Direct fileAudit.coders is rejected cleanly without migration.
  assert.equal(
    settingsSchema.safeParse({
      ...settings,
      fileAudit: {
        ...settings.fileAudit,
        coders: settings.fileAudit.seedTry.coders,
      },
    }).success,
    false,
  )
  const { merger: _merger, ...withoutMerger } = settings.fileAudit
  assert.equal(
    settingsSchema.safeParse({ ...settings, fileAudit: withoutMerger }).success,
    false,
  )
  for (const field of ["auditors", "vetters"] as const) {
    assert.equal(
      settingsSchema.safeParse({
        ...settings,
        fileAudit: { ...settings.fileAudit, [field]: [] },
      }).success,
      false,
    )
    const { [field]: _omitted, ...withoutField } = settings.fileAudit
    assert.equal(
      settingsSchema.safeParse({ ...settings, fileAudit: withoutField })
        .success,
      false,
    )
  }
  for (const field of ["coders", "auditors", "vetters"] as const) {
    assert.equal(
      settingsSchema.safeParse({
        ...settings,
        fileAudit: {
          ...settings.fileAudit,
          seedTry: { ...settings.fileAudit.seedTry, [field]: [] },
        },
      }).success,
      false,
    )
    const { [field]: _omitted, ...withoutField } = settings.fileAudit.seedTry
    assert.equal(
      settingsSchema.safeParse({
        ...settings,
        fileAudit: { ...settings.fileAudit, seedTry: withoutField },
      }).success,
      false,
    )
  }
  const repeatedFileAuditVetters = settingsSchema.safeParse({
    ...settings,
    fileAudit: {
      ...settings.fileAudit,
      auditors: [{ assistant: "claude", model: "default", effort: "default" }],
      vetters: [
        { assistant: "claude", model: "sonnet", effort: "high" },
        { assistant: "claude", model: "haiku", effort: "high" },
      ],
      merger: { assistant: "claude", model: "default", effort: "default" },
    },
  })
  assert.equal(repeatedFileAuditVetters.success, false)
  assert.match(
    repeatedFileAuditVetters.error?.message ?? "",
    /Two file audit vetters share the tag auh/,
  )
  assert.deepEqual(repeatedFileAuditVetters.error?.issues[0]?.path, [
    "fileAudit",
    "vetters",
  ])
  const repeatedSeedTryVetters = settingsSchema.safeParse({
    ...settings,
    fileAudit: {
      ...settings.fileAudit,
      seedTry: {
        ...settings.fileAudit.seedTry,
        auditors: [
          { assistant: "claude", model: "default", effort: "default" },
        ],
        vetters: [
          { assistant: "claude", model: "sonnet", effort: "high" },
          { assistant: "claude", model: "haiku", effort: "high" },
        ],
      },
    },
  })
  assert.equal(repeatedSeedTryVetters.success, false)
  assert.match(
    repeatedSeedTryVetters.error?.message ?? "",
    /Two seed try vetters share the tag auh/,
  )
  assert.deepEqual(repeatedSeedTryVetters.error?.issues[0]?.path, [
    "fileAudit",
    "seedTry",
    "vetters",
  ])
  // Duplicate coders are allowed so one coder can run two parallel chains.
  const duplicateCoders = settingsSchema.parse({
    ...settings,
    fileAudit: {
      ...settings.fileAudit,
      seedTry: {
        ...settings.fileAudit.seedTry,
        coders: [
          { assistant: "gemini", model: "default", effort: "default" },
          { assistant: "gemini", model: "default", effort: "default" },
        ],
      },
    },
  })
  assert.equal(duplicateCoders.fileAudit.seedTry.coders.length, 2)
  assert.deepEqual(
    duplicateCoders.fileAudit.seedTry.coders[0],
    duplicateCoders.fileAudit.seedTry.coders[1],
  )
  const duplicateFileAuditors = settingsSchema.parse({
    ...settings,
    fileAudit: {
      ...settings.fileAudit,
      auditors: [
        { assistant: "claude", model: "default", effort: "default" },
        { assistant: "claude", model: "default", effort: "default" },
      ],
    },
  })
  assert.equal(duplicateFileAuditors.fileAudit.auditors.length, 2)
  const custom = settingsSchema.parse({
    ...settings,
    fileAudit: {
      auditors: [
        { assistant: "claude", model: "file-auditor-only", effort: "default" },
      ],
      vetters: [
        { assistant: "claude", model: "file-vetter-only", effort: "default" },
      ],
      merger: {
        assistant: "claude",
        model: "file-merger-only",
        effort: "default",
      },
      seedTry: {
        coders: [
          { assistant: "claude", model: "try-coder-only", effort: "default" },
        ],
        auditors: [
          { assistant: "claude", model: "try-auditor-only", effort: "default" },
        ],
        vetters: [
          { assistant: "claude", model: "try-vetter-only", effort: "default" },
        ],
      },
    },
  })
  assert.ok(namedModels("claude", custom).has("file-auditor-only"))
  assert.ok(namedModels("claude", custom).has("file-vetter-only"))
  assert.ok(namedModels("claude", custom).has("file-merger-only"))
  assert.ok(namedModels("claude", custom).has("try-coder-only"))
  assert.ok(namedModels("claude", custom).has("try-auditor-only"))
  assert.ok(namedModels("claude", custom).has("try-vetter-only"))
})

test("implementationSelfVetExclusions defaults to empty after fileAudit, accepts assistant lists and rejects missing or invalid entries", () => {
  const defaultKeys = Object.keys(defaults)
  assert.equal(
    defaultKeys.indexOf("implementationSelfVetExclusions"),
    defaultKeys.indexOf("fileAudit") + 1,
  )
  assert.equal(
    defaultKeys.indexOf("modelReadOutExclusions"),
    defaultKeys.indexOf("implementationSelfVetExclusions") + 1,
  )
  assert.deepEqual(defaultSettings.implementationSelfVetExclusions, [])

  for (const implementationSelfVetExclusions of [
    [],
    ["codex"],
    ["claude"],
    ["codex", "gemini"],
    ["codex", "codex"],
  ]) {
    const parsed = settingsSchema.parse({
      ...settings,
      implementationSelfVetExclusions,
    })
    assert.deepEqual(
      parsed.implementationSelfVetExclusions,
      implementationSelfVetExclusions,
    )
  }

  const { implementationSelfVetExclusions: _omitted, ...withoutExclusions } =
    settings
  assert.equal(settingsSchema.safeParse(withoutExclusions).success, false)

  for (const bad of [["openai"], [""], "codex", [null]]) {
    assert.equal(
      settingsSchema.safeParse({
        ...settings,
        implementationSelfVetExclusions: bad,
      }).success,
      false,
    )
  }
})

test("modelReadOutExclusions defaults to empty before maximumAutomaticRounds, accepts model lists and rejects missing or invalid entries", () => {
  const defaultKeys = Object.keys(defaults)
  assert.equal(
    defaultKeys.indexOf("modelReadOutExclusions"),
    defaultKeys.indexOf("implementationSelfVetExclusions") + 1,
  )
  assert.equal(
    defaultKeys.indexOf("maximumAutomaticRounds"),
    defaultKeys.indexOf("modelReadOutExclusions") + 1,
  )
  assert.deepEqual(defaultSettings.modelReadOutExclusions, [])

  for (const modelReadOutExclusions of [
    [],
    ["gpt-5.6-sol"],
    ["gpt-5.6-sol", "gpt-6.2-sol"],
  ]) {
    const parsed = settingsSchema.parse({
      ...settings,
      modelReadOutExclusions,
    })
    assert.deepEqual(parsed.modelReadOutExclusions, modelReadOutExclusions)
  }

  const { modelReadOutExclusions: _omitted, ...withoutExclusions } = settings
  assert.equal(settingsSchema.safeParse(withoutExclusions).success, false)

  for (const bad of [[""], ["bad model"], "gpt-5.6-sol", [null]]) {
    assert.equal(
      settingsSchema.safeParse({
        ...settings,
        modelReadOutExclusions: bad,
      }).success,
      false,
    )
  }
})

test("planDesign sits before planningAudit, resolves defaults, allows repeated designers, rejects missing or empty fields and enters namedModels", () => {
  const defaultKeys = Object.keys(defaults)
  assert.equal(
    defaultKeys.indexOf("planDesign"),
    defaultKeys.indexOf("planningAudit") - 1,
  )
  assert.deepEqual(Object.keys(defaults.planDesign), ["designers", "picker"])
  assert.deepEqual(defaultSettings.planDesign, {
    designers: [
      { assistant: "claude", ...defaultSettings.defaults.claude },
      { assistant: "gemini", ...defaultSettings.defaults.gemini },
    ],
    picker: { assistant: "claude", ...defaultSettings.defaults.claude },
  })

  const repeated = settingsSchema.parse({
    ...settings,
    planDesign: {
      designers: [
        { assistant: "claude", model: "default", effort: "default" },
        { assistant: "claude", model: "default", effort: "default" },
      ],
      picker: { assistant: "gemini", model: "default", effort: "xhigh" },
    },
  })
  assert.equal(repeated.planDesign.designers.length, 2)
  assert.deepEqual(
    repeated.planDesign.designers[0],
    repeated.planDesign.designers[1],
  )
  assert.deepEqual(repeated.planDesign.picker, {
    assistant: "gemini",
    model: settings.defaults.gemini.model,
    effort: "xhigh",
  })

  const custom = settingsSchema.parse({
    ...settings,
    planDesign: {
      designers: [
        { assistant: "claude", model: "plan-designer-only", effort: "high" },
      ],
      picker: {
        assistant: "codex",
        model: "plan-picker-only",
        effort: "xhigh",
      },
    },
  })
  assert.ok(namedModels("claude", custom).has("plan-designer-only"))
  assert.ok(namedModels("codex", custom).has("plan-picker-only"))

  const { planDesign: _omitted, ...withoutPlanDesign } = settings
  assert.equal(settingsSchema.safeParse(withoutPlanDesign).success, false)
  assert.equal(
    settingsSchema.safeParse({
      ...settings,
      planDesign: { ...settings.planDesign, designers: [] },
    }).success,
    false,
  )
  const { picker: _picker, ...withoutPicker } = settings.planDesign
  assert.equal(
    settingsSchema.safeParse({ ...settings, planDesign: withoutPicker })
      .success,
    false,
  )
  assert.equal(
    settingsSchema.safeParse({
      ...settings,
      planDesign: {
        ...settings.planDesign,
        designers: [
          {
            assistant: "claude",
            model: "default",
            effort: "default",
            density: "normal",
          },
        ],
      },
    }).success,
    false,
  )
})
