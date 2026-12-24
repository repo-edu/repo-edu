import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  compareCalendarDays,
  formatCalendarDay,
  getLocalCalendarDay,
  parseCalendarDay,
} from "../../analysis/local-day.js"

function withTimeZone<T>(timeZone: string, action: () => T): T {
  const previous = process.env.TZ
  process.env.TZ = timeZone
  try {
    return action()
  } finally {
    if (previous === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = previous
    }
  }
}

describe("analysis local-day primitives", () => {
  it("resolves the repeated hour in America/St_Johns on 6-7 November 2010", () => {
    withTimeZone("America/St_Johns", () => {
      assert.deepStrictEqual(getLocalCalendarDay(1289096999), {
        year: 2010,
        month: 11,
        day: 6,
      })
      assert.deepStrictEqual(getLocalCalendarDay(1289097000), {
        year: 2010,
        month: 11,
        day: 7,
      })
      assert.deepStrictEqual(getLocalCalendarDay(1289100382), {
        year: 2010,
        month: 11,
        day: 6,
      })
    })
  })

  it("uses the computer's local day across a midnight boundary", () => {
    // 2026-01-14T23:30:00Z is 2026-01-15 00:30 in Europe/Amsterdam (UTC+1).
    const timestamp = Date.UTC(2026, 0, 14, 23, 30, 0) / 1000
    withTimeZone("Europe/Amsterdam", () => {
      const day = getLocalCalendarDay(timestamp)
      assert.deepStrictEqual(day, { year: 2026, month: 1, day: 15 })
      assert.equal(formatCalendarDay(day), "2026-01-15")
    })
  })

  it("parses valid YYYY-MM-DD calendar days and rejects impossible or malformed dates", () => {
    assert.deepStrictEqual(parseCalendarDay("2024-02-29"), {
      year: 2024,
      month: 2,
      day: 29,
    })
    assert.deepStrictEqual(parseCalendarDay("2000-02-29"), {
      year: 2000,
      month: 2,
      day: 29,
    })
    assert.deepStrictEqual(parseCalendarDay("0050-01-01"), {
      year: 50,
      month: 1,
      day: 1,
    })

    // Spring-forward midnight DST must still validate as a calendar date.
    withTimeZone("America/Santiago", () => {
      assert.deepStrictEqual(parseCalendarDay("2024-09-08"), {
        year: 2024,
        month: 9,
        day: 8,
      })
    })

    for (const invalid of [
      "2024-02-30",
      "2023-02-29",
      "1900-02-29",
      "2024-13-01",
      "2024-00-10",
      "2024-01-00",
      "2024-1-1",
      "01/15/2024",
      " 2024-01-01",
      "2024-01-01 ",
      "10000-01-01",
    ]) {
      assert.equal(parseCalendarDay(invalid), null, invalid)
    }
  })

  it("compares calendar days numerically so years after 9999 order rightly", () => {
    const day2026 = { year: 2026, month: 12, day: 31 }
    const day9999 = { year: 9999, month: 12, day: 31 }
    const day10000 = { year: 10000, month: 1, day: 1 }

    assert.ok(compareCalendarDays(day10000, day2026) > 0)
    assert.ok(compareCalendarDays(day10000, day9999) > 0)
    assert.ok(compareCalendarDays(day2026, day10000) < 0)
    assert.equal(compareCalendarDays(day2026, { ...day2026 }), 0)
    assert.ok(
      compareCalendarDays(
        { year: 2026, month: 1, day: 31 },
        { year: 2026, month: 2, day: 1 },
      ) < 0,
    )
    assert.ok(
      compareCalendarDays(
        { year: 2026, month: 2, day: 1 },
        { year: 2026, month: 2, day: 2 },
      ) < 0,
    )
  })

  it("formats four-digit and extended years cleanly", () => {
    assert.equal(
      formatCalendarDay({ year: 2010, month: 11, day: 6 }),
      "2010-11-06",
    )
    assert.equal(
      formatCalendarDay({ year: 50, month: 1, day: 5 }),
      "0050-01-05",
    )
    assert.equal(
      formatCalendarDay({ year: 10000, month: 1, day: 15 }),
      "10000-01-15",
    )
  })

  it("rejects non-finite and out-of-range timestamps", () => {
    assert.throws(() => getLocalCalendarDay(Number.NaN), RangeError)
    assert.throws(
      () => getLocalCalendarDay(Number.POSITIVE_INFINITY),
      RangeError,
    )
    assert.throws(() => getLocalCalendarDay(1e15), RangeError)
  })
})
