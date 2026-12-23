import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { createPersonDbFromLog } from "@repo-edu/domain/analysis"
import type { Roster, RosterMember } from "@repo-edu/domain/types"
import {
  buildExaminationLocalIdentityContext,
  buildExaminationLocalIdentityContextFingerprint,
  canonicalizeExaminationLocalIdentityContext,
} from "../index.js"

function makeMember(
  overrides: Partial<RosterMember> & {
    id: string
    name: string
    email: string
  },
): RosterMember {
  return {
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

describe("examination local identity", () => {
  it("canonicalizes case-insensitive identities before hashing", () => {
    const first = {
      names: ["Ada", "ada"],
      emails: ["ADA@example.test", "ada@example.test"],
      opaqueIdentifiers: ["Student-A", "student-a"],
      gitUsernames: ["AdaL", "adal"],
    }
    const reordered = {
      names: ["ada", "ADA"],
      emails: ["ada@example.test", "ADA@EXAMPLE.TEST"],
      opaqueIdentifiers: ["student-a", "Student-A"],
      gitUsernames: ["adal", "ADAL"],
    }

    assert.deepEqual(canonicalizeExaminationLocalIdentityContext(first), {
      names: ["ada"],
      emails: ["ada@example.test"],
      opaqueIdentifiers: ["Student-A", "student-a"],
      gitUsernames: ["adal"],
    })
    const fingerprint = buildExaminationLocalIdentityContextFingerprint(first)
    assert.match(fingerprint, /^[0-9a-f]{64}$/)
    assert.equal(
      fingerprint,
      buildExaminationLocalIdentityContextFingerprint(reordered),
    )
  })

  it("omits roster-only details for an ambiguous author while keeping Git details and other matched members", () => {
    const roster: Roster = {
      connection: null,
      students: [
        makeMember({
          id: "m_0001",
          name: "Ada",
          email: "ada.roster@uni.example.test",
          lmsUserId: "lms-ada-1",
          gitUsername: "ada-gh",
        }),
        makeMember({
          id: "m_0002",
          name: "A. Smith",
          email: "asmith.roster@uni.example.test",
          lmsUserId: "lms-asmith-2",
          gitUsername: "asmith-gh",
        }),
        makeMember({
          id: "m_0003",
          name: "Bob Roster",
          email: "bob@uni.example.test",
          lmsUserId: "lms-bob-3",
          gitUsername: "bob-gh",
        }),
      ],
      staff: [],
      groups: [],
      groupSets: [],
      assignments: [],
    }

    const uniquePersonDb = createPersonDbFromLog(
      [
        { name: "Ada", email: "ada.git@personal.example.test" },
        { name: "Bob Git", email: "bob@uni.example.test" },
      ],
      new Map(),
    )
    const uniqueContext = buildExaminationLocalIdentityContext({
      personDb: uniquePersonDb,
      roster,
    })

    assert.ok(uniqueContext.emails.includes("ada.roster@uni.example.test"))
    assert.ok(uniqueContext.opaqueIdentifiers.includes("m_0001"))
    assert.ok(uniqueContext.opaqueIdentifiers.includes("lms-ada-1"))
    assert.ok(uniqueContext.gitUsernames.includes("ada-gh"))
    assert.ok(!uniqueContext.gitUsernames.includes("asmith-gh"))
    assert.ok(uniqueContext.gitUsernames.includes("bob-gh"))

    const ambiguousPersonDb = createPersonDbFromLog(
      [
        { name: "Ada", email: "ada.git@personal.example.test" },
        { name: "A. Smith", email: "ada.git@personal.example.test" },
        { name: "Bob Git", email: "bob@uni.example.test" },
      ],
      new Map(),
    )
    const ambiguousContext = buildExaminationLocalIdentityContext({
      personDb: ambiguousPersonDb,
      roster,
    })

    assert.ok(ambiguousContext.names.includes("Ada"))
    assert.ok(ambiguousContext.names.includes("A. Smith"))
    assert.ok(ambiguousContext.names.includes("Bob Git"))
    assert.ok(ambiguousContext.emails.includes("ada.git@personal.example.test"))
    assert.ok(ambiguousContext.emails.includes("bob@uni.example.test"))

    assert.ok(!ambiguousContext.emails.includes("ada.roster@uni.example.test"))
    assert.ok(
      !ambiguousContext.emails.includes("asmith.roster@uni.example.test"),
    )
    assert.ok(!ambiguousContext.opaqueIdentifiers.includes("m_0001"))
    assert.ok(!ambiguousContext.opaqueIdentifiers.includes("lms-ada-1"))
    assert.ok(!ambiguousContext.opaqueIdentifiers.includes("m_0002"))
    assert.ok(!ambiguousContext.opaqueIdentifiers.includes("lms-asmith-2"))
    assert.ok(!ambiguousContext.gitUsernames.includes("ada-gh"))
    assert.ok(!ambiguousContext.gitUsernames.includes("asmith-gh"))

    assert.ok(ambiguousContext.names.includes("Bob Roster"))
    assert.ok(ambiguousContext.opaqueIdentifiers.includes("m_0003"))
    assert.ok(ambiguousContext.opaqueIdentifiers.includes("lms-bob-3"))
    assert.ok(ambiguousContext.gitUsernames.includes("bob-gh"))
  })
})
