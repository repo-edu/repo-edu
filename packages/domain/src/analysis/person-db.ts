import {
  buildPersonDbIdentityKey,
  mergePersonIdentities,
  normalizePersonEmail,
  normalizePersonName,
} from "./person-merge.js"
import type {
  BlameLine,
  GitAuthorIdentity,
  PersonAlias,
  PersonDbDelta,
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
// Incremental enrichment from blame data
// ---------------------------------------------------------------------------

export function applyBlameToPersonDb(
  snapshot: PersonDbSnapshot,
  blameLines: BlameLine[],
): { snapshot: PersonDbSnapshot; delta: PersonDbDelta } {
  const { persons, identityIndex } = clonePersonDbSnapshot(snapshot)
  const delta: PersonDbDelta = {
    newPersons: [],
    newAliases: [],
    relinkedIdentities: [],
  }

  const unseen = new Map<string, GitAuthorIdentity>()
  for (const { authorName: name, authorEmail: email } of blameLines) {
    const key = buildPersonDbIdentityKey(name, email)
    if (!identityIndex.has(key) && !unseen.has(key)) {
      unseen.set(key, { name, email })
    }
  }

  const byEmail = new Map<string, PersonRecord>()
  const byName = new Map<string, PersonRecord>()
  for (const person of persons) {
    for (const { name, email } of identitiesOf(person)) {
      const emailKey = normalizePersonEmail(email)
      const nameKey = normalizePersonName(name)
      if (emailKey) byEmail.set(emailKey, person)
      if (nameKey) byName.set(nameKey, person)
    }
  }

  // A later line can link two earlier identities. Group them before matching
  // the log. Use identity key order to break ties independently of file order.
  const identities = [...unseen]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, identity]) => identity)
  for (const group of mergePersonIdentities(identities).persons) {
    const members = identitiesOf(group)
    let emailMatch: PersonRecord | undefined
    let nameMatch: PersonRecord | undefined
    for (const { name, email } of members) {
      emailMatch ??= byEmail.get(normalizePersonEmail(email))
      nameMatch ??= byName.get(normalizePersonName(name))
    }

    let groupPerson = emailMatch ?? nameMatch
    let aliases = members
    if (!groupPerson) {
      groupPerson = {
        id: `p_${String(persons.length).padStart(4, "0")}`,
        canonicalName: group.canonicalName,
        canonicalEmail: group.canonicalEmail,
        aliases: [],
        commitCount: 0,
      }
      persons.push(groupPerson)
      delta.newPersons.push(groupPerson)
      identityIndex.set(
        buildPersonDbIdentityKey(group.canonicalName, group.canonicalEmail),
        groupPerson.id,
      )
      aliases = group.aliases
    }

    for (const { name, email } of aliases) {
      // Email wins over name. Within either match, keep the alias's own
      // log owner so a shared name or email cannot move work between people.
      const emailOwner = byEmail.get(normalizePersonEmail(email)) ?? emailMatch
      const nameOwner = byName.get(normalizePersonName(name))
      const person = emailOwner ?? nameOwner ?? groupPerson
      const evidence =
        emailOwner || (!nameOwner && group.evidence.includes("email-link"))
          ? "email-link"
          : "name-only"
      const key = buildPersonDbIdentityKey(name, email)
      identityIndex.set(key, person.id)
      const alias: PersonAlias = { name, email, evidence }
      person.aliases.push(alias)
      delta.newAliases.push({ personId: person.id, alias })
    }
  }

  return {
    snapshot: { persons, identityIndex },
    delta,
  }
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
