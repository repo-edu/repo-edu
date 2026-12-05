import { z } from "zod"
import { areaPattern, pathPattern } from "./move-list.js"
import { cures } from "./split-result.js"

const sentence = z
  .string()
  .trim()
  .regex(/^\S[^\r\n]*$/)
const line = z.int().positive()
const area = z
  .string()
  .regex(areaPattern)
  .describe("The source's primary area ID")

const movesSchema = z.strictObject({
  area,
  kind: z.literal("moves"),
  moves: z
    .array(
      z.strictObject({
        target: z
          .string()
          .regex(pathPattern)
          .describe("The target path relative to Repo Edu"),
        responsibility: sentence.describe("The target's responsibility"),
        ranges: z
          .array(z.strictObject({ start: line, end: line }))
          .min(1)
          .describe("The inclusive line ranges in the original source"),
      }),
    )
    .min(1)
    .describe("The moves in execution order"),
})
const fineSchema = z.strictObject({
  area,
  kind: z.literal("no-split"),
  result: z.literal("fine"),
  reason: sentence.describe("Why the file should stay whole"),
})
const blockedSchema = z.strictObject({
  area,
  kind: z.literal("no-split"),
  result: z.literal("blocked"),
  cure: z
    .enum(cures)
    .describe(
      "What would let the file be split: a lift, a plan or a fix to the move tool",
    ),
  reason: sentence.describe("What blocks the split and what the cure must do"),
})

export const designSchema = z.union([movesSchema, fineSchema, blockedSchema])

export type DesignResult = z.infer<typeof designSchema>

export type PickCandidate = {
  readonly number: number
  readonly path: string
}

export function pickSchema(candidates: readonly PickCandidate[]) {
  const number = z
    .literal(candidates.map(({ number }) => number))
    .describe("The picked design's number")
  const details = {
    judgements: z
      .strictObject(
        Object.fromEntries(
          candidates.map(({ number }) => [number, z.string().trim().min(1)]),
        ),
      )
      .describe("The judgement on each supplied design, by number"),
    reason: z.string().trim().min(1).describe("The main reason for the choice"),
    repairs: z
      .array(z.string().trim().min(1))
      .describe("Each repair with the fact that requires it"),
  }
  return z.union([
    z.strictObject({ ...details, number, replacement: z.null() }),
    z.strictObject({ ...details, number, replacement: movesSchema }),
    z.strictObject({ ...details, number: z.null(), replacement: fineSchema }),
    z.strictObject({
      ...details,
      number: z.null(),
      replacement: blockedSchema,
    }),
  ])
}

export type PickResult = z.infer<ReturnType<typeof pickSchema>>

/** The closing line: the picked design and the number of any design the picker wrote. */
export function pickLine(
  picked: number | null,
  written: number | null,
): string {
  if (written === null) return `Pick: ${picked ?? "none"}`
  return picked === null
    ? `Pick: none, own no-split result saved as design ${written}`
    : `Pick: ${picked}, repaired as design ${written}`
}

export function pickReport(
  candidates: readonly PickCandidate[],
  pick: PickResult,
  replacementNumber: number | null,
): string {
  const judgements = candidates.map(({ number }) => {
    const mark = number === pick.number ? " (picked)" : ""
    return `### Design ${number}${mark}\n\n${pick.judgements[String(number)]}`
  })
  const repairs = pick.repairs.map(
    (repair, index) => `### Repair ${index + 1}\n\n${repair}`,
  )
  return [
    ...judgements,
    `### Reason for the choice\n\n${pick.reason}`,
    ...repairs,
    pickLine(pick.number, replacementNumber),
  ].join("\n\n")
}
