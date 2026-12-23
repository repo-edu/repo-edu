import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { bridgeAuthorsToRoster } from "../../analysis/identity-bridge.js"
import { createPersonDbFromLog } from "../../analysis/person-db.js"
import type { PersonDbSnapshot } from "../../analysis/types.js"
import type { RosterMember } from "../../course.js"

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

function makePersonDb(): PersonDbSnapshot {
  return createPersonDbFromLog(
    [
      { name: "Alice Smith", email: "alice@uni.example.com" },
      { name: "Bob Jones", email: "bob@uni.example.com" },
      { name: "Charlie Brown", email: "charlie@personal.example.com" },
    ],
    new Map([
      ["alice@uni.example.com\0alice smith", 10],
      ["bob@uni.example.com\0bob jones", 5],
      ["charlie@personal.example.com\0charlie brown", 3],
    ]),
  )
}

describe("bridgeAuthorsToRoster", () => {
  it("matches by exact email", () => {
    const personDb = makePersonDb()
    const members = [
      makeMember({
        id: "m_0001",
        name: "Alice S.",
        email: "alice@uni.example.com",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].confidence, "exact-email")
    assert.equal(result.matches[0].memberName, "Alice S.")
  })

  it("matches by fuzzy name when email differs", () => {
    const personDb = makePersonDb()
    const members = [
      makeMember({
        id: "m_0001",
        name: "Bob Jones",
        email: "different@uni.example.com",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].confidence, "fuzzy-name")
  })

  it("prefers exact email over fuzzy name", () => {
    const personDb = makePersonDb()
    const members = [
      makeMember({
        id: "m_0001",
        name: "Alice Smith",
        email: "alice@uni.example.com",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches[0].confidence, "exact-email")
  })

  it("reports unmatched persons and members", () => {
    const personDb = makePersonDb()
    const members = [
      makeMember({
        id: "m_0001",
        name: "Alice S.",
        email: "alice@uni.example.com",
      }),
      makeMember({
        id: "m_0002",
        name: "Unknown Student",
        email: "unknown@uni.example.com",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.unmatchedPersonIds.length, 2)
    assert.equal(result.unmatchedMemberIds.length, 1)
    assert.ok(result.unmatchedMemberIds.includes("m_0002"))
  })

  it("handles empty roster", () => {
    const personDb = makePersonDb()
    const result = bridgeAuthorsToRoster(personDb, [])
    assert.equal(result.matches.length, 0)
    assert.equal(result.unmatchedPersonIds.length, 3)
    assert.equal(result.unmatchedMemberIds.length, 0)
  })

  it("handles empty person DB", () => {
    const personDb: PersonDbSnapshot = { persons: [], identityIndex: new Map() }
    const members = [
      makeMember({
        id: "m_0001",
        name: "Alice",
        email: "alice@uni.example.com",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 0)
    assert.equal(result.unmatchedMemberIds.length, 1)
  })

  it("uses case-insensitive matching for names", () => {
    const personDb = makePersonDb()
    const members = [
      makeMember({
        id: "m_0001",
        name: "alice  smith",
        email: "different@uni.example.com",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].confidence, "fuzzy-name")
  })

  it("does not match same member to two distinct Git authors", () => {
    const personDb = createPersonDbFromLog(
      [
        { name: "Ace", email: "alice@uni.example.com" },
        { name: "Alice Smith", email: "alice.personal@example.test" },
      ],
      new Map(),
    )
    assert.equal(personDb.persons.length, 2)

    const members = [
      makeMember({
        id: "m_0001",
        name: "Alice Smith",
        email: "alice@uni.example.com",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].personId, personDb.persons[0].id)
    assert.equal(result.matches[0].memberId, "m_0001")
    assert.equal(result.matches[0].confidence, "exact-email")
    assert.deepEqual(result.unmatchedPersonIds, [personDb.persons[1].id])
    assert.deepEqual(result.unmatchedMemberIds, [])
  })

  it("matches exact email across all authors before trying names", () => {
    const personDb = createPersonDbFromLog(
      [
        { name: "Alex Chen", email: "other@example.test" },
        { name: "Ace", email: "school@example.test" },
      ],
      new Map(),
    )
    assert.equal(personDb.persons.length, 2)
    assert.equal(personDb.persons[0].canonicalName, "Alex Chen")
    assert.equal(personDb.persons[1].canonicalName, "Ace")

    const members = [
      makeMember({
        id: "m_0001",
        name: "Alex Chen",
        email: "school@example.test",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].personId, personDb.persons[1].id)
    assert.equal(result.matches[0].memberId, "m_0001")
    assert.equal(result.matches[0].confidence, "exact-email")
    assert.deepEqual(result.unmatchedPersonIds, [personDb.persons[0].id])
    assert.deepEqual(result.unmatchedMemberIds, [])
  })

  it("leaves an author unmatched when several roster members share one name in either row order", () => {
    const personDb = createPersonDbFromLog(
      [{ name: "Alex Chen", email: "alex.personal@example.test" }],
      new Map(),
    )
    const first = makeMember({
      id: "m_0001",
      name: "Alex Chen",
      email: "alex1@uni.example.test",
    })
    const second = makeMember({
      id: "m_0002",
      name: "alex  chen",
      email: "alex2@uni.example.test",
    })

    for (const members of [
      [first, second],
      [second, first],
    ]) {
      const result = bridgeAuthorsToRoster(personDb, members)
      assert.deepEqual(result.matches, [])
      assert.deepEqual(result.unmatchedPersonIds, [personDb.persons[0].id])
      assert.deepEqual(
        result.unmatchedMemberIds,
        members.map((member) => member.id),
      )
    }
  })

  it("leaves a shared name ambiguous even when another author already matched one candidate", () => {
    const personDb = createPersonDbFromLog(
      [
        { name: "Alex One", email: "alex1@uni.example.test" },
        { name: "Alex Chen", email: "alex.personal@example.test" },
      ],
      new Map(),
    )
    const first = makeMember({
      id: "m_0001",
      name: "Alex Chen",
      email: "alex1@uni.example.test",
    })
    const second = makeMember({
      id: "m_0002",
      name: "Alex Chen",
      email: "alex2@uni.example.test",
    })

    for (const members of [
      [first, second],
      [second, first],
    ]) {
      const result = bridgeAuthorsToRoster(personDb, members)
      assert.equal(result.matches.length, 1)
      assert.equal(result.matches[0].personId, personDb.persons[0].id)
      assert.equal(result.matches[0].memberId, "m_0001")
      assert.equal(result.matches[0].confidence, "exact-email")
      assert.deepEqual(result.unmatchedPersonIds, [personDb.persons[1].id])
      assert.deepEqual(result.unmatchedMemberIds, ["m_0002"])
    }
  })

  it("leaves an author unmatched when different names reach several members regardless of canonical order", () => {
    const members = [
      makeMember({
        id: "m_0001",
        name: "Ada",
        email: "ada@uni.example.test",
      }),
      makeMember({
        id: "m_0002",
        name: "A. Smith",
        email: "asmith@uni.example.test",
      }),
    ]

    const adaCanonical = createPersonDbFromLog(
      [
        { name: "Ada", email: "personal@example.test" },
        { name: "A. Smith", email: "personal@example.test" },
      ],
      new Map([
        ["personal@example.test\0ada", 5],
        ["personal@example.test\0a. smith", 1],
      ]),
    )
    const smithCanonical = createPersonDbFromLog(
      [
        { name: "Ada", email: "personal@example.test" },
        { name: "A. Smith", email: "personal@example.test" },
      ],
      new Map([
        ["personal@example.test\0ada", 1],
        ["personal@example.test\0a. smith", 5],
      ]),
    )

    assert.equal(adaCanonical.persons[0].canonicalName, "Ada")
    assert.equal(smithCanonical.persons[0].canonicalName, "A. Smith")

    for (const personDb of [adaCanonical, smithCanonical]) {
      const result = bridgeAuthorsToRoster(personDb, members)
      assert.deepEqual(result.matches, [])
      assert.deepEqual(result.unmatchedPersonIds, [personDb.persons[0].id])
      assert.deepEqual(result.unmatchedMemberIds, ["m_0001", "m_0002"])
    }
  })

  it("counts distinct member IDs across names before checking availability", () => {
    const personDb = createPersonDbFromLog(
      [
        { name: "Ada Work", email: "ada@uni.example.test" },
        { name: "Ada", email: "personal@example.test" },
        { name: "A. Smith", email: "personal@example.test" },
      ],
      new Map([
        ["ada@uni.example.test\0ada work", 3],
        ["personal@example.test\0ada", 2],
        ["personal@example.test\0a. smith", 1],
      ]),
    )
    assert.equal(personDb.persons.length, 2)

    const members = [
      makeMember({
        id: "m_0001",
        name: "Ada",
        email: "ada@uni.example.test",
      }),
      makeMember({
        id: "m_0002",
        name: "A. Smith",
        email: "asmith@uni.example.test",
      }),
    ]
    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].personId, personDb.persons[0].id)
    assert.equal(result.matches[0].memberId, "m_0001")
    assert.deepEqual(result.unmatchedPersonIds, [personDb.persons[1].id])
    assert.deepEqual(result.unmatchedMemberIds, ["m_0002"])
  })

  it("matches uniquely through repeated spellings and repeated roster entries for one member ID", () => {
    const personDb: PersonDbSnapshot = {
      persons: [
        {
          id: "p_0000",
          canonicalName: "Ada Lovelace",
          canonicalEmail: "ada.personal@example.test",
          aliases: [
            { name: "  ADA   lovelace ", email: "ada.personal@example.test" },
            { name: "ada-dev", email: "ada.personal@example.test" },
            { name: "   ", email: "ada.personal@example.test" },
          ],
          commitCount: 4,
        },
      ],
      identityIndex: new Map(),
    }
    const members = [
      makeMember({
        id: "m_0001",
        name: "Ada Lovelace",
        email: "ada@uni.example.test",
      }),
      makeMember({
        id: "m_0001",
        name: "  ada  lovelace",
        email: "ada.alt@uni.example.test",
      }),
    ]

    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].personId, "p_0000")
    assert.equal(result.matches[0].memberId, "m_0001")
    assert.equal(result.matches[0].confidence, "fuzzy-name")
    assert.deepEqual(result.unmatchedPersonIds, [])
    assert.deepEqual(result.unmatchedMemberIds, [])
  })

  it("matches unique names on a name-only roster and skips blank names", () => {
    const personDb = createPersonDbFromLog(
      [
        { name: "Bob Jones", email: "bob@example.test" },
        { name: "Alex Chen", email: "alex@example.test" },
        { name: "   ", email: "blank@example.test" },
      ],
      new Map(),
    )
    const members = [
      makeMember({ id: "m_0001", name: "Bob Jones", email: "" }),
      makeMember({ id: "m_0002", name: "Alex Chen", email: "" }),
      makeMember({ id: "m_0003", name: "Alex Chen", email: "" }),
      makeMember({ id: "m_0004", name: "   ", email: "" }),
    ]

    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].personId, personDb.persons[0].id)
    assert.equal(result.matches[0].memberId, "m_0001")
    assert.equal(result.matches[0].confidence, "fuzzy-name")
    assert.deepEqual(result.unmatchedPersonIds, [
      personDb.persons[1].id,
      personDb.persons[2].id,
    ])
    assert.deepEqual(result.unmatchedMemberIds, ["m_0002", "m_0003", "m_0004"])
  })

  it("keeps exact email match even when author names conflict across other members", () => {
    const personDb = createPersonDbFromLog(
      [
        { name: "Bob Jones", email: "alice@uni.example.test" },
        { name: "Alex Chen", email: "alice@uni.example.test" },
      ],
      new Map(),
    )
    const members = [
      makeMember({
        id: "m_0001",
        name: "Alice Smith",
        email: "alice@uni.example.test",
      }),
      makeMember({
        id: "m_0002",
        name: "Bob Jones",
        email: "bob@uni.example.test",
      }),
      makeMember({
        id: "m_0003",
        name: "Alex Chen",
        email: "alex1@uni.example.test",
      }),
      makeMember({
        id: "m_0004",
        name: "Alex Chen",
        email: "alex2@uni.example.test",
      }),
    ]

    const result = bridgeAuthorsToRoster(personDb, members)
    assert.equal(result.matches.length, 1)
    assert.equal(result.matches[0].personId, personDb.persons[0].id)
    assert.equal(result.matches[0].memberId, "m_0001")
    assert.equal(result.matches[0].confidence, "exact-email")
    assert.deepEqual(result.unmatchedPersonIds, [])
    assert.deepEqual(result.unmatchedMemberIds, ["m_0002", "m_0003", "m_0004"])
  })

  it("keeps punctuation significant when matching names", () => {
    const personDb = createPersonDbFromLog(
      [{ name: "A Smith", email: "asmith@personal.example.test" }],
      new Map(),
    )
    const members = [
      makeMember({
        id: "m_0001",
        name: "A. Smith",
        email: "asmith@uni.example.test",
      }),
    ]

    const result = bridgeAuthorsToRoster(personDb, members)
    assert.deepEqual(result.matches, [])
    assert.deepEqual(result.unmatchedPersonIds, [personDb.persons[0].id])
    assert.deepEqual(result.unmatchedMemberIds, ["m_0001"])
  })
})
