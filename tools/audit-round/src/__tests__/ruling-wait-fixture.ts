import { stat } from "node:fs/promises"
import { sendRulingAnswer, waitingRun } from "../ruling-socket.js"
import type { RulingQuestion, WaitingRuling } from "../ruling-wait.js"

/**
 * A round's questions before the fix, which have no ruling document, or an
 * implementer's ruling, which asks about no finding.
 */
export function waiting(
  target: string,
  questions: readonly RulingQuestion[] = [
    { finding: 1, needs: "winner" },
    { finding: 2, needs: "choice" },
  ],
): WaitingRuling {
  const implementer = questions.length === 0
  return {
    target,
    title: `Implementation audit of ${target}.md, step 1 (round 1)`,
    ruling: implementer ? `/active/${target}-ruling.md` : null,
    reports: implementer
      ? []
      : [`/active/${target}-audit.md`, `/active/${target}-vet.abh.md`],
    fixerSide: implementer ? null : "auditor",
    questions,
    panel: implementer ? [] : ["abh", "oth"],
  }
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function send(cache: string, target: string, answer: unknown) {
  const { socket } = await waitingRun(cache, target)
  return sendRulingAnswer(
    socket,
    target,
    typeof answer === "string" ? answer : JSON.stringify(answer),
  )
}
