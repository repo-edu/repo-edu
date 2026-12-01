import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  type MoveList,
  type MoveListWriter,
  moveListText,
} from "./move-list.js"
import type { PhaseFailure, PhaseInput, PhaseResult } from "./phase.js"
import { designFilename, pickFilename } from "./round-paths.js"
import type { Density } from "./settings.js"
import type { AttemptReply } from "./split-attempt.js"
import { pickReport } from "./split-result-schema.js"
import {
  type NumberedDesign,
  nextSplitNumber,
  numberedDesign,
  saveDesigns,
  type Writer,
} from "./split-saved-designs.js"

export type Moves = Extract<MoveList, { kind: "moves" }>
export type SessionResult<P extends "design" | "pick"> =
  | PhaseFailure
  | (PhaseResult<P> & { readonly writer: Writer })
export type SplitSessions = {
  designers: readonly {
    density: Density
    run: (hash: string) => Promise<SessionResult<"design">>
  }[]
  pick: (
    hash: string,
    candidates: PhaseInput<"pick">["arguments"][2],
  ) => Promise<SessionResult<"pick">>
}
export type Choice = {
  selected: NumberedDesign
}
export type TrialFailure = Exclude<AttemptReply, { outcome: "clean" }>
type Verdict = { result: "needs-plan" | "skipped"; message: string }
type SourceSnapshot = {
  readonly source: string
  readonly hash: string
  readonly size: number
}

function moveListWriter(writer: Writer): MoveListWriter {
  return { tag: writer.tag, model: writer.model, effort: writer.effort }
}

/**
 * Number in designer order and retain every design that finished. The call
 * takes its numbers when it saves, after every designer has ended, and
 * `exclusive` runs that save under the split lock. A pick that saves a design
 * of the same source while the designers run therefore keeps its own number.
 */
export async function designSplit(
  snapshot: SourceSnapshot,
  folder: string,
  designers: SplitSessions["designers"],
  exclusive: <T>(save: () => Promise<T>) => Promise<T>,
  showReport: (text: string) => void,
): Promise<{ designs: readonly NumberedDesign[] } | PhaseFailure> {
  const { source, hash, size } = snapshot
  const results = await Promise.allSettled(
    designers.map(async (designer, index) => {
      const outcome = await designer.run(hash)
      if (outcome.status === "failed") return outcome
      try {
        const list: MoveList = {
          ...outcome.design,
          source,
          hash,
          designer: moveListWriter(outcome.writer),
        }
        return {
          index,
          list,
          text: moveListText(list, size),
          writer: outcome.writer,
          density: designer.density,
        }
      } catch (error) {
        return invalidResult(outcome.sessionId, error)
      }
    }),
  )
  const drafts: {
    readonly index: number
    readonly list: MoveList
    readonly text: string
    readonly writer: Writer
    readonly density: Density
  }[] = []
  let failure: PhaseFailure | undefined
  for (const result of results) {
    if (result.status === "rejected")
      failure ??= {
        status: "failed",
        reason: String(result.reason),
        sessionId: null,
      }
    else if ("status" in result.value) failure ??= result.value
    else drafts.push(result.value)
  }
  const designs = await exclusive(async () => {
    const first = await nextSplitNumber(folder, "design")
    const numbered: NumberedDesign[] = drafts.map(
      ({ index, list, text, writer, density }) => ({
        text,
        list,
        record: {
          ...writer,
          number: first + index,
          designer: index + 1,
          density,
        },
      }),
    )
    await saveDesigns(folder, numbered)
    return numbered
  })
  for (const { text } of designs) showReport(text)
  return failure ?? { designs }
}

/**
 * Judge the named designs and save what the pick wrote. `exclusive` runs the
 * save under the split lock: it takes the next design and report numbers and
 * writes their files in one step, so two picks of one source at the same time
 * never share a number or drop a writer's record.
 */
export async function pickSplit(
  snapshot: SourceSnapshot,
  folder: string,
  designs: readonly NumberedDesign[],
  pickDesign: SplitSessions["pick"],
  trials: (
    designs: readonly NumberedDesign[],
  ) => Promise<readonly (TrialFailure | null)[]>,
  exclusive: <T>(save: () => Promise<T>) => Promise<T>,
  showReport: (text: string) => void,
): Promise<Choice | Verdict | PhaseFailure> {
  const { hash } = snapshot
  const initial = designs[0]
  const list = initial.list
  if (
    list.kind === "no-split" &&
    designs.every(
      (a) => a.list.kind === "no-split" && a.list.result === list.result,
    )
  )
    return { selected: initial }
  const attempts = await trials(designs)
  const changed = attempts.find((r) => r?.outcome === "changed")
  if (changed?.outcome === "changed")
    return { result: "skipped", message: changed.message }
  const candidates = designs.map(({ record }, i) => {
    const trial = attempts[i]
    return {
      number: record.number,
      path: join(folder, designFilename(record.number, record.tag)),
      refusal: trial?.outcome === "refused" ? trial.message : null,
    }
  })
  if (candidates.every((c) => c.refusal !== null))
    return {
      result: "needs-plan",
      message: candidates
        .map((c) => `Design ${c.number}: ${c.refusal}`)
        .join("\n"),
    }
  const pick = await pickDesign(hash, candidates)
  if (pick.status === "failed") return pick
  const saved = await exclusive(async () => {
    let selection: Awaited<ReturnType<typeof selectDesign>>
    try {
      selection = await selectDesign(
        snapshot,
        folder,
        designs,
        candidates,
        pick,
      )
    } catch (error) {
      return invalidResult(pick.sessionId, error)
    }
    const reportNumber = await nextSplitNumber(folder, "pick")
    if (selection.newDesign) await saveDesigns(folder, [selection.selected])
    const report = pickReport(
      candidates,
      pick.pick,
      selection.newDesign ? selection.selected.record.number : null,
    )
    await writeFile(
      join(folder, pickFilename(reportNumber, pick.writer.tag)),
      `${report}\n`,
    )
    return { selection, report }
  })
  if ("status" in saved) return saved
  const { selection, report } = saved
  showReport(report)
  if (selection.newDesign) showReport(selection.selected.text)
  return { selected: selection.selected }
}

function invalidResult(sessionId: string, error: unknown): PhaseFailure {
  return {
    status: "failed",
    reason: error instanceof Error ? error.message : String(error),
    sessionId,
  }
}

async function selectDesign(
  { source, hash, size }: SourceSnapshot,
  folder: string,
  designs: readonly NumberedDesign[],
  candidates: PhaseInput<"pick">["arguments"][2],
  { pick, writer }: Extract<SessionResult<"pick">, { status: "finished" }>,
) {
  const { number, replacement } = pick
  const pickerWritten = {
    picker: moveListWriter(writer),
    notPicked: designs
      .filter(({ record }) => record.number !== number)
      .map(({ record }) => ({
        number: record.number,
        writer: moveListWriter(record),
      })),
  }
  let list: MoveList
  if (number !== null) {
    const original = designs.find((a) => a.record.number === number)
    if (
      !original ||
      candidates.some((c) => c.number === number && c.refusal !== null)
    )
      throw new Error(`The picker selected unavailable design ${number}`)
    if (replacement === null) return { selected: original, newDesign: false }
    if (original.list.kind !== "moves")
      throw new Error(
        `The picker can only repair a move list (design ${number})`,
      )
    list = {
      ...replacement,
      source,
      hash,
      ...pickerWritten,
      picked: { number, writer: moveListWriter(original.record) },
    }
  } else {
    list = {
      ...replacement,
      source,
      hash,
      ...pickerWritten,
    }
  }
  const selected = numberedDesign(list, size, {
    ...writer,
    number: await nextSplitNumber(folder, "design"),
    designer: null,
    density: null,
  })
  return { selected, newDesign: true }
}
