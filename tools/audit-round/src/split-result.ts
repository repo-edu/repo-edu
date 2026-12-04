/** The word a split call ends with. */
export type SplitResultWord =
  | "made"
  | "designs-saved"
  | "designed"
  | "fine"
  | "needs-plan"
  | "skipped"
  | "checks-failed"

/** How one split call ended: its result and a message that says why. */
export type SplitResult = {
  readonly result: SplitResultWord
  readonly message: string
}

/** The lines a split call ends with: its result word, then its message. */
export function splitResultText({ result, message }: SplitResult): string {
  return `Split result: ${result}\n${message}`
}
