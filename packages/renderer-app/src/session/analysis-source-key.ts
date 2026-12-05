import type { PersistedActiveSurface } from "@repo-edu/domain/active-surface"

export type AnalysisSourceKey =
  | { kind: "course"; courseId: string }
  | { kind: "folder"; path: string }
  | { kind: "submission"; path: string; courseId: string | null }

export function analysisSourceKeyFromSurface(
  surface: PersistedActiveSurface,
): AnalysisSourceKey | null {
  if (surface.kind === "course")
    return { kind: "course", courseId: surface.courseId }
  if (surface.kind === "folder") return { kind: "folder", path: surface.path }
  if (surface.kind === "submission") {
    return {
      kind: "submission",
      path: surface.path,
      courseId: surface.courseId ?? null,
    }
  }
  return null
}
