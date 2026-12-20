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

type Segment = RawRange

export const PRECEDENCE: Record<InternalKind, number> = {
  documentation: 3,
  comment: 2,
  "string-literal": 1,
  code: 0,
}

function applyRange(segments: Segment[], range: RawRange): Segment[] {
  const next: Segment[] = []

  for (const segment of segments) {
    if (range.end <= segment.start || range.start >= segment.end) {
      next.push(segment)
      continue
    }

    if (segment.start < range.start) {
      next.push({
        ...segment,
        end: range.start,
      })
    }

    next.push({
      kind: range.kind,
      start: Math.max(segment.start, range.start),
      end: Math.min(segment.end, range.end),
      precedence: range.precedence,
    })

    if (range.end < segment.end) {
      next.push({
        ...segment,
        start: range.end,
      })
    }
  }

  return compactSegments(next)
}

function compactSegments(segments: Segment[]): Segment[] {
  const compacted: Segment[] = []
  for (const segment of segments) {
    if (segment.end <= segment.start) continue

    const previous = compacted[compacted.length - 1]
    if (
      previous &&
      previous.kind === segment.kind &&
      previous.end === segment.start &&
      previous.precedence === segment.precedence
    ) {
      compacted[compacted.length - 1] = { ...previous, end: segment.end }
    } else {
      compacted.push(segment)
    }
  }
  return compacted
}

export function normaliseRanges(
  sourceLength: number,
  rawRanges: RawRange[],
): Token[] {
  if (sourceLength === 0) return []

  let segments: Segment[] = [
    { kind: "code", start: 0, end: sourceLength, precedence: PRECEDENCE.code },
  ]

  const sortedRanges = rawRanges
    .filter((range) => range.end > range.start)
    .map((range) => ({
      ...range,
      start: Math.max(0, Math.min(sourceLength, range.start)),
      end: Math.max(0, Math.min(sourceLength, range.end)),
    }))
    .filter((range) => range.end > range.start)
    .toSorted((a, b) => {
      if (a.precedence !== b.precedence) return a.precedence - b.precedence
      if (a.start !== b.start) return a.start - b.start
      return a.end - b.end
    })

  for (const range of sortedRanges) {
    segments = applyRange(segments, range)
  }

  return compactSegments(segments).map(({ kind, start, end }) => ({
    kind,
    start,
    end,
  }))
}
