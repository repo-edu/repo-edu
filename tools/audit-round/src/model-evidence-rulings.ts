import {
  auditorKey,
  type ModelFilter,
  type ModelIdentity,
  modelIncluded,
  modelText,
  type RoundFileRecord,
  type RoundRecord,
  selectionIdentity,
  type WorkClass,
} from "./model-evidence-records.js"
import type { DisprovedFinding, RoundData } from "./round-data.js"
import {
  resolveStoredRoundFinding,
  type StoredFindingTarget,
  type StoredPlanRound,
  selectLaterRulingTargets,
} from "./round-data-files.js"
import {
  findingRevision,
  highestGrade,
  type RoundFinding,
  type RoundFindingReview,
  type RulingWinner,
  reviewsSplit,
  type VetVerdict,
} from "./round-data-findings.js"

/** One vetter of a round, named by its tag, and its verdict on one finding. */
export type RoundVet = {
  readonly tag: string
  readonly identity: ModelIdentity
  readonly verdict: VetVerdict | null
}

/** Which vetters of a split pair the latest ruling proved right. */
export type PairEnding = "first" | "second" | "both" | "neither"

/**
 * Who named the latest ruling on a finding: the user, through the round's
 * winner or a later ruling, or the ruler, with the model and effort of the
 * round's rule phase entry or null without that entry.
 */
export type RulingJudge =
  | { readonly kind: "user" }
  | { readonly kind: "ruler"; readonly identity: ModelIdentity | null }

/** One vetter of a pair and its verdict on the finding both judged. */
export type PairVetter = {
  readonly identity: ModelIdentity
  readonly verdict: VetVerdict
}

/**
 * One finding that two vetters of one panel both judged. The pair is ordered by
 * model text, so every sample of two models has one orientation.
 */
export type VetPairSample = {
  readonly workClass: WorkClass
  /** The highest tier the audit report or a vetter gave the finding. */
  readonly grade: RoundFinding["tier"]
  /** The model and effort the round's audit reported. */
  readonly auditor: ModelIdentity
  readonly first: PairVetter
  readonly second: PairVetter
  /** The ruled split's ending and its judge; null without a split or while the split has no ruling. */
  readonly ruling: {
    readonly ending: PairEnding
    readonly judge: RulingJudge
  } | null
}

/** A finding whose round stored a winner, the user's or the ruler's. */
export type RuledFinding = {
  readonly workClass: WorkClass
  readonly stem: string
  readonly target: string
  readonly round: number
  readonly finding: number
  readonly title: string
  readonly tier: RoundFinding["tier"]
  readonly auditor: ModelIdentity
  /** Every vetter of the round, with its verdict on the finding when it gave one. */
  readonly vets: readonly RoundVet[]
  /**
   * Everyone the round's winner proved right: the auditor when the finding
   * stood as written, then the vetters in panel order. Empty when it proved
   * nobody right.
   */
  readonly winners: readonly RulingParty[]
  /** The later winners when the credited parties changed. An empty list means nobody won. */
  readonly laterWinners: readonly RulingParty[] | null
  readonly reason: string
}

/** A finding whose round stored the ruler's winner, with the ruler that named it. */
export type RulerWinner = RuledFinding & {
  /** The model and effort the round's rule phase reported, or null without that entry. */
  readonly ruler: ModelIdentity | null
}

/**
 * One auditor, vetter or ruler of a ruled finding, on the side a ruling put
 * it: the round's own winner or a later ruling.
 */
export type RulingParty = {
  readonly role: "auditor" | "vetter" | "ruler"
  /** Null for a ruler whose round kept no rule phase entry. */
  readonly identity: ModelIdentity | null
  /**
   * In a later-ruling row, a vetter's verdict or the winner a ruler named with
   * each vetter as its model. Null in a winners list, whose row shows every
   * verdict beside it.
   */
  readonly detail: string | null
}

type DisprovedBase = {
  readonly stem: string
  readonly workClass: WorkClass
  readonly date: string
  readonly reason: string
  readonly auditor: ModelIdentity
  /**
   * The table for this ruling: ruler winners when the winner changed, vetter
   * verdicts when the finding stood as written, otherwise auditor findings. A
   * list that names a vetter that accepted says the finding stood.
   */
  readonly claim: RulingParty["role"]
  /** In the order auditor, vetters in panel order, ruler. */
  readonly wrong: readonly RulingParty[]
  readonly right: readonly RulingParty[]
}

export type DisprovedEvidence =
  | (DisprovedBase & {
      readonly kind: "attached"
      readonly target: string
      readonly round: number
      readonly finding: number
      readonly title: string
      readonly tier: RoundFinding["tier"]
    })
  | (DisprovedBase & {
      readonly kind: "detached"
    })
  | {
      readonly kind: "implementation"
      readonly stem: string
      readonly workClass: "implementation"
      readonly date: string
      readonly reason: string
      readonly coder: ModelIdentity
      readonly tier: RoundFinding["tier"]
    }

/** Each vetter the round ran, named by its phase entry, with its review of the finding. */
function roundVets(round: RoundData, finding: RoundFinding): RoundVet[] {
  return round.phases.flatMap((phase) =>
    phase.phase === "vet"
      ? [
          {
            tag: phase.tag,
            identity: {
              assistant: phase.assistant,
              model: phase.model,
              effort: phase.effort,
            },
            verdict:
              finding.reviews.find((review) => review.vet === phase.tag)
                ?.verdict ?? null,
          },
        ]
      : [],
  )
}

/** Reviews in panel order, with the model and effort from each vet phase. */
function judgedVets(round: RoundData, finding: RoundFinding) {
  return finding.reviews.flatMap((review) => {
    const vet = round.phases.find(
      (phase) => phase.phase === "vet" && phase.tag === review.vet,
    )
    return vet === undefined
      ? []
      : [{ review, identity: selectionIdentity(vet.assistant, vet) }]
  })
}

/** The round's ruler, as its rule phase entry reported it. */
function roundRuler(round: RoundData): ModelIdentity | null {
  const entry = round.phases.find((phase) => phase.phase === "rule")
  return entry === undefined ? null : selectionIdentity(entry.assistant, entry)
}

export type LaterRuling = {
  readonly outcome: RoundFinding["outcome"] | "disproved"
  readonly finalTier: RoundFinding["tier"] | null
  readonly proof: WinnerProof
  /** Whether the ruling says the finding was wrong. */
  readonly findingWrong: boolean
}

/**
 * The outcome, final tier and proof of one attached later ruling. A list of
 * vetters is read as a round's winner list: it names who was right and leaves
 * the outcome and final tier as the round recorded them.
 */
function resolveLaterRuling(
  entry: Extract<DisprovedFinding, { target: string }>,
  finding: RoundFinding,
): LaterRuling {
  const { reviews, tier } = finding
  if ("revision" in entry) {
    const revision = findingRevision(finding, entry.revision)
    return {
      outcome: "kept",
      finalTier: revision.revisedTier ?? tier,
      proof: winnerProof([revision.vet], reviews),
      findingWrong: false,
    }
  }
  if ("vetters" in entry)
    return {
      outcome: finding.outcome,
      finalTier: finding.finalTier,
      proof: winnerProof(entry.vetters, reviews),
      findingWrong: false,
    }
  if (entry.side === "vet")
    return {
      outcome: "kept",
      finalTier: tier,
      proof: winnerProof("report", reviews),
      findingWrong: false,
    }
  const drops = reviews
    .filter((review) => review.verdict === "drop")
    .map((review) => review.vet)
  return {
    outcome: finding.outcome === "kept" ? "disproved" : finding.outcome,
    finalTier: null,
    proof: winnerProof(drops.length === 0 ? "neither" : drops, reviews),
    findingWrong: true,
  }
}

/**
 * Who the later ruling proved right or wrong. A vetter without a verdict
 * took no part. A vetter that sent a finding ruled wrong to the user took no
 * side either, so it is on neither.
 */
function laterRulingParties(
  later: LaterRuling,
  auditor: ModelIdentity,
  round: RoundData,
  finding: RoundFinding,
): Pick<DisprovedBase, "claim" | "wrong" | "right"> &
  Pick<RuledFinding, "laterWinners"> {
  const wrong: RulingParty[] = []
  const right: RulingParty[] = []
  ;(later.proof.auditor ? right : wrong).push({
    role: "auditor",
    identity: auditor,
    detail: null,
  })
  const vets = judgedVets(round, finding)
  for (const { review, identity } of vets) {
    if (later.findingWrong && review.verdict === "needs-user-ruling") continue
    const proved = later.proof.proves(review)
    ;(proved ? right : wrong).push({
      role: "vetter",
      identity,
      detail: review.verdict,
    })
  }
  const claim = later.proof.auditor ? "vetter" : "auditor"
  const ruling = finding.ruling
  const original = ruling && winnerProof(ruling.winner, finding.reviews)
  const winnersChanged =
    original !== undefined &&
    (original.auditor !== later.proof.auditor ||
      vets.some(
        ({ review }) => original.proves(review) !== later.proof.proves(review),
      ))
  const laterWinners = winnersChanged
    ? right.map((party) => ({ ...party, detail: null }))
    : null
  if (ruling?.namedBy !== "ruler") return { claim, wrong, right, laterWinners }
  const winner = ruling.winner
  const named =
    typeof winner === "string"
      ? winner
      : winner
          .map((tag) => {
            const vet = round.phases.find(
              (phase) => phase.phase === "vet" && phase.tag === tag,
            )
            return vet === undefined
              ? tag
              : modelText(selectionIdentity(vet.assistant, vet))
          })
          .join(", ")
  ;(winnersChanged ? wrong : right).push({
    role: "ruler",
    identity: roundRuler(round),
    detail: `named ${named}`,
  })
  return {
    claim: winnersChanged ? "ruler" : claim,
    wrong,
    right,
    laterWinners,
  }
}

/**
 * Outcome and final tier applied to a finished merge entry's merged finding so
 * coder counts read via `effectiveFindings` reflect the later ruling. When
 * joined findings end with different final tiers, the merged finding takes the
 * highest tier across every joined finding that ends as kept.
 */
function mergedLaterRuling(
  entry: Extract<DisprovedFinding, { target: string }>,
  merged: RoundFinding,
  targets: readonly StoredFindingTarget[],
  applied: ReadonlyMap<RoundFinding, LaterRuling>,
): LaterRuling {
  const firstApplied = applied.values().next().value
  if (firstApplied === undefined)
    throw new Error(
      `Later ruling on ${entry.target} round ${entry.round} finding ${entry.finding} matched no joined finding`,
    )
  if ("vetters" in entry)
    return {
      outcome: merged.outcome,
      finalTier: merged.finalTier,
      proof: firstApplied.proof,
      findingWrong: false,
    }
  if ("revision" in entry || entry.side === "vet") {
    const tiers = targets.flatMap(({ finding }) => {
      const result = applied.get(finding) ?? finding
      if (result.outcome !== "kept") return []
      return [result.finalTier ?? finding.tier]
    })
    const finalTier = tiers.reduce<RoundFinding["tier"] | null>(
      (highest, tier) => (highest === null || tier < highest ? tier : highest),
      null,
    )
    return {
      outcome: "kept",
      finalTier,
      proof: firstApplied.proof,
      findingWrong: false,
    }
  }
  return {
    outcome: merged.outcome === "kept" ? "disproved" : merged.outcome,
    finalTier: null,
    proof: firstApplied.proof,
    findingWrong: true,
  }
}

export function readLaterRulings(
  files: readonly RoundFileRecord[],
  dateIncluded: ReadonlySet<StoredPlanRound> | undefined,
  includedLanes: ReadonlySet<RoundData> | undefined,
  filter: ModelFilter,
) {
  const byFinding = new Map<
    RoundFinding,
    LaterRuling & Pick<RuledFinding, "laterWinners">
  >()
  const entries = files
    .flatMap((file) =>
      file.disproved.flatMap<DisprovedEvidence>((entry) => {
        if ("coder" in entry) {
          if (dateIncluded !== undefined || !modelIncluded(entry.coder, filter))
            return []
          return {
            kind: "implementation",
            stem: file.stem,
            workClass: "implementation",
            date: entry.date,
            reason: entry.reason,
            coder: { assistant: null, ...entry.coder },
            tier: entry.tier,
          }
        }
        if ("auditor" in entry) {
          if (
            dateIncluded !== undefined ||
            !modelIncluded(entry.auditor, filter)
          )
            return []
          const auditor = { assistant: null, ...entry.auditor }
          return {
            kind: "detached",
            stem: file.stem,
            workClass: file.workClass,
            date: entry.date,
            reason: entry.reason,
            auditor,
            claim: "auditor",
            wrong: [{ role: "auditor", identity: auditor, detail: null }],
            right: [],
          }
        }
        const round = file.rounds.find(
          (candidate) =>
            candidate.target === entry.target &&
            candidate.round === entry.round,
        )
        const resolved =
          round === undefined
            ? null
            : resolveStoredRoundFinding(round, entry.finding)
        if (round === undefined || resolved === null)
          throw new Error(
            `Later ruling on ${entry.target} round ${entry.round} finding ${entry.finding} has no retained finding in ${file.file}`,
          )
        const matched = selectLaterRulingTargets(resolved, entry.finding, entry)
        if (dateIncluded !== undefined && !dateIncluded.has(round)) return []
        const applied = new Map<RoundFinding, LaterRuling>()
        const rows: DisprovedEvidence[] = []
        for (const { lane, finding } of matched) {
          const auditor = selectionIdentity(
            lane.auditor.assistant,
            lane.auditor,
          )
          const later = resolveLaterRuling(entry, finding)
          const { laterWinners, ...parties } = laterRulingParties(
            later,
            auditor,
            lane,
            finding,
          )
          byFinding.set(finding, { ...later, laterWinners })
          applied.set(finding, later)
          if (includedLanes === undefined || includedLanes.has(lane))
            rows.push({
              kind: "attached",
              stem: file.stem,
              workClass: file.workClass,
              date: entry.date,
              reason: entry.reason,
              auditor,
              ...parties,
              target: entry.target,
              round: entry.round,
              finding: entry.finding,
              title: finding.title,
              tier: finding.tier,
            })
        }
        if (resolved.merged !== null)
          byFinding.set(resolved.merged, {
            ...mergedLaterRuling(
              entry,
              resolved.merged,
              resolved.targets,
              applied,
            ),
            laterWinners: null,
          })
        return rows
      }),
    )
    .sort(
      (first, second) =>
        auditorKey(
          first.kind === "implementation" ? first.coder : first.auditor,
        ).localeCompare(
          auditorKey(
            second.kind === "implementation" ? second.coder : second.auditor,
          ),
        ) ||
        second.date.localeCompare(first.date) ||
        first.stem.localeCompare(second.stem),
    )
  return { byFinding, entries }
}

type LatestRuling = {
  readonly proves: (review: RoundFindingReview) => boolean
  readonly judge: RulingJudge
}

/** Who the winner of a round or a later ruling proved right. */
type WinnerProof = {
  /** Whether the finding stood as written, which proves the auditor right. */
  readonly auditor: boolean
  readonly proves: (review: RoundFindingReview) => boolean
}

/**
 * The one rule for who a round's winner proved right. `report` proves the
 * accepts right, because the finding stood as written, and `neither` proves
 * nobody right. A list proves its named vetters right, and with them every
 * vetter that gave the same accept, drop or referral, because each of those
 * verdicts states one position. A revision is the vetter's own correction, so
 * only a named revision is right. Naming a vetter that accepted says the
 * finding stood, as `report` does.
 */
function winnerProof(
  winner: RulingWinner,
  reviews: readonly RoundFindingReview[],
): WinnerProof {
  if (winner === "report")
    return { auditor: true, proves: (review) => review.verdict === "accept" }
  if (winner === "neither") return { auditor: false, proves: () => false }
  const positions = new Set(
    reviews
      .filter(
        (review) => winner.includes(review.vet) && review.verdict !== "revise",
      )
      .map((review) => review.verdict),
  )
  return {
    auditor: positions.has("accept"),
    proves: (review) =>
      winner.includes(review.vet) || positions.has(review.verdict),
  }
}

/**
 * Whether the latest ruling on a finding (an attached later ruling or a stored
 * round winner) proved the auditor right, or null when the finding has no
 * ruling.
 */
export function auditorRulingOutcome(
  finding: RoundFinding,
  later: LaterRuling | undefined,
): boolean | null {
  if (later !== undefined) return later.proof.auditor
  if (finding.ruling === undefined) return null
  return winnerProof(finding.ruling.winner, finding.reviews).auditor
}

/**
 * Everyone the round's winner proved right, in the order auditor, vetters in
 * panel order. A vetter without a verdict on the finding took no part.
 */
function rulingWinners(
  auditor: ModelIdentity,
  round: RoundData,
  finding: RoundFinding,
  winner: RulingWinner,
): RulingParty[] {
  const proof = winnerProof(winner, finding.reviews)
  const auditorParty: RulingParty = {
    role: "auditor",
    identity: auditor,
    detail: null,
  }
  return [
    ...(proof.auditor ? [auditorParty] : []),
    ...judgedVets(round, finding)
      .filter((vet) => proof.proves(vet.review))
      .map(
        (vet): RulingParty => ({
          role: "vetter",
          identity: vet.identity,
          detail: null,
        }),
      ),
  ]
}

/**
 * Which verdicts the latest ruling on a finding proved right and who named it,
 * or null without one. The user's later ruling takes precedence.
 */
function latestRuling(
  finding: RoundFinding,
  later: LaterRuling | undefined,
  ruler: ModelIdentity | null,
): LatestRuling | null {
  const user = { kind: "user" } as const
  if (later !== undefined) return { proves: later.proof.proves, judge: user }
  if (finding.ruling === undefined) return null
  return {
    proves: winnerProof(finding.ruling.winner, finding.reviews).proves,
    judge:
      finding.ruling.namedBy === "user"
        ? user
        : { kind: "ruler", identity: ruler },
  }
}

function pairEnding(firstRight: boolean, secondRight: boolean): PairEnding {
  if (firstRight && secondRight) return "both"
  if (firstRight) return "first"
  return secondRight ? "second" : "neither"
}

/**
 * One sample per pair of panel vetters and finding they both judged. A round
 * of one vetter has no pair, so it supplies none.
 */
export function vetPairSamples(
  records: readonly RoundRecord[],
  rulings: ReadonlyMap<RoundFinding, LaterRuling>,
  filter: ModelFilter,
): VetPairSample[] {
  return records.flatMap((record) => {
    const auditor = selectionIdentity(
      record.data.auditor.assistant,
      record.data.auditor,
    )
    const ruler = roundRuler(record.data)
    return record.data.findings.flatMap((finding) => {
      const grade = highestGrade(finding)
      const ruling = latestRuling(finding, rulings.get(finding), ruler)
      const judged = judgedVets(record.data, finding).filter((vet) =>
        modelIncluded(vet.identity, filter),
      )
      return judged.flatMap((left, index) =>
        judged.slice(index + 1).map((right): VetPairSample => {
          const [first, second] =
            modelText(right.identity).localeCompare(modelText(left.identity)) <
            0
              ? [right, left]
              : [left, right]
          return {
            workClass: record.workClass,
            grade,
            auditor,
            first: { identity: first.identity, verdict: first.review.verdict },
            second: {
              identity: second.identity,
              verdict: second.review.verdict,
            },
            ruling:
              reviewsSplit(first.review, second.review) && ruling !== null
                ? {
                    ending: pairEnding(
                      ruling.proves(first.review),
                      ruling.proves(second.review),
                    ),
                    judge: ruling.judge,
                  }
                : null,
          }
        }),
      )
    })
  })
}

/**
 * The finding number shown in the ruling tables: the merged finding number on
 * a round with a finished merge (matching what `disprove` reads), or the
 * lane's own finding number otherwise.
 */
function displayedFindingNumber(
  record: RoundRecord,
  findingNumber: number,
): number {
  if (record.round.merge.kind !== "finished") return findingNumber
  const auditor = record.data.auditorIndex ?? 1
  const group = record.round.merge.entry.groups.find((candidate) =>
    candidate.sources.some(
      (source) =>
        source.auditor === auditor && source.finding === findingNumber,
    ),
  )
  if (group === undefined)
    throw new Error(
      `Ruled finding ${findingNumber} on auditor ${auditor} in ${record.data.target} round ${record.data.round} has no matching merge group`,
    )
  return group.number
}

/**
 * Every finding with a stored winner, newest round first and in finding order
 * within a round, split by who named the winner. The user's and the ruler's
 * stay apart, so the user can check the ruler's winners without them burying
 * the user's own.
 */
export function ruledFindings(
  records: readonly RoundRecord[],
  rulings: ReadonlyMap<RoundFinding, Pick<RuledFinding, "laterWinners">>,
): {
  readonly user: RuledFinding[]
  readonly ruler: RulerWinner[]
} {
  const user: RuledFinding[] = []
  const ruler: RulerWinner[] = []
  const byRound = new Map<StoredPlanRound, RoundRecord[]>()
  for (const record of [...records].reverse()) {
    let group = byRound.get(record.round)
    if (group === undefined) {
      group = []
      byRound.set(record.round, group)
    }
    group.push(record)
  }
  for (const group of byRound.values()) {
    const roundEntries: {
      readonly namedBy: "user" | "ruler"
      readonly entry: RuledFinding
      readonly ruler: ModelIdentity | null
      readonly auditorIndex: number
    }[] = []
    for (const record of [...group].reverse()) {
      const auditor = selectionIdentity(
        record.data.auditor.assistant,
        record.data.auditor,
      )
      for (const finding of record.data.findings) {
        if (finding.ruling === undefined || finding.number === null) continue
        const entry: RuledFinding = {
          workClass: record.workClass,
          stem: record.stem,
          target: record.data.target,
          round: record.data.round,
          finding: displayedFindingNumber(record, finding.number),
          title: finding.title,
          tier: finding.tier,
          auditor,
          vets: roundVets(record.data, finding),
          winners: rulingWinners(
            auditor,
            record.data,
            finding,
            finding.ruling.winner,
          ),
          laterWinners: rulings.get(finding)?.laterWinners ?? null,
          reason: finding.ruling.reason,
        }
        roundEntries.push({
          namedBy: finding.ruling.namedBy,
          entry,
          ruler: roundRuler(record.data),
          auditorIndex: record.data.auditorIndex ?? 1,
        })
      }
    }
    roundEntries.sort(
      (first, second) =>
        first.entry.finding - second.entry.finding ||
        first.auditorIndex - second.auditorIndex,
    )
    for (const item of roundEntries) {
      if (item.namedBy === "user") user.push(item.entry)
      else ruler.push({ ...item.entry, ruler: item.ruler })
    }
  }
  return { user, ruler }
}
