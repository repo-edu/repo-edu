export type DependencyEdge = {
  readonly module: string
  readonly resolved?: string
  readonly coreModule: boolean
  readonly dependencyTypes: readonly string[]
  readonly preCompilationOnly: boolean
  readonly typeOnly: boolean
}

export type DependencyGraph = ReadonlyMap<string, readonly DependencyEdge[]>

export function isRuntimeDependencyEdge(edge: DependencyEdge): boolean {
  return (
    !edge.preCompilationOnly &&
    !edge.typeOnly &&
    !edge.dependencyTypes.includes("pre-compilation-only") &&
    !edge.dependencyTypes.includes("type-only") &&
    !edge.dependencyTypes.includes("type-import")
  )
}
