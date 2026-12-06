import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { MAX_ANALYSIS_WORKFLOW_CONCURRENCY } from "@repo-edu/domain/analysis"
import { defaultAppPreferences } from "@repo-edu/domain/settings"
import {
  type PersistedCourse,
  resolveAnalysisConfig,
} from "@repo-edu/domain/types"
import { buildEffectiveBlameWorkflowConfig } from "../analysis/analysis-workflow-inputs.js"

function makeCourse(
  inputs: PersistedCourse["analysisInputs"],
): PersistedCourse {
  return {
    kind: "repo-edu.course.v1",
    backing: "lms",
    revision: 0,
    id: "c1",
    displayName: "Course",
    lmsConnectionId: null,
    organization: null,
    lmsCourseId: null,
    idSequences: {
      nextGroupSeq: 1,
      nextGroupSetSeq: 1,
      nextMemberSeq: 1,
      nextAssignmentSeq: 1,
      nextTeamSeq: 1,
    },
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
    updatedAt: "2026-04-08T00:00:00Z",
  }
}

describe("analysis workflow inputs", () => {
  it("builds blame workflow config from course inputs and blame fields", () => {
    const course = makeCourse({
      subfolder: "src",
      extensions: ["ts", "tsx"],
      includeFiles: ["*.ts"],
      excludeFiles: ["*.spec.ts"],
      excludeAuthors: ["bot*"],
      excludeEmails: ["noreply@*"],
      whitespace: true,
    })

    const merged = buildEffectiveBlameWorkflowConfig(
      resolveAnalysisConfig(course, ["py"], 4),
      { copyMove: 3 },
      4,
    )
    assert.equal(merged.subfolder, "src")
    assert.deepEqual(merged.extensions, ["ts", "tsx"])
    assert.deepEqual(merged.includeFiles, ["*.ts"])
    assert.deepEqual(merged.excludeFiles, ["*.spec.ts"])
    assert.deepEqual(merged.excludeAuthors, ["bot*"])
    assert.deepEqual(merged.excludeEmails, ["noreply@*"])
    assert.equal(merged.whitespace, true)
    assert.equal(merged.maxConcurrency, 4)
    assert.equal(merged.copyMove, 3)
  })

  it("caps blame workflow concurrency at the workflow schema limit", () => {
    const merged = buildEffectiveBlameWorkflowConfig(
      resolveAnalysisConfig(makeCourse({}), ["ts"], 1),
      defaultAppPreferences.analysisSidebar.blameConfig,
      MAX_ANALYSIS_WORKFLOW_CONCURRENCY * 8,
    )

    assert.equal(merged.maxConcurrency, MAX_ANALYSIS_WORKFLOW_CONCURRENCY)
  })
})
