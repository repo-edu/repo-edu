import { type Finding, readFindings } from "./findings.js"
import type {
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
 * Settle a file-audit finding that needs a plan from its reviews and any
 * ruling winner. Because the fix leaves it untouched in the code, no commit
 * bullet names it; a kept finding settles as `seed` rather than `dropped`.
 */
function settleSeedFinding(finding: RoundFinding): RoundFinding {
  const { reviews, ruling } = finding
  if (ruling !== undefined) {
    if (ruling.winner === "report")
      return { ...finding, outcome: "seed", finalTier: null }
    if (ruling.winner === "neither")
      return { ...finding, outcome: "dropped", finalTier: null }
    const winning = reviews.filter((review) =>
      ruling.winner.includes(review.vet),
    )
    const kept = winning.filter((review) => review.verdict !== "drop")
    if (kept.length === 0)
      return { ...finding, outcome: "dropped", finalTier: null }
    const resolvedTier = kept
      .map((review) => review.revisedTier ?? finding.tier)
      .toSorted()[0]
    return {
      ...finding,
      outcome: "seed",
      finalTier:
        resolvedTier === undefined || resolvedTier === finding.tier
          ? null
          : resolvedTier,
    }
  }
  if (
    reviews.length > 0 &&
    reviews.every(
      (review) =>
        review.verdict === "drop" && review.answer !== "for-user-ruling",
    )
  )
    return { ...finding, outcome: "dropped", finalTier: null }
  const kept = reviews.filter((review) => review.verdict !== "drop")
  const resolvedTier = kept
    .map((review) => review.revisedTier ?? finding.tier)
    .toSorted()[0]
  return {
    ...finding,
    outcome: "seed",
    finalTier:
      resolvedTier === undefined || resolvedTier === finding.tier
        ? null
        : resolvedTier,
  }
}

/**
 * Join the fix's durable record bullets to audit report findings by finding
 * number. A numbered bullet lands the audit report finding it names, whatever
 * its title; a bullet without a number records work no audit report finding
 * asked for. A file-audit finding that needs a plan stays out of fix commits
 * and settles as `seed` or `dropped` from its reviews and ruling.
 */
export function settleRoundFindings(
  findings: readonly RoundFinding[],
  records: readonly FindingRecord[],
): readonly RoundFinding[] {
  const recorded = recordFindings(records)
  const numbers = new Set(findings.map((finding) => finding.number))
  for (const { finding } of recorded.values())
    if (finding.number !== null && !numbers.has(finding.number))
      throw new Error(
        `Record finding number names no audit report finding: ${finding.number}`,
      )
  const settled = findings.map((finding): RoundFinding => {
    const final = recorded.get(recordKey(finding))?.finding
    if (finding.seed !== undefined) {
      if (final !== undefined)
        throw new Error(
          `Record finding ${finding.number} needs a plan and must stay a seed, not be applied in a fix commit`,
        )
      return settleSeedFinding(finding)
    }
    if (final === undefined) return { ...finding, outcome: "dropped" }
    return {
      ...finding,
      outcome: "kept",
      finalTier: final.tier === finding.tier ? null : final.tier,
      finalReach: final.reach === finding.reach ? null : final.reach,
      finalRarity: final.rarity === finding.rarity ? null : final.rarity,
    }
  })
  return [
    ...settled,
    ...[...recorded.values()]
      .map(({ finding }) => finding)
      .filter((finding) => finding.number === null),
  ]
}
