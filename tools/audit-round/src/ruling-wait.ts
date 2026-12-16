import { z } from "zod"
import { errorMessage } from "./feedback.js"
import { type RulingWinner, rulingWinnerSchema } from "./round-data-findings.js"
import {
  type FixerSide,
  type RulingQuestion,
  type RulingQuestionSource,
  rulingQuestionSchema,
  rulingQuestionSourceSchema,
  type WaitingRuling,
  waitingRulingSchema,
} from "./viewer-protocol.js"

export {
  type RulingQuestion,
  type RulingQuestionSource,
  rulingQuestionSchema,
  rulingQuestionSourceSchema,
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
      source: rulingQuestionSourceSchema.optional(),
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
    readonly source?: RulingQuestionSource
    readonly winner: RulingWinner
    readonly reason: string
  }[]
  readonly choices: readonly {
    readonly finding: number
    readonly choice: string
  }[]
  readonly reply: string
}

/** The winner words of one waiting ruling or question, with its panel's own tags. */
function winnerWords(panel: readonly string[]): string {
  return `report, neither or one or more of the vetter tags ${panel.join(", ")}`
}

function questionKey(item: {
  readonly finding: number
  readonly source?: RulingQuestionSource
}): string {
  return item.source === undefined
    ? String(item.finding)
    : `${item.finding}:${item.source.auditor}:${item.source.finding}`
}

function questionRef(item: {
  readonly finding: number
  readonly source?: RulingQuestionSource
}): string {
  return item.source === undefined
    ? String(item.finding)
    : `${item.finding} (auditor ${item.source.auditor} finding ${item.source.finding})`
}

function questionLabel(item: {
  readonly finding: number
  readonly source?: RulingQuestionSource
}): string {
  return `Finding ${questionRef(item)}`
}

function questionPanel(
  question: RulingQuestion,
  roundPanel: readonly string[],
): readonly string[] {
  return question.panel ?? roundPanel
}

/** The questions of one waiting ruling that need a winner or a choice. */
function asked(
  questions: readonly RulingQuestion[],
  part: "winner" | "choice",
): readonly RulingQuestion[] {
  return questions.filter(
    (question) =>
      question.needs === part || question.needs === "winner-and-choice",
  )
}

/**
 * The one check for a complete answer. Every asked question gets its answer: a
 * winner with a one-line reason (which a choice must join when the finding
 * needs both, or may join when the winning side leaves one open) or a choice
 * alone, which credits no side. A vetter tag must name a vetter of that
 * question's panel (or the round's panel when the question carries none). The
 * free reply is for the session that wrote the ruling: it is the whole answer
 * when the ruling asks about no finding, and it stays empty before the fix,
 * when no session would read it.
 */
function answerRefusals(
  waiting: Pick<WaitingRuling, "ruling" | "questions" | "panel">,
  answer: RulingAnswer,
): readonly string[] {
  const { questions, panel } = waiting
  const refusals: string[] = []
  const byKey = new Map(
    questions.map((question) => [questionKey(question), question]),
  )
  const answered = new Set<string>()
  const choicesGiven = new Set<number>()
  for (const ruling of answer.rulings) {
    const key = questionKey(ruling)
    const label = questionLabel(ruling)
    const question = byKey.get(key)
    if (question === undefined) {
      refusals.push(`${label} is not asked.`)
      continue
    }
    if (answered.has(key)) {
      refusals.push(`${label} is answered more than once.`)
      continue
    }
    answered.add(key)
    if (ruling.choice !== undefined) {
      if (ruling.choice.trim().length === 0)
        refusals.push(`${label} has an empty choice.`)
      else if (choicesGiven.has(ruling.finding))
        refusals.push(`Finding ${ruling.finding} has more than one choice.`)
      else choicesGiven.add(ruling.finding)
    }
    if (question.needs === "choice") {
      if (ruling.winner !== undefined || ruling.reason !== undefined)
        refusals.push(
          `${label} needs a choice, which names no winner and takes no reason.`,
        )
      else if (ruling.choice === undefined)
        refusals.push(`${label} needs a choice.`)
      continue
    }
    const allowedPanel = questionPanel(question, panel)
    if (ruling.winner === undefined) {
      refusals.push(
        `${label} needs a winner; use ${winnerWords(allowedPanel)}.`,
      )
    } else {
      if (Array.isArray(ruling.winner))
        for (const tag of ruling.winner)
          if (!allowedPanel.includes(tag))
            refusals.push(
              `${label} names ${tag}, which is no vetter of ${
                question.panel === undefined
                  ? "this round"
                  : "this finding's panel"
              }; use ${winnerWords(allowedPanel)}.`,
            )
      const reason = ruling.reason?.trim() ?? ""
      if (reason.length === 0)
        refusals.push(`${label} needs a one-line reason for its winner.`)
      else if (/[\r\n]/.test(reason))
        refusals.push(`${label} needs its reason on one line.`)
    }
    if (question.needs === "winner-and-choice" && ruling.choice === undefined)
      refusals.push(`${label} also needs a choice.`)
  }
  for (const question of questions) {
    if (answered.has(questionKey(question))) continue
    const label = questionLabel(question)
    const allowedPanel = questionPanel(question, panel)
    refusals.push(
      question.needs === "winner"
        ? `${label} has no answer; use ${winnerWords(allowedPanel)}.`
        : question.needs === "winner-and-choice"
          ? `${label} has no answer; use ${winnerWords(allowedPanel)} and give the user's choice.`
          : `${label} has no answer; give the user's choice.`,
    )
  }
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
      rulings: parsed.data.rulings.flatMap(
        ({ finding, source, winner, reason }) =>
          winner === undefined
            ? []
            : [
                {
                  finding,
                  ...(source === undefined ? {} : { source }),
                  winner,
                  reason: (reason as string).trim(),
                },
              ],
      ),
      choices: parsed.data.rulings.flatMap(({ finding, choice }) =>
        choice === undefined ? [] : [{ finding, choice: choice.trim() }],
      ),
      reply: parsed.data.reply.trim(),
    },
  }
}

/** A list of finding references, or `none`. */
function findingList(findings: readonly string[]): string {
  return findings.length === 0 ? "none" : findings.join(", ")
}

/** Join role names in European English without an Oxford comma. */
function joinRoleNames(roles: readonly string[]): string {
  if (roles.length <= 1) return roles[0] ?? ""
  return `${roles.slice(0, -1).join(", ")} and ${roles.at(-1)}`
}

/** Possessive wording for the reviewed role(s) sharing the fix's model. */
function fixerSidePhrase(fixerSide: FixerSide): string {
  if (fixerSide === "neither") return "neither side's"
  if (fixerSide === "auditor") return "the auditor's"
  const roles: string[] = []
  if ("auditor" in fixerSide) roles.push("the auditor's")
  else if ("auditors" in fixerSide)
    roles.push(...fixerSide.auditors.map((index) => `auditor ${index}'s`))
  if (fixerSide.vet !== undefined) roles.push(`vetter ${fixerSide.vet}'s`)
  return joinRoleNames(roles)
}

/** The text a waiting ruling shows, shared by the notice and `ruling`. */
export function waitingRulingText(ruling: WaitingRuling): string {
  const side =
    ruling.fixerSide === null
      ? []
      : [`The fix runs on ${fixerSidePhrase(ruling.fixerSide)} model.`]
  const winners = asked(ruling.questions, "winner")
  const choices = asked(ruling.questions, "choice")
  const winnerLines =
    winners.length === 0
      ? []
      : winners.some((question) => question.panel !== undefined)
        ? [
            "Winner words per finding:",
            ...winners.map(
              (question) =>
                `  ${questionLabel(question)}: ${winnerWords(questionPanel(question, ruling.panel))}`,
            ),
          ]
        : [`Winner words: ${winnerWords(ruling.panel)}`]
  return [
    `Your ruling is needed: ${ruling.title}`,
    `Target: ${ruling.target}`,
    ...(ruling.ruling === null ? [] : [`Ruling: ${ruling.ruling}`]),
    ...(ruling.reports.length === 0
      ? []
      : ["Round reports:", ...ruling.reports.map((report) => `  ${report}`)]),
    `Findings that need a winner: ${findingList(winners.map(questionRef))}`,
    `Findings that need a choice: ${findingList(choices.map(questionRef))}`,
    ...winnerLines,
    ...side,
  ].join("\n")
}

/** How the chat answers, printed by `ruling` beside what is open. */
export function answerFormText(ruling: WaitingRuling): string {
  const example = {
    rulings: ruling.questions.map(({ finding, needs, source }) =>
      needs === "winner"
        ? {
            finding,
            ...(source === undefined ? {} : { source }),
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
  const hasSource = ruling.questions.some(
    (question) => question.source !== undefined,
  )
  const hasPerQuestionPanel = ruling.questions.some(
    (question) => question.panel !== undefined,
  )
  const panelNote = hasSource
    ? " Keep each source object as shown and use that finding's own winner words. A merged entry gets at most one choice: use its separate choice question when present, or attach an optional choice to only one winner."
    : hasPerQuestionPanel
      ? " Use each finding's own winner words listed above."
      : ""
  const vetterListExample = hasPerQuestionPanel
    ? ""
    : `, as ${JSON.stringify(ruling.panel.slice(0, 1))}`
  const words =
    ruling.questions.length === 0
      ? "This ruling asks about no finding, so its answer is the reply alone"
      : `Give each finding that needs a winner one winner word and a one-line reason, with report and neither as strings and vetter tags as a list${vetterListExample}; add a choice when it also needs a choice or when the winning side leaves one open. Give each finding that needs only a choice the choice alone.${panelNote}${ruling.ruling === null ? " The reply stays empty" : ""}`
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
      ({ finding, source, winner, reason }) =>
        `${questionLabel({ finding, source })} winner: ${Array.isArray(winner) ? winner.join(", ") : winner}. ${reason}`,
    ),
    ...answer.choices.map(
      ({ finding, choice }) => `Finding ${finding} choice: ${choice}`,
    ),
    ...(answer.reply.length === 0 ? [] : [answer.reply]),
  ].join("\n")
}
