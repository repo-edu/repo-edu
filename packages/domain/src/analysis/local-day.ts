export type CalendarDay = {
  readonly year: number
  readonly month: number
  readonly day: number
}

const STRICT_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * Parses a strict `YYYY-MM-DD` calendar date into numeric parts, returning
 * `null` when the text does not name a real calendar day.
 */
export function parseCalendarDay(value: string): CalendarDay | null {
  const match = STRICT_DATE_RE.exec(value)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null

  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }

  return { year, month, day }
}

/**
 * Returns the local calendar day for a Unix timestamp in seconds using
 * JavaScript's `Date` on the computer's clock.
 */
export function getLocalCalendarDay(timestampSeconds: number): CalendarDay {
  if (!Number.isFinite(timestampSeconds)) {
    throw new RangeError(`Timestamp '${timestampSeconds}' is not finite.`)
  }
  const date = new Date(timestampSeconds * 1000)
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(
      `Timestamp '${timestampSeconds}' is outside the representable Date range.`,
    )
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  }
}

/**
 * Compares two calendar days numerically by year, month and day so years
 * outside four digits still order rightly.
 */
export function compareCalendarDays(
  left: CalendarDay,
  right: CalendarDay,
): number {
  if (left.year !== right.year) return left.year - right.year
  if (left.month !== right.month) return left.month - right.month
  return left.day - right.day
}

/** Formats a calendar day as `YYYY-MM-DD`. */
export function formatCalendarDay(day: CalendarDay): string {
  const year =
    day.year < 0
      ? `-${String(-day.year).padStart(4, "0")}`
      : String(day.year).padStart(4, "0")
  const month = String(day.month).padStart(2, "0")
  const date = String(day.day).padStart(2, "0")
  return `${year}-${month}-${date}`
}
