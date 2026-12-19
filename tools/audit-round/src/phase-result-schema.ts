import { basename } from "node:path"
import { z } from "zod"
import {
  fileAuditMergeReport,
  fileAuditMergeSchema,
} from "./file-audit-merge.js"
import { watchGradeSchema } from "./glance.js"
import type {
  FinishedReport,
  PhaseControlResult,
  PhaseFailure,
  PhaseInput,
  PhaseResult,
  RulerScope,
  WatchResult,
} from "./phase.js"
import {
  auditReport,
  auditSchema,
  fileAuditSeedInput,
  findingTier,
  settlingAdvice,
} from "./report.js"
import type { FixSeedEntry } from "./round-data-findings.js"
import { rulerReport, rulerSchema } from "./ruler-report.js"
import { seedTryReportSchema } from "./seed-try-report.js"
import { designSchema, pickSchema } from "./split-result-schema.js"
import { rebuttalReport, rebuttalSchema, vetReport, vetSchema } from "./vet.js"

const completedStatus = z.enum(["finished", "failed"])
const status = z.enum(["finished", "failed", "needs-ruling"])
const reason = z.string().nullable().describe("The reason the phase failed")
const ending = {
  reason,
  closingNote: z.string().describe("The phase's closing note in Markdown"),
}
const fixEnding = {
  reason,
  closingNote: z
    .string()
    .describe(
      "The phase's closing note in Markdown. Give every finding, including drops, its own ### heading like '### 1. [B] Accept — Title'. Use the merged number when available. Put the final verdict (Accept, Drop or Revise) immediately after the bracketed tier, before the title. Follow the ruling when there is one. For a tier change use the final tier first, as in '### 5. [C] Revise from [B] — Title'. Omit any Settling line because the runner appends it.",
    ),
}

const settledSeed = z.strictObject({
  tier: findingTier.describe(
    "Final tier (A to D) after kept revisions, winners and choices",
  ),
  ...fileAuditSeedInput.shape,
})

const fixSeedEntry = z.union([
  z.strictObject({
    finding: z.int().positive().describe("Audit report finding number"),
    outcome: z.literal("seed"),
    seed: settledSeed,
  }),
  z.strictObject({
    finding: z.int().positive().describe("Audit report finding number"),
    outcome: z.literal("dropped"),
    seed: z.null(),
  }),
])

const fileFixSchema = z.strictObject({
  status,
  ...fixEnding,
  settling: z.null().describe("Always null on a file target"),
  seeds: z
    .array(fixSeedEntry)
    .nullable()
    .describe(
      "When finished, one entry per uncited audit finding that needs a plan plus any other uncited finding turned into a seed by a user ruling; null when not finished",
    ),
})

const schemas = {
  fix: z.strictObject({
    status,
    ...fixEnding,
    settling: settlingAdvice.nullable().describe("The widening recommendation"),
  }),
  implement: z.strictObject({ status, ...ending }),
  close: z.strictObject({ status: completedStatus, ...ending }),
  "plan-pick": z.strictObject({ status: completedStatus, ...ending }),
}

export const planDesignSchema = z.strictObject({
  structure: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Answer to question 1 (Structure) in Markdown: who owns each responsibility and what crosses the boundaries between the parts",
    ),
  behaviour: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Answer to question 2 (Behaviour) in Markdown: what the user sees in cases that distinguish plausible solutions, which rule produces it and how the alternative behaves",
    ),
  choices: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Answer to question 3 (Choices) in Markdown: which decisions belong together, why prefer this arrangement over the strongest alternative and what each costs to maintain",
    ),
  feasibility: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Answer to question 4 (Feasibility) in Markdown: which facts about the repository, dependencies, product boundaries and shipped decisions support or rule out this arrangement",
    ),
})

export type PlanDesignResult = z.infer<typeof planDesignSchema>

type StructuredPhase = keyof typeof schemas

/** A blank reason states nothing, so every status reads it as no reason. */
function statedReason(reason: string | null): string | null {
  return reason?.trim() ? reason : null
}

export function structuredPhaseResult(
  phase: StructuredPhase,
  sessionId: string,
  value: unknown,
  fileAudit = false,
): { result: PhaseControlResult<StructuredPhase>; text: string } {
  const fileFix =
    phase === "fix" && fileAudit ? fileFixSchema.parse(value) : null
  const fix = phase === "fix" && !fileAudit ? schemas.fix.parse(value) : null
  const answer = fileFix ?? fix ?? schemas[phase].parse(value)
  const { status, closingNote } = answer
  const reason = statedReason(answer.reason)
  const advice = fix?.settling ?? null
  if (status !== "finished" && advice !== null)
    throw new Error("Only a finished fix returns settling advice")
  if (fileFix !== null) {
    if (status !== "finished" && fileFix.seeds !== null)
      throw new Error("Only a finished file-audit fix returns settled seeds")
    if (status === "finished" && fileFix.seeds === null)
      throw new Error("A finished file-audit fix needs its settled seeds list")
  }
  if (status === "failed") {
    if (reason === null) throw new Error("A failed phase needs a reason")
    return {
      result: { status, sessionId, reason },
      text: closingNote,
    }
  }
  if (reason !== null)
    throw new Error("Only a failed phase returns a failure reason")
  if (status === "needs-ruling")
    return { result: { status, sessionId }, text: closingNote }
  if (phase !== "fix")
    return { result: { status, sessionId }, text: closingNote }

  const recommendation =
    advice === null ? null : `${advice.recommendation}. ${advice.reason}`
  const seeds: readonly FixSeedEntry[] | undefined =
    fileFix === null ? undefined : (fileFix.seeds ?? undefined)
  return {
    result: {
      status,
      sessionId,
      settling: recommendation,
      ...(seeds === undefined ? {} : { seeds }),
    },
    text: [closingNote, recommendation && `Settling: ${recommendation}`]
      .filter(Boolean)
      .join("\n\n"),
  }
}

type ResultContract = {
  readonly file?: string
  readonly schema: string
  readonly recognise: (value: unknown) => { readonly note?: string } | null
  readonly read: (
    sessionId: string,
    value: unknown,
  ) => {
    readonly result: PhaseResult
    readonly text?: string
    readonly displayText?: string
  }
}

type ReportDetails<T extends FinishedReport = FinishedReport> =
  T extends FinishedReport ? Omit<T, "status" | "sessionId"> : never

function resultShape<Shape>(
  definition: z.ZodType<Shape>,
  closingNote?: (answer: Shape) => string,
): Pick<ResultContract, "schema" | "recognise"> {
  return {
    schema: JSON.stringify(z.toJSONSchema(definition, { target: "draft-7" })),
    recognise(value) {
      const answer = definition.safeParse(value)
      if (!answer.success) return null
      return closingNote === undefined ? {} : { note: closingNote(answer.data) }
    },
  }
}

const documentEnding = { status: completedStatus, reason }

function documentResult<Payload>(
  sessionId: string,
  ending: { status: z.infer<typeof completedStatus>; reason: string | null },
  payload: Payload | null,
  name: string,
): { result: PhaseFailure } | { payload: Payload } {
  const { status } = ending
  const reason = statedReason(ending.reason)
  if (status === "failed") {
    if (reason === null) throw new Error("A failed phase needs a reason")
    if (payload !== null)
      throw new Error(`Only a finished phase returns ${name}`)
    return { result: { status, sessionId, reason } }
  }
  if (reason !== null)
    throw new Error("Only a failed phase returns a failure reason")
  if (payload === null) throw new Error(`A finished phase needs its ${name}`)
  return { payload }
}

function reportContract<Payload>(
  file: string,
  payload: z.ZodType<Payload>,
  render: (payload: Payload) => {
    readonly text: string
    readonly displayText?: string
    readonly details: ReportDetails
  },
): ResultContract {
  const definition = z.strictObject({
    ...documentEnding,
    report: payload.nullable().describe("The completed report's fields"),
  })
  return {
    file,
    ...resultShape(definition),
    read(sessionId, value) {
      const answer = definition.parse(value)
      const admitted = documentResult(
        sessionId,
        answer,
        answer.report,
        "report fields",
      )
      if ("result" in admitted) return admitted
      const { text, displayText, details } = render(admitted.payload)
      return {
        text,
        ...(displayText === undefined ? {} : { displayText }),
        result: { status: "finished", sessionId, ...details },
      }
    },
  }
}

type DocumentDetails =
  | Pick<WatchResult, "document" | "grade">
  | Pick<Extract<PhaseResult<"design">, { status: "finished" }>, "design">
  | Pick<Extract<PhaseResult<"pick">, { status: "finished" }>, "pick">
  | Pick<Extract<PhaseResult<"plan-design">, { status: "finished" }>, "design">
  | Pick<Extract<PhaseResult<"try-report">, { status: "finished" }>, "report">

function documentContract<Payload>(
  payload: z.ZodType<Payload>,
  details: (payload: Payload) => DocumentDetails,
): ResultContract {
  const definition = z.strictObject({
    ...documentEnding,
    result: payload.nullable().describe("The completed phase's fields"),
  })
  return {
    ...resultShape(definition),
    read(sessionId, value) {
      const answer = definition.parse(value)
      const admitted = documentResult(
        sessionId,
        answer,
        answer.result,
        "result fields",
      )
      if ("result" in admitted) return admitted
      return {
        result: { status: "finished", sessionId, ...details(admitted.payload) },
      }
    },
  }
}

const watchSchema = z.strictObject({
  document: z.string().describe("The finished watch document in Markdown"),
  grade: watchGradeSchema.describe("The watch grade"),
})

export function phaseResultContract(input: PhaseInput): ResultContract {
  switch (input.phase) {
    case "audit":
      return reportContract(
        input.arguments[0],
        auditSchema(input.reportScope),
        (answer) => {
          const { text, report } = auditReport(input.reportScope, answer)
          return { text, details: { report } }
        },
      )
    case "vet":
      return reportContract(
        input.arguments[1],
        vetSchema(input.findings),
        (answer) => {
          const { text, reviews } = vetReport(input.findings, answer)
          return { text, details: { reviews } }
        },
      )
    case "rebut":
      return reportContract(
        input.arguments.at(-1) as string,
        rebuttalSchema(input.findings, input.reviews),
        (answer) => {
          const { text, answers } = rebuttalReport(
            input.findings,
            input.reviews,
            answer,
          )
          return { text, details: { answers } }
        },
      )
    case "merge":
      return reportContract(
        input.arguments[2],
        fileAuditMergeSchema(input.fileAudit === true),
        (answer) => {
          const { text, merge } = fileAuditMergeReport(
            input.target,
            input.reports,
            answer,
            input.fileAudit === true,
          )
          return { text, details: { merge } }
        },
      )
    case "rule": {
      const outputFile = input.arguments.at(-2) as string
      const scope = input.arguments.at(-1) as RulerScope
      const byNumber = new Map(
        input.findings.map((finding) => [finding.number, finding]),
      )
      const given = scope.findings.map(({ finding, tier }) => {
        const metadata = byNumber.get(finding)
        if (metadata === undefined)
          throw new Error(
            `Ruler input is missing metadata for finding ${finding}`,
          )
        return {
          number: finding,
          tier,
          title: metadata.title,
          reviews: metadata.reviews,
        }
      })
      return reportContract(
        outputFile,
        rulerSchema(given, input.panel),
        (answer) => {
          const { text, displayText, reading } = rulerReport(
            given,
            answer,
            basename(outputFile),
          )
          return { text, displayText, details: { reading } }
        },
      )
    }
    case "fix": {
      const fileAudit = input.fileAudit === true
      const schema = fileAudit ? fileFixSchema : schemas.fix
      return {
        ...resultShape(schema, (answer) => answer.closingNote),
        read: (sessionId, value) =>
          structuredPhaseResult("fix", sessionId, value, fileAudit),
      }
    }
    case "implement":
    case "close":
    case "plan-pick":
      return {
        ...resultShape(schemas[input.phase], (answer) => answer.closingNote),
        read: (sessionId, value) =>
          structuredPhaseResult(input.phase, sessionId, value),
      }
    case "watch":
      return documentContract(watchSchema, ({ document, grade }) => {
        if (!document.trim()) throw new Error("Watch document is empty")
        return { document: document.trimEnd(), grade }
      })
    case "design":
      return documentContract(designSchema, (design) => ({ design }))
    case "pick":
      return documentContract(pickSchema(input.arguments[2]), (pick) => ({
        pick,
      }))
    case "plan-design":
      return documentContract(planDesignSchema, (design) => ({ design }))
    case "try-report":
      return documentContract(
        seedTryReportSchema(input.arguments[2]),
        (report) => ({ report }),
      )
  }
}
