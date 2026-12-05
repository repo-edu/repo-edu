import type { PersonDbSnapshot } from "@repo-edu/domain/analysis"
import { Checkbox } from "@repo-edu/ui"
import type { ProcessedLine } from "./process-blame-lines.js"

type AuthorContribution = {
  personId: string
  name: string
  lines: number
  percent: number
}

export function computeAuthorContributions(
  processed: ProcessedLine[],
  personDb: PersonDbSnapshot,
): AuthorContribution[] {
  const counts = new Map<string, { name: string; lines: number }>()
  for (const p of processed) {
    const existing = counts.get(p.personId)
    if (existing) {
      existing.lines++
    } else {
      const person = personDb.persons.find((pr) => pr.id === p.personId)
      counts.set(p.personId, {
        name: person?.canonicalName ?? p.line.authorName,
        lines: 1,
      })
    }
  }

  const total = processed.length
  return [...counts.entries()]
    .map(([personId, { name, lines }]) => ({
      personId,
      name,
      lines,
      percent: total > 0 ? (lines / total) * 100 : 0,
    }))
    .sort((a, b) => b.lines - a.lines)
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function ContributionsPie({
  contributions,
  colorMap,
  size = 20,
}: {
  contributions: AuthorContribution[]
  colorMap: ReadonlyMap<string, string>
  size?: number
}) {
  const total = contributions.reduce((sum, c) => sum + c.lines, 0)
  if (total === 0) return null

  const radius = size / 2
  const nonZero = contributions.filter((c) => c.lines > 0)

  if (nonZero.length === 1) {
    const only = nonZero[0]
    return (
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label="Author contributions"
      >
        <circle
          cx={radius}
          cy={radius}
          r={radius}
          fill={colorMap.get(only.personId) ?? "#888"}
        />
      </svg>
    )
  }

  let startAngle = -Math.PI / 2
  const segments = nonZero.map((c) => {
    const angle = (c.lines / total) * Math.PI * 2
    const endAngle = startAngle + angle
    const x1 = radius + radius * Math.cos(startAngle)
    const y1 = radius + radius * Math.sin(startAngle)
    const x2 = radius + radius * Math.cos(endAngle)
    const y2 = radius + radius * Math.sin(endAngle)
    const largeArc = angle > Math.PI ? 1 : 0
    const path = `M ${radius} ${radius} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`
    startAngle = endAngle
    return { personId: c.personId, path }
  })

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="Author contributions"
    >
      {segments.map((s) => (
        <path
          key={s.personId}
          d={s.path}
          fill={colorMap.get(s.personId) ?? "#888"}
        />
      ))}
    </svg>
  )
}

export function AuthorSummary({
  contributions,
  colorMap,
  visibleAuthors,
  onToggle,
}: {
  contributions: AuthorContribution[]
  colorMap: ReadonlyMap<string, string>
  visibleAuthors: ReadonlySet<string> | null
  onToggle: (personId: string) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-4 pl-2 pr-3 py-1 border-b">
      <ContributionsPie
        contributions={contributions}
        colorMap={colorMap}
        size={24}
      />
      {contributions.map((c) => {
        const color = colorMap.get(c.personId) ?? "#888"
        const checked =
          visibleAuthors === null || visibleAuthors.has(c.personId)
        return (
          <button
            key={c.personId}
            type="button"
            onClick={() => onToggle(c.personId)}
            className="flex items-center gap-1.5 text-xs cursor-pointer"
          >
            <Checkbox checked={checked} tabIndex={-1} />
            <div
              className="size-3 rounded-sm shrink-0"
              style={{ backgroundColor: color }}
            />
            <span className="truncate max-w-24">{c.name}</span>
            <span className="text-muted-foreground">{c.lines}</span>
          </button>
        )
      })}
    </div>
  )
}
