import type { RoundPhase } from "./phase.js"
import type {
  Assistant,
  AuditorOverride,
  AuditorSeat,
  Effort,
  SelectionOption,
  SplitOption,
} from "./selection.js"
import type {
  Auditor,
  Coder,
  Density,
  PhaseSelection,
  RoundSettings,
} from "./settings.js"
import type { AuditTarget, RoundKind } from "./target.js"

/** One field of a phase's selection, with what named it. */
export type PinnedField<Value extends string = string> = {
  readonly value: Value
  /** What named the field, as the run's settings header prints it. */
  readonly source: string
}

/**
 * What a phase runs on. Every field is named: by the command line, by the
 * phase's own pin or by the assistant's default selection. The assistant's own
 * configuration never enters.
 */
export type PinnedModel = {
  readonly model: PinnedField
  readonly effort: PinnedField<Effort>
}

/** Who fills one phase of a round, and what that phase runs on. */
export type PhaseRun = {
  readonly assistant: Assistant
  readonly model: PinnedModel
}

/** An assistant's default selection, as the settings header names it. */
export function defaultModel(
  assistant: Assistant,
  config: RoundSettings,
  source = "audit-round defaults",
): PinnedModel {
  const { model, effort } = config.defaults[assistant]
  return { model: { value: model, source }, effort: { value: effort, source } }
}

/**
 * What the audit and the rebuttal it shares run on. A listed entry names both
 * fields; a command-line name or tag names what it spells; every field nothing
 * names reads the assistant's default selection.
 */
function auditModel(
  seat: AuditorSeat<SelectionOption>,
  config: RoundSettings,
): PinnedModel {
  const { assistant, override } = seat
  if (override === "none") return defaultModel(assistant, config)
  if ("listed" in override) {
    const source = "audit-round auditors"
    return {
      model: { value: override.listed.model, source },
      effort: { value: override.listed.effort, source },
    }
  }
  if ("defaults" in override)
    return defaultModel(assistant, config, override.option)
  const defaults = defaultModel(assistant, config)
  let model = defaults.model
  if (override.strength !== null) {
    const value = config.strengthModels[assistant][override.strength]
    if (value === undefined)
      throw new Error(
        `No model configured for strengthModels.${assistant}.${override.strength}`,
      )
    model = { value, source: override.option }
  }
  return {
    model,
    effort:
      override.effort !== null
        ? { value: override.effort, source: override.option }
        : defaults.effort,
  }
}

/** The audit and the rebuttal it shares, on what the selection names. */
export function auditPhase(
  seat: AuditorSeat<SelectionOption>,
  config: RoundSettings,
): PhaseRun {
  return { assistant: seat.assistant, model: auditModel(seat, config) }
}

/** Who designs and who picks when turning requirements into an init plan. */
export type PlanDesignRoles = {
  readonly designers: readonly PhaseRun[]
  readonly picker: PhaseRun
}

/**
 * The single owner of who runs the plan designer and picker phases.
 */
export function planDesignRoles(config: RoundSettings): PlanDesignRoles {
  return {
    designers: config.planDesign.designers.map((designer) =>
      implementationPhase(designer, "audit-round plan-design designers"),
    ),
    picker: implementationPhase(
      config.planDesign.picker,
      "audit-round plan-design picker",
    ),
  }
}

/** Who designs and who picks in one split call, and on what. */
export type SplitRoles = {
  readonly designers: readonly {
    readonly run: PhaseRun
    readonly density: Density
  }[]
  readonly picker: PhaseRun
}

/**
 * The single owner of who runs a split call's phases. The settings name the
 * designers and the picker. `--models` replaces the designer list and
 * `--model` the picker for one call, each entry read as an auditor entry is.
 * A tag spells no density, so a command-line designer designs at `normal`.
 */
export function splitRoles(
  config: RoundSettings,
  named: {
    readonly designers?: readonly AuditorSeat<SplitOption>[]
    readonly picker?: AuditorSeat<SplitOption>
  },
): SplitRoles {
  return {
    designers:
      named.designers === undefined
        ? config.split.designers.map((designer) => ({
            run: implementationPhase(designer, "audit-round split designers"),
            density: designer.density,
          }))
        : named.designers.map((seat) => ({
            run: auditPhase(seat, config),
            density: "normal",
          })),
    picker:
      named.picker === undefined
        ? implementationPhase(config.split.picker, "audit-round split picker")
        : auditPhase(named.picker, config),
  }
}

/** Which settings level a round reads its auditors, vetters and ruler from. */
export type AuditLevelKind = RoundKind | "file-audit" | "seed-try"

/**
 * Select the panel in settings order. Fast rounds take the first vetter
 * eligible to review this auditor's report.
 */
export function panelPhases(
  level: AuditLevelKind,
  auditor: Assistant,
  config: RoundSettings,
  fast = false,
): readonly PhaseRun[] {
  const configured = auditRoles(level, config).vetters
  const vetters =
    level !== "planning" &&
    config.implementationSelfVetExclusions.includes(auditor)
      ? configured.filter((vetter) => vetter.assistant !== auditor)
      : configured
  if (vetters.length === 0)
    throw new Error(
      `No vetters remain for ${level} audits by ${auditor} after applying implementationSelfVetExclusions`,
    )
  const source = `audit-round ${level} vetters`
  const selected = fast ? [vetters[0]] : vetters
  return selected.map((vetter) => implementationPhase(vetter, source))
}

/**
 * The merge phase joins two or more reviewed reports into one numbered list on
 * the target audit level's `merger` selection. A seed-try chain borrows
 * `implementationAudit.merger`.
 */
export function mergerPhase(
  level: AuditLevelKind,
  config: RoundSettings,
): PhaseRun {
  const source =
    level === "file-audit"
      ? "audit-round file-audit merger"
      : level === "planning"
        ? "audit-round planning merger"
        : "audit-round implementation merger"
  return implementationPhase(auditRoles(level, config).merger, source)
}

/**
 * The report session compares every build of a seed try in one fresh
 * read-only session on the first auditor in `fileAudit.seedTry.auditors`.
 */
export function seedTryReportPhase(config: RoundSettings): PhaseRun {
  return implementationPhase(
    config.fileAudit.seedTry.auditors[0],
    "audit-round seed-try auditors",
  )
}

/**
 * The watch reads trajectory evidence, so the auditor does not select it:
 * the target work class's audit level names its one writer. A seed-try chain
 * borrows the implementation audit level's watch writer.
 */
export function watchPhase(
  level: RoundKind | "seed-try",
  config: RoundSettings,
): PhaseRun {
  const workClass: RoundKind =
    level === "planning" ? "planning" : "implementation"
  return implementationPhase(
    config[auditLevels[workClass]].watch,
    `audit-round ${workClass} watch`,
  )
}

/**
 * The ruler judges every contest and split on a C or D finding, so the auditor
 * does not select it: the target audit level names its one judge. A seed-try
 * chain uses the implementation audit level's ruler.
 */
export function rulerPhase(
  level: RoundKind | "seed-try",
  config: RoundSettings,
): PhaseRun {
  const source =
    level === "planning"
      ? "audit-round planning ruler"
      : "audit-round implementation ruler"
  return implementationPhase(auditRoles(level, config).ruler, source)
}

/** Who fixes a round, and what named that selection for the settings header. */
export type RoundFixer = {
  readonly fixer: Coder
  readonly fixerSource: string
}

/**
 * The one owner of a target's work class. A commit target is implementation
 * work when any group is in Repo Edu and planning work otherwise. A file
 * target is implementation work.
 */
export function targetWorkClass(target: AuditTarget): RoundKind {
  if (!("groups" in target)) return target.roundKind
  return target.groups.some((group) => group.repository === "repo-edu")
    ? "implementation"
    : "planning"
}

/** Which settings level owns a target's auditor list, vetter panel and ruler. */
export function targetAuditLevel(target: AuditTarget): AuditLevelKind {
  if ("source" in target) return "file-audit"
  if ("groups" in target && target.seedTry !== undefined) return "seed-try"
  return targetWorkClass(target)
}

/** The ordered auditor list that an automatic series reads for this target. */
export function targetAuditors(
  target: AuditTarget,
  config: RoundSettings,
  fast = false,
): readonly Auditor[] {
  const auditors = auditRoles(targetAuditLevel(target), config).auditors
  return fast ? [auditors[0]] : auditors
}

/**
 * The settings level that holds each work class's auditor list, vetter panel
 * and ruler.
 */
export const auditLevels = {
  planning: "planningAudit",
  implementation: "implementationAudit",
} as const satisfies Record<RoundKind, string>

/** The roles every audit level names; a file audit has no ruler. */
export type AuditRoles = {
  readonly auditors: readonly Auditor[]
  readonly vetters: RoundSettings["implementationAudit"]["vetters"]
  readonly ruler: RoundSettings["implementationAudit"]["ruler"] | null
  readonly merger: RoundSettings["implementationAudit"]["merger"]
}

type AuditRolesWithRuler = AuditRoles & {
  readonly ruler: RoundSettings["implementationAudit"]["ruler"]
}

/**
 * The single owner of each audit level's auditor list, vetter panel, ruler and
 * merger. Planning and implementation read their own blocks; a file audit reads
 * `fileAudit` with no ruler; a seed-try chain reads `fileAudit.seedTry` for
 * auditors and vetters and borrows `implementationAudit.ruler` and
 * `implementationAudit.merger`.
 */
export function auditRoles(
  level: RoundKind | "seed-try",
  config: RoundSettings,
): AuditRolesWithRuler
export function auditRoles(
  level: AuditLevelKind,
  config: RoundSettings,
): AuditRoles
export function auditRoles(
  level: AuditLevelKind,
  config: RoundSettings,
): AuditRoles {
  if (level === "file-audit")
    return {
      auditors: config.fileAudit.auditors,
      vetters: config.fileAudit.vetters,
      ruler: null,
      merger: config.fileAudit.merger,
    }
  if (level === "seed-try")
    return {
      auditors: config.fileAudit.seedTry.auditors,
      vetters: config.fileAudit.seedTry.vetters,
      ruler: config.implementationAudit.ruler,
      merger: config.implementationAudit.merger,
    }
  return config[auditLevels[level]]
}

/**
 * The single owner of who fixes a round. Planning work fixes on the planning
 * fixer: every planning round, before and after `ready`, and a commit target
 * whose groups are all in the plan repo. Code work fixes on a coder: an
 * implementation target on its plan's ready assignment, a seed-try chain on
 * its own coder from `fileAudit.seedTry.coders` and any other Repo Edu commit
 * target or file target on the first coder. The caller reads the assignment
 * only for an implementation plan target; an implementation target without one
 * also takes the first coder.
 */
export function roundFixer(
  target: AuditTarget,
  assigned: Coder | null,
  config: RoundSettings,
): RoundFixer {
  const planning: RoundFixer = {
    fixer: config.planningAudit.fixer,
    fixerSource: "audit-round planning fixer",
  }
  const firstCoder: RoundFixer = {
    fixer: config.coders[0],
    fixerSource: "audit-round coders",
  }
  if (targetWorkClass(target) === "planning") return planning
  if ("groups" in target && target.seedTry !== undefined)
    return {
      fixer: target.seedTry.coder,
      fixerSource: "audit-round seed-try coders",
    }
  if ("groups" in target || "source" in target) return firstCoder
  return assigned === null
    ? firstCoder
    : { fixer: assigned, fixerSource: "ready assignment" }
}

/**
 * Who runs each phase of a round. Every phase has one run except the vet,
 * whose panel runs one vet session per eligible vetter in list order. A file
 * audit has no ruler and no watch; a seed-try chain borrows the implementation
 * ruler, merger and watch writer.
 */
export type RoundPhases = Readonly<
  Record<Exclude<RoundPhase, "vet" | "merge" | "rule" | "watch">, PhaseRun>
> & {
  readonly vet: readonly PhaseRun[]
  readonly rule: PhaseRun | null
  readonly watch: PhaseRun | null
}

/**
 * The single owner of who runs each round phase and on what. The runner invokes
 * from this value and the run's settings header prints it, so what a run says
 * it ran on is what it ran with.
 */
export function roundPhases(
  auditor: Assistant,
  override: AuditorOverride,
  config: RoundSettings,
  { fixer, fixerSource }: RoundFixer,
  level: AuditLevelKind,
  fast = false,
): RoundPhases {
  const audit = auditPhase({ assistant: auditor, override }, config)
  return {
    audit,
    vet: panelPhases(level, auditor, config, fast),
    // The rebuttal answers for the audit report on the same model and effort.
    rebut: audit,
    rule: level === "file-audit" ? null : rulerPhase(level, config),
    fix: implementationPhase(fixer, fixerSource),
    watch: level === "file-audit" ? null : watchPhase(level, config),
    close: closePhase(config),
  }
}

/** A coder selection as a phase runs it, under what named it. */
export function implementationPhase(
  coder: Coder,
  source = "ready assignment",
): PhaseRun {
  return {
    assistant: coder.assistant,
    model: {
      model: { value: coder.model, source },
      effort: { value: coder.effort, source },
    },
  }
}

/**
 * Loop-close is no part of a round; it runs alone on its own settings, whoever
 * audits. A field that says `default` reads the assistant's default selection.
 */
export function closePhase(config: RoundSettings): PhaseRun {
  const pin: PhaseSelection = config.close
  const { assistant } = config.close
  const defaults = defaultModel(assistant, config)
  const own = <Value extends string>(value: Value): PinnedField<Value> => ({
    value,
    source: "audit-round settings",
  })
  return {
    assistant,
    model: {
      model: pin.model === "default" ? defaults.model : own(pin.model),
      effort: pin.effort === "default" ? defaults.effort : own(pin.effort),
    },
  }
}

/**
 * Every model a round's phases may name for one assistant, whoever audits:
 * the default selection, the plan-design designers and picker, every class's
 * listed auditors, vetters, ruler, merger and watch writer, the file-audit
 * auditors, vetters and merger, the seed-try coders, auditors and vetters,
 * the planning fixer, the coders, the close's own pin, the split designers
 * and picker and each tier a tag can ask for.
 */
export function namedModels(
  assistant: Assistant,
  config: RoundSettings,
): ReadonlySet<string> {
  const runs: PhaseRun[] = [
    ...[
      ...config.planDesign.designers,
      config.planDesign.picker,
      ...config.planningAudit.auditors,
      ...config.planningAudit.vetters,
      config.planningAudit.ruler,
      config.planningAudit.merger,
      config.planningAudit.fixer,
      config.planningAudit.watch,
      ...config.coders,
      ...config.implementationAudit.auditors,
      ...config.implementationAudit.vetters,
      config.implementationAudit.ruler,
      config.implementationAudit.merger,
      config.implementationAudit.watch,
      ...config.split.designers,
      config.split.picker,
      ...config.fileAudit.auditors,
      ...config.fileAudit.vetters,
      config.fileAudit.merger,
      ...config.fileAudit.seedTry.coders,
      ...config.fileAudit.seedTry.auditors,
      ...config.fileAudit.seedTry.vetters,
    ].map((entry) => implementationPhase(entry)),
    closePhase(config),
  ]
  return new Set([
    config.defaults[assistant].model,
    ...Object.values(config.strengthModels[assistant]).filter(
      (name) => name !== undefined,
    ),
    ...runs
      .filter((run) => run.assistant === assistant)
      .map((run) => run.model.model.value),
  ])
}
