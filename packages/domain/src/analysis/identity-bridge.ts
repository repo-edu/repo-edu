import type { RosterMember } from "../course.js"
import type {
  IdentityBridgeResult,
  IdentityMatch,
  PersonDbSnapshot,
} from "./types.js"

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

function normalizeForBridge(value: string): string {
  return value.trim().split(/\s+/).join(" ").toLowerCase()
}

type NameIndexEntry = RosterMember | "ambiguous"

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function bridgeAuthorsToRoster(
  personDb: PersonDbSnapshot,
  members: RosterMember[],
): IdentityBridgeResult {
  const matches: IdentityMatch[] = []
  const matchedPersonIds = new Set<string>()
  const matchedMemberIds = new Set<string>()

  const memberByEmail = new Map<string, RosterMember>()
  const memberByName = new Map<string, NameIndexEntry>()

  for (const member of members) {
    const normEmail = normalizeForBridge(member.email)
    if (normEmail.length > 0) {
      memberByEmail.set(normEmail, member)
    }
    const normName = normalizeForBridge(member.name)
    if (normName.length > 0) {
      const existing = memberByName.get(normName)
      if (existing === undefined) {
        memberByName.set(normName, member)
      } else if (existing !== "ambiguous" && existing.id !== member.id) {
        memberByName.set(normName, "ambiguous")
      }
    }
  }

  for (const person of personDb.persons) {
    const allEmails = [
      person.canonicalEmail,
      ...person.aliases.map((a) => a.email),
    ]
      .map(normalizeForBridge)
      .filter((e) => e.length > 0)

    for (const email of allEmails) {
      const member = memberByEmail.get(email)
      if (member && !matchedMemberIds.has(member.id)) {
        matches.push({
          personId: person.id,
          canonicalName: person.canonicalName,
          canonicalEmail: person.canonicalEmail,
          memberId: member.id,
          memberName: member.name,
          confidence: "exact-email",
        })
        matchedPersonIds.add(person.id)
        matchedMemberIds.add(member.id)
        break
      }
    }
  }

  for (const person of personDb.persons) {
    if (matchedPersonIds.has(person.id)) continue

    const allNames = [
      person.canonicalName,
      ...person.aliases.map((a) => a.name),
    ]
      .map(normalizeForBridge)
      .filter((n) => n.length > 0)

    let candidate: RosterMember | undefined
    let ambiguous = false

    for (const name of allNames) {
      const entry = memberByName.get(name)
      if (entry === undefined) continue
      if (entry === "ambiguous") {
        ambiguous = true
        break
      }
      if (candidate === undefined) {
        candidate = entry
      } else if (candidate.id !== entry.id) {
        ambiguous = true
        break
      }
    }

    if (
      !ambiguous &&
      candidate !== undefined &&
      !matchedMemberIds.has(candidate.id)
    ) {
      matches.push({
        personId: person.id,
        canonicalName: person.canonicalName,
        canonicalEmail: person.canonicalEmail,
        memberId: candidate.id,
        memberName: candidate.name,
        confidence: "fuzzy-name",
      })
      matchedPersonIds.add(person.id)
      matchedMemberIds.add(candidate.id)
    }
  }

  return {
    matches,
    unmatchedPersonIds: personDb.persons
      .filter((p) => !matchedPersonIds.has(p.id))
      .map((p) => p.id),
    unmatchedMemberIds: members
      .filter((m) => !matchedMemberIds.has(m.id))
      .map((m) => m.id),
  }
}
