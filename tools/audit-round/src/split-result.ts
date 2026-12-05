import { durationText } from "./output-format.js"

/** The words a split call can end with, in the order `split -h` lists them. */
const splitResultWords = [
  "designs-saved",
  "designed",
  "made",
  "fine",
  "blocked",
  "skipped",
  "checks-failed",
] as const

/** The word a split call ends with. */
export type SplitResultWord = (typeof splitResultWords)[number]

/** How one split call ended: its result and a message that says why. */
export type SplitResult = {
  readonly result: SplitResultWord
  readonly message: string
}

/** The lines a split call ends with: its result word, then its message. */
export function splitResultText({ result, message }: SplitResult): string {
  return `Split result: ${result}\n${message}`
}

/** One file a `split run` with a selector took, with how its split ended. */
export type TakenSplit = SplitResult & { readonly source: string }

/**
 * The lines a `split run` with a selector ends with: one numbered entry per
 * file that reached a result, then a tally of the files the call took. The
 * tally counts each result in the order of the words above and leaves out a
 * result no file had. A file whose session failed has no entry, because its
 * failure lines stand above, but the tally counts it. A last line gives the
 * run's time and its average over every file the tally counts, so a long call
 * shows what a file costs.
 */
export function splitRunSummary(
  taken: readonly TakenSplit[],
  sessionFailed: boolean,
  runTime: number,
): string {
  const entries = taken.map(
    ({ source, result, message }, index) =>
      `${index + 1}. ${result} — ${source}\n${message}`,
  )
  const counts = splitResultWords.flatMap((word) => {
    const count = taken.filter(({ result }) => result === word).length
    return count === 0 ? [] : [`${count} ${word}`]
  })
  if (sessionFailed) counts.push("1 session failed")
  const total = taken.length + (sessionFailed ? 1 : 0)
  const tally = `${total} ${total === 1 ? "file" : "files"} taken: ${counts.join(", ")}.`
  const time = `Run time ${durationText(runTime)}, average ${durationText(runTime / total)} per file.`
  return [...entries, `${tally}\n${time}`].join("\n\n")
}
