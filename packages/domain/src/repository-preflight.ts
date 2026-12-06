import { importValidationError } from "./group-set-import-export.js"
import type {
  RepoCollision,
  RepoCollisionKind,
  RepoOperationMode,
  RepoPreflightResult,
  RepositoryOperationPlan,
  SkippedGroup,
  ValidationResult,
} from "./types.js"

function isReadonlyMap(
  value: ReadonlyMap<string, boolean> | Record<string, boolean>,
): value is ReadonlyMap<string, boolean> {
  return typeof (value as ReadonlyMap<string, boolean>).get === "function"
}

function repoExistsLookup(
  repoExistsByName: ReadonlyMap<string, boolean> | Record<string, boolean>,
  repoName: string,
): boolean | undefined {
  if (isReadonlyMap(repoExistsByName)) {
    return repoExistsByName.get(repoName)
  }
  return repoExistsByName[repoName]
}

function repoCollisionKindForMode(mode: RepoOperationMode): RepoCollisionKind {
  return mode === "create" ? "already_exists" : "not_found"
}

export function preflightRepositoryOperation(
  mode: RepoOperationMode,
  plan: RepositoryOperationPlan,
  repoExistsByName: ReadonlyMap<string, boolean> | Record<string, boolean>,
): ValidationResult<RepoPreflightResult> {
  const collisions: RepoCollision[] = []
  const expectedCollisionKind = repoCollisionKindForMode(mode)

  for (const group of plan.groups) {
    const exists = repoExistsLookup(repoExistsByName, group.repoName)
    if (exists === undefined) {
      return importValidationError(
        "repoExistsByName",
        `Missing repository existence lookup for '${group.repoName}'`,
      )
    }

    const collides =
      (mode === "create" && exists) || (mode !== "create" && !exists)
    if (!collides) {
      continue
    }

    collisions.push({
      groupId: group.groupId,
      groupName: group.groupName,
      repoName: group.repoName,
      kind: expectedCollisionKind,
    })
  }

  return {
    ok: true,
    value: {
      collisions,
      readyCount: Math.max(plan.groups.length - collisions.length, 0),
    },
  }
}

export function skippedGroupsFromRepoCollisions(
  assignmentId: string,
  collisions: readonly RepoCollision[],
): SkippedGroup[] {
  return collisions.map((collision) => ({
    assignmentId,
    groupId: collision.groupId,
    groupName: collision.groupName,
    reason:
      collision.kind === "already_exists" ? "repo_exists" : "repo_not_found",
    context: collision.repoName,
  }))
}
