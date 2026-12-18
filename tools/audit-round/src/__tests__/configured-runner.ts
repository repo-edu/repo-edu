import { type CloseInput, runClose as runCloseCore } from "../close.js"
import { runCommand as runCommandCore } from "../command.js"
import {
  capabilityTag as capabilityTagCore,
  type RunEntry,
} from "../output-format.js"
import {
  closeRun as closeRunCore,
  roundRun as roundRunCore,
} from "../output-runs.js"
import {
  type AuditLevelKind,
  defaultModel,
  implementationPhase,
  type PhaseRun,
  panelPhases,
  type RoundFixer,
  roundFixer,
  roundPhases as roundPhasesCore,
  watchPhase,
} from "../phase-runs.js"
import { runRound as runRoundCore } from "../round.js"
import type { RoundInput } from "../round-setup.js"
import {
  type Assistant,
  type AuditorOverride,
  modelStrength as modelStrengthCore,
} from "../selection.js"
import { settingsSchema } from "../settings.js"
import fixture from "./fixtures/settings.json" with { type: "json" }

export * from "../command.js"
export {
  commitPhaseLines,
  commitStamps,
  reviewTimeLine,
} from "../commit-stamps.js"
export * from "../output.js"
export * from "../output-format.js"
export {
  type Context,
  commandText,
  contextChange,
  contextText,
  durationText,
  elapsedText,
  phaseTokenText,
  tokenText,
  toolInputText,
  toolText,
} from "../output-readings.js"
export { closeStamps, type RoundDocuments } from "../output-runs.js"
export * from "../phase.js"
export {
  type AuditLevelKind,
  auditLevels,
  auditPhase,
  auditRoles,
  closePhase,
  defaultModel,
  implementationPhase,
  namedModels,
  type PhaseRun,
  type PinnedField,
  type PinnedModel,
  type PlanDesignRoles,
  panelPhases,
  planDesignRoles,
  type RoundFixer,
  type RoundPhases,
  roundFixer,
  rulerPhase,
  type SplitRoles,
  seedTryReportPhase,
  splitRoles,
  targetAuditLevel,
  targetAuditors,
  targetWorkClass,
  watchPhase,
} from "../phase-runs.js"
export type {
  DeferralChainOutcome,
  FixerSide,
  LandedRecord,
  RoundDependencies,
  RulingRequest,
} from "../round-dependencies.js"
export * from "../round-paths.js"
export {
  type Assistant,
  type AuditorOption,
  type AuditorOverride,
  type AuditorSeat,
  type AuditorSelectionSource,
  assistantForLetter,
  assistantLetters,
  assistants,
  type Effort,
  effortLetters,
  efforts,
  listedSeat,
  noOverride,
  parseAuditor,
  type SelectionOption,
  type SplitOption,
  type Strength,
  selectionTag,
  strengthLetters,
  strengths,
} from "../selection.js"
export {
  callLogFilename,
  designFilename,
  designsFilename,
  pickFilename,
  readSplitNumber,
  type SplitFileKind,
  splitFileNumber,
  splitFolder,
  splitLabel,
  splitRecordsPath,
} from "../split-paths.js"

/** Test inputs stay fixed when an operator edits either settings file. */
export const testSettings = settingsSchema.parse(fixture)

/**
 * Each work class lists its first auditor alone, so an automatic series is
 * done after one read.
 */
export const singleAuditorSettings = {
  ...testSettings,
  planningAudit: {
    ...testSettings.planningAudit,
    auditors: [testSettings.planningAudit.auditors[0]],
  },
  implementationAudit: {
    ...testSettings.implementationAudit,
    auditors: [testSettings.implementationAudit.auditors[0]],
  },
}

/**
 * The work classes list one auditor each on different assistants, so a round
 * shows which list it used.
 */
export const splitAuditorSettings = {
  ...testSettings,
  planningAudit: {
    ...testSettings.planningAudit,
    auditors: [testSettings.planningAudit.auditors[1]],
  },
  implementationAudit: {
    ...testSettings.implementationAudit,
    auditors: [testSettings.implementationAudit.auditors[0]],
  },
}

export const runCommand = (...args: Parameters<typeof runCommandCore>) =>
  runCommandCore(args[0], args[1], { settings: testSettings, ...args[2] })

/** The command a stopped test round names to continue it. */
export const testRerun = "pnpm audit-round run example"

export const roundRun = (
  setup: Parameters<typeof roundRunCore>[0],
  started: number,
  selections: Parameters<typeof roundRunCore>[2],
) => roundRunCore(setup, started, selections, testSettings, testRerun)

export const closeRun = (
  plan: string,
  roots: Parameters<typeof closeRunCore>[1],
  started: number,
  selections: Parameters<typeof closeRunCore>[3],
) => closeRunCore(plan, roots, started, selections, testSettings)

/** The releases startup resolved: Claude's alias only, as the runner asks. */
export const releases = {
  claude: new Map([["opus", "claude-opus-5"]]),
  codex: new Map<string, string>(),
  gemini: new Map<string, string>(),
}

export const runRound = (
  input: RoundInput,
  dependencies: Parameters<typeof runRoundCore>[1],
) => runRoundCore(input, dependencies, releases, testSettings)

export const runClose = (
  input: CloseInput,
  dependencies: Parameters<typeof runCloseCore>[1],
) => runCloseCore(input, dependencies, testSettings)

/** The assistant's default selection under the test settings, as a phase pins it. */
export const pinned = (assistant: Assistant) =>
  defaultModel(assistant, testSettings)

/** The first coder, which fixes code work that has no ready assignment. */
export const testFixer: RoundFixer = {
  fixer: testSettings.coders[0],
  fixerSource: "audit-round coders",
}

/** The first configured coder selection, as the test fixer pins it. */
export const pinnedCoder = () =>
  implementationPhase(testFixer.fixer, testFixer.fixerSource).model

/** The fixture's one implementation vetter, as the round's panel runs it. */
export function testVetter(): PhaseRun {
  const [vetter] = panelPhases("implementation", "codex", testSettings)
  if (vetter === undefined) throw new Error("The test settings list no vetter")
  return vetter
}

/** The fixture's implementation watch writer, as a round's watch runs it. */
export const testWatch = (): PhaseRun =>
  watchPhase("implementation", testSettings)

export const roundPhases = (
  auditor: Assistant,
  override: AuditorOverride,
  settings = testSettings,
  fixer = roundFixer(
    { roundKind: "implementation", plan: "example.md", scope: "1" },
    null,
    settings,
  ),
  level: AuditLevelKind = "implementation",
  fast = false,
) => roundPhasesCore(auditor, override, settings, fixer, level, fast)

export const modelStrength = (
  assistant: Assistant,
  model: string,
  settings = testSettings,
) => modelStrengthCore(assistant, model, settings)

export const capabilityTag = (
  entry: RunEntry,
  configured: Parameters<typeof capabilityTagCore>[1],
) => capabilityTagCore(entry, configured, testSettings)
