import {
  type CompiledAreaModel,
  matcherMatchesFile,
  type PartitionArea,
  type PatternMember,
} from "./area-model.js"
import {
  type SourceInventory,
  sourceInventoryPathPattern,
} from "./inventory.js"

export type Selector =
  | {
      readonly kind: "path-group"
      readonly id: string
      readonly areaId: string
      readonly path: readonly string[]
      readonly pathNot?: readonly string[]
    }
  | { readonly kind: "external"; readonly id: string; readonly path: string }

export type CompiledSelector = {
  readonly path: readonly string[]
  readonly pathNot: readonly string[]
}

export function selectorFromPartition(
  model: CompiledAreaModel,
  partition: PartitionArea,
  inventory?: SourceInventory,
): CompiledSelector {
  if (inventory) {
    const matcher = model.partitionMatchers.get(partition.id)
    const files =
      matcher === undefined
        ? []
        : inventory.files.filter((file) => matcherMatchesFile(matcher, file))
    return exactFileSelector(files)
  }

  return {
    path: partition.members
      .filter((member): member is PatternMember => member.type === "pattern")
      .map((member) => member.path),
    pathNot: (partition.exclude ?? []).map((member) => member.path),
  }
}

export function selectorFromPathGroup(
  selector: Extract<Selector, { readonly kind: "path-group" }>,
  inventory?: SourceInventory,
): CompiledSelector {
  if (!inventory) {
    return {
      path: selector.path,
      pathNot: selector.pathNot ?? [],
    }
  }

  const includePatterns = selector.path.map((pattern) => new RegExp(pattern))
  const excludePatterns = (selector.pathNot ?? []).map(
    (pattern) => new RegExp(pattern),
  )
  return exactFileSelector(
    inventory.files.filter(
      (file) =>
        includePatterns.some((pattern) => pattern.test(file)) &&
        !excludePatterns.some((pattern) => pattern.test(file)),
    ),
  )
}

export function sourceInventorySelector(
  inventory?: SourceInventory,
): CompiledSelector {
  if (inventory) return exactFileSelector(inventory.files)

  return {
    path: [sourceInventoryPathPattern()],
    pathNot: [],
  }
}

function exactFileSelector(files: readonly string[]): CompiledSelector {
  return {
    path: files.length > 0 ? files.map(exactPathPattern) : ["a^"],
    pathNot: [],
  }
}

function exactPathPattern(filePath: string): string {
  return `^${escapeRegExp(filePath)}$`
}

function escapeRegExp(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")
}
