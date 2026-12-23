import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  clonePersonDbSnapshot,
  createPersonDbFromLog,
  lookupPerson,
} from "../../analysis/person-db.js"
import type { GitAuthorIdentity } from "../../analysis/types.js"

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
