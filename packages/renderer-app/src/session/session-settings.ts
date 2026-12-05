import type { WorkflowClient } from "@repo-edu/application-contract"
import {
  defaultAppCredentials,
  defaultAppPreferences,
  type PersistedAppCredentials,
  type PersistedAppPreferences,
} from "@repo-edu/domain/settings"
import {
  idleSyncStatus,
  type PersistenceSyncStatus,
  type Persister,
  type WorkerStartGate,
} from "../persistence/create-persister.js"
import {
  createCredentialsPersisterWorker,
  createPreferencesPersisterWorker,
} from "../persistence/settings-persister.js"
import type { ControllerWorkflowId } from "./workflow-types.js"

export type SessionSettingsState = {
  preferences: PersistedAppPreferences
  credentials: PersistedAppCredentials
  preferencesSyncStatus: PersistenceSyncStatus
  credentialsSyncStatus: PersistenceSyncStatus
  preferencesWorkerId: number | null
  credentialsWorkerId: number | null
}

export type SettingsWorkerScope = "preferences" | "credentials"

export function createInitialSessionSettingsState(): SessionSettingsState {
  return {
    preferences: defaultAppPreferences,
    credentials: defaultAppCredentials,
    preferencesSyncStatus: idleSyncStatus,
    credentialsSyncStatus: idleSyncStatus,
    preferencesWorkerId: null,
    credentialsWorkerId: null,
  }
}

type WorkerSlot<T> = { id: number; worker: Persister<T, void> }

export class SessionSettings {
  private credentialsSlot: WorkerSlot<PersistedAppCredentials> | null = null
  private preferencesSlot: WorkerSlot<PersistedAppPreferences> | null = null
  private nextWorkerId = 0

  constructor(
    private readonly workflowClient: WorkflowClient<ControllerWorkflowId>,
    private readonly getState: () => SessionSettingsState,
    private readonly subscribe: (listener: () => void) => () => void,
    private readonly retireWorkerIds: () => void,
    private readonly installWorkerIds: (ids: {
      credentials: number
      preferences: number
    }) => void,
    private readonly reportStatus: (
      scope: SettingsWorkerScope,
      workerId: number,
      status: PersistenceSyncStatus,
    ) => void,
    private readonly startGate: WorkerStartGate,
  ) {}

  replaceWorkers(
    initialBaseline: Pick<SessionSettingsState, "credentials" | "preferences">,
  ): void {
    this.disposeWorkers()
    const credentialsId = ++this.nextWorkerId
    const preferencesId = ++this.nextWorkerId
    this.installWorkerIds({
      credentials: credentialsId,
      preferences: preferencesId,
    })
    const credentialsWorker = createCredentialsPersisterWorker({
      startGate: this.startGate,
      workflowClient: this.workflowClient,
      getSnapshot: () => this.getState().credentials,
      subscribe: this.subscribe,
      initialBaseline: initialBaseline.credentials,
      setSyncStatus: (status) =>
        this.reportStatus("credentials", credentialsId, status),
    })
    const preferencesWorker = createPreferencesPersisterWorker({
      startGate: this.startGate,
      workflowClient: this.workflowClient,
      getSnapshot: () => this.getState().preferences,
      subscribe: this.subscribe,
      initialBaseline: initialBaseline.preferences,
      setSyncStatus: (status) =>
        this.reportStatus("preferences", preferencesId, status),
    })
    this.credentialsSlot = { id: credentialsId, worker: credentialsWorker }
    this.preferencesSlot = { id: preferencesId, worker: preferencesWorker }
  }

  async claim() {
    const [credentials, preferences] = await Promise.all([
      this.credentialsSlot?.worker.claim(),
      this.preferencesSlot?.worker.claim(),
    ])
    return { credentials, preferences }
  }

  async waitForIdle(): Promise<void> {
    await Promise.all([
      this.credentialsSlot?.worker.waitForIdle(),
      this.preferencesSlot?.worker.waitForIdle(),
    ])
  }

  disposeWorkers(): void {
    const credentials = this.credentialsSlot
    const preferences = this.preferencesSlot
    this.credentialsSlot = null
    this.preferencesSlot = null
    if (credentials !== null || preferences !== null) this.retireWorkerIds()
    credentials?.worker.dispose()
    preferences?.worker.dispose()
  }
}
