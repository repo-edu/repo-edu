export type TokenKind = "code" | "string-literal" | "comment" | "documentation"

export type Token = {
  readonly kind: TokenKind
  readonly start: number
  readonly end: number
}

export type InternalKind = TokenKind

export type RawRange = {
  readonly kind: InternalKind
  readonly start: number
  readonly end: number
  readonly precedence: number
}

export const PRECEDENCE: Record<InternalKind, number> = {
  documentation: 3,
  comment: 2,
  "string-literal": 1,
  code: 0,
}

export function normaliseRanges(
  sourceLength: number,
  rawRanges: RawRange[],
): Token[] {
  const ranges = rawRanges
    .filter((range) => range.end > range.start)
    .toSorted((a, b) => a.start - b.start)
  const tokens: Token[] = []
  // Each priority has one kind. Of its ranges that have started, only the
  // furthest end matters, even while a higher priority hides that kind.
  const active: (RawRange | undefined)[] = []
  let next = 0
  let start = 0
  while (start < sourceLength) {
    while (next < ranges.length && ranges[next].start <= start) {
      const range = ranges[next++]
      const current = active[range.precedence]
      if (!current || range.end > current.end) active[range.precedence] = range
    }

    const winner = active.findLast(
      (range) => range !== undefined && range.end > start,
    )
    const kind = winner?.kind ?? "code"
    const end = Math.min(
      sourceLength,
      ranges[next]?.start ?? sourceLength,
      winner?.end ?? sourceLength,
    )
    const previous = tokens.at(-1)
    if (previous?.kind === kind) {
      tokens[tokens.length - 1] = { ...previous, end }
    } else {
      tokens.push({ kind, start, end })
    }
    start = end
  }
  return tokens
}
