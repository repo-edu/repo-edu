import { z } from "zod"
import { errorMessage } from "./feedback.js"
import { type RulingWinner, rulingWinnerSchema } from "./round-data-findings.js"
import {
  type RulingQuestion,
  rulingQuestionSchema,
  type WaitingRuling,
  waitingRulingSchema,
} from "./viewer-protocol.js"

export {
  type RulingQuestion,
  rulingQuestionSchema,
  type WaitingRuling,
  waitingRulingSchema,
}

/**
 * The waiting run owns a ruling's wait. While it waits it listens on one Unix
 * domain socket under the cache root and serves two requests: what is open,
 * and the answer. It checks the answer itself, because it alone holds the
 * findings still open, so the sending command only carries the document.
 */

/** The one answer document the chat writes and `answer` carries. */
const rulingAnswerSchema = z.strictObject({
  rulings: z.array(
    z.strictObject({
      finding: z.number().int().positive(),
      winner: rulingWinnerSchema.optional(),
      reason: z.string().optional(),
      choice: z.string().optional(),
    }),
  ),
  reply: z.string(),
})
type RulingAnswer = z.infer<typeof rulingAnswerSchema>

/**
 * An admitted answer: each named winner with its reason, each choice in the
 * user's words, and the free reply.
 */
export type RulingInput = {
  readonly rulings: readonly {
    readonly finding: number
    readonly winner: RulingWinner
    readonly reason: string
  }[]
  readonly choices: readonly {
    readonly finding: number
    readonly choice: string
  }[]
  readonly reply: string
}

/** The winner words of one waiting ruling, with its panel's own tags. */
function winnerWords(panel: readonly string[]): string {
  return `report, neither or one or more of the vetter tags ${panel.join(", ")}`
}

/** The findings of one waiting ruling that need a winner or a choice. */
function asked(
  questions: readonly RulingQuestion[],
  part: "winner" | "choice",
): readonly number[] {
  return questions.flatMap((question) =>
    question.needs === part || question.needs === "winner-and-choice"
      ? [question.finding]
      : [],
  )
}

/**
 * The one check for a complete answer. Every asked finding gets its answer: a
 * winner with a one-line reason (which a choice must join when the finding
 * needs both, or may join when the winning side leaves one open) or a choice
 * alone, which credits no side. A vetter tag must name a vetter of the round's
 * panel. The free reply is for the session that wrote the ruling: it is the
 * whole answer when the ruling asks about no finding, and it stays empty
 * before the fix, when no session would read it.
 */
function answerRefusals(
  waiting: Pick<WaitingRuling, "ruling" | "questions" | "panel">,
  answer: RulingAnswer,
): readonly string[] {
  const { questions, panel } = waiting
  const refusals: string[] = []
  const answered = new Set<number>()
  for (const ruling of answer.rulings) {
    const { finding } = ruling
    const question = questions.find(
      (candidate) => candidate.finding === finding,
    )
    if (question === undefined) {
      refusals.push(`Finding ${finding} is not asked.`)
      continue
    }
    if (answered.has(finding)) {
      refusals.push(`Finding ${finding} is answered more than once.`)
      continue
    }
    answered.add(finding)
    if (ruling.choice !== undefined && ruling.choice.trim().length === 0)
      refusals.push(`Finding ${finding} has an empty choice.`)
    if (question.needs === "choice") {
      if (ruling.winner !== undefined || ruling.reason !== undefined)
        refusals.push(
          `Finding ${finding} needs a choice, which names no winner and takes no reason.`,
        )
      else if (ruling.choice === undefined)
        refusals.push(`Finding ${finding} needs a choice.`)
      continue
    }
    if (ruling.winner === undefined) {
      refusals.push(
        `Finding ${finding} needs a winner; use ${winnerWords(panel)}.`,
      )
    } else {
      if (Array.isArray(ruling.winner))
        for (const tag of ruling.winner)
          if (!panel.includes(tag))
            refusals.push(
              `Finding ${finding} names ${tag}, which is no vetter of this round; use ${winnerWords(panel)}.`,
            )
      const reason = ruling.reason?.trim() ?? ""
      if (reason.length === 0)
        refusals.push(
          `Finding ${finding} needs a one-line reason for its winner.`,
        )
      else if (/[\r\n]/.test(reason))
        refusals.push(`Finding ${finding} needs its reason on one line.`)
    }
    if (question.needs === "winner-and-choice" && ruling.choice === undefined)
      refusals.push(`Finding ${finding} also needs a choice.`)
  }
  for (const { finding, needs } of questions)
    if (!answered.has(finding))
      refusals.push(
        needs === "winner"
          ? `Finding ${finding} has no answer; use ${winnerWords(panel)}.`
          : needs === "winner-and-choice"
            ? `Finding ${finding} has no answer; use ${winnerWords(panel)} and give the user's choice.`
            : `Finding ${finding} has no answer; give the user's choice.`,
      )
  const replied = answer.reply.trim().length > 0
  if (!replied && questions.length === 0)
    refusals.push(
      "The reply is empty; this ruling asks about no finding, so its answer is the reply.",
    )
  if (replied && waiting.ruling === null)
    refusals.push(
      "The reply must be empty, because no session reads it before the fix; put the user's words in a finding's reason or choice.",
    )
  return refusals
}

/** Read one carried answer document, or name everything that keeps it out. */
export function admitAnswer(
  waiting: Pick<WaitingRuling, "ruling" | "questions" | "panel">,
  text: string,
): { readonly answer: RulingInput } | { readonly refusal: string } {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    return {
      refusal: `The answer is not JSON: ${errorMessage(error)}`,
    }
  }
  const parsed = rulingAnswerSchema.safeParse(json)
  if (!parsed.success)
    return {
      refusal: `The answer does not have the answer form:${errorMessage(parsed.error)}`,
    }
  const refusals = answerRefusals(waiting, parsed.data)
  if (refusals.length > 0) return { refusal: refusals.join("\n") }
  return {
    answer: {
      rulings: parsed.data.rulings.flatMap(({ finding, winner, reason }) =>
        winner === undefined
          ? []
          : [{ finding, winner, reason: (reason as string).trim() }],
      ),
      choices: parsed.data.rulings.flatMap(({ finding, choice }) =>
        choice === undefined ? [] : [{ finding, choice: choice.trim() }],
      ),
      reply: parsed.data.reply.trim(),
    },
  }
}

/** A list of finding numbers, or `none`. */
function findingList(findings: readonly number[]): string {
  return findings.length === 0 ? "none" : findings.join(", ")
}

/** The text a waiting ruling shows, shared by the notice and `ruling`. */
export function waitingRulingText(ruling: WaitingRuling): string {
  const side =
    ruling.fixerSide === null
      ? []
      : [
          `The fix runs on ${
            ruling.fixerSide === "neither"
              ? "neither side's model"
              : ruling.fixerSide === "auditor"
                ? "the auditor's model"
                : `vetter ${ruling.fixerSide.vet}'s model`
          }.`,
        ]
  const winners = asked(ruling.questions, "winner")
  return [
    `Your ruling is needed: ${ruling.title}`,
    `Target: ${ruling.target}`,
    ...(ruling.ruling === null ? [] : [`Ruling: ${ruling.ruling}`]),
    ...(ruling.reports.length === 0
      ? []
      : ["Round reports:", ...ruling.reports.map((report) => `  ${report}`)]),
    `Findings that need a winner: ${findingList(winners)}`,
    `Findings that need a choice: ${findingList(asked(ruling.questions, "choice"))}`,
    ...(winners.length === 0
      ? []
      : [`Winner words: ${winnerWords(ruling.panel)}`]),
    ...side,
  ].join("\n")
}

/** How the chat answers, printed by `ruling` beside what is open. */
export function answerFormText(ruling: WaitingRuling): string {
  const example = {
    rulings: ruling.questions.map(({ finding, needs }) =>
      needs === "winner"
        ? {
            finding,
            winner: "report",
            reason: "One line in the user's words.",
          }
        : needs === "winner-and-choice"
          ? {
              finding,
              winner: "report",
              reason: "One line in the user's words.",
              choice: "What the fix does, in the user's words.",
            }
          : { finding, choice: "What the fix does, in the user's words." },
    ),
    reply:
      ruling.ruling === null
        ? ""
        : "The user's answer for the session that wrote the ruling.",
  }
  const words =
    ruling.questions.length === 0
      ? "This ruling asks about no finding, so its answer is the reply alone"
      : `Give each finding that needs a winner one winner word and a one-line reason, with report and neither as strings and vetter tags as a list, as ${JSON.stringify(ruling.panel.slice(0, 1))}; add a choice when it also needs a choice or when the winning side leaves one open. Give each finding that needs only a choice the choice alone.${ruling.ruling === null ? " The reply stays empty" : ""}`
  return [
    `Answer with: pnpm audit-round answer ${ruling.target} <file>`,
    `The file holds one JSON document in this form. ${words}:`,
    JSON.stringify(example),
  ].join("\n")
}

/** The answer as the round's transcript and log record it. */
export function rulingAnswerText(answer: RulingInput): string {
  return [
    ...answer.rulings.map(
      ({ finding, winner, reason }) =>
        `Finding ${finding} winner: ${Array.isArray(winner) ? winner.join(", ") : winner}. ${reason}`,
    ),
    ...answer.choices.map(
      ({ finding, choice }) => `Finding ${finding} choice: ${choice}`,
    ),
    ...(answer.reply.length === 0 ? [] : [answer.reply]),
  ].join("\n")
}
