import assert from "node:assert/strict"
import { test } from "node:test"
import type { CommitGroup, CommitTarget } from "../commit-target.js"
import { auditorSetting } from "../entries.js"
import {
  auditRoles,
  mergerPhase,
  panelPhases,
  planDesignRoles,
  rulerPhase,
  seedTryReportPhase,
  splitRoles,
  targetAuditLevel,
  targetAuditors,
  watchPhase,
} from "../phase-runs.js"
import { codexArguments } from "../requests.js"
import { settingsSchema } from "../settings.js"
import {
  listedSeat,
  modelStrength,
  namedModels,
  noOverride,
  parseAuditor,
  roundFixer,
  roundPhases,
  testSettings as settings,
  targetWorkClass,
} from "./configured-runner.js"

test("planDesignRoles returns configured designers and picker with their settings sources", () => {
  const config = structuredClone(settings)
  config.planDesign = {
    designers: [
      { assistant: "claude", model: "plan-designer-a", effort: "xhigh" },
      { assistant: "gemini", model: "gemini-4-neon", effort: "high" },
    ],
    picker: { assistant: "codex", model: "plan-picker", effort: "xhigh" },
  }
  assert.deepEqual(planDesignRoles(config), {
    designers: [
      {
        assistant: "claude",
        model: {
          model: {
            value: "plan-designer-a",
            source: "audit-round plan-design designers",
          },
          effort: {
            value: "xhigh",
            source: "audit-round plan-design designers",
          },
        },
      },
      {
        assistant: "gemini",
        model: {
          model: {
            value: "gemini-4-neon",
            source: "audit-round plan-design designers",
          },
          effort: {
            value: "high",
            source: "audit-round plan-design designers",
          },
        },
      },
    ],
    picker: {
      assistant: "codex",
      model: {
        model: {
          value: "plan-picker",
          source: "audit-round plan-design picker",
        },
        effort: {
          value: "xhigh",
          source: "audit-round plan-design picker",
        },
      },
    },
  })
})

test("a split call's --models and --model replace the settings' designers and picker", () => {
  const listed = splitRoles(settings, {})
  assert.deepEqual(
    listed.designers.map(({ run, density }) => [run.assistant, density]),
    settings.split.designers.map(({ assistant, density }) => [
      assistant,
      density,
    ]),
  )
  assert.equal(listed.picker.model.model.source, "audit-round split picker")

  const [top, partial, name] = ["otx", "gm", "claude"].map((value) => {
    const seat = parseAuditor(
      value,
      value === "claude" ? "--model" : "--models",
    )
    assert.ok(seat)
    return seat
  })
  const named = splitRoles(settings, {
    designers: [top, partial],
    picker: name,
  })
  // A tag spells no density, and each field carries the option that named it.
  assert.deepEqual(named.designers, [
    {
      run: {
        assistant: "codex",
        model: {
          model: {
            value: settings.strengthModels.codex.top,
            source: "--models",
          },
          effort: { value: "xhigh", source: "--models" },
        },
      },
      density: "normal",
    },
    {
      run: {
        assistant: "gemini",
        model: {
          model: {
            value: settings.defaults.gemini.model,
            source: "audit-round defaults",
          },
          effort: { value: "medium", source: "--models" },
        },
      },
      density: "normal",
    },
  ])
  assert.deepEqual(named.picker, {
    assistant: "claude",
    model: {
      model: { value: settings.defaults.claude.model, source: "--model" },
      effort: { value: settings.defaults.claude.effort, source: "--model" },
    },
  })
  // Naming one role leaves the other on the settings.
  assert.deepEqual(
    splitRoles(settings, { picker: name }).designers,
    listed.designers,
  )
})

test("Gemini resolves its base and default selections and refuses an unconfigured top tier", () => {
  for (const value of ["gemini", "g", "gbx"]) {
    const seat = parseAuditor(value, "--auditor")
    assert.ok(seat)
    assert.equal(seat.assistant, "gemini")
    const { model, effort } = roundPhases(seat.assistant, seat.override).audit
      .model
    assert.equal(model.value, "gemini-4-neon")
    assert.equal(effort.value, value === "gbx" ? "xhigh" : "high")
  }
  assert.equal(modelStrength("gemini", "gemini-4-carbon"), null)
  assert.equal(modelStrength("gemini", "gemini-4-neon"), "base")
  const top = parseAuditor("gt", "--auditor")
  assert.ok(top)
  assert.throws(
    () => roundPhases(top.assistant, top.override),
    /strengthModels\.gemini\.top/,
  )
  const config = structuredClone(settings)
  delete config.strengthModels.claude.top
  assert.deepEqual([...namedModels("claude", config)], ["opus"])
})

test("phase fields read the assistant's defaults and apply partial auditor overrides", () => {
  const config = structuredClone(settings)
  config.strengthModels.codex.top = "custom-top-model"
  config.defaults.codex = { model: "codex-default", effort: "xhigh" }
  config.coders = [
    { assistant: "codex", model: "assigned-coder", effort: "xhigh" },
  ]
  config.implementationAudit.auditors = [
    { assistant: "codex", model: "listed-auditor", effort: "medium" },
  ]
  config.implementationAudit.watch = {
    assistant: "codex",
    model: "listed-watch",
    effort: "low",
  }
  const phases = roundPhases(
    "codex",
    { option: "--auditor", strength: "top", effort: null },
    config,
  )
  // A field the tag leaves unnamed reads the defaults, never a listed auditor.
  assert.deepEqual(phases.audit.model, {
    model: { value: "custom-top-model", source: "--auditor" },
    effort: { value: "xhigh", source: "audit-round defaults" },
  })
  assert.deepEqual(phases.rebut, phases.audit)
  assert.ok(phases.watch)
  assert.deepEqual(phases.watch.model, {
    model: {
      value: "listed-watch",
      source: "audit-round implementation watch",
    },
    effort: { value: "low", source: "audit-round implementation watch" },
  })
  assert.deepEqual(codexArguments(null, phases.watch.model), [
    "exec",
    "--approve-for-me",
    "-m",
    "listed-watch",
    "-c",
    "model_reasoning_effort=low",
    "--json",
  ])
  assert.deepEqual(phases.fix.model, {
    model: {
      value: "assigned-coder",
      source: "audit-round coders",
    },
    effort: { value: "xhigh", source: "audit-round coders" },
  })
  assert.equal(modelStrength("codex", "custom-top-model", config), "top")
  assert.equal(modelStrength("codex", "gpt-6-astra", config), null)
  // A field names the option its tag came from.
  const effortOnly = roundPhases(
    "codex",
    { option: "--auditor", strength: null, effort: "high" },
    config,
  )
  assert.deepEqual(effortOnly.audit.model, {
    model: { value: "codex-default", source: "audit-round defaults" },
    effort: { value: "high", source: "--auditor" },
  })
})

test("each class's auditor list names whole selections and replaces the audit pins", () => {
  const config = structuredClone(settings)
  config.implementationAudit.auditors = [
    { assistant: "claude", model: "claude-fable-5-1", effort: "high" },
    { assistant: "claude", model: "claude-opus-5-5", effort: "xhigh" },
  ]
  assert.equal(settingsSchema.safeParse(config).success, true)
  assert.deepEqual(
    targetAuditors({ roundKind: "planning", plan: "example.md" }, config, true),
    [config.planningAudit.auditors[0]],
  )
  assert.deepEqual(
    targetAuditors(
      { roundKind: "implementation", plan: "example.md", scope: "1" },
      config,
      true,
    ),
    [config.implementationAudit.auditors[0]],
  )
  // Full names resolve to themselves, so each entry runs as written.
  const releases = { claude: new Map(), codex: new Map(), gemini: new Map() }
  for (const auditor of config.implementationAudit.auditors) {
    const seat = listedSeat(auditor)
    const phases = roundPhases(seat.assistant, seat.override, config)
    assert.deepEqual(phases.audit, {
      assistant: "claude",
      model: {
        model: { value: auditor.model, source: "audit-round auditors" },
        effort: { value: auditor.effort, source: "audit-round auditors" },
      },
    })
    assert.deepEqual(phases.rebut, phases.audit)
    // The panel is the class's vetter list, so a Claude audit has a Claude vetter.
    assert.deepEqual(
      phases.vet.map(({ assistant }) => assistant),
      ["claude"],
    )
    assert.deepEqual(auditorSetting(seat, releases, config), auditor)
  }
  // A resolved command-line selection joins the auditor list as the listed auditor it runs.
  const first = parseAuditor("otx", "--auditor")
  assert.ok(first)
  assert.deepEqual(auditorSetting(first, releases, config), {
    assistant: "codex",
    model: config.strengthModels.codex.top,
    effort: "xhigh",
  })
  // No pin remains, so an unnamed selection runs the assistant's defaults.
  assert.deepEqual(
    roundPhases("codex", noOverride, config).audit.model,
    roundPhases(
      "codex",
      { option: "--auditor", strength: null, effort: null },
      config,
    ).audit.model,
  )

  for (const level of ["planningAudit", "implementationAudit"] as const)
    for (const auditors of [[], [{ assistant: "codex", model: "gpt-5.6-sol" }]])
      assert.equal(
        settingsSchema.safeParse({
          ...config,
          [level]: { ...config[level], auditors },
        }).success,
        false,
      )
  assert.equal(
    settingsSchema.safeParse({
      ...config,
      phases: {
        audit: {
          claude: { model: "default", effort: "default" },
          codex: { model: "default", effort: "default" },
        },
      },
    }).success,
    false,
  )
  for (const defaultAuditor of ["claude", "codex", "alternate"])
    assert.equal(
      settingsSchema.safeParse({ ...config, defaultAuditor }).success,
      false,
    )
})

test("the coder and assigned phases follow their configured assistants independently of the auditor", () => {
  for (const auditor of ["claude", "codex"] as const) {
    for (const assistant of ["claude", "codex"] as const) {
      const config = structuredClone(settings)
      config.coders = [{ assistant, model: "custom-fixer", effort: "high" }]
      config.implementationAudit.watch = {
        assistant,
        model: "custom-watch",
        effort: "low",
      }
      const phases = roundPhases(auditor, noOverride, config)
      assert.deepEqual(phases.fix, {
        assistant,
        model: {
          model: {
            value: "custom-fixer",
            source: "audit-round coders",
          },
          effort: {
            value: "high",
            source: "audit-round coders",
          },
        },
      })
      const source = "audit-round implementation watch"
      assert.deepEqual(phases.watch, {
        assistant,
        model: {
          model: { value: "custom-watch", source },
          effort: { value: "low", source },
        },
      })
      assert.deepEqual(phases.vet, roundPhases(auditor, noOverride).vet)
      assert.deepEqual(phases.rebut, phases.audit)
    }
  }
})

test("planning work fixes on the planning fixer and code work on a coder", () => {
  const config = structuredClone(settings)
  config.planningAudit.fixer = {
    assistant: "claude",
    model: "planner",
    effort: "medium",
  }
  config.coders = [
    { assistant: "codex", model: "first-coder", effort: "high" },
    { assistant: "claude", model: "second-coder", effort: "low" },
  ]
  const assigned = config.coders[1]
  const planning = {
    fixer: config.planningAudit.fixer,
    fixerSource: "audit-round planning fixer",
  }
  const firstCoder = {
    fixer: config.coders[0],
    fixerSource: "audit-round coders",
  }
  // A planning round after ready keeps the planning fixer, not the plan's coder.
  for (const ready of [null, assigned])
    assert.deepEqual(
      roundFixer({ roundKind: "planning", plan: "example.md" }, ready, config),
      planning,
    )
  const implementation = {
    roundKind: "implementation",
    plan: "example.md",
    scope: "1",
  } as const
  assert.deepEqual(roundFixer(implementation, assigned, config), {
    fixer: assigned,
    fixerSource: "ready assignment",
  })
  assert.deepEqual(roundFixer(implementation, null, config), firstCoder)
  const group = (repository: CommitGroup["repository"]): CommitGroup => ({
    repository,
    references: ["HEAD"],
    startingHead: "a".repeat(40),
    commits: ["a".repeat(40)],
    shortReferences: ["aaaaaa"],
  })
  const commit = (
    ...groups: [CommitGroup, ...CommitGroup[]]
  ): CommitTarget => ({
    roundKind: "implementation",
    groups,
    originalGroups: groups,
  })
  assert.equal(
    targetWorkClass({ roundKind: "planning", plan: "example.md" }),
    "planning",
  )
  assert.equal(targetWorkClass(implementation), "implementation")
  assert.equal(targetWorkClass(commit(group("plan"))), "planning")
  assert.equal(targetWorkClass(commit(group("repo-edu"))), "implementation")
  assert.equal(
    targetWorkClass(commit(group("repo-edu"), group("plan"))),
    "implementation",
  )
  assert.deepEqual(roundFixer(commit(group("plan")), null, config), planning)
  assert.deepEqual(
    roundFixer(commit(group("repo-edu")), null, config),
    firstCoder,
  )
  assert.deepEqual(
    roundFixer(commit(group("repo-edu"), group("plan")), null, config),
    firstCoder,
  )
})

test("a seed-try commit target routes auditors, vetters and report session through fileAudit.seedTry, ruler through implementationAudit and fixer through its chain coder", () => {
  const config = structuredClone(settings)
  config.coders = [
    { assistant: "codex", model: "general-first-coder", effort: "high" },
  ]
  config.implementationAudit.auditors = [
    { assistant: "codex", model: "impl-auditor", effort: "high" },
  ]
  config.implementationAudit.vetters = [
    { assistant: "codex", model: "impl-vetter", effort: "high" },
  ]
  config.implementationAudit.ruler = {
    assistant: "claude",
    model: "impl-ruler",
    effort: "xhigh",
  }
  config.fileAudit.auditors = [
    { assistant: "claude", model: "file-auditor", effort: "xhigh" },
  ]
  config.fileAudit.vetters = [
    { assistant: "claude", model: "file-vetter", effort: "xhigh" },
  ]
  config.fileAudit.merger = {
    assistant: "claude",
    model: "file-merger",
    effort: "high",
  }
  config.fileAudit.seedTry.auditors = [
    { assistant: "claude", model: "try-auditor", effort: "xhigh" },
  ]
  config.fileAudit.seedTry.vetters = [
    { assistant: "claude", model: "try-vetter", effort: "xhigh" },
  ]
  const chainCoder = {
    assistant: "gemini" as const,
    model: "gemini-4-neon",
    effort: "xhigh" as const,
  }
  const group: CommitGroup = {
    repository: "repo-edu",
    references: ["a".repeat(40)],
    startingHead: "aaaaaa",
    commits: ["a".repeat(40)],
    shortReferences: ["aaaaaa"],
  }
  const ordinaryCommit: CommitTarget = {
    roundKind: "implementation",
    groups: [group],
    originalGroups: [group],
  }
  const tryCommit: CommitTarget = {
    ...ordinaryCommit,
    seedTry: {
      roundFolder: "/tmp/plan-evidence/file-audits/tries/create-result",
      coder: chainCoder,
      seed: { name: "create-result", scope: "create handler return shape" },
      build: 1,
    },
  }

  assert.equal(targetWorkClass(tryCommit), "implementation")
  assert.equal(targetAuditLevel(ordinaryCommit), "implementation")
  assert.equal(targetAuditLevel(tryCommit), "seed-try")
  assert.deepEqual(auditRoles("seed-try", config), {
    auditors: config.fileAudit.seedTry.auditors,
    vetters: config.fileAudit.seedTry.vetters,
    ruler: config.implementationAudit.ruler,
    merger: config.implementationAudit.merger,
  })
  assert.deepEqual(auditRoles("file-audit", config), {
    auditors: config.fileAudit.auditors,
    vetters: config.fileAudit.vetters,
    ruler: null,
    merger: config.fileAudit.merger,
  })
  assert.deepEqual(mergerPhase("file-audit", config), {
    assistant: "claude",
    model: {
      model: { value: "file-merger", source: "audit-round file-audit merger" },
      effort: { value: "high", source: "audit-round file-audit merger" },
    },
  })
  assert.deepEqual(mergerPhase("planning", config), {
    assistant: config.planningAudit.merger.assistant,
    model: {
      model: {
        value: config.planningAudit.merger.model,
        source: "audit-round planning merger",
      },
      effort: {
        value: config.planningAudit.merger.effort,
        source: "audit-round planning merger",
      },
    },
  })
  assert.deepEqual(mergerPhase("implementation", config), {
    assistant: config.implementationAudit.merger.assistant,
    model: {
      model: {
        value: config.implementationAudit.merger.model,
        source: "audit-round implementation merger",
      },
      effort: {
        value: config.implementationAudit.merger.effort,
        source: "audit-round implementation merger",
      },
    },
  })
  assert.deepEqual(mergerPhase("seed-try", config), {
    assistant: config.implementationAudit.merger.assistant,
    model: {
      model: {
        value: config.implementationAudit.merger.model,
        source: "audit-round implementation merger",
      },
      effort: {
        value: config.implementationAudit.merger.effort,
        source: "audit-round implementation merger",
      },
    },
  })
  assert.deepEqual(
    targetAuditors(ordinaryCommit, config),
    config.implementationAudit.auditors,
  )
  assert.deepEqual(
    targetAuditors(tryCommit, config),
    config.fileAudit.seedTry.auditors,
  )
  assert.deepEqual(seedTryReportPhase(config), {
    assistant: "claude",
    model: {
      model: { value: "try-auditor", source: "audit-round seed-try auditors" },
      effort: { value: "xhigh", source: "audit-round seed-try auditors" },
    },
  })
  assert.deepEqual(roundFixer(ordinaryCommit, null, config), {
    fixer: config.coders[0],
    fixerSource: "audit-round coders",
  })
  const fixer = roundFixer(tryCommit, null, config)
  assert.deepEqual(fixer, {
    fixer: chainCoder,
    fixerSource: "audit-round seed-try coders",
  })

  const seat = listedSeat(config.fileAudit.seedTry.auditors[0])
  const phases = roundPhases(
    seat.assistant,
    seat.override,
    config,
    fixer,
    targetAuditLevel(tryCommit),
  )
  assert.deepEqual(phases.vet, panelPhases("seed-try", seat.assistant, config))
  assert.deepEqual(phases.vet, [
    {
      assistant: "claude",
      model: {
        model: {
          value: "try-vetter",
          source: "audit-round seed-try vetters",
        },
        effort: { value: "xhigh", source: "audit-round seed-try vetters" },
      },
    },
  ])
  assert.deepEqual(phases.rule, rulerPhase("seed-try", config))
  assert.deepEqual(phases.rule, {
    assistant: "claude",
    model: {
      model: {
        value: "impl-ruler",
        source: "audit-round implementation ruler",
      },
      effort: { value: "xhigh", source: "audit-round implementation ruler" },
    },
  })
  assert.deepEqual(phases.fix, {
    assistant: "gemini",
    model: {
      model: {
        value: "gemini-4-neon",
        source: "audit-round seed-try coders",
      },
      effort: { value: "xhigh", source: "audit-round seed-try coders" },
    },
  })
  assert.deepEqual(phases.watch, watchPhase("seed-try", config))
  assert.deepEqual(phases.watch, {
    assistant: config.implementationAudit.watch.assistant,
    model: {
      model: {
        value: config.implementationAudit.watch.model,
        source: "audit-round implementation watch",
      },
      effort: {
        value: config.implementationAudit.watch.effort,
        source: "audit-round implementation watch",
      },
    },
  })
  assert.equal(
    roundPhases("claude", noOverride, config, fixer, "file-audit").watch,
    null,
  )
})

test("assistant names and bare letter tags both read the defaults across chained auditors", () => {
  const config = structuredClone(settings)
  config.implementationAudit.auditors = [
    { assistant: "claude", model: "claude-auditor", effort: "high" },
    { assistant: "codex", model: "codex-auditor", effort: "medium" },
  ]
  for (const value of ["claude", "codex", "a", "o"]) {
    const seat = parseAuditor(value, "--auditor")
    assert.ok(seat)
    assert.equal(
      seat.assistant,
      value === "claude" || value === "a" ? "claude" : "codex",
    )
    for (const assistant of ["claude", "codex"] as const) {
      const phases = roundPhases(assistant, seat.override, config)
      const configured = roundPhases(assistant, noOverride, config)
      const { model, effort } = config.defaults[assistant]
      const source = value.length > 1 ? "--auditor" : "audit-round defaults"
      assert.deepEqual(phases.audit.model, {
        model: { value: model, source },
        effort: { value: effort, source },
      })
      assert.deepEqual(phases.rebut, phases.audit)
      for (const phase of ["vet", "fix", "watch"] as const)
        assert.deepEqual(phases[phase], configured[phase])
    }
  }
})

test("every audit report of a class gets that class's whole panel, whoever audits", () => {
  const config = settingsSchema.parse({
    ...settings,
    planningAudit: {
      ...settings.planningAudit,
      vetters: [
        { assistant: "claude", model: "planning-vetter", effort: "high" },
      ],
    },
    implementationAudit: {
      ...settings.implementationAudit,
      auditors: [
        { assistant: "claude", model: "claude-auditor", effort: "high" },
        { assistant: "codex", model: "codex-auditor", effort: "medium" },
      ],
      // A vetter of each assistant, one on the Claude auditor's own selection.
      vetters: [
        { assistant: "claude", model: "claude-auditor", effort: "high" },
        { assistant: "codex", model: "codex-vetter", effort: "xhigh" },
      ],
    },
  })
  const source = "audit-round implementation vetters"
  const panel = config.implementationAudit.vetters.map(
    ({ assistant, model, effort }) => ({
      assistant,
      model: {
        model: { value: model, source },
        effort: { value: effort, source },
      },
    }),
  )
  for (const auditor of config.implementationAudit.auditors) {
    const seat = listedSeat(auditor)
    const phases = roundPhases(auditor.assistant, seat.override, config)
    assert.equal(phases.audit.model.model.value, auditor.model)
    assert.deepEqual(phases.vet, panel)
    assert.deepEqual(phases.rebut, phases.audit)
    // A planning round on the same auditor reads the planning list instead.
    const planning = roundPhases(
      auditor.assistant,
      seat.override,
      config,
      roundFixer({ roundKind: "planning", plan: "example.md" }, null, config),
      "planning",
    )
    assert.deepEqual(planning.vet, [
      {
        assistant: "claude",
        model: {
          model: {
            value: "planning-vetter",
            source: "audit-round planning vetters",
          },
          effort: { value: "high", source: "audit-round planning vetters" },
        },
      },
    ])
  }
  assert.ok(namedModels("codex", config).has("codex-vetter"))
  assert.ok(namedModels("claude", config).has("planning-vetter"))
})

test("implementationSelfVetExclusions filters every model of an excluded assistant across implementation levels, leaves planning and other auditors intact and refuses empty panels", () => {
  const sharedVetters = [
    {
      assistant: "codex" as const,
      model: "gpt-5.6-sol",
      effort: "high" as const,
    },
    { assistant: "claude" as const, model: "opus", effort: "high" as const },
    {
      assistant: "codex" as const,
      model: "gpt-6-astra",
      effort: "xhigh" as const,
    },
    {
      assistant: "gemini" as const,
      model: "gemini-4-neon",
      effort: "high" as const,
    },
  ]
  const config = settingsSchema.parse({
    ...settings,
    planningAudit: {
      ...settings.planningAudit,
      vetters: sharedVetters,
    },
    implementationAudit: {
      ...settings.implementationAudit,
      vetters: sharedVetters,
    },
    fileAudit: {
      ...settings.fileAudit,
      vetters: sharedVetters,
      seedTry: {
        ...settings.fileAudit.seedTry,
        vetters: sharedVetters,
      },
    },
    implementationSelfVetExclusions: ["codex"],
  })

  for (const level of ["implementation", "file-audit", "seed-try"] as const) {
    assert.deepEqual(
      panelPhases(level, "codex", config).map(({ assistant, model }) => [
        assistant,
        model.model.value,
        model.effort.value,
      ]),
      [
        ["claude", "opus", "high"],
        ["gemini", "gemini-4-neon", "high"],
      ],
    )
    assert.deepEqual(
      panelPhases(level, "claude", config).map(({ assistant, model }) => [
        assistant,
        model.model.value,
        model.effort.value,
      ]),
      sharedVetters.map(({ assistant, model, effort }) => [
        assistant,
        model,
        effort,
      ]),
    )
    assert.deepEqual(
      roundPhases("codex", noOverride, config, undefined, level).vet,
      panelPhases(level, "codex", config),
    )
    assert.deepEqual(
      roundPhases("claude", noOverride, config, undefined, level).vet,
      panelPhases(level, "claude", config),
    )
  }

  assert.equal(panelPhases("planning", "codex", config).length, 4)
  for (const [level, expected] of [
    ["planning", "codex"],
    ["implementation", "claude"],
  ] as const) {
    const panel = panelPhases(level, "codex", config, true)
    assert.deepEqual(
      panel.map((vetter) => vetter.assistant),
      [expected],
    )
    assert.deepEqual(
      roundPhases("codex", noOverride, config, undefined, level, true).vet,
      panel,
    )
  }
  assert.deepEqual(
    roundPhases(
      "codex",
      noOverride,
      config,
      roundFixer({ roundKind: "planning", plan: "example.md" }, null, config),
      "planning",
    ).vet,
    panelPhases("planning", "codex", config),
  )
  assert.ok(namedModels("codex", config).has("gpt-6-astra"))

  const soleCodexConfig = settingsSchema.parse({
    ...settings,
    planningAudit: {
      ...settings.planningAudit,
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
    },
    implementationAudit: {
      ...settings.implementationAudit,
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
    },
    fileAudit: {
      ...settings.fileAudit,
      vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      seedTry: {
        ...settings.fileAudit.seedTry,
        vetters: [{ assistant: "codex", model: "gpt-5.6-sol", effort: "high" }],
      },
    },
    implementationSelfVetExclusions: ["codex"],
  })
  for (const level of ["implementation", "file-audit", "seed-try"] as const) {
    assert.throws(
      () => panelPhases(level, "codex", soleCodexConfig),
      new RegExp(`${level}.*codex.*implementationSelfVetExclusions`),
    )
    assert.throws(
      () => roundPhases("codex", noOverride, soleCodexConfig, undefined, level),
      new RegExp(`${level}.*codex.*implementationSelfVetExclusions`),
    )
  }
  assert.equal(panelPhases("planning", "codex", soleCodexConfig).length, 1)
  assert.throws(
    () => panelPhases("implementation", "codex", soleCodexConfig, true),
    /No vetters remain for implementation audits by codex/,
  )
})
