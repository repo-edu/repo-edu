import type { ContestScope } from "./phase.js"
import type { RoundAccount } from "./round-data.js"
import {
  findingSplit,
  highestGrade,
  type RoundFindingReview,
  type RulingWinner,
  tierWithin,
} from "./round-data-findings.js"
import type { RulingQuestion } from "./ruling-wait.js"

export function contestScope(
  findings: readonly RoundAccount["findings"][number][],
  contests: readonly number[],
): ContestScope | null {
  if (contests.length === 0) return null
  return {
    contests: contests.map((number) => {
      const finding = findings.find((candidate) => candidate.number === number)
      if (finding === undefined)
        throw new Error(`Contest names no audit report finding: ${number}`)
      return {
        finding: number,
        ...(finding.ruling === undefined
          ? {}
          : { winner: finding.ruling.winner, reason: finding.ruling.reason }),
      }
    }),
  }
}

export function openContests(
  account: RoundAccount,
  contests: readonly number[],
): readonly number[] {
  return contests.filter(
    (number) =>
      account.findings.find((finding) => finding.number === number)?.ruling ===
      undefined,
  )
}

/**
 * Whether a finding holds a dispute that needs a judge: the rebuttal contests
 * a vetter's verdict, or two vetters of the panel split under `reviewsSplit`.
 */
export function findingDisputed(finding: {
  readonly reviews: readonly RoundFindingReview[]
}): boolean {
  return (
    finding.reviews.some((review) => review.answer === "contest") ||
    findingSplit(finding.reviews)
  )
}

/**
 * Whether a finding's reviews agree to refer it to the user without a contest
 * or split.
 */
export function findingReferred(finding: {
  readonly reviews: readonly RoundFindingReview[]
}): boolean {
  return (
    !findingDisputed(finding) &&
    finding.reviews.some(
      (review) =>
        review.verdict === "needs-user-ruling" ||
        review.answer === "for-user-ruling",
    )
  )
}

/**
 * Every contest and split of the round, under one rule in every round and
 * both work classes: the user names the winner on a finding the audit report
 * or a vetter graded A or B, and the ruler on every other one. The grade is
 * the highest any side gave, so one side alone cannot lower a finding out of
 * the user's reach.
 */
export function disputedFindings(
  account: RoundAccount,
  judge?: "user" | "ruler",
): readonly number[] {
  return account.findings.flatMap((finding) =>
    finding.number !== null &&
    findingDisputed(finding) &&
    (judge === undefined ||
      tierWithin(highestGrade(finding), "A/B") === (judge === "user"))
      ? [finding.number]
      : [],
  )
}

/** The contests and splits whose winner the user names. */
export function seriousFindings(account: RoundAccount): readonly number[] {
  return disputedFindings(account, "user")
}

/** The contests and splits whose winner the ruler names. */
export function rulerFindings(account: RoundAccount): readonly number[] {
  return disputedFindings(account, "ruler")
}

/** The serious findings that still need the user's winner. */
export function openSeriousFindings(account: RoundAccount): readonly number[] {
  return openContests(account, seriousFindings(account))
}

/**
 * The findings the reviews agree to send to the user: a vetter refers the
 * finding or the rebuttal answers a verdict for the user's ruling, and no
 * contest or split disputes it. An agreed revision or drop sends nothing, and
 * a referral overturned in a contest or split reaches the user only through
 * its judge.
 */
export function referredFindings(account: RoundAccount): readonly number[] {
  return account.findings.flatMap((finding) =>
    finding.number !== null && findingReferred(finding) ? [finding.number] : [],
  )
}

/**
 * Every question the user answers before the fix starts, in finding order:
 * the winner of each serious contest or split still without one, and a choice
 * on each finding the reviews refer to the user, the ruler report names an
 * open choice for or whose stored winner the user gave with a choice. A
 * choice is not stored, so a stopped round asks it again.
 */
export function rulingQuestions(
  account: RoundAccount,
): readonly RulingQuestion[] {
  const winners = openSeriousFindings(account)
  const choices = new Set([
    ...referredFindings(account),
    ...account.findings.flatMap(({ number, ruling }) =>
      number !== null && ruling?.withChoice === true ? [number] : [],
    ),
  ])
  return account.findings.flatMap(({ number }): RulingQuestion[] =>
    number === null
      ? []
      : winners.includes(number)
        ? [{ finding: number, needs: "winner" }]
        : choices.has(number)
          ? [{ finding: number, needs: "choice" }]
          : [],
  )
}

/**
 * Record each admitted winner with who named it, and whether the user's
 * answer added a choice to it. The waiting run checks that the user's answer
 * is complete. The ruler result schema requires an answer for each finding
 * given to the ruler.
 */
export function recordWinners(
  account: RoundAccount,
  winners: readonly {
    readonly finding: number
    readonly winner: RulingWinner
    readonly reason: string
  }[],
  namedBy: "user" | "ruler",
  chosen: ReadonlySet<number> = new Set(),
): RoundAccount {
  const byNumber = new Map(winners.map((winner) => [winner.finding, winner]))
  return {
    ...account,
    findings: account.findings.map((finding) => {
      const named =
        finding.number === null ? undefined : byNumber.get(finding.number)
      return named === undefined
        ? finding
        : {
            ...finding,
            ruling: {
              winner: named.winner,
              reason: named.reason,
              namedBy,
              ...(chosen.has(named.finding)
                ? { withChoice: true as const }
                : {}),
            },
          }
    }),
  }
}
