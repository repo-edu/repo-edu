import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { planRepositoryOperation } from "@repo-edu/domain/repository-planning"
import type { PersistedCourse } from "@repo-edu/domain/types"

export const cloneTargetDirectory = join(tmpdir(), "repo-edu-clone-target")

export function planForAssignment(
  course: PersistedCourse,
  assignmentId: string,
) {
  const plan = planRepositoryOperation(course, assignmentId, "clone")
  assert.equal(plan.ok, true)
  if (!plan.ok) {
    throw new Error("Expected repository planning to succeed.")
  }
  return plan.value
}
