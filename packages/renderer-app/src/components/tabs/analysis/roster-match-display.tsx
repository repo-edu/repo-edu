import type {
  IdentityConfidence,
  IdentityMatch,
} from "@repo-edu/domain/analysis"

export const confidenceStyles: Record<IdentityConfidence, string> = {
  "exact-email": "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
  "fuzzy-name": "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  unmatched: "",
}

const confidenceLabels: Record<IdentityConfidence, string> = {
  "exact-email": "email",
  "fuzzy-name": "fuzzy",
  unmatched: "",
}

export function getConfidenceBadgeLabel(
  confidence: IdentityConfidence,
): string | null {
  return confidenceLabels[confidence] || null
}

export function getRosterMatchCell(match?: IdentityMatch): {
  memberName: string | null
  confidence: IdentityConfidence | null
} {
  if (!match) {
    return { memberName: null, confidence: null }
  }
  return {
    memberName: match.memberName,
    confidence: match.confidence,
  }
}

export function ConfidenceBadge({
  confidence,
}: {
  confidence: IdentityConfidence
}) {
  const label = getConfidenceBadgeLabel(confidence)
  if (!label) return null
  return (
    <span
      className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-medium leading-none ${confidenceStyles[confidence]}`}
    >
      {label}
    </span>
  )
}
