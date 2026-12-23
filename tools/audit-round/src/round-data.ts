import { z } from "zod"
import {
  capabilityTag,
  knownFileAuditSeedSchema,
  type RoundFinding,
  roundFindingSchema,
} from "./round-data-findings.js"
import { assistants } from "./selection.js"
import type { Repository } from "./subject.js"

const assistant = z.enum(assistants)
const modelSelection = z.strictObject({
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
})
const tokenUsage = z.strictObject({
  model: z.string().min(1),
  input: z.number().int().nonnegative(),
  cached: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
})
const repository = z.enum(["repo-edu", "plan"])
const effort = z.enum(["low", "medium", "high", "xhigh"])
const fullCommit = z.string().regex(/^[0-9a-f]{40}$/i)
const commitHead = z.string().regex(/^[0-9a-f]{6,40}$/i)
const contentHash = z.string().regex(/^[0-9a-f]{64}$/i)
export const watchGradeSchema = z.enum(["green", "amber", "red"])
export type WatchGrade = z.infer<typeof watchGradeSchema>
/**
 * Where a viewer stop-after-round request ended a range run after a finished
 * implementation round: inside the range's series (`in-range`) or after the
 * range's series ended with another scope due (`after-range`).
 */
export const requestedStopSchema = z.enum(["in-range", "after-range"])
export type RequestedStop = z.infer<typeof requestedStopSchema>
export const watchDocumentNameSchema = z
  .string()
  .regex(/^\S[^/\\\r\n]*$/)
  .refine((name) => name === name.trim() && name !== "." && name !== "..", {
    message: "Watch document must be a filename",
  })
/**
 * Admitted watch result stored on a commit round's fix-owning entry after the
 * watch document has been saved. A watch phase measurement without this object
 * proves no grade.
 */
export const storedWatchResultSchema = z.strictObject({
  grade: watchGradeSchema,
  head: commitHead,
  document: watchDocumentNameSchema,
})
export type StoredWatchResult = z.infer<typeof storedWatchResultSchema>
const auditedHead = z.strictObject({
  repository,
  head: commitHead,
})
const commitGroup = z.strictObject({
  repository,
  commits: z.array(fullCommit).min(1),
  startingHead: commitHead,
})
/**
 * A group the round audited keeps the references shown on the audit report's
 * `Target:` line. A continued round restores its commits and references from
 * the stored group. Older entries carry no references.
 */
const auditedCommitGroup = commitGroup.extend({
  references: z.array(z.string().min(1)).min(1).optional(),
})

const roundStatus = z.enum([
  "in-progress",
  "finished",
  "failed",
  "interrupted",
  "awaiting-ruling",
])
const seriesPoolEntry = z.strictObject({
  assistant,
  model: z.string().min(1),
  effort,
})
/**
 * A continuation names the set of listed auditors the next round runs, in list
 * order. Older single-auditor entries keep one pool entry.
 */
export const seriesAnswerSchema = z
  .strictObject({
    answer: z.union([
      z.enum(["settle", "ready", "stop"]),
      seriesPoolEntry,
      z.array(seriesPoolEntry).min(1),
    ]),
    reason: z.string().min(1),
  })
  .nullable()
const phaseMeasurement = {
  assistant,
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  /**
   * The selection the settings named, before the assistant resolved any alias.
   * Entries written before it was recorded carry none.
   */
  launched: modelSelection.optional(),
  milliseconds: z.number().int().nonnegative(),
  tokens: z.array(tokenUsage),
  peakContext: z
    .strictObject({
      tokens: z.number().int().nonnegative(),
      window: z.number().int().positive().nullable(),
    })
    .nullable(),
  compactions: z.number().int().nonnegative(),
}
/** A vet phase entry carries its vetter's tag, which links its reviews to its model and effort. */
const vetPhaseEntry = z.strictObject({
  phase: z.literal("vet"),
  tag: capabilityTag,
  ...phaseMeasurement,
})
const phaseEntry = z.strictObject({
  phase: z.enum(["audit", "rebut", "merge", "rule", "fix", "watch", "judge"]),
  ...phaseMeasurement,
})
const storedReports = z.strictObject({
  audit: z.literal(true),
  vets: z.array(capabilityTag),
  rebut: z.boolean(),
  rule: z.boolean(),
})
const commonRoundData = z.strictObject({
  target: z.string().min(1),
  round: z.number().int().positive(),
  tag: capabilityTag,
  started: z.string().min(1),
  status: roundStatus,
  settings: z.strictObject({
    /** The round's panel: every vetter that judges its audit report. */
    vetters: z.array(modelSelection.extend({ assistant })).min(1),
    /**
     * The work class's ruler, which names the winners of contests and splits on
     * C or D findings. Entries written before the ruler existed carry none.
     */
    ruler: modelSelection.extend({ assistant }).optional(),
    fix: modelSelection.extend({ assistant }),
  }),
  auditor: modelSelection.extend({
    assistant,
    chosenBy: z.enum(["settings", "--first", "--auditor", "command-line"]),
    /**
     * The selection the audit launched on, with its alias resolved at startup.
     * The series rules match it against each listed auditor, because the
     * assistant may report another model or effort than it was asked for.
     * Entries written before it was recorded carry none and match by the
     * reported selection.
     */
    seat: z.strictObject({ model: z.string().min(1), effort }).optional(),
  }),
  phases: z.array(z.union([vetPhaseEntry, phaseEntry])),
  /** Report results admitted into this entry. Older rounds cannot continue. */
  reports: storedReports.optional(),
  commits: z.array(
    z.strictObject({
      repository,
      sha: fullCommit,
    }),
  ),
  findings: z.array(roundFindingSchema),
  /**
   * One-based auditor position on a multi-auditor round.
   * Omitted on single-auditor rounds.
   */
  auditorIndex: z.number().int().positive().optional(),
  /** New automatic rounds retain the resolved ordered auditor list used for this answer. */
  pool: z.array(seriesPoolEntry).min(1).optional(),
  /** Historical field name retained because replay reads the stored corpus. */
  judge: seriesAnswerSchema,
})

/** One open deferral as its owner reads it from Git, with the full commit ID that cites it. */
const openDeferral = z.strictObject({
  deferringRepository: repository,
  sha: fullCommit,
  position: z.number().int().positive(),
  tier: z.enum(["a", "b", "c", "d"]),
  destination: z.string().min(1),
  title: z.string().min(1),
})

export const planningRoundDataSchema = commonRoundData.extend({
  phase: z.enum(["widening", "detailing"]),
  settling: z.string(),
  /** Historical optional field retained so earlier entries stay readable; nothing reads or writes it. */
  auditedHeads: z.array(auditedHead).min(1).optional(),
  /** Historical optional field retained so earlier entries stay readable; nothing reads or writes it. */
  planHash: contentHash.optional(),
  /**
   * The open deferrals a chained round judged, which its fix receives when the
   * round continues. Only a chained round holds them.
   */
  deferrals: z.array(openDeferral).optional(),
  /**
   * The implementation step scope whose series this chained planning round
   * opened. Present only on a chained round run before a range's first
   * implementation round.
   */
  openedSeriesScope: z.string().min(1).optional(),
})
export const implementationRoundDataSchema = commonRoundData.extend({
  scope: z.string().min(1),
  judgedRepos: z.array(repository),
  /** Historical optional field retained so earlier entries stay readable; nothing reads or writes it. */
  auditedHeads: z.array(auditedHead).min(1).optional(),
  /** Historical optional field retained so earlier entries stay readable; nothing reads or writes it. */
  planHash: contentHash.optional(),
  /**
   * The open deferrals into Repo Edu its audit received, an empty list
   * included, which its fix receives when the round continues.
   */
  deferrals: z.array(openDeferral).optional(),
  /**
   * Where a viewer stop-after-round request ended a range run after this
   * finished round. Stored once on the entry that owns the round's series
   * answer.
   */
  requestedStop: requestedStopSchema.optional(),
})
export const commitRoundDataSchema = commonRoundData.extend({
  originalGroups: z.array(commitGroup).min(1),
  groups: z.array(auditedCommitGroup).min(1),
  judgedRepos: z.array(repository),
  /** Admitted watch result for a build chain, recorded only after its watch document is saved. */
  watch: storedWatchResultSchema.optional(),
})
/** One report finding joined into a merged entry, keyed by 1-based auditor position. */
export const mergedFindingSourceSchema = z.strictObject({
  auditor: z.number().int().positive(),
  finding: z.number().int().positive(),
})
export type MergedFindingSource = z.infer<typeof mergedFindingSourceSchema>

/** One numbered fault in a merged list and the report findings it joins. */
export const mergedGroupSchema = z
  .strictObject({
    number: z.number().int().positive(),
    sources: z.array(mergedFindingSourceSchema).min(1),
    chosen: mergedFindingSourceSchema,
    /** Required when two or more report findings are joined; omitted for single-finding entries. */
    reason: z.string().min(1).optional(),
  })
  .superRefine((group, context) => {
    const hasChosen = group.sources.some(
      (source) =>
        source.auditor === group.chosen.auditor &&
        source.finding === group.chosen.finding,
    )
    if (!hasChosen)
      context.addIssue({
        code: "custom",
        message: "The chosen source must be one of the group's joined findings",
        path: ["chosen"],
      })
    if (group.sources.length >= 2 && group.reason === undefined)
      context.addIssue({
        code: "custom",
        message: "A multi-finding group requires a grouping reason",
        path: ["reason"],
      })
    if (group.sources.length === 1 && group.reason !== undefined)
      context.addIssue({
        code: "custom",
        message: "A single-finding group carries no grouping reason",
        path: ["reason"],
      })
  })
export type MergedGroup = z.infer<typeof mergedGroupSchema>

export const fileAuditRoundDataSchema = commonRoundData.extend({
  source: z.string().min(1),
  judgedRepos: z.array(repository),
  /**
   * The stored seeds handed to this file round's audit and vet phases, an
   * empty list included, so a continued round passes the same list to vet.
   */
  knownSeeds: z.array(knownFileAuditSeedSchema).optional(),
})

const commonSeriesMergeRoundData = z.strictObject({
  entryKind: z.literal("merge"),
  target: z.string().min(1),
  round: z.number().int().positive(),
  tag: capabilityTag,
  started: z.string().min(1),
  status: roundStatus,
  settings: z.strictObject({
    merger: modelSelection.extend({ assistant }),
    fix: modelSelection.extend({ assistant }),
  }),
  merger: modelSelection.extend({ assistant }),
  reports: z.strictObject({
    merge: z.boolean(),
  }),
  groups: z.array(mergedGroupSchema),
  findings: z.array(roundFindingSchema),
  commits: z.array(
    z.strictObject({
      repository,
      sha: fullCommit,
    }),
  ),
  /** New automatic rounds retain the resolved ordered auditor list used for this answer. */
  pool: z.array(seriesPoolEntry).min(1).optional(),
  /** Historical field name retained because replay reads the stored corpus. */
  judge: seriesAnswerSchema,
})

const seriesMergePhaseEntry = z.strictObject({
  phase: z.enum(["merge", "fix", "watch", "judge"]),
  ...phaseMeasurement,
})

/**
 * The extra round-data entry written when a multi-auditor planning round runs a
 * merge phase.
 */
export const planningMergeRoundDataSchema = commonSeriesMergeRoundData.extend({
  phase: z.enum(["widening", "detailing"]),
  settling: z.string(),
  phases: z.array(seriesMergePhaseEntry),
})

/**
 * The extra round-data entry written when a multi-auditor implementation round
 * runs a merge phase.
 */
export const implementationMergeRoundDataSchema =
  commonSeriesMergeRoundData.extend({
    scope: z.string().min(1),
    judgedRepos: z.array(repository),
    phases: z.array(seriesMergePhaseEntry),
    /**
     * Where a viewer stop-after-round request ended a range run after this
     * finished round. Stored once on the entry that owns the round's series
     * answer.
     */
    requestedStop: requestedStopSchema.optional(),
  })

/**
 * The extra round-data entry written when a multi-auditor commit round runs a
 * merge phase. Commit `auditedCommitGroup[]` stays on each report entry so
 * `groups` holds `MergedGroup[]` without colliding.
 */
export const commitMergeRoundDataSchema = commonSeriesMergeRoundData.extend({
  judgedRepos: z.array(repository),
  phases: z.array(seriesMergePhaseEntry),
  /** Admitted watch result for a build chain, recorded only after its watch document is saved. */
  watch: storedWatchResultSchema.optional(),
})

/**
 * The extra round-data entry written when a multi-auditor file round runs a
 * merge phase. It holds the merge phase, the merged list, the fix phase and
 * any landed fix commits, while each auditor's report keeps its own entry.
 */
export const fileAuditMergeRoundDataSchema = z.strictObject({
  entryKind: z.literal("merge"),
  target: z.string().min(1),
  round: z.number().int().positive(),
  tag: capabilityTag,
  started: z.string().min(1),
  status: roundStatus,
  source: z.string().min(1),
  judgedRepos: z.array(repository),
  settings: z.strictObject({
    merger: modelSelection.extend({ assistant }),
    fix: modelSelection.extend({ assistant }),
  }),
  merger: modelSelection.extend({ assistant }),
  phases: z.array(
    z.strictObject({
      phase: z.enum(["merge", "fix"]),
      ...phaseMeasurement,
    }),
  ),
  reports: z.strictObject({
    merge: z.boolean(),
  }),
  groups: z.array(mergedGroupSchema),
  findings: z.array(roundFindingSchema),
  commits: z.array(
    z.strictObject({
      repository,
      sha: fullCommit,
    }),
  ),
  judge: z.null(),
})

export const planningRoundEntrySchema = z.union([
  planningRoundDataSchema,
  planningMergeRoundDataSchema,
])
export const implementationRoundEntrySchema = z.union([
  implementationRoundDataSchema,
  implementationMergeRoundDataSchema,
])
export const commitRoundEntrySchema = z.union([
  commitRoundDataSchema,
  commitMergeRoundDataSchema,
])
export const fileAuditRoundEntrySchema = z.union([
  fileAuditRoundDataSchema,
  fileAuditMergeRoundDataSchema,
])

export const roundDataSchema = z.union([
  planningRoundDataSchema,
  implementationRoundDataSchema,
  commitRoundDataSchema,
  fileAuditRoundDataSchema,
])
const commonDisprovedFinding = {
  date: z.iso.date(),
  reason: z.string().min(1),
}
const attachedRuling = z.strictObject({
  ...commonDisprovedFinding,
  target: z.string().min(1),
  round: z.number().int().positive(),
  finding: z.number().int().positive(),
})
const auditRulingSchema = z.union([
  attachedRuling.extend({
    side: z.enum(["finding", "vet"]).optional(),
  }),
  attachedRuling.extend({ revision: capabilityTag }),
  /** The vetters whose verdicts were right, read as a round's winner list. */
  attachedRuling.extend({ vetters: z.array(capabilityTag).min(1) }),
  z.strictObject({
    ...commonDisprovedFinding,
    auditor: z.strictObject({
      model: z.string().min(1),
      effort,
    }),
  }),
])
const implementationFindingSchema = z.strictObject({
  ...commonDisprovedFinding,
  coder: z.strictObject({
    model: z.string().min(1),
    effort,
  }),
  tier: z.enum(["A", "B", "C", "D"]),
})
export const disprovedFindingSchema = z.union([
  auditRulingSchema,
  implementationFindingSchema,
])
export const planningRoundFileSchema = z.strictObject({
  rounds: z.array(planningRoundEntrySchema),
  disproved: z.array(auditRulingSchema),
})
export const implementationRoundFileSchema = z.strictObject({
  rounds: z.array(implementationRoundEntrySchema),
  disproved: z.array(disprovedFindingSchema),
})
export const commitRoundFileSchema = z.strictObject({
  rounds: z.array(commitRoundEntrySchema),
})
export const fileAuditRoundFileSchema = z.strictObject({
  rounds: z.array(fileAuditRoundEntrySchema),
})
export type RoundStatus = z.infer<typeof roundStatus>
export type SeriesPoolEntry = z.infer<typeof seriesPoolEntry>
export type SeriesAnswer = NonNullable<z.infer<typeof seriesAnswerSchema>>
export type SeriesDecision = SeriesAnswer["answer"]
/** What the current automatic-series rules return: an ending or the ordered due auditors. */
export type ComputedSeriesDecision =
  "settle" | "ready" | "stop" | readonly [SeriesPoolEntry, ...SeriesPoolEntry[]]
export type ComputedSeriesAnswer = {
  readonly answer: ComputedSeriesDecision
  readonly reason: string
}
export type RoundData = z.infer<typeof roundDataSchema>
export type RoundPhaseEntry = RoundData["phases"][number]
export type DisprovedFinding = z.infer<typeof disprovedFindingSchema>
export type PlanRoundDataFile =
  | z.infer<typeof planningRoundFileSchema>
  | z.infer<typeof implementationRoundFileSchema>
export type CommitRoundDataFile = z.infer<typeof commitRoundFileSchema>
export type FileAuditRoundDataFile = z.infer<typeof fileAuditRoundFileSchema>
export type RoundDataFile =
  PlanRoundDataFile | CommitRoundDataFile | FileAuditRoundDataFile
export type PlanningRoundData = z.infer<typeof planningRoundDataSchema>
export type ImplementationRoundData = z.infer<
  typeof implementationRoundDataSchema
>
export type CommitRoundData = z.infer<typeof commitRoundDataSchema>
export type FileAuditRoundData = z.infer<typeof fileAuditRoundDataSchema>
export type PlanningMergeRoundData = z.infer<
  typeof planningMergeRoundDataSchema
>
export type ImplementationMergeRoundData = z.infer<
  typeof implementationMergeRoundDataSchema
>
export type CommitMergeRoundData = z.infer<typeof commitMergeRoundDataSchema>
export type FileAuditMergeRoundData = z.infer<
  typeof fileAuditMergeRoundDataSchema
>
export type MergeRoundData =
  | PlanningMergeRoundData
  | ImplementationMergeRoundData
  | CommitMergeRoundData
  | FileAuditMergeRoundData
export type PlanningRoundEntry = z.infer<typeof planningRoundEntrySchema>
export type ImplementationRoundEntry = z.infer<
  typeof implementationRoundEntrySchema
>
export type CommitRoundEntry = z.infer<typeof commitRoundEntrySchema>
export type FileAuditRoundEntry = z.infer<typeof fileAuditRoundEntrySchema>
export type RoundEntry =
  | PlanningRoundEntry
  | ImplementationRoundEntry
  | CommitRoundEntry
  | FileAuditRoundEntry
export type ModelTokenUsage = z.infer<typeof tokenUsage>
export type LandedCommit = RoundData["commits"][number]

export type StoredReports = Readonly<{
  audit: true
  vets: readonly string[]
  rebut: boolean
  rule: boolean
}>

export type RoundAccount = {
  readonly settling: string
  readonly judgedRepos: readonly Repository[]
  readonly findings: readonly RoundFinding[]
  readonly reports?: StoredReports
}

/**
 * Whether a round stopped early: it failed, was interrupted or waits for a
 * ruling. A rerun continues such a round, and it is one of the marks that
 * start a plan's range list at that range.
 */
export function stoppedEarly(entry: { readonly status: RoundStatus }): boolean {
  return (
    entry.status === "failed" ||
    entry.status === "interrupted" ||
    entry.status === "awaiting-ruling"
  )
}

/** Split the allocated name into the target-wide identity stored in JSON. */
export function roundDataIdentity(nameStart: string): {
  readonly target: string
  readonly round: number
} {
  const match = /^(.+)-(\d{2,})$/.exec(nameStart)
  if (match === null) throw new Error(`Invalid round identity: ${nameStart}`)
  return { target: match[1], round: Number(match[2]) }
}
