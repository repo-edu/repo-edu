import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  applyBlameToPersonDb,
  clonePersonDbSnapshot,
  createPersonDbFromLog,
  lookupPerson,
} from "../../analysis/person-db.js"
import type {
  BlameLine,
  GitAuthorIdentity,
  MergeEvidence,
} from "../../analysis/types.js"

function makeIdentities(): GitAuthorIdentity[] {
  return [
    { name: "Alice Smith", email: "alice@example.com" },
    { name: "Bob Jones", email: "bob@example.com" },
    { name: "A. Smith", email: "alice@example.com" },
  ]
}

function makeCommitCounts(): Map<string, number> {
  const counts = new Map<string, number>()
  counts.set("alice@example.com\0alice smith", 10)
  counts.set("bob@example.com\0bob jones", 5)
  counts.set("alice@example.com\0a. smith", 3)
  return counts
}

describe("createPersonDbFromLog", () => {
  it("creates snapshot with merged persons", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    assert.equal(snapshot.persons.length, 2)
  })

  it("builds identity index for canonical and aliases", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const aliceKey = "alice@example.com\0alice smith"
    const aliasKey = "alice@example.com\0a. smith"
    assert.ok(snapshot.identityIndex.has(aliceKey))
    assert.ok(snapshot.identityIndex.has(aliasKey))
    assert.equal(
      snapshot.identityIndex.get(aliceKey),
      snapshot.identityIndex.get(aliasKey),
    )
  })

  it("assigns deterministic person IDs", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    assert.equal(snapshot.persons[0].id, "p_0000")
    assert.equal(snapshot.persons[1].id, "p_0001")
  })
})

describe("lookupPerson", () => {
  it("finds person by canonical identity", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const person = lookupPerson(snapshot, "Alice Smith", "alice@example.com")
    assert.ok(person)
    assert.equal(person.canonicalName, "Alice Smith")
  })

  it("finds person by alias identity", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const person = lookupPerson(snapshot, "A. Smith", "alice@example.com")
    assert.ok(person)
    assert.equal(person.canonicalName, "Alice Smith")
  })

  it("returns undefined for unknown identity", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const person = lookupPerson(snapshot, "Unknown", "unknown@example.com")
    assert.equal(person, undefined)
  })
})

describe("applyBlameToPersonDb", () => {
  function blameLines(pairs: [string, string][]): BlameLine[] {
    return pairs.map(([authorName, authorEmail], index) => ({
      authorName,
      authorEmail,
      lineNumber: index + 1,
      sha: `commit-${index}`,
      timestamp: 1700000000,
      content: "code",
      message: "edit",
    }))
  }

  function assertSeparateOwners(lines: BlameLine[], evidence: MergeEvidence) {
    const baseline = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const alice = lookupPerson(baseline, "Alice Smith", "alice@example.com")
    const bob = lookupPerson(baseline, "Bob Jones", "bob@example.com")
    assert.ok(alice && bob)
    const expected = [
      { line: lines[0], owner: alice },
      { line: lines[1], owner: bob },
    ]

    for (const order of [lines, lines.toReversed()]) {
      const { snapshot, delta } = applyBlameToPersonDb(baseline, order)
      assert.deepEqual(delta.newPersons, [])
      assert.equal(delta.newAliases.length, 2)
      for (const { line, owner } of expected) {
        const { authorName: name, authorEmail: email } = line
        const alias = { name, email, evidence }
        assert.deepEqual(lookupPerson(snapshot, name, email), {
          ...owner,
          aliases: [...owner.aliases, alias],
        })
        assert.deepEqual(
          delta.newAliases.find((entry) => entry.personId === owner.id)?.alias,
          alias,
        )
      }
    }
  }

  it("keeps each email's owner when two aliases share a name", () => {
    assertSeparateOwners(
      blameLines([
        ["Student", "alice@example.com"],
        ["Student", "bob@example.com"],
      ]),
      "email-link",
    )
  })

  it("keeps each name's owner when two aliases share a new email", () => {
    assertSeparateOwners(
      blameLines([
        ["Alice Smith", "lab@example.com"],
        ["Bob Jones", "lab@example.com"],
      ]),
      "name-only",
    )
  })

  it("links a whole group to its log email without joining two existing people", () => {
    const baseline = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const alice = lookupPerson(baseline, "Alice Smith", "alice@example.com")
    const bob = lookupPerson(baseline, "Bob Jones", "bob@example.com")
    assert.ok(alice && bob)
    const lines = blameLines([
      ["A. Smith", "other@example.com"],
      ["B. Jones", "bob@example.com"],
      ["A. Smith", "bob@example.com"],
      ["A.   SMITH", "BOB@example.com"],
    ])

    for (const order of [lines, lines.toReversed()]) {
      const { snapshot, delta } = applyBlameToPersonDb(baseline, order)
      assert.deepEqual(
        lookupPerson(snapshot, "A. Smith", "alice@example.com"),
        alice,
      )
      const updated = lookupPerson(snapshot, "Bob Jones", "bob@example.com")
      assert.equal(updated?.id, bob.id)
      assert.equal(updated?.commitCount, bob.commitCount)
      for (const line of lines) {
        assert.equal(
          lookupPerson(snapshot, line.authorName, line.authorEmail)?.id,
          bob.id,
        )
      }
      assert.deepEqual(delta.newPersons, [])
      assert.deepEqual(delta.relinkedIdentities, [])
      assert.equal(delta.newAliases.length, 3)
      assert.deepEqual(
        applyBlameToPersonDb(snapshot, lines).delta.newAliases,
        [],
      )
    }
    assert.equal(bob.aliases.length, 0)
  })

  it("adds new alias with email-link evidence when blame matches by email", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const blameLines: BlameLine[] = [
      {
        sha: "abc123",
        authorName: "Alice S.",
        authorEmail: "alice@example.com",
        timestamp: 1700000000,
        lineNumber: 1,
        content: "code",
        message: "fix",
      },
    ]
    const { delta } = applyBlameToPersonDb(snapshot, blameLines)
    assert.equal(delta.newAliases.length, 1)
    assert.equal(delta.newAliases[0].alias.name, "Alice S.")
    assert.equal(delta.newAliases[0].alias.evidence, "email-link")
    assert.equal(delta.newPersons.length, 0)
  })

  it("adds new alias with name-only evidence when blame matches by name only", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const blameLines: BlameLine[] = [
      {
        sha: "abc123",
        authorName: "Alice Smith",
        authorEmail: "alice-new@other.example.com",
        timestamp: 1700000000,
        lineNumber: 1,
        content: "code",
        message: "fix",
      },
    ]
    const { delta } = applyBlameToPersonDb(snapshot, blameLines)
    assert.equal(delta.newAliases.length, 1)
    assert.equal(delta.newAliases[0].alias.email, "alice-new@other.example.com")
    assert.equal(delta.newAliases[0].alias.evidence, "name-only")
  })

  it("adds new alias when blame matches by normalized name only", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const blameLines: BlameLine[] = [
      {
        sha: "abc123",
        authorName: "Alice   Smith",
        authorEmail: "alice-personal@other.example.com",
        timestamp: 1700000000,
        lineNumber: 1,
        content: "code",
        message: "fix",
      },
    ]
    const { delta } = applyBlameToPersonDb(snapshot, blameLines)
    assert.equal(delta.newAliases.length, 1)
    assert.equal(
      delta.newAliases[0].alias.email,
      "alice-personal@other.example.com",
    )
    assert.equal(delta.newAliases[0].alias.evidence, "name-only")
  })

  it("creates new person for completely unknown identity", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const blameLines: BlameLine[] = [
      {
        sha: "def456",
        authorName: "Charlie",
        authorEmail: "charlie@example.com",
        timestamp: 1700000000,
        lineNumber: 1,
        content: "code",
        message: "add",
      },
    ]
    const { snapshot: updated, delta } = applyBlameToPersonDb(
      snapshot,
      blameLines,
    )
    assert.equal(delta.newPersons.length, 1)
    assert.equal(delta.newPersons[0].canonicalName, "Charlie")
    assert.equal(updated.persons.length, 3)
  })

  it("is idempotent when replaying identical blame input", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const blameLines: BlameLine[] = [
      {
        sha: "abc123",
        authorName: "Alice Smith",
        authorEmail: "alice@example.com",
        timestamp: 1700000000,
        lineNumber: 1,
        content: "code",
        message: "fix",
      },
    ]
    const { snapshot: first, delta: delta1 } = applyBlameToPersonDb(
      snapshot,
      blameLines,
    )
    const { delta: delta2 } = applyBlameToPersonDb(first, blameLines)
    assert.equal(delta1.newPersons.length, 0)
    assert.equal(delta1.newAliases.length, 0)
    assert.equal(delta2.newPersons.length, 0)
    assert.equal(delta2.newAliases.length, 0)
  })

  it("does not mutate original snapshot", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const originalCount = snapshot.persons.length
    const blameLines: BlameLine[] = [
      {
        sha: "def456",
        authorName: "Charlie",
        authorEmail: "charlie@example.com",
        timestamp: 1700000000,
        lineNumber: 1,
        content: "code",
        message: "add",
      },
    ]
    applyBlameToPersonDb(snapshot, blameLines)
    assert.equal(snapshot.persons.length, originalCount)
  })
})

describe("clonePersonDbSnapshot", () => {
  it("creates independent copy", () => {
    const snapshot = createPersonDbFromLog(makeIdentities(), makeCommitCounts())
    const clone = clonePersonDbSnapshot(snapshot)
    clone.persons.push({
      id: "p_9999",
      canonicalName: "Test",
      canonicalEmail: "test@example.com",
      aliases: [],
      commitCount: 0,
    })
    assert.notEqual(snapshot.persons.length, clone.persons.length)
  })
})
