import assert from "node:assert/strict"
import { beforeEach, describe, it } from "node:test"
import type { AnalysisProgress } from "@repo-edu/application-contract"
import { useAnalysisTransientStore } from "../analysis/analysis-transient-store.js"

describe("analysis transient store", () => {
  beforeEach(() => {
    useAnalysisTransientStore.setState({
      discoveryRequestId: null,
      discoveryProgress: null,
      analysisByRequestKey: new Map(),
      blameByRequestKey: new Map(),
    })
  })

  it("scopes transient analysis progress by result identity key", () => {
    const store = useAnalysisTransientStore.getState()
    const progress: AnalysisProgress = {
      phase: "log",
      label: "Collecting commits",
      processedFiles: 1,
      totalFiles: 2,
    }

    store.startAnalysis("analysis-a", "request-a")
    store.startAnalysis("analysis-b", "request-b")
    store.setAnalysisProgress("analysis-a", "request-a", progress)
    store.setAnalysisProgress("analysis-b", "request-a", {
      ...progress,
      label: "Wrong request",
    })

    const state = useAnalysisTransientStore.getState()
    assert.equal(
      state.analysisByRequestKey.get("analysis-a")?.progress?.label,
      "Collecting commits",
    )
    assert.equal(state.analysisByRequestKey.get("analysis-b")?.progress, null)
  })

  it("scopes transient blame partial LOC by blame identity key", () => {
    const store = useAnalysisTransientStore.getState()

    store.startBlame("blame-a", "request-a")
    store.startBlame("blame-b", "request-b")
    store.setBlamePartialAuthorLines(
      "blame-a",
      "request-a",
      new Map([["p_0001", 4]]),
    )
    store.setBlamePartialAuthorLines(
      "blame-b",
      "request-a",
      new Map([["p_0002", 9]]),
    )

    const state = useAnalysisTransientStore.getState()
    assert.equal(
      state.blameByRequestKey.get("blame-a")?.partialAuthorLines.get("p_0001"),
      4,
    )
    assert.equal(
      state.blameByRequestKey.get("blame-b")?.partialAuthorLines.size,
      0,
    )
  })
})
