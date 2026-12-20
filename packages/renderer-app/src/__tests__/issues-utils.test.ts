import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { Roster, RosterValidationResult } from "@repo-edu/domain/types"
import { buildIssueCards, buildRosterInsights } from "../utils/issues.js"

function makeRoster(): Roster {
  return {
    connection: null,
    students: [
      {
        id: "s-1",
        name: "Ada",
        email: "",
        studentNumber: "1001",
        gitUsername: "ada",
        gitUsernameStatus: "valid",
        status: "active",
        lmsStatus: "active",
        lmsUserId: "u-1",
        enrollmentType: "student",
        enrollmentDisplay: "Student",
        department: null,
        institution: null,
        source: "seed",
      },
      {
        id: "s-2",
        name: "Grace",
        email: "grace@example.com",
        studentNumber: "1002",
        gitUsername: null,
        gitUsernameStatus: "unknown",
        status: "dropped",
        lmsStatus: "dropped",
        lmsUserId: "u-2",
        enrollmentType: "student",
        enrollmentDisplay: "Student",
        department: null,
        institution: null,
        source: "seed",
      },
    ],
    staff: [],
    groups: [
      {
        id: "g-1",
        name: "team-1",
        memberIds: ["s-1"],
        origin: "local",
        lmsGroupId: null,
      },
      {
        id: "g-2",
        name: "team-2",
        memberIds: [],
        origin: "local",
        lmsGroupId: null,
      },
    ],
    groupSets: [
      {
        id: "gs-1",
        name: "Project Teams",
        groupIds: ["g-1", "g-2"],
        connection: null,
        nameMode: "named",
        repoNameTemplate: null,
        columnVisibility: {},
        columnSizing: {},
      },
    ],
    assignments: [
      {
        id: "a-1",
        name: "Project 1",
        groupSetId: "gs-1",
        repositories: {},
      },
    ],
  }
}

describe("issue utilities", () => {
  it("builds roster insights for active/dropped and missing fields", () => {
    const insights = buildRosterInsights(makeRoster())

    assert.deepStrictEqual(insights, {
      activeCount: 1,
      droppedCount: 1,
      incompleteCount: 0,
      missingEmailCount: 1,
      missingGitUsernameCount: 1,
    })
  })

  it("builds issue cards for roster, assignment, and empty-group issues", () => {
    const roster = makeRoster()
    const rosterValidation: RosterValidationResult = {
      issues: [
        {
          kind: "missing_email",
          affectedIds: ["s-1"],
          context: null,
        },
      ],
    }
    const assignmentValidations: Record<string, RosterValidationResult> = {
      "a-1": {
        issues: [
          {
            kind: "duplicate_repo_name_in_assignment",
            affectedIds: ["repo-project-1"],
            context: null,
          },
        ],
      },
    }

    const cards = buildIssueCards(
      roster,
      rosterValidation,
      assignmentValidations,
    )

    assert.equal(
      cards.some((card) => card.kind === "roster_validation"),
      true,
    )
    assert.equal(
      cards.some((card) => card.kind === "assignment_validation"),
      true,
    )
    assert.equal(
      cards.some((card) => card.kind === "empty_groups"),
      true,
    )
  })

  it("builds assignment cards for missing and invalid Git usernames with resolved member names", () => {
    const roster = makeRoster()
    const assignmentValidations: Record<string, RosterValidationResult> = {
      "a-1": {
        issues: [
          {
            kind: "missing_git_username",
            affectedIds: ["s-2"],
            context: null,
          },
          {
            kind: "invalid_git_username",
            affectedIds: ["s-1", "unknown-id"],
            context: null,
          },
        ],
      },
    }

    const cards = buildIssueCards(roster, { issues: [] }, assignmentValidations)

    const missingCard = cards.find(
      (card) => card.issueKind === "missing_git_username",
    )
    const invalidCard = cards.find(
      (card) => card.issueKind === "invalid_git_username",
    )

    assert.deepStrictEqual(missingCard, {
      id: "assignment-a-1-missing_git_username",
      kind: "assignment_validation",
      assignmentId: "a-1",
      groupSetId: "gs-1",
      title: "1 Missing git usernames",
      description: "Project 1 \u00b7 Project Teams",
      count: 1,
      issueKind: "missing_git_username",
      details: ["Grace"],
    })
    assert.deepStrictEqual(invalidCard, {
      id: "assignment-a-1-invalid_git_username",
      kind: "assignment_validation",
      assignmentId: "a-1",
      groupSetId: "gs-1",
      title: "2 Invalid git usernames",
      description: "Project 1 \u00b7 Project Teams",
      count: 2,
      issueKind: "invalid_git_username",
      details: ["Ada, unknown-id"],
    })
  })
})
