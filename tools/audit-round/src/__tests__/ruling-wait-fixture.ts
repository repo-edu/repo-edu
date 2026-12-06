import { stat } from "node:fs/promises"
import { sendRulingAnswer, waitingRun } from "../ruling-socket.js"
import type { RulingQuestion, WaitingRuling } from "../ruling-wait.js"

/**
 * A round's questions before the fix, which have no ruling document, or an
 * implementation worker's ruling, which asks about no finding.
 */
export function waiting(
  target: string,
  questions: readonly RulingQuestion[] = [
    { finding: 1, needs: "winner" },
    { finding: 2, needs: "choice" },
  ],
): WaitingRuling {
  const worker = questions.length === 0
  return {
    target,
    title: `Implementation audit of ${target}.md, step 1 (round 1)`,
    ruling: worker ? `/active/${target}-ruling.md` : null,
    reports: worker
      ? []
      : [`/active/${target}-audit.md`, `/active/${target}-vet.abh.md`],
    fixerSide: worker ? null : "auditor",
    questions,
    panel: worker ? [] : ["abh", "oth"],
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
