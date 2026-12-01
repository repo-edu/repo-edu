import { z } from "zod"
import { areaPattern, listResults, pathPattern } from "./move-list.js"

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
const noSplitSchema = z.strictObject({
  area,
  kind: z.literal("no-split"),
  result: z.enum(listResults),
  reason: sentence.describe("Why the file should stay whole or needs a plan"),
})

export const designSchema = z.union([movesSchema, noSplitSchema])

export type DesignResult = z.infer<typeof designSchema>

export type PickCandidate = {
  readonly number: number
  readonly path: string
  readonly refusal: string | null
}

export function pickSchema(candidates: readonly PickCandidate[]) {
  const eligible = candidates.filter(({ refusal }) => refusal === null)
  const number = z
    .literal(eligible.map(({ number }) => number))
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
    z.strictObject({
      ...details,
      number: z.null(),
      replacement: noSplitSchema,
    }),
  ])
}

export type PickResult = z.infer<ReturnType<typeof pickSchema>>

/** The closing line: the picked design and the number of any design the picker wrote. */
function pickLine(picked: number | null, written: number | null): string {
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
