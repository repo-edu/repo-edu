import { z } from "zod"
import {
  complexitySchema,
  type FindingRatings,
  findingLabelSchema,
  harmSchema,
  raritySchema,
  reachValues,
} from "./finding-tokens.js"
import { fullTagPattern } from "./subject.js"

const tier = z.enum(["A", "B", "C", "D"])
/** A capability tag, which names a round's auditor and each of its vetters. */
export const capabilityTag = z.string().regex(fullTagPattern)
/**
 * The runner's one list of winner words: the audit report's finding as written,
 * no side, or the vetters whose verdicts were right, named by their tags.
 */
export const rulingWinnerSchema = z.union([
  z.enum(["report", "neither"]),
  z.array(capabilityTag).min(1),
])

const planningLocation = z.strictObject({
  kind: z.literal("planning"),
  field: z.enum(["excess", "missing"]),
  section: z.string().min(1),
})
const planLocation = z.strictObject({
  kind: z.literal("plan"),
  section: z.string().min(1),
})
const repoEduLocation = z.strictObject({
  kind: z.literal("repo-edu"),
  area: z.string().min(1),
  covers: z.array(z.string().min(1)),
})
const deferredLocation = z.union([
  z.strictObject({
    kind: z.literal("deferred"),
    repository: z.literal("plan"),
    plan: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal("deferred"),
    repository: z.literal("repo-edu"),
    area: z.string().min(1),
    covers: z.array(z.string().min(1)),
  }),
])

export const roundFindingLocationSchema = z.union([
  planningLocation,
  planLocation,
  repoEduLocation,
  deferredLocation,
])

/** One vetter's verdict on a finding, with the rebuttal's answer to it. */
export const roundFindingReviewSchema = z.strictObject({
  /** The vetter's tag, which its vet phase entry carries too. */
  vet: capabilityTag,
  verdict: z.enum(["accept", "revise", "drop", "needs-user-ruling"]),
  /** Present only when a revision moves the finding to another tier. */
  revisedTier: tier.optional(),
  answer: z.enum(["agree", "contest", "for-user-ruling"]).nullable(),
})

/**
 * Entries written before the rarity token keep their old reach value, which
 * rated the condition as well as the person, and carry no rarity, harm or final
 * rarity. No reader converts them.
 */
const oldReachValues = ["ordinary", "rare", "very-rare", "developer"] as const
const storedReach = z.enum([...reachValues, ...oldReachValues])

/** One normalised Repo Edu-relative file path, with `/` separators and no `.` or `..` segments. */
export const repoRelativeFilePathSchema = z
  .string()
  .regex(
    /^[^/\\\r\n\t ][^/\\\r\n]*(?:\/[^/\\\r\n\t ][^/\\\r\n]*)*$/,
    "Must be a repo-relative path with / separators",
  )
  .refine(
    (value) =>
      !value
        .split("/")
        .some(
          (segment) =>
            segment === "." || segment === ".." || segment.trim() !== segment,
        ),
    "Must be a normalised repo-relative path without . or .. segments",
  )

/** The three seed fields a file-audit finding carries when fixing it needs a plan. */
export const fileAuditSeedSchema = z.strictObject({
  name: findingLabelSchema,
  scope: z.string().regex(/^\S[^\r\n]*$/),
  files: z.array(repoRelativeFilePathSchema).min(1),
})
export type FileAuditSeed = z.infer<typeof fileAuditSeedSchema>

/** One stored seed handed to a file round's audit and vet phases so they do not repeat it. */
export const knownFileAuditSeedSchema = fileAuditSeedSchema.extend({
  source: repoRelativeFilePathSchema,
})
export type KnownFileAuditSeed = z.infer<typeof knownFileAuditSeedSchema>

/**
 * One file-audit seed finding settled by the fix phase: either kept with its
 * final tier and seed fields after reviews and rulings, or dropped.
 */
export type FixSeedEntry =
  | {
      readonly finding: number
      readonly outcome: "seed"
      readonly seed: FileAuditSeed & { readonly tier: RoundFinding["tier"] }
    }
  | {
      readonly finding: number
      readonly outcome: "dropped"
      readonly seed: null
    }

export const roundFindingSchema = z
  .strictObject({
    number: z.number().int().positive().nullable(),
    title: z.string().min(1),
    tier,
    reach: storedReach,
    rarity: raritySchema.optional(),
    /** Present exactly when the rarity is present and not ordinary. */
    harm: harmSchema.optional(),
    /** Present on every finding that carries a correction; omitted on a file-audit seed. */
    complexity: complexitySchema.optional(),
    /** Present on a file-audit finding whose correction needs a plan. */
    seed: fileAuditSeedSchema.optional(),
    growthPattern: z.string().min(1),
    location: roundFindingLocationSchema,
    /** One review per vetter of the panel that judged the finding. */
    reviews: z.array(roundFindingReviewSchema),
    /**
     * The winner of a contest or split, its one-line reason and who named it:
     * the user through a ruling, or the ruler phase.
     */
    ruling: z
      .strictObject({
        winner: rulingWinnerSchema,
        reason: z
          .string()
          .min(1)
          .regex(/^[^\r\n]+$/),
        namedBy: z.enum(["user", "ruler"]),
        /**
         * Present when the ruler left a choice open or the user added one to
         * the winner. A stopped round asks for the choice again.
         */
        withChoice: z.literal(true).optional(),
      })
      .optional(),
    outcome: z.enum(["kept", "seed", "dropped", "unmatched"]).nullable(),
    finalTier: tier.nullable(),
    finalReach: storedReach.nullable(),
    /** The record's rarity where a narrowing changed it; old entries carry none. */
    finalRarity: raritySchema.nullable().optional(),
  })
  .superRefine((finding, context) => {
    const current = finding.rarity !== undefined
    const hasSeed = finding.seed !== undefined
    const reaches: readonly string[] = current ? reachValues : oldReachValues
    for (const key of ["reach", "finalReach"] as const) {
      const value = finding[key]
      if (value !== null && !reaches.includes(value))
        context.addIssue({
          code: "custom",
          message: current
            ? "A finding with a rarity has end-user or developer reach"
            : "A finding without a rarity keeps an old reach value",
          path: [key],
        })
    }
    if (
      current
        ? (finding.harm === undefined) !== (finding.rarity === "ordinary")
        : finding.harm !== undefined
    )
      context.addIssue({
        code: "custom",
        message: "A harm level stands exactly on a rarity other than ordinary",
        path: ["harm"],
      })
    if (hasSeed && finding.complexity !== undefined)
      context.addIssue({
        code: "custom",
        message: "A finding that needs a plan carries no complexity rating",
        path: ["complexity"],
      })
    if (!hasSeed && finding.complexity === undefined)
      context.addIssue({
        code: "custom",
        message: "A finding without a plan needs a complexity rating",
        path: ["complexity"],
      })
    if (current !== (finding.finalRarity !== undefined))
      context.addIssue({
        code: "custom",
        message: "A final rarity stands exactly beside a rarity",
        path: ["finalRarity"],
      })
    if (finding.outcome === "unmatched" && finding.number !== null)
      context.addIssue({
        code: "custom",
        message: "An unmatched record finding has no audit finding number",
        path: ["number"],
      })
    if (finding.outcome !== "unmatched" && finding.number === null)
      context.addIssue({
        code: "custom",
        message: "An audit finding needs its audit report number",
        path: ["number"],
      })
    if (finding.outcome === "seed" && !hasSeed)
      context.addIssue({
        code: "custom",
        message: "Only a finding that needs a plan can settle as a seed",
        path: ["outcome"],
      })
    if (
      finding.outcome !== "kept" &&
      finding.outcome !== "seed" &&
      (finding.finalTier !== null ||
        finding.finalReach !== null ||
        (finding.finalRarity ?? null) !== null)
    )
      context.addIssue({
        code: "custom",
        message:
          "Only a kept or seed finding can record a final tier, reach or rarity",
        path: ["outcome"],
      })
    finding.reviews.forEach((review, index) => {
      if (review.revisedTier !== undefined && review.verdict !== "revise")
        context.addIssue({
          code: "custom",
          message: "Only a revised vet verdict can record a revised tier",
          path: ["reviews", index, "revisedTier"],
        })
      if (review.revisedTier === finding.tier)
        context.addIssue({
          code: "custom",
          message: "An unchanged revised tier is omitted",
          path: ["reviews", index, "revisedTier"],
        })
    })
    if (
      finding.ruling !== undefined &&
      !finding.reviews.some((review) => review.answer === "contest") &&
      !findingSplit(finding.reviews)
    )
      context.addIssue({
        code: "custom",
        message: "Only a contested verdict or a split can record a ruling",
        path: ["ruling"],
      })
  })

export type RoundFindingLocation = z.infer<typeof roundFindingLocationSchema>
export type RoundFinding = z.infer<typeof roundFindingSchema>
export type RoundFindingReview = z.infer<typeof roundFindingReviewSchema>
/** A finding admitted from an audit result in the current rating form. */
export type ReportFinding = Omit<
  RoundFinding,
  | "reach"
  | "rarity"
  | "reviews"
  | "ruling"
  | "outcome"
  | "finalTier"
  | "finalReach"
  | "finalRarity"
> & {
  readonly number: number
  readonly reach: FindingRatings["reach"]
  readonly rarity: FindingRatings["rarity"]
}
export type VetVerdict = RoundFindingReview["verdict"]
export type RebuttalAnswer = NonNullable<RoundFindingReview["answer"]>
export type RulingWinner = z.infer<typeof rulingWinnerSchema>

/** One verdict from a vet phase result. */
export type FindingReview = {
  readonly number: number
  readonly tier: RoundFinding["tier"]
  readonly verdict: VetVerdict
  readonly revisedTier?: RoundFinding["tier"]
}

/** One answer from a rebuttal phase result, naming the vetter it answers. */
export type FindingRebuttal = {
  readonly number: number
  readonly tier: RoundFinding["tier"]
  /** The answered vetter's tag, which its vet phase entry and vet report name carry too. */
  readonly vet: string
  readonly answer: RebuttalAnswer
}

/** One vetter of the panel and the verdicts its vet report gave, in panel order. */
export type PanelVet = {
  /** The vetter's tag, which its vet phase entry and vet report name carry too. */
  readonly vet: string
  readonly reviews: readonly FindingReview[]
}

/**
 * Whether two vetters of a panel split on one finding: their verdict words
 * differ, or both revise and the rebuttal does not agree with both. Two
 * revisions the rebuttal agrees with leave the fix to pick one correction,
 * because the runner cannot compare two corrections. Two vetters that both send
 * the finding to the user do not split.
 */
export function reviewsSplit(
  first: RoundFindingReview,
  second: RoundFindingReview,
): boolean {
  if (first.verdict !== second.verdict) return true
  return (
    first.verdict === "revise" &&
    (first.answer !== "agree" || second.answer !== "agree")
  )
}

/** Whether any two vetters of the finding's panel split on it. */
export function findingSplit(reviews: readonly RoundFindingReview[]): boolean {
  return reviews.some((first, index) =>
    reviews.slice(index + 1).some((second) => reviewsSplit(first, second)),
  )
}

/** The recorded revision that an attached later ruling names. */
export function findingRevision(
  finding: RoundFinding,
  tag: string,
): RoundFindingReview {
  const revision = finding.reviews.find(
    (review) => review.vet === tag && review.verdict === "revise",
  )
  if (revision === undefined)
    throw new Error(
      `Vetter ${tag} gave no revision on finding ${finding.number}.`,
    )
  return revision
}

/** Check that each vetter an attached later ruling names judged the finding. */
export function requireVerdicts(
  finding: RoundFinding,
  tags: readonly string[],
): void {
  for (const tag of tags)
    if (!finding.reviews.some((review) => review.vet === tag))
      throw new Error(
        `Vetter ${tag} gave no verdict on finding ${finding.number}.`,
      )
}

/** The finding groups in report order for every work class. */
export const tierRanges = ["A/B", "C"] as const
export type TierRange = (typeof tierRanges)[number]

export function tierWithin(
  tier: RoundFinding["tier"],
  range: TierRange,
): boolean {
  return range === "A/B" ? tier === "A" || tier === "B" : tier === "C"
}

/**
 * The highest tier the audit report or a vetter of the panel gave the finding.
 * The winner rule and the vetter comparison both grade a finding by it, so one
 * side alone cannot lower a finding out of the user's reach.
 */
export function highestGrade(
  finding: Pick<RoundFinding, "tier" | "reviews">,
): RoundFinding["tier"] {
  return finding.reviews.reduce(
    (highest, review) =>
      review.revisedTier !== undefined && review.revisedTier < highest
        ? review.revisedTier
        : highest,
    finding.tier,
  )
}

/** Attach the current panel's verdicts and answers by finding number and vetter tag. */
export function reviewedRoundFindings(
  findings: readonly (ReportFinding | RoundFinding)[],
  panel: readonly PanelVet[] = [],
  rebuttals: readonly FindingRebuttal[] = [],
): readonly RoundFinding[] {
  const readings = panel.map((reading) => ({
    vet: reading.vet,
    reviews: new Map(reading.reviews.map((review) => [review.number, review])),
    answers: new Map(
      rebuttals
        .filter((rebuttal) => rebuttal.vet === reading.vet)
        .map((rebuttal) => [rebuttal.number, rebuttal.answer]),
    ),
  }))
  return findings.map((finding) => {
    // A stored winner is restored only after the reviews it judged are kept.
    const { ruling: _ruling, ...base }: Omit<RoundFinding, "reviews"> =
      "reviews" in finding
        ? finding
        : {
            ...finding,
            outcome: null,
            finalTier: null,
            finalReach: null,
            finalRarity: null,
          }
    const { number } = base
    if (number === null) return { ...base, reviews: [] }
    return {
      ...base,
      reviews: readings.flatMap(({ vet, reviews, answers }) => {
        const review = reviews.get(number)
        if (review === undefined) return []
        return [
          {
            vet,
            verdict: review.verdict,
            ...(review.revisedTier === undefined
              ? {}
              : { revisedTier: review.revisedTier }),
            answer: answers.get(number) ?? null,
          },
        ]
      }),
    }
  })
}
