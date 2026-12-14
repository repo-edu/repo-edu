import { type Finding, readFindings } from "./findings.js"
import type { MergedGroup } from "./round-data.js"
import type {
  FixSeedEntry,
  RoundFinding,
  RoundFindingLocation,
} from "./round-data-findings.js"
import { parseSubject, type Repository } from "./subject.js"

type FindingRecord = {
  readonly repository: Repository
  readonly subject: string
  readonly message: string
}

function recordLocation(
  finding: Finding,
  repository: Repository,
): RoundFindingLocation {
  if (finding.deferred) {
    return repository === "repo-edu"
      ? {
          kind: "deferred",
          repository: "plan",
          plan: finding.location.value,
        }
      : {
          kind: "deferred",
          repository: "repo-edu",
          area: finding.location.value,
          covers: [...finding.covers],
        }
  }
  if (finding.field !== null) {
    if (finding.location.key !== "section")
      throw new Error("A planning record finding needs a section")
    return {
      kind: "planning",
      field: finding.field as "excess" | "missing",
      section: finding.location.value,
    }
  }
  return repository === "repo-edu"
    ? {
        kind: "repo-edu",
        area: finding.location.value,
        covers: [...finding.covers],
      }
    : { kind: "plan", section: finding.location.value }
}

type RecordedFinding = {
  readonly finding: RoundFinding
  readonly repositories: Set<Repository>
}

/** Key a record bullet by its audit report finding number, or by title when it lands none. */
function recordKey(finding: Pick<RoundFinding, "number" | "title">): string {
  return finding.number === null
    ? `title:${finding.title}`
    : `#${finding.number}`
}

function recordFindings(
  records: readonly FindingRecord[],
): Map<string, RecordedFinding> {
  const recorded = new Map<string, RecordedFinding>()
  for (const record of records) {
    const subject = parseSubject(record.subject, record.repository)
    for (const finding of readFindings(
      record.message,
      record.repository,
      subject.form?.role ?? null,
    )) {
      const key = recordKey(finding)
      const existing = recorded.get(key)
      if (existing?.repositories.has(record.repository) === true)
        throw new Error(
          finding.number === null
            ? `Record finding title appears more than once: ${finding.title}`
            : `Record finding number appears more than once: ${finding.number}`,
        )
      if (existing !== undefined) {
        existing.repositories.add(record.repository)
        continue
      }
      recorded.set(key, {
        finding: {
          number: finding.number,
          title: finding.title,
          tier: finding.tier.toUpperCase() as RoundFinding["tier"],
          reach: finding.reach,
          rarity: finding.rarity,
          ...(finding.harm === undefined ? {} : { harm: finding.harm }),
          complexity: finding.complexity,
          growthPattern: finding.growthPattern,
          location: recordLocation(finding, record.repository),
          reviews: [],
          outcome: "unmatched",
          finalTier: null,
          finalReach: null,
          finalRarity: null,
        },
        repositories: new Set([record.repository]),
      })
    }
  }
  return recorded
}

/**
 * Index and validate the file-audit fix's settled `seeds` list. Every uncited
 * audit finding that asked for a plan must appear, and any other uncited
 * numbered audit finding may appear (for example, a no-plan finding turned
 * into a seed by a user ruling).
 */
function indexSettledSeeds(
  findings: readonly RoundFinding[],
  recorded: ReadonlyMap<string, RecordedFinding>,
  settledSeeds: readonly FixSeedEntry[] | undefined,
): ReadonlyMap<number, FixSeedEntry> {
  const byNumber = new Map<number, RoundFinding>()
  const expected = new Set<number>()
  for (const finding of findings) {
    if (finding.number === null) continue
    byNumber.set(finding.number, finding)
    if (finding.seed !== undefined && !recorded.has(recordKey(finding)))
      expected.add(finding.number)
  }
  if (settledSeeds === undefined) {
    if (expected.size > 0)
      throw new Error(
        `A finished file-audit fix must return settled seeds for finding(s): ${[...expected].join(", ")}`,
      )
    return new Map()
  }
  const entries = new Map<number, FixSeedEntry>()
  for (const entry of settledSeeds) {
    if (entries.has(entry.finding))
      throw new Error(
        `Fix seed list names finding ${entry.finding} more than once`,
      )
    const auditFinding = byNumber.get(entry.finding)
    if (auditFinding === undefined)
      throw new Error(
        `Fix seed list names no audit report finding: ${entry.finding}`,
      )
    if (recorded.has(recordKey(auditFinding)))
      throw new Error(
        `Fix seed list names finding ${entry.finding}, which a fix commit bullet already cited`,
      )
    entries.set(entry.finding, entry)
  }
  const missing = [...expected].filter((number) => !entries.has(number))
  if (missing.length > 0)
    throw new Error(
      `Fix seed list omitted finding(s) that need a plan: ${missing.join(", ")}`,
    )
  return entries
}

/**
 * Join the fix's durable record bullets and any file-audit `seeds` entries to
 * audit report findings by finding number. A numbered bullet lands the audit
 * report finding it names as `kept`, whatever its title or whether it asked
 * for a plan; a bullet without a number records work no audit report finding
 * asked for. An uncited numbered finding with a matching `seeds` entry settles
 * as `seed` (dropping any `complexity` rating) or `dropped`.
 */
export function settleRoundFindings(
  findings: readonly RoundFinding[],
  records: readonly FindingRecord[],
  settledSeeds?: readonly FixSeedEntry[],
): readonly RoundFinding[] {
  const recorded = recordFindings(records)
  const numbers = new Set(findings.map((finding) => finding.number))
  for (const { finding } of recorded.values())
    if (finding.number !== null && !numbers.has(finding.number))
      throw new Error(
        `Record finding number names no audit report finding: ${finding.number}`,
      )
  const seedEntries = indexSettledSeeds(findings, recorded, settledSeeds)
  const settled = findings.map((finding): RoundFinding => {
    const final = recorded.get(recordKey(finding))?.finding
    if (final !== undefined)
      return {
        ...finding,
        outcome: "kept",
        finalTier: final.tier === finding.tier ? null : final.tier,
        finalReach: final.reach === finding.reach ? null : final.reach,
        finalRarity: final.rarity === finding.rarity ? null : final.rarity,
      }
    const entry =
      finding.number === null ? undefined : seedEntries.get(finding.number)
    if (entry !== undefined) {
      if (entry.outcome === "dropped")
        return {
          ...finding,
          outcome: "dropped",
          finalTier: null,
          finalReach: null,
          ...(finding.finalRarity === undefined ? {} : { finalRarity: null }),
        }
      const { complexity: _complexity, ...withoutComplexity } = finding
      return {
        ...withoutComplexity,
        seed: {
          name: entry.seed.name,
          scope: entry.seed.scope,
          files: [...new Set(entry.seed.files)],
        },
        outcome: "seed",
        finalTier: entry.seed.tier === finding.tier ? null : entry.seed.tier,
      }
    }
    return { ...finding, outcome: "dropped" }
  })
  return [
    ...settled,
    ...[...recorded.values()]
      .map(({ finding }) => finding)
      .filter((finding) => finding.number === null),
  ]
}

/**
 * Copy each merged entry's settled outcome and final ratings onto every joined
 * lane report finding, keeping `finalTier`, `finalReach` and `finalRarity`
 * relative to each report finding's own ratings. Unmatched record bullets
 * (`number === null`) stay on the merge entry only.
 */
export function settleMergedLaneFindings(
  groups: readonly MergedGroup[],
  settledMerged: readonly RoundFinding[],
  reportsByIndex: ReadonlyMap<number, readonly RoundFinding[]>,
): ReadonlyMap<number, readonly RoundFinding[]> {
  const mergedByNumber = new Map<number, RoundFinding>()
  for (const finding of settledMerged) {
    if (finding.number !== null) mergedByNumber.set(finding.number, finding)
  }
  const settledBySource = new Map<string, RoundFinding>()
  for (const group of groups) {
    const merged = mergedByNumber.get(group.number)
    if (merged === undefined)
      throw new Error(
        `Settled merged findings are missing merged entry ${group.number}`,
      )
    for (const source of group.sources) {
      settledBySource.set(`${source.auditor}:${source.finding}`, merged)
    }
  }
  const next = new Map<number, readonly RoundFinding[]>()
  for (const [auditor, findings] of reportsByIndex) {
    next.set(
      auditor,
      findings.map((finding): RoundFinding => {
        if (finding.number === null) return finding
        const merged = settledBySource.get(`${auditor}:${finding.number}`)
        if (merged === undefined) return finding
        if (merged.outcome === "kept" || merged.outcome === "seed") {
          const acceptedTier = merged.finalTier ?? merged.tier
          const acceptedReach = merged.finalReach ?? merged.reach
          const acceptedRarity = merged.finalRarity ?? merged.rarity
          const sameReachScale =
            (finding.rarity !== undefined) === (merged.rarity !== undefined)
          return {
            ...finding,
            outcome: merged.outcome,
            finalTier: acceptedTier === finding.tier ? null : acceptedTier,
            finalReach:
              sameReachScale && acceptedReach !== finding.reach
                ? acceptedReach
                : null,
            ...(finding.rarity === undefined
              ? {}
              : {
                  finalRarity:
                    acceptedRarity === undefined ||
                    acceptedRarity === finding.rarity
                      ? null
                      : acceptedRarity,
                }),
          }
        }
        return {
          ...finding,
          outcome: merged.outcome,
          finalTier: null,
          finalReach: null,
          ...(finding.rarity === undefined ? {} : { finalRarity: null }),
        }
      }),
    )
  }
  return next
}
