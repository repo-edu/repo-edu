import { stampCommitMessage } from "../commit-msg.js"
import type { Repository } from "../subject.js"

export const none = { auditor: null, phases: null, series: null }
export const areaKinds = new Map([
  ["tool-audit-round", "partition"],
  ["area-x", "partition"],
  ["cover-llm-runtime", "cover"],
])
const ratings =
  "[growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none]"
export const codeFinding = `- [C] [area:tool-audit-round] ${ratings} Correct: the record.`
export const planFinding = `- C [section:decisions] ${ratings} Correct: the record.`
export const planningFinding = planFinding.replace(
  "- C ",
  "- C [field:missing] ",
)
export const message = (
  subject: string,
  body = "",
  model = "gpt-6-astra high",
) => `${subject}\n\n${model}\n${body === "" ? "" : `\n${body}\n`}`
export const stamp = (text: string, repository: Repository = "repo-edu") =>
  stampCommitMessage(text, repository, none, areaKinds)
