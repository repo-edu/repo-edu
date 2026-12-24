import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type {
  AuthorDailyActivity,
  AuthorStats,
} from "@repo-edu/domain/analysis"
import { Window } from "happy-dom"
import React from "react"
import { createRoot } from "react-dom/client"
import { ResponsiveContainer } from "recharts"
import {
  AnalysisAuthorViewContext,
  type AnalysisAuthorViewValue,
} from "../analysis/analysis-contexts.js"
import { AuthorCharts } from "../components/tabs/analysis/charts/AuthorCharts.js"

function makeAuthor(personId: string, canonicalName: string): AuthorStats {
  return {
    personId,
    canonicalName,
    canonicalEmail: `${personId}@example.test`,
    commits: 2,
    insertions: 10,
    deletions: 2,
    lines: 8,
    linesPercent: 50,
    insertionsPercent: 50,
    weightedActivityTimestamp: 1_768_478_400,
    commitShas: new Set([`${personId}-1`, `${personId}-2`]),
  }
}

describe("AuthorCharts", () => {
  it("preserves incoming daily activity order including years after 9999", async (t) => {
    const window = new Window({ width: 1200, height: 800 })
    Object.assign(globalThis, {
      window,
      document: window.document,
      HTMLElement: window.HTMLElement,
      SVGElement: window.SVGElement,
      ResizeObserver: window.ResizeObserver,
      getComputedStyle: window.getComputedStyle.bind(window),
      IS_REACT_ACT_ENVIRONMENT: true,
    })

    const container = document.createElement("div")
    document.body.appendChild(container)
    const root = createRoot(container)
    t.after(async () => {
      await React.act(async () => root.unmount())
      await window.happyDOM.close()
      for (const key of [
        "window",
        "document",
        "HTMLElement",
        "SVGElement",
        "ResizeObserver",
        "getComputedStyle",
        "IS_REACT_ACT_ENVIRONMENT",
      ]) {
        Reflect.deleteProperty(globalThis, key)
      }
    })

    const alice = makeAuthor("person-alice", "Alice")
    const bob = makeAuthor("person-bob", "Bob")
    const authorStats = [alice, bob]
    const dailyActivity: AuthorDailyActivity[] = [
      {
        date: "2026-01-14",
        personId: alice.personId,
        commits: 1,
        insertions: 2,
        deletions: 0,
      },
      {
        date: "2026-01-15",
        personId: alice.personId,
        commits: 1,
        insertions: 4,
        deletions: 0,
      },
      {
        date: "2026-01-15",
        personId: bob.personId,
        commits: 2,
        insertions: 6,
        deletions: 1,
      },
      {
        date: "2026-01-20",
        personId: "person-hidden",
        commits: 3,
        insertions: 9,
        deletions: 0,
      },
      {
        date: "10000-01-15",
        personId: alice.personId,
        commits: 1,
        insertions: 5,
        deletions: 1,
      },
    ]

    const authorView: AnalysisAuthorViewValue = {
      mergedAuthorStats: authorStats,
      filteredAuthorStats: authorStats,
      authorColorsByPersonId: new Map([
        [alice.personId, "#1f77b4"],
        [bob.personId, "#ff7f0e"],
      ]),
      authorDisplayByPersonId: new Map(),
      rosterMatchByPersonId: new Map(),
    }

    await React.act(async () => {
      root.render(
        <AnalysisAuthorViewContext.Provider value={authorView}>
          <ResponsiveContainer width={600} height={260}>
            <AuthorCharts
              authorStats={authorStats}
              dailyActivity={dailyActivity}
              activeMetric="commits"
            />
          </ResponsiveContainer>
        </AnalysisAuthorViewContext.Provider>,
      )
    })

    const xAxisLabels = Array.from(
      container.querySelectorAll(
        ".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value",
      ),
    ).map((node) => node.textContent)

    assert.deepEqual(xAxisLabels, ["2026-01-14", "2026-01-15", "10000-01-15"])
  })
})
