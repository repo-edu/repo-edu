import { z } from "zod"
import { fullTagPattern } from "./subject.js"

/** Fixed loopback host, port and URL for the standing local viewer server. */
export const VIEWER_HOST = "127.0.0.1"
export const VIEWER_PORT = 4317
export const VIEWER_URL = `http://${VIEWER_HOST}:${VIEWER_PORT}`

/** Per-run browser URL in the standing local viewer. */
export function viewerRunUrl(runId: string): string {
  return `${VIEWER_URL}/runs/${encodeURIComponent(runId)}`
}

/** Lane identifier used by single-lane commands. */
export const DEFAULT_LANE_ID = "default"

const capabilityTagSchema = z.string().regex(fullTagPattern)

export const viewerAssistantSchema = z.enum(["claude", "codex", "gemini"])
export type ViewerAssistant = z.infer<typeof viewerAssistantSchema>

export const viewerPhaseSchema = z.enum([
  "pick",
  "design",
  "plan-design",
  "plan-pick",
  "audit",
  "vet",
  "rebut",
  "merge",
  "rule",
  "fix",
  "implement",
  "watch",
  "close",
  "try-report",
  "step",
])
export type ViewerPhase = z.infer<typeof viewerPhaseSchema>

/**
 * Default Level-2 phase-group key shared by the runner and viewer when an
 * event does not override grouping for a shared lane: parallel vetters share
 * `"vet"`, split designers share `"design"`, plan designers share
 * `"plan-design"`, runner steps use `"step:<slotKey>"` and every other phase
 * uses its slot key.
 */
export function defaultPhaseGroupKey(
  phase: ViewerPhase,
  slotKey: string,
): string {
  if (phase === "vet") return "vet"
  if (phase === "design") return "design"
  if (phase === "plan-design") return "plan-design"
  if (phase === "step") return `step:${slotKey}`
  return slotKey
}

export const viewerModelSelectionSchema = z.strictObject({
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  tag: capabilityTagSchema.nullable().default(null),
})
export type ViewerModelSelection = z.infer<typeof viewerModelSelectionSchema>

export const viewerContextSchema = z.strictObject({
  tokens: z.number().int().nonnegative(),
  window: z.number().int().positive().nullable(),
})
export type ViewerContext = z.infer<typeof viewerContextSchema>

export const viewerTokenUsageSchema = z.strictObject({
  model: z.string().min(1),
  input: z.number().int().nonnegative(),
  cached: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
})
export type ViewerTokenUsage = z.infer<typeof viewerTokenUsageSchema>

/**
 * The three assistant-time readings printed on a slot's terminal stamp, in
 * milliseconds, from the emitting output's `RunClock` (which excludes time the
 * user spends on a ruling).
 */
export const slotClockSchema = z.strictObject({
  slotMs: z.number().int().nonnegative(),
  spanLabel: z.string().min(1),
  spanMs: z.number().int().nonnegative(),
  runMs: z.number().int().nonnegative(),
})
export type SlotClock = z.infer<typeof slotClockSchema>

/** One report finding of a merged entry, keyed by 1-based auditor position. */
export const rulingQuestionSourceSchema = z.strictObject({
  auditor: z.number().int().positive(),
  finding: z.number().int().positive(),
})
export type RulingQuestionSource = z.infer<typeof rulingQuestionSourceSchema>

/**
 * What the user answers on one finding:
 * - `winner`: the winner of a serious contest or split.
 * - `choice`: what the fix does when the reviews or the ruler leave a choice.
 * - `winner-and-choice`: both, on a merged entry that needs a single-panel
 *   winner and a choice (`mergedRulingQuestions` in `file-audit-merge.ts` owns
 *   the causes).
 *
 * When a merged entry's disputed findings had different vet panels, each open
 * disputed finding gets its own `winner` question carrying `source` and that
 * finding's `panel` (any choice stays on the merged entry without `source`).
 * When a merged entry's single-panel winner question still has a narrower panel
 * than `WaitingRuling.panel`, it carries its own `panel` without `source`.
 */
export const rulingQuestionSchema = z
  .strictObject({
    finding: z.number().int().positive(),
    needs: z.enum(["winner", "choice", "winner-and-choice"]),
    source: rulingQuestionSourceSchema.optional(),
    panel: z.array(capabilityTagSchema).min(1).readonly().optional(),
  })
  .superRefine((question, context) => {
    if (question.source !== undefined && question.needs !== "winner") {
      context.addIssue({
        code: "custom",
        message: "A source-specific question asks only for a winner",
        path: ["source"],
      })
    }
    if (question.panel !== undefined && question.needs === "choice") {
      context.addIssue({
        code: "custom",
        message: "A choice-only question carries no vetter panel",
        path: ["panel"],
      })
    }
  })
export type RulingQuestion = z.infer<typeof rulingQuestionSchema>

/**
 * Which reviewed roles use the same selected model and effort as the fix:
 * - `"auditor"` on a single-report round matching only the auditor
 * - `"neither"` when no auditor or panel vetter matches
 * - `{ vet }` when only a panel vetter matches, named by its tag
 * - `{ auditor: true, vet }` on a single-report round matching both roles
 * - `{ auditors, vet? }` on a merged round matching one or more non-empty
 *   auditors by 1-based lane position, plus an optional matching panel vetter
 */
export const fixerSideSchema = z.union([
  z.enum(["auditor", "neither"]),
  z.strictObject({ vet: capabilityTagSchema }),
  z.strictObject({ auditor: z.literal(true), vet: capabilityTagSchema }),
  z.strictObject({
    auditors: z.array(z.number().int().positive()).min(1).readonly(),
    vet: capabilityTagSchema.optional(),
  }),
])
export type FixerSide = z.infer<typeof fixerSideSchema>

/** What a waiting run asks, shared by the ruling socket, notice and viewer events. */
export const waitingRulingSchema = z.strictObject({
  /** The plan stem or commit label the commands name the run by. */
  target: z.string().min(1),
  /** The round or step, as the run's own title names it. */
  title: z.string().min(1),
  /**
   * The ruling a fix or an implementer wrote; null for the questions
   * the runner asks before the fix starts, which have no ruling document.
   */
  ruling: z.string().min(1).nullable(),
  /** The round's reports the chat reads; an implementer has none. */
  reports: z.array(z.string().min(1)).readonly(),
  /**
   * Which reviewed roles run on the fix's model and effort; null for an
   * implementer.
   */
  fixerSide: fixerSideSchema.nullable(),
  /** The findings the user answers, each with what it needs. */
  questions: z.array(rulingQuestionSchema).readonly(),
  /**
   * The round-level panel tags a winner may name when a question carries no
   * `panel` of its own. On a single-report round these are that report's panel
   * tags; on a merged multi-auditor round they are the deduplicated union of
   * non-empty slots' panel tags, while any winner question whose own panel
   * differs carries its own `panel`. An implementer has none.
   */
  panel: z.array(capabilityTagSchema).readonly(),
})
export type WaitingRuling = z.infer<typeof waitingRulingSchema>

export const viewerLaneKindSchema = z.enum(["default", "chain", "auditor"])
export type ViewerLaneKind = z.infer<typeof viewerLaneKindSchema>

export const viewerLaneStatusSchema = z.enum([
  "pending",
  "in-progress",
  "building",
  "auditing",
  "built",
  "awaiting-ruling",
  "finished",
  "red-watch",
  "failed",
  "interrupted",
])
export type ViewerLaneStatus = z.infer<typeof viewerLaneStatusSchema>

export const viewerRunStatusSchema = z.enum([
  "running",
  "awaiting-ruling",
  "finished",
  "red-watch",
  "failed",
  "interrupted",
  "disconnected",
])
export type ViewerRunStatus = z.infer<typeof viewerRunStatusSchema>

export const viewerSlotStatusSchema = z.enum([
  "finished",
  "failed",
  "needs-ruling",
  "interrupted",
])
export type ViewerSlotStatus = z.infer<typeof viewerSlotStatusSchema>

export const viewerReportKindSchema = z.enum([
  "watch",
  "design",
  "pick",
  "try-report",
])
export type ViewerReportKind = z.infer<typeof viewerReportKindSchema>

export const viewerWatchGradeSchema = z.enum(["green", "amber", "red"])
export type ViewerWatchGrade = z.infer<typeof viewerWatchGradeSchema>

export const viewerNoticeLevelSchema = z.enum(["info", "warning", "section"])
export type ViewerNoticeLevel = z.infer<typeof viewerNoticeLevelSchema>

const eventEnvelope = {
  runId: z.string().min(1),
  timestamp: z.number().int().nonnegative(),
}

const slotScope = {
  laneId: z.string().min(1).nullable(),
  roundId: z.string().min(1),
  slotKey: z.string().min(1),
  clock: slotClockSchema,
}

export const runStartedEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("run-started"),
  command: z.string().min(1),
  commandKind: z.string().min(1),
  target: z.string().min(1),
  title: z.string().min(1),
  continues: z.array(z.string().min(1)).readonly().default([]),
})

export const laneUpdatedEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("lane-updated"),
  laneId: z.string().min(1),
  roundId: z.string().min(1).nullable(),
  kind: viewerLaneKindSchema,
  index: z.number().int().positive(),
  label: z.string().min(1),
  assistant: viewerAssistantSchema.nullable(),
  model: z.string().min(1).nullable(),
  effort: z.string().min(1).nullable(),
  worktreePath: z.string().min(1).nullable(),
  status: viewerLaneStatusSchema,
})

export const roundPlannedPhaseSchema = z.strictObject({
  slotKey: z.string().min(1),
  phase: viewerPhaseSchema,
  assistant: viewerAssistantSchema,
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  source: z.string().min(1),
})
export type RoundPlannedPhase = z.infer<typeof roundPlannedPhaseSchema>

export const stopAfterRoundRequestSchema = z.strictObject({
  type: z.literal("stop-after-round"),
})
export const viewerRequestSchema = stopAfterRoundRequestSchema
export type ViewerRequest = z.infer<typeof viewerRequestSchema>

export const roundStartedEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("round-started"),
  laneId: z.string().min(1).nullable(),
  roundId: z.string().min(1),
  name: z.string().min(1),
  title: z.string().min(1),
  label: z.string().min(1),
  target: z.string().min(1),
  spanLabel: z.string().min(1),
  openingNote: z.string().min(1).nullable(),
  logPath: z.string().min(1),
  markdownPath: z.string().min(1).nullable(),
  phases: z.array(roundPlannedPhaseSchema).readonly(),
  stopAfter: z.boolean().default(false),
})

export const slotKeptEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("slot-kept"),
  laneId: z.string().min(1).nullable(),
  roundId: z.string().min(1),
  slotKey: z.string().min(1),
  phase: z.literal("audit"),
  /** One-based auditor position whose report this kept audit belongs to, or null on a single-auditor round. */
  auditor: z.number().int().positive().nullable(),
  phaseGroupKey: z.string().min(1),
  assistant: viewerAssistantSchema,
  selection: viewerModelSelectionSchema,
  reportPath: z.string().min(1),
  outcome: z.string().nullable(),
})

export const slotStartedEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("slot-started"),
  phase: viewerPhaseSchema,
  /** One-based auditor position whose report this phase belongs to, or null when not tied to an auditor lane. */
  auditor: z.number().int().positive().nullable(),
  /**
   * Optional Level-2 phase-group key inside the slot's lane or converging
   * container. Emitted explicitly when sibling slots of the same phase stack
   * inside one Level-1 lane (for example parallel auditors' `audit`, `vet`,
   * `rebut` and `rule` slots inside a seed-try `chain-<i>` column).
   */
  phaseGroupKey: z.string().min(1).optional(),
  assistant: viewerAssistantSchema.nullable(),
  selection: viewerModelSelectionSchema.nullable(),
  mode: z.enum(["fresh", "resumed"]).nullable(),
  /** Output report path written by audit, vet, rebut, rule or merge phases; null otherwise. */
  reportPath: z.string().min(1).nullable(),
})

export const sessionEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("session"),
  sessionId: z.string().min(1),
})

export const modelEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("model"),
  assistant: viewerAssistantSchema,
  selection: viewerModelSelectionSchema,
})

export const contextEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("context"),
  context: viewerContextSchema,
})

export const tokensEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("tokens"),
  models: z.array(viewerTokenUsageSchema).readonly(),
})

export const compactionEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("compaction"),
  count: z.number().int().positive(),
})

export const textEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("text"),
  text: z.string(),
})

export const toolEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("tool"),
  invocation: z.string().min(1),
  stepMs: z.number().int().nonnegative(),
  context: viewerContextSchema.nullable(),
  contextDelta: z.number().int().nullable(),
})

export const reportEventSchema = z
  .strictObject({
    ...eventEnvelope,
    type: z.literal("report"),
    laneId: z.string().min(1).nullable(),
    roundId: z.string().min(1).nullable(),
    slotKey: z.string().min(1).nullable(),
    kind: viewerReportKindSchema,
    /** File path as a display label only; null when none exists. */
    path: z.string().min(1).nullable(),
    content: z.string(),
    /** Admitted watch grade when `kind === "watch"`; omitted on other reports and older logs. */
    grade: viewerWatchGradeSchema.optional(),
  })
  .superRefine((event, context) => {
    if (event.grade !== undefined && event.kind !== "watch") {
      context.addIssue({
        code: "custom",
        message: "Only watch reports carry a watch grade",
        path: ["grade"],
      })
    }
  })

export const noticeEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("notice"),
  laneId: z.string().min(1).nullable(),
  roundId: z.string().min(1).nullable(),
  slotKey: z.string().min(1).nullable(),
  level: viewerNoticeLevelSchema,
  text: z.string(),
})

export const diagnosticEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("diagnostic"),
  text: z.string(),
})

export const rulingRequestedEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("ruling-requested"),
  laneId: z.string().min(1).nullable(),
  roundId: z.string().min(1),
  slotKey: z.string().min(1).nullable(),
  ruling: waitingRulingSchema,
  /** Ruling document Markdown read once when the wait begins; null when none exists. */
  rulingText: z.string().nullable(),
})

export const rulingAnsweredEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("ruling-answered"),
  laneId: z.string().min(1).nullable(),
  roundId: z.string().min(1),
  target: z.string().min(1),
  answered: z.boolean(),
  summary: z.string().nullable(),
})

export const slotFinishedEventSchema = z.strictObject({
  ...eventEnvelope,
  ...slotScope,
  type: z.literal("slot-finished"),
  status: viewerSlotStatusSchema,
  reason: z.string().nullable(),
  outcome: z.string().nullable(),
  tokens: z.array(viewerTokenUsageSchema).readonly(),
})

export const slotOutcomeEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("slot-outcome"),
  laneId: z.string().min(1).nullable(),
  roundId: z.string().min(1),
  slotKey: z.string().min(1),
  outcome: z.string().min(1),
})

export const stopRequestedEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("stop-requested"),
})

export const runFinishedEventSchema = z.strictObject({
  ...eventEnvelope,
  type: z.literal("run-finished"),
  status: z.enum(["finished", "red-watch", "failed", "interrupted"]),
  exitCode: z.number().int(),
  elapsedMs: z.number().int().nonnegative(),
})

export const viewerEventSchema = z.discriminatedUnion("type", [
  runStartedEventSchema,
  laneUpdatedEventSchema,
  roundStartedEventSchema,
  slotKeptEventSchema,
  slotStartedEventSchema,
  sessionEventSchema,
  modelEventSchema,
  contextEventSchema,
  tokensEventSchema,
  compactionEventSchema,
  textEventSchema,
  toolEventSchema,
  reportEventSchema,
  noticeEventSchema,
  diagnosticEventSchema,
  rulingRequestedEventSchema,
  rulingAnsweredEventSchema,
  slotFinishedEventSchema,
  slotOutcomeEventSchema,
  stopRequestedEventSchema,
  runFinishedEventSchema,
])
export type ViewerEvent = z.infer<typeof viewerEventSchema>

/** One waiting ruling surfaced in a run-switcher entry. */
export const viewerWaitingRulingSummarySchema = z.strictObject({
  target: z.string().min(1),
  title: z.string().min(1),
  laneId: z.string().min(1).nullable(),
  roundId: z.string().min(1),
  slotKey: z.string().min(1).nullable(),
})
export type ViewerWaitingRulingSummary = z.infer<
  typeof viewerWaitingRulingSummarySchema
>

/** One run summary listed in the viewer's run switcher (live or logged finished). */
export const viewerRunEntrySchema = z.strictObject({
  runId: z.string().min(1),
  command: z.string().min(1),
  commandKind: z.string().min(1),
  target: z.string().min(1),
  title: z.string().min(1),
  status: viewerRunStatusSchema,
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().nullable(),
  waitingRulings: z.array(viewerWaitingRulingSummarySchema).readonly(),
})
export type ViewerRunEntry = z.infer<typeof viewerRunEntrySchema>

/** Event sink passed beside the terminal in `tools/audit-round`. */
export type ViewerSink = {
  readonly emit: (event: ViewerEvent) => void
  readonly onRequest?: (handler: (request: ViewerRequest) => void) => void
}
