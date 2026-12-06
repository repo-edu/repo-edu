import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  initialIdSequences,
  type PersistedCourse,
  persistedCourseKind,
  resolveAnalysisConfig,
} from "../course.js"

describe("resolveAnalysisConfig", () => {
  function makeCourse(
    inputs: PersistedCourse["analysisInputs"],
  ): PersistedCourse {
    return {
      kind: persistedCourseKind,
      backing: "lms",
      revision: 0,
      id: "c1",
      displayName: "Course",
      lmsConnectionId: null,
      organization: null,
      lmsCourseId: null,
      idSequences: initialIdSequences(),
      roster: {
        connection: null,
        students: [],
        staff: [],
        groups: [],
        groupSets: [],
        assignments: [],
      },
      repositoryTemplate: null,
      searchFolder: null,
      analysisInputs: inputs,
      updatedAt: "2026-01-01T00:00:00.000Z",
    }
  }

  it("substitutes the default extensions when the course value is undefined", () => {
    const course = makeCourse({})
    const config = resolveAnalysisConfig(course, ["ts", "js"], 2)
    assert.deepStrictEqual(config.extensions, ["ts", "js"])
    assert.equal(config.maxConcurrency, 2)
  })

  it("passes an explicit empty extensions array through unchanged (no filter)", () => {
    const course = makeCourse({ extensions: [] })
    const config = resolveAnalysisConfig(course, ["ts"], 1)
    assert.deepStrictEqual(config.extensions, [])
  })

  it("preserves a non-empty course extensions value", () => {
    const course = makeCourse({ extensions: ["py"] })
    const config = resolveAnalysisConfig(course, ["ts"], 1)
    assert.deepStrictEqual(config.extensions, ["py"])
  })
})
