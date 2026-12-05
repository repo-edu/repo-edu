import type {
  AppError,
  DiagnosticOutput,
  MilestoneProgress,
  SettingsRecoveryEntry,
  WorkflowCallOptions,
  WorkflowHandlerMap,
} from "@repo-edu/application-contract"
import {
  validatePersistedAppCredentials,
  validatePersistedAppPreferences,
} from "@repo-edu/domain/schemas"
import {
  type AppSettingsSections,
  defaultAppCredentials,
  defaultAppPreferences,
  type PersistedAppCredentials,
  type PersistedAppPreferences,
} from "@repo-edu/domain/settings"
import {
  createSettingsRecoveryLoadError,
  createValidationAppError,
} from "./core.js"
import type { AppSettingsLoader, AppSettingsStore } from "./settings-store.js"
import {
  isSharedAppError,
  throwIfAborted,
  toCancelledAppError,
} from "./workflow-helpers.js"

// Every settings publication failure is terminal for its host, so no write
// failure is ever marked retryable.
function normalizeSettingsSaveError(error: unknown): AppError {
  if (isSharedAppError(error)) {
    return error
  }

  if (error instanceof DOMException && error.name === "AbortError") {
    return toCancelledAppError()
  }

  return {
    type: "persistence",
    message: error instanceof Error ? error.message : String(error),
    operation: "write",
    retryable: false,
  }
}

export function createSettingsLoadWorkflowHandlers(
  loader: AppSettingsLoader,
): WorkflowHandlerMap<"settings.loadApp"> {
  return {
    "settings.loadApp": async (
      _input,
      options?: WorkflowCallOptions<never, never>,
    ) => loadSettingsOrDefault(loader, options?.signal),
  }
}

export function createSettingsWorkflowHandlers(
  appSettingsStore: AppSettingsStore,
): Pick<
  WorkflowHandlerMap<
    "settings.loadApp" | "settings.saveCredentials" | "settings.savePreferences"
  >,
  "settings.loadApp" | "settings.saveCredentials" | "settings.savePreferences"
> {
  return {
    ...createSettingsLoadWorkflowHandlers(appSettingsStore),
    "settings.saveCredentials": async (
      input: PersistedAppCredentials,
      options?: WorkflowCallOptions<MilestoneProgress, DiagnosticOutput>,
    ) => {
      throwIfAborted(options?.signal)
      options?.onProgress?.({
        step: 1,
        totalSteps: 3,
        label: "Validating app credentials payload.",
      })

      const validation = validatePersistedAppCredentials(input)
      if (!validation.ok) {
        throw createValidationAppError(
          "App credentials validation failed.",
          validation.issues,
        )
      }
      throwIfAborted(options?.signal)

      options?.onOutput?.({
        channel: "info",
        message: "Writing app credentials to store.",
      })
      options?.onProgress?.({
        step: 2,
        totalSteps: 3,
        label: "Writing app credentials to store.",
      })

      try {
        await appSettingsStore.credentials.save(
          validation.value,
          options?.signal,
        )
      } catch (error) {
        throw normalizeSettingsSaveError(error)
      }

      options?.onProgress?.({
        step: 3,
        totalSteps: 3,
        label: "App credentials saved.",
      })
    },
    "settings.savePreferences": async (
      input: PersistedAppPreferences,
      options?: WorkflowCallOptions<MilestoneProgress, DiagnosticOutput>,
    ) => {
      throwIfAborted(options?.signal)
      options?.onProgress?.({
        step: 1,
        totalSteps: 3,
        label: "Validating app preferences payload.",
      })

      const validation = validatePersistedAppPreferences(input)
      if (!validation.ok) {
        throw createValidationAppError(
          "App preferences validation failed.",
          validation.issues,
        )
      }
      throwIfAborted(options?.signal)

      options?.onOutput?.({
        channel: "info",
        message: "Writing app preferences to store.",
      })
      options?.onProgress?.({
        step: 2,
        totalSteps: 3,
        label: "Writing app preferences to store.",
      })

      try {
        await appSettingsStore.preferences.save(
          validation.value,
          options?.signal,
        )
      } catch (error) {
        throw normalizeSettingsSaveError(error)
      }

      options?.onProgress?.({
        step: 3,
        totalSteps: 3,
        label: "App preferences saved.",
      })
    },
  }
}

export async function loadSettingsOrDefault(
  appSettingsStore: AppSettingsLoader,
  signal?: AbortSignal,
): Promise<AppSettingsSections & { recovery: SettingsRecoveryEntry[] }> {
  throwIfAborted(signal)
  const recovery: SettingsRecoveryEntry[] = []

  let storedCredentials: Awaited<
    ReturnType<AppSettingsLoader["credentials"]["load"]>
  >
  try {
    storedCredentials = await appSettingsStore.credentials.load(signal)
  } catch (error) {
    throw withSettingsRecoveryContext(error, recovery)
  }
  recovery.push(...storedCredentials.recovery)
  throwIfAborted(signal)

  let storedPreferences: Awaited<
    ReturnType<AppSettingsLoader["preferences"]["load"]>
  >
  try {
    storedPreferences = await appSettingsStore.preferences.load(signal)
  } catch (error) {
    throw withSettingsRecoveryContext(error, recovery)
  }
  recovery.push(...storedPreferences.recovery)
  throwIfAborted(signal)

  return {
    credentials: storedCredentials.value ?? defaultAppCredentials,
    preferences: storedPreferences.value ?? defaultAppPreferences,
    recovery,
  }
}

function withSettingsRecoveryContext(
  error: unknown,
  recovery: readonly SettingsRecoveryEntry[],
): unknown {
  if (recovery.length === 0) {
    return error
  }
  return createSettingsRecoveryLoadError(recovery, error)
}
