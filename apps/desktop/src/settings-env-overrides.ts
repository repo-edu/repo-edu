import type { AppSettingsLoadResult } from "@repo-edu/application-contract"
import {
  defaultAppPreferences,
  type PersistedAppPreferences,
} from "@repo-edu/domain/settings"
import type { DesktopAppSettingsStore } from "./settings-store"

function envPositiveInt(name: string): number | null {
  const raw = process.env[name]?.trim()
  if (!raw) return null
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isInteger(parsed) || parsed < 1) return null
  return parsed
}

/**
 * Applies session-scoped env overrides on top of the loaded settings so
 * the renderer and workflow handlers consume the same effective values
 * this launch. Env values are not persisted; preference saves strip these
 * fields from the raw preferences section.
 */
export function applyEnvOverrides(
  result: AppSettingsLoadResult,
): AppSettingsLoadResult {
  const repoParallelism = envPositiveInt("REPO_EDU_REPO_PARALLELISM")
  const filesPerRepo = envPositiveInt("REPO_EDU_FILES_PER_REPO")
  if (repoParallelism === null && filesPerRepo === null) {
    return result
  }
  return {
    ...result,
    preferences: {
      ...result.preferences,
      analysisConcurrency: {
        repoParallelism:
          repoParallelism ??
          result.preferences.analysisConcurrency.repoParallelism,
        filesPerRepo:
          filesPerRepo ?? result.preferences.analysisConcurrency.filesPerRepo,
      },
    },
  }
}

function hasPreferenceEnvOverrides(): boolean {
  return (
    envPositiveInt("REPO_EDU_REPO_PARALLELISM") !== null ||
    envPositiveInt("REPO_EDU_FILES_PER_REPO") !== null
  )
}

/**
 * Prevents launch-scoped env overrides from leaking into persisted preferences.
 * Any field currently overridden by env is persisted from raw disk state.
 */
function stripEnvOverridesForPersist(
  next: PersistedAppPreferences,
  rawPersisted: PersistedAppPreferences,
): PersistedAppPreferences {
  const repoParallelism = envPositiveInt("REPO_EDU_REPO_PARALLELISM")
  const filesPerRepo = envPositiveInt("REPO_EDU_FILES_PER_REPO")
  if (repoParallelism === null && filesPerRepo === null) {
    return next
  }
  return {
    ...next,
    analysisConcurrency: {
      repoParallelism:
        repoParallelism === null
          ? next.analysisConcurrency.repoParallelism
          : rawPersisted.analysisConcurrency.repoParallelism,
      filesPerRepo:
        filesPerRepo === null
          ? next.analysisConcurrency.filesPerRepo
          : rawPersisted.analysisConcurrency.filesPerRepo,
    },
  }
}

export async function resolveDesktopPreferencesSavePayload(
  next: PersistedAppPreferences,
  options: {
    readPreferencesWithoutRecovery: DesktopAppSettingsStore["readPreferencesWithoutRecovery"]
    signal?: AbortSignal
  },
): Promise<PersistedAppPreferences> {
  if (!hasPreferenceEnvOverrides()) {
    return next
  }

  const rawPersisted =
    (await options.readPreferencesWithoutRecovery(options.signal)) ??
    defaultAppPreferences

  return stripEnvOverridesForPersist(next, rawPersisted)
}
