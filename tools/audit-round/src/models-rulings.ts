import { modelText, type WorkClass } from "./model-evidence-records.js"
import type {
  DisprovedEvidence,
  RoundVet,
  RuledFinding,
  RulerWinner,
  RulingParty,
} from "./model-evidence-rulings.js"
import { escapeCell, titleCase } from "./models-format.js"

/** The text through the first `.`, `!` or `?` that ends a sentence, or all of it when none does. */
function firstSentence(text: string): string {
  return /^.*?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text
}

type ReasonRow = {
  readonly cells: readonly string[]
  readonly reason: string
}

/**
 * A numbered table whose last column shows each reason's first sentence,
 * followed by the full reasons under the same numbers, because a full reason
 * wraps the terminal table into an unreadable grid.
 */
function reasonTable(
  columns: readonly string[],
  rows: readonly ReasonRow[],
  start: number,
): string[] {
  return [
    `| # | ${columns.join(" | ")} | Reason |`,
    `| ---: | ${columns.map(() => "---").join(" | ")} | --- |`,
    ...rows.map(
      (row, index) =>
        `| ${[start + index, ...row.cells, escapeCell(firstSentence(row.reason))].join(" | ")} |`,
    ),
    "",
    ...rows.map((row, index) => `${start + index}. ${row.reason}`),
  ]
}

function vetsCell(vets: readonly RoundVet[]): string {
  return escapeCell(
    vets.length === 0
      ? "no recorded vetter"
      : vets
          .map(
            (vet) =>
              `${modelText(vet.identity)}: ${vet.verdict ?? "no verdict"}`,
          )
          .join("; "),
  )
}

function partiesCell(parties: readonly RulingParty[], empty: string): string {
  if (parties.length === 0) return empty
  return escapeCell(
    parties
      .map(
        (party) =>
          `${party.role} ${party.identity === null ? "not recorded" : modelText(party.identity)}${party.detail === null ? "" : ` (${party.detail})`}`,
      )
      .join("; "),
  )
}

/** The row cells shared by the user's and the ruler's winner tables. */
function winnerCells(entry: RuledFinding, ruler: readonly string[]): ReasonRow {
  const winners = partiesCell(entry.winners, "none")
  return {
    cells: [
      escapeCell(`${entry.stem}; ${entry.target} round ${entry.round}`),
      escapeCell(`#${entry.finding} ${entry.title}`),
      entry.tier,
      escapeCell(modelText(entry.auditor)),
      vetsCell(entry.vets),
      ...ruler,
      entry.laterWinners === null
        ? winners
        : `**Disproved** ${winners} **Winning** ${partiesCell(entry.laterWinners, "none")}`,
    ],
    reason: entry.reason,
  }
}

export function rulingSection(
  entries: readonly RuledFinding[],
  workClass: WorkClass,
): string[] {
  const lines = [`## ${titleCase(workClass)} ruling winners`, ""]
  const findings = entries.filter((entry) => entry.workClass === workClass)
  if (findings.length === 0)
    return [...lines, `No ${workClass} round holds a winner the user named.`]
  return [
    ...lines,
    ...reasonTable(
      ["Plan and round", "Finding", "Tier", "Auditor", "Vetters", "Winners"],
      findings.map((entry) => winnerCells(entry, [])),
      1,
    ),
  ]
}

/**
 * The ruler's winners in the form of the user's list, with the ruler that named
 * each, so the user can check them and overturn one with `disprove`.
 */
export function rulerSection(
  entries: readonly RulerWinner[],
  workClass: WorkClass,
): string[] {
  const lines = [`## ${titleCase(workClass)} ruler winners`, ""]
  const winners = entries.filter((entry) => entry.workClass === workClass)
  if (winners.length === 0)
    return [...lines, `No ${workClass} round holds a winner the ruler named.`]
  return [
    ...lines,
    ...reasonTable(
      [
        "Plan and round",
        "Finding",
        "Tier",
        "Auditor",
        "Vetters",
        "Ruler",
        "Winners",
      ],
      winners.map((entry) =>
        winnerCells(entry, [
          escapeCell(
            entry.ruler === null ? "no recorded ruler" : modelText(entry.ruler),
          ),
        ]),
      ),
      1,
    ),
  ]
}

type AuditRulingEvidence = Exclude<
  DisprovedEvidence,
  { kind: "implementation" }
>

function disprovedRow(entry: AuditRulingEvidence): ReasonRow {
  return {
    cells: [
      entry.date,
      ...(entry.kind === "detached"
        ? [
            escapeCell(
              `${entry.stem}; no retained round data holds this finding`,
            ),
            "—",
            "—",
          ]
        : [
            escapeCell(`${entry.stem}; ${entry.target} round ${entry.round}`),
            escapeCell(`#${entry.finding} ${entry.title}`),
            entry.tier,
          ]),
      partiesCell(entry.wrong, "—"),
      partiesCell(entry.right, "—"),
    ],
    reason: entry.reason,
  }
}

/** The model a table's rows group by: the auditor, or the ruler in a ruler table. */
function disprovedModel(entry: AuditRulingEvidence): string {
  if (entry.claim !== "ruler") return modelText(entry.auditor)
  const ruler = entry.wrong.find((party) => party.role === "ruler")?.identity
  return ruler == null ? "" : modelText(ruler)
}

const disprovedClaims = [
  ["auditor", "auditor findings"],
  ["vetter", "vetter verdicts"],
  ["ruler", "ruler winners"],
] as const

/**
 * One table per claim and work class, named like the sections above it, and
 * printed only when it has rows. Each row lists who the ruling proved wrong
 * and who right. A table's rows group by model, newest first within one. Each
 * table shows a reason's first sentence and its numbered list the full reason.
 */
export function disprovedSection(
  entries: readonly DisprovedEvidence[],
): string[] {
  const lines = ["## Later rulings", ""]
  if (entries.length === 0) return [...lines, "No later rulings."]
  const auditRulings = entries.filter(
    (entry) => entry.kind !== "implementation",
  )
  let numbered = 0
  for (const [claim, title] of disprovedClaims)
    for (const workClass of ["planning", "implementation"] as const) {
      const rows = auditRulings
        .filter(
          (entry) => entry.claim === claim && entry.workClass === workClass,
        )
        .sort(
          (first, second) =>
            disprovedModel(first).localeCompare(disprovedModel(second)) ||
            second.date.localeCompare(first.date) ||
            first.stem.localeCompare(second.stem),
        )
      if (rows.length === 0) continue
      if (lines.length > 2) lines.push("")
      lines.push(
        `### ${titleCase(workClass)} ${title}`,
        "",
        ...reasonTable(
          ["Date", "Plan and round", "Finding", "Tier", "Wrong", "Right"],
          rows.map(disprovedRow),
          numbered + 1,
        ),
      )
      numbered += rows.length
    }
  const implementation = entries
    .filter((entry) => entry.kind === "implementation")
    .sort(
      (first, second) =>
        modelText(first.coder).localeCompare(modelText(second.coder)) ||
        second.date.localeCompare(first.date) ||
        first.stem.localeCompare(second.stem),
    )
  if (implementation.length > 0) {
    if (lines.length > 2) lines.push("")
    lines.push(
      "### Implementation findings",
      "",
      ...reasonTable(
        ["Date", "Plan", "Tier", "Coder"],
        implementation.map((entry) => ({
          cells: [
            entry.date,
            escapeCell(entry.stem),
            entry.tier,
            escapeCell(modelText(entry.coder)),
          ],
          reason: entry.reason,
        })),
        numbered + 1,
      ),
    )
  }
  return lines
}
