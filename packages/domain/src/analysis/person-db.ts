import {
  buildPersonDbIdentityKey,
  mergePersonIdentities,
} from "./person-merge.js"
import type {
  GitAuthorIdentity,
  PersonDbSnapshot,
  PersonRecord,
} from "./types.js"

// ---------------------------------------------------------------------------
// PersonDB construction from log data
// ---------------------------------------------------------------------------

function identitiesOf(person: PersonRecord): GitAuthorIdentity[] {
  return [
    { name: person.canonicalName, email: person.canonicalEmail },
    ...person.aliases,
  ]
}

export function createPersonDbFromLog(
  identities: GitAuthorIdentity[],
  commitCounts: Map<string, number>,
): PersonDbSnapshot {
  const mergeResult = mergePersonIdentities(identities, commitCounts)

  const identityIndex = new Map<string, string>()
  const persons: PersonRecord[] = mergeResult.persons.map((merged) => {
    for (const { name, email } of identitiesOf(merged)) {
      identityIndex.set(buildPersonDbIdentityKey(name, email), merged.id)
    }

    return {
      id: merged.id,
      canonicalName: merged.canonicalName,
      canonicalEmail: merged.canonicalEmail,
      aliases: merged.aliases,
      commitCount: merged.commitCount,
    }
  })

  return { persons, identityIndex }
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

export function lookupPerson(
  snapshot: PersonDbSnapshot,
  name: string,
  email: string,
): PersonRecord | undefined {
  const key = buildPersonDbIdentityKey(name, email)
  const personId = snapshot.identityIndex.get(key)
  if (personId === undefined) return undefined
  return snapshot.persons.find((p) => p.id === personId)
}

// ---------------------------------------------------------------------------
// Snapshot cloning
// ---------------------------------------------------------------------------

export function clonePersonDbSnapshot(
  snapshot: PersonDbSnapshot,
): PersonDbSnapshot {
  return {
    persons: snapshot.persons.map((p) => ({
      ...p,
      aliases: [...p.aliases],
    })),
    identityIndex: new Map(snapshot.identityIndex),
  }
}
