import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type {
  Assignment,
  Group,
  GroupSet,
  IdSequences,
  Roster,
  RosterMember,
} from "../course.js"
import { initialIdSequences } from "../course.js"
import { ensureSystemGroupSets } from "../group-set.js"
import { computeRepoName } from "../repository-naming.js"
import {
  blockingIssues,
  hasBlockingIssues,
  validateAssignment,
  validateAssignmentWithTemplate,
  validateRoster,
  warningIssues,
} from "../validation.js"

function makeMember(
  id: string,
  overrides: Partial<RosterMember> = {},
): RosterMember {
  return {
    id,
    name: `Member ${id}`,
    email: `${id}@example.com`,
    studentNumber: null,
    gitUsername: null,
    gitUsernameStatus: "unknown",
    status: "active",
    lmsStatus: null,
    lmsUserId: null,
    enrollmentType: "student",
    enrollmentDisplay: null,
    department: null,
    institution: null,
    source: "local",
    ...overrides,
  }
}

function makeRoster(overrides: Partial<Roster> = {}): Roster {
  return {
    connection: null,
    students: [],
    staff: [],
    groups: [],
    groupSets: [],
    assignments: [],
    ...overrides,
  }
}

function ensure(roster: Roster, sequences: IdSequences = initialIdSequences()) {
  return ensureSystemGroupSets(roster, sequences)
}

describe("validateRoster", () => {
  it("detects missing system group sets", () => {
    const result = validateRoster(makeRoster())

    assert.equal(
      result.issues.some((issue) => issue.kind === "system_group_sets_missing"),
      true,
    )
  })

  it("passes the system-set check after ensureSystemGroupSets", () => {
    const roster = makeRoster()
    ensure(roster)

    const result = validateRoster(roster)

    assert.equal(
      result.issues.some((issue) => issue.kind === "system_group_sets_missing"),
      false,
    )
  })

  it("detects duplicate ids, duplicate emails, and invalid enrollment partition", () => {
    const roster = makeRoster({
      students: [
        makeMember("dup", { email: "dup@example.com" }),
        makeMember("dup", {
          email: "DUP@example.com",
          enrollmentType: "teacher",
        }),
      ],
    })
    ensure(roster)

    const result = validateRoster(roster)
    const kinds = result.issues.map((issue) => issue.kind)

    assert.equal(kinds.includes("duplicate_student_id"), true)
    assert.equal(kinds.includes("duplicate_email"), true)
    assert.equal(kinds.includes("invalid_enrollment_partition"), true)
  })

  it("detects duplicate emails across students and staff while keeping blank staff emails allowed", () => {
    const roster = makeRoster({
      students: [makeMember("s1", { email: "Shared@Example.com" })],
      staff: [
        makeMember("t1", {
          email: "shared@example.com",
          enrollmentType: "teacher",
        }),
        makeMember("t2", {
          email: "   ",
          enrollmentType: "ta",
        }),
      ],
    })
    ensure(roster)

    const result = validateRoster(roster)

    assert.deepStrictEqual(
      result.issues.filter((issue) => issue.kind === "duplicate_email"),
      [
        {
          kind: "duplicate_email",
          affectedIds: ["shared@example.com"],
          context: null,
        },
      ],
    )
    assert.equal(
      result.issues.some((issue) => issue.kind === "missing_email"),
      false,
    )
  })

  it("detects orphan references and invalid group origin", () => {
    const group: Group = {
      id: "g1",
      name: "Canvas Group",
      memberIds: ["missing-member"],
      origin: "local",
      lmsGroupId: null,
    }
    const groupSet: GroupSet = {
      id: "gs1",
      name: "Canvas Set",
      nameMode: "named",
      groupIds: ["g1", "missing-group"],
      connection: {
        kind: "canvas",
        courseId: "course-1",
        groupSetId: "set-1",
        lastUpdated: "2026-03-04T10:00:00Z",
      },
      repoNameTemplate: null,
      columnVisibility: {},
      columnSizing: {},
    }
    const roster = makeRoster({
      students: [makeMember("s1")],
      groups: [group],
      groupSets: [groupSet],
    })
    ensure(roster)

    const result = validateRoster(roster)

    assert.equal(
      result.issues.some(
        (issue) =>
          issue.kind === "orphan_group_member" &&
          issue.context?.includes("non-existent groups") === true,
      ),
      true,
    )
    assert.equal(
      result.issues.some(
        (issue) =>
          issue.kind === "orphan_group_member" &&
          issue.context?.includes("non-existent members") === true,
      ),
      true,
    )
    assert.equal(
      result.issues.some((issue) => issue.kind === "invalid_group_origin"),
      true,
    )
  })
})

describe("validateAssignment", () => {
  function makeAssignmentFixture(): {
    roster: Roster
    assignment: Assignment
  } {
    const studentA = makeMember("s1", {
      gitUsername: "",
    })
    const studentB = makeMember("s2", {
      gitUsername: "broken",
      gitUsernameStatus: "invalid",
    })
    const studentC = makeMember("s3")

    const groups: Group[] = [
      {
        id: "g1",
        name: "Alpha Team",
        memberIds: ["s1", "s2"],
        origin: "local",
        lmsGroupId: null,
      },
      {
        id: "g2",
        name: "Alpha Team",
        memberIds: [],
        origin: "local",
        lmsGroupId: null,
      },
      {
        id: "g3",
        name: "Gamma Team",
        memberIds: ["s2"],
        origin: "local",
        lmsGroupId: null,
      },
    ]

    const assignment: Assignment = {
      id: "a1",
      name: "Project 1",
      groupSetId: "gs1",
      repositories: {},
    }

    const roster = makeRoster({
      students: [studentA, studentB, studentC],
      groups,
      groupSets: [
        {
          id: "gs1",
          name: "Projects",
          nameMode: "named",
          groupIds: groups.map((group) => group.id),
          connection: null,
          repoNameTemplate: null,
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [assignment],
    })

    return { roster, assignment }
  }

  it("surfaces assignment-specific warnings and collisions", () => {
    const { roster, assignment } = makeAssignmentFixture()

    const result = validateAssignment(roster, assignment.id, "username")
    const kinds = result.issues.map((issue) => issue.kind)

    assert.equal(kinds.includes("duplicate_group_name_in_assignment"), true)
    assert.equal(kinds.includes("empty_group"), true)
    assert.equal(kinds.includes("missing_git_username"), true)
    assert.equal(kinds.includes("invalid_git_username"), true)
    assert.equal(
      result.issues.some(
        (issue) => issue.kind === "student_in_multiple_groups_in_assignment",
      ),
      true,
    )
    assert.equal(kinds.includes("unassigned_student"), true)
  })

  it("detects duplicate repo names from the template", () => {
    const { roster, assignment } = makeAssignmentFixture()

    const result = validateAssignmentWithTemplate(
      roster,
      assignment.id,
      "email",
      "{assignment}",
    )
    const firstGroup = roster.groups[0]
    assert.ok(firstGroup)

    assert.equal(
      result.issues.some(
        (issue) =>
          issue.kind === "duplicate_repo_name_in_assignment" &&
          issue.context ===
            computeRepoName("{assignment}", assignment, firstGroup),
      ),
      true,
    )
    assert.equal(hasBlockingIssues(result), true)
    assert.ok(blockingIssues(result).length > 0)
    assert.ok(warningIssues(result).length > 0)
  })

  it("does not report duplicate repo names for unnamed sets using {group_id}", () => {
    const assignment: Assignment = {
      id: "a1",
      name: "Project 1",
      groupSetId: "gs-unnamed",
      repositories: {},
    }
    const roster = makeRoster({
      groupSets: [
        {
          id: "gs-unnamed",
          name: "RepoBee Teams",
          nameMode: "unnamed",
          teams: [
            { id: "ut_0001", gitUsernames: ["alice"] },
            { id: "ut_0002", gitUsernames: ["bob"] },
          ],
          connection: null,
          repoNameTemplate: "{group_id}",
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [assignment],
    })

    const result = validateAssignmentWithTemplate(
      roster,
      assignment.id,
      "username",
      "{group_id}",
    )

    assert.equal(
      result.issues.some(
        (issue) => issue.kind === "duplicate_repo_name_in_assignment",
      ),
      false,
    )
  })

  it("normalizes hyphenated usernames consistently for unnamed {members}", () => {
    const assignment: Assignment = {
      id: "a1",
      name: "Project 1",
      groupSetId: "gs-unnamed",
      repositories: {},
    }
    const roster = makeRoster({
      groupSets: [
        {
          id: "gs-unnamed",
          name: "RepoBee Teams",
          nameMode: "unnamed",
          teams: [
            { id: "ut_0001", gitUsernames: ["a-b", "c"] },
            { id: "ut_0002", gitUsernames: ["a", "b-c"] },
          ],
          connection: null,
          repoNameTemplate: "{members}",
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [assignment],
    })

    const result = validateAssignmentWithTemplate(
      roster,
      assignment.id,
      "username",
      "{members}",
    )

    assert.equal(
      result.issues.some(
        (issue) => issue.kind === "duplicate_repo_name_in_assignment",
      ),
      false,
    )
  })

  it("uses the saved group-set template and slugifyToken when validating assignments", () => {
    const unnamedAssignment: Assignment = {
      id: "a1",
      name: "Lab 1",
      groupSetId: "gs-unnamed",
      repositories: {},
    }
    const unnamedRoster = makeRoster({
      groupSets: [
        {
          id: "gs-unnamed",
          name: "RepoBee Teams",
          nameMode: "unnamed",
          teams: [
            { id: "ut_0001", gitUsernames: ["alice"] },
            { id: "ut_0002", gitUsernames: ["bob"] },
          ],
          connection: null,
          repoNameTemplate: "{assignment}-{members}",
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [unnamedAssignment],
    })

    const unnamedResult = validateAssignment(
      unnamedRoster,
      unnamedAssignment.id,
      "username",
    )
    assert.deepStrictEqual(unnamedResult.issues, [])

    const namedAssignment: Assignment = {
      id: "a2",
      name: "Lab 2",
      groupSetId: "gs-named",
      repositories: {},
    }
    const namedRoster = makeRoster({
      students: [
        makeMember("s1", { gitUsername: "john_doe" }),
        makeMember("s2", { gitUsername: "john.doe" }),
      ],
      groups: [
        {
          id: "g1",
          name: "Alpha",
          memberIds: ["s1"],
          origin: "local",
          lmsGroupId: null,
        },
        {
          id: "g2",
          name: "Beta",
          memberIds: ["s2"],
          origin: "local",
          lmsGroupId: null,
        },
      ],
      groupSets: [
        {
          id: "gs-named",
          name: "Teams",
          nameMode: "named",
          groupIds: ["g1", "g2"],
          connection: null,
          repoNameTemplate: "{members}",
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [namedAssignment],
    })

    const namedResult = validateAssignment(
      namedRoster,
      namedAssignment.id,
      "username",
    )
    assert.deepStrictEqual(
      namedResult.issues.filter(
        (issue) => issue.kind === "duplicate_repo_name_in_assignment",
      ),
      [
        {
          kind: "duplicate_repo_name_in_assignment",
          affectedIds: ["g1", "g2"],
          context: "john.doe",
        },
      ],
    )

    const emptyExplicit = validateAssignmentWithTemplate(
      namedRoster,
      namedAssignment.id,
      "username",
      "",
    )
    assert.deepStrictEqual(
      emptyExplicit.issues.filter(
        (issue) => issue.kind === "duplicate_repo_name_in_assignment",
      ),
      [
        {
          kind: "duplicate_repo_name_in_assignment",
          affectedIds: ["g1", "g2"],
          context: "",
        },
      ],
    )
  })

  it("compares recorded repository names before derived names for named and unnamed targets", () => {
    const namedRoster = makeRoster({
      students: [
        makeMember("s1", { gitUsername: "alice" }),
        makeMember("s2", { gitUsername: "bob" }),
      ],
      groups: [
        {
          id: "g1",
          name: "Beta",
          memberIds: ["s1"],
          origin: "local",
          lmsGroupId: null,
        },
        {
          id: "g2",
          name: "Alpha",
          memberIds: ["s2"],
          origin: "local",
          lmsGroupId: null,
        },
      ],
      groupSets: [
        {
          id: "gs1",
          name: "Teams",
          nameMode: "named",
          groupIds: ["g1", "g2"],
          connection: null,
          repoNameTemplate: "{group}",
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [
        {
          id: "a1",
          name: "Lab 1",
          groupSetId: "gs1",
          repositories: { g1: "alpha", g_deleted: "beta" },
        },
        {
          id: "a2",
          name: "Lab 2",
          groupSetId: "gs1",
          repositories: { g1: "team.b", g2: "team.a" },
        },
      ],
    })

    const colliding = validateAssignment(namedRoster, "a1", "username")
    assert.deepStrictEqual(
      colliding.issues.filter(
        (issue) => issue.kind === "duplicate_repo_name_in_assignment",
      ),
      [
        {
          kind: "duplicate_repo_name_in_assignment",
          affectedIds: ["g1", "g2"],
          context: "alpha",
        },
      ],
    )

    namedRoster.groups[0].name = "Team-A"
    namedRoster.groups[1].name = "Team A"
    const distinctRecorded = validateAssignment(namedRoster, "a2", "username")
    assert.equal(
      distinctRecorded.issues.some(
        (issue) => issue.kind === "duplicate_repo_name_in_assignment",
      ),
      false,
    )

    const unnamedRoster = makeRoster({
      groupSets: [
        {
          id: "gs-unnamed",
          name: "RepoBee Teams",
          nameMode: "unnamed",
          teams: [
            { id: "ut_0001", gitUsernames: ["bob"] },
            { id: "ut_0002", gitUsernames: ["alice"] },
          ],
          connection: null,
          repoNameTemplate: "{assignment}-{members}",
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [
        {
          id: "a3",
          name: "lab1",
          groupSetId: "gs-unnamed",
          repositories: { ut_0001: "lab1-alice", ut_deleted: "lab1-bob" },
        },
      ],
    })

    const unnamedCollision = validateAssignment(unnamedRoster, "a3", "username")
    assert.deepStrictEqual(
      unnamedCollision.issues.filter(
        (issue) => issue.kind === "duplicate_repo_name_in_assignment",
      ),
      [
        {
          kind: "duplicate_repo_name_in_assignment",
          affectedIds: ["ut_0001", "ut_0002"],
          context: "lab1-alice",
        },
      ],
    )
  })

  it("checks active students and staff for unrecorded empty groups while preserving recorded repositories", () => {
    const roster = makeRoster({
      students: [
        makeMember("s1", { gitUsername: "alice", status: "dropped" }),
        makeMember("s2", { gitUsername: "bob", status: "active" }),
      ],
      staff: [
        makeMember("t1", {
          gitUsername: "prof",
          status: "active",
          enrollmentType: "teacher",
        }),
      ],
      groups: [
        {
          id: "g-dropped",
          name: "Dropped Only",
          memberIds: ["s1"],
          origin: "local",
          lmsGroupId: null,
        },
        {
          id: "g-staff",
          name: "Staff Only",
          memberIds: ["t1"],
          origin: "local",
          lmsGroupId: null,
        },
        {
          id: "g-recorded",
          name: "Recorded Dropped",
          memberIds: ["s1"],
          origin: "local",
          lmsGroupId: null,
        },
        {
          id: "g-active",
          name: "Active Student",
          memberIds: ["s2"],
          origin: "local",
          lmsGroupId: null,
        },
      ],
      groupSets: [
        {
          id: "gs1",
          name: "Teams",
          nameMode: "named",
          groupIds: ["g-dropped", "g-staff", "g-recorded", "g-active"],
          connection: null,
          repoNameTemplate: "{group}",
          columnVisibility: {},
          columnSizing: {},
        },
      ],
      assignments: [
        {
          id: "a1",
          name: "Lab 1",
          groupSetId: "gs1",
          repositories: { "g-recorded": "recorded-dropped" },
        },
      ],
    })

    const result = validateAssignment(roster, "a1", "username")

    assert.deepStrictEqual(
      result.issues.filter((issue) => issue.kind === "empty_group"),
      [
        {
          kind: "empty_group",
          affectedIds: ["g-dropped"],
          context: null,
        },
      ],
    )
  })
})
