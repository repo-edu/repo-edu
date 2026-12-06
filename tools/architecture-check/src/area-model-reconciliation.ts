import { type CompiledAreaModel, matcherMatchesFile } from "./area-model.js"
import type { SourceInventory } from "./inventory.js"
import type { Violation } from "./violations.js"

export type ReconciliationResult = {
  readonly primaryByFile: ReadonlyMap<string, string>
  readonly coversByFile: ReadonlyMap<string, readonly string[]>
  readonly violations: readonly Violation[]
}

export function reconcileAreaModel(
  model: CompiledAreaModel,
  inventory: SourceInventory,
): ReconciliationResult {
  const violations: Violation[] = []
  const primaryByFile = new Map<string, string>()
  const coversByFile = new Map<string, string[]>()
  const partitionMatches = new Map<string, string[]>()
  const coverPatternMatches = new Map<string, Map<string, number>>()

  for (const area of model.partitions) {
    partitionMatches.set(area.id, [])
  }

  for (const cover of model.covers) {
    const patternCounts = new Map<string, number>()
    for (const member of cover.members) {
      if (member.type === "pattern") patternCounts.set(member.path, 0)
    }
    coverPatternMatches.set(cover.id, patternCounts)
  }

  for (const file of inventory.files) {
    const matchingPartitions = model.partitions.filter((area) => {
      const matcher = model.partitionMatchers.get(area.id)
      return matcher ? matcherMatchesFile(matcher, file) : false
    })

    if (matchingPartitions.length === 0) {
      violations.push({
        file,
        message: "is not assigned to a partition area",
      })
    } else if (matchingPartitions.length > 1) {
      violations.push({
        file,
        message: `matches multiple partition areas: ${matchingPartitions
          .map((area) => area.id)
          .join(", ")}`,
      })
    } else {
      const [area] = matchingPartitions
      primaryByFile.set(file, area.id)
      partitionMatches.get(area.id)?.push(file)
    }

    const coverIds: string[] = []
    for (const cover of model.covers) {
      const matcher = model.coverMatchers.get(cover.id)
      if (!matcher) continue
      if (!matcherMatchesFile(matcher, file)) continue
      coverIds.push(cover.id)

      const patternCounts = coverPatternMatches.get(cover.id)
      if (patternCounts) {
        for (const member of cover.members) {
          if (member.type !== "pattern") continue
          if (new RegExp(member.path).test(file)) {
            patternCounts.set(
              member.path,
              (patternCounts.get(member.path) ?? 0) + 1,
            )
          }
        }
      }
    }
    if (coverIds.length > 0) coversByFile.set(file, coverIds)
  }

  for (const [areaId, files] of partitionMatches.entries()) {
    if (files.length === 0) {
      violations.push({
        file: areaId,
        message: "partition area has no source-inventory files",
      })
    }
  }

  for (const cover of model.covers) {
    for (const member of cover.members) {
      if (member.type === "file" && !inventory.fileSet.has(member.path)) {
        violations.push({
          file: member.path,
          message: `is a stale literal file member of ${cover.id}`,
        })
      }
    }

    const patternCounts = coverPatternMatches.get(cover.id) ?? new Map()
    for (const [pattern, count] of patternCounts.entries()) {
      if (count === 0) {
        violations.push({
          file: cover.id,
          message: `cover pattern matches no source-inventory files: ${pattern}`,
        })
      }
    }
  }

  return {
    primaryByFile,
    coversByFile,
    violations,
  }
}
