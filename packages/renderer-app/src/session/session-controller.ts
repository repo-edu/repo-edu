import type {
  AppSettingsLoadResult,
  CommitPersistencePreparation,
  ExclusiveCommandClient,
  OrdinaryWorkflowId,
  WorkflowClient,
} from "@repo-edu/application-contract"
import {
  type ActiveTab,
  activeCourseIdFromSurface,
  normalizeActiveSurface,
  type PersistedActiveSurface,
} from "@repo-edu/domain/active-surface"
import { admitAnalysisInputs } from "@repo-edu/domain/analysis-inputs"
import type {
  AnalysisInputs,
  PersistedCourse,
  ValidationIssue,
} from "@repo-edu/domain/types"
import { useConnectionsStore } from "../stores/connections-store.js"
import { useCourseStore } from "../stores/course-store.js"
import { useToastStore } from "../stores/toast-store.js"
import { resolveSupportedActiveTab } from "../utils/course-navigation.js"
import { getErrorMessage } from "../utils/error-message.js"
import { generateCourseId } from "../utils/nanoid.js"
import { courseSummary } from "./course-list.js"
import type { CourseMutationActions } from "./course-mutation-controller.js"
import {
  type CredentialEvent,
  credentialRemovalFromEvent,
} from "./credentials-reducer.js"
import type { PreferenceEvent } from "./preferences-reducer.js"
import { selectActiveTabBacking } from "./selectors.js"
import {
  type CreateCourseInput,
  createCourseBody,
  deleteCourseBody,
  duplicateCourseBody,
  refreshCoursesBody,
  renameCourseBody,
} from "./session-course-bodies.js"
import { SessionOperations } from "./session-operations.js"
import { SessionPersistence } from "./session-persistence.js"
import { prepareSessionPersistence } from "./session-preparation.js"
import {
  canAdmitCourseMutation,
  canContinueTransaction,
  canStartPersistenceWorker,
  createInitialSessionSnapshot,
  type SessionControllerSnapshot,
  type SessionReducerEvent,
  sessionReducer,
} from "./session-reducer.js"
import { SessionSettings } from "./session-settings.js"
import type { SessionStart } from "./session-start.js"
import {
  commitSurface,
  enterSurface,
  prepareBootstrapSurfaceCommit,
  reconcileDiscovery,
  type SessionBodyContext,
} from "./session-surface-bodies.js"
import type {
  SessionSurfaceTransactions,
  SessionTransactionReservation,
  SessionTransactionScope,
} from "./session-surface-transactions.js"
import { SettingsMutationController } from "./settings-mutation-controller.js"

type Listener = () => void

type SessionControllerOptions = {
  workflowClient: WorkflowClient<OrdinaryWorkflowId>
  commandClient: ExclusiveCommandClient
  onBootstrapReady: () => Promise<void>
}

export class SessionController extends SettingsMutationController {
  private snapshot = createInitialSessionSnapshot()
  private readonly listeners = new Set<Listener>()
  private readonly settings: SessionSettings
  private readonly persistence: SessionPersistence
  private readonly transactions: SessionOperations
  private readonly bodies: SessionBodyContext
  private bootstrapAttempt = 0
  private bootstrapReservation: SessionTransactionReservation<void> | null =
    null
  private notifying = false
  private notificationRequested = false
  private started = false

  private readonly onBootstrapReady: () => Promise<void>

  constructor(options: SessionControllerOptions) {
    super()
    this.onBootstrapReady = options.onBootstrapReady
    const startGate = {
      canStart: () => canStartPersistenceWorker(this.snapshot),
      subscribe: this.subscribe,
      terminal: () => this.dispose(),
    }
    this.transactions = new SessionOperations(
      options.workflowClient,
      options.commandClient,
      {
        enter: (turnId, descriptor) =>
          this.dispatch({ type: "transaction-enter", turnId, descriptor }),
        start: (turnId, descriptor) =>
          this.dispatch({
            type: "transaction-start",
            turnId,
            descriptor: this.classifyTransaction(descriptor),
          }),
        canContinue: (turnId) => canContinueTransaction(this.snapshot, turnId),
        retire: (turnId) => {
          this.dispatch({ type: "transaction-retire", turnId })
        },
      },
      this.getSnapshot,
      (scope, surface, folder, result) =>
        reconcileDiscovery(this.bodies, scope, surface, folder, result),
      {
        idle: () => this.persistenceIdle(),
        prepare: (scope, commit) => this.preparePersistence(scope, commit),
      },
      (course) => {
        this.persistence.applyCommittedCourse(course)
        this.dispatch({
          type: "patch-course-summary",
          summary: courseSummary(course),
        })
      },
      (scope, surface) =>
        enterSurface(this.bodies, scope, normalizeActiveSurface(surface)),
    )
    this.settings = new SessionSettings(
      this.transactions.controllerClient,
      () => this.snapshot.settings,
      this.subscribe,
      () => {
        this.dispatch({ type: "settings-workers-retired" })
      },
      ({ credentials, preferences }) => {
        this.dispatch({
          type: "settings-workers-installed",
          credentialsWorkerId: credentials,
          preferencesWorkerId: preferences,
        })
      },
      (scope, workerId, status) => {
        this.dispatch({
          type: "settings-worker-status",
          scope,
          workerId,
          status,
        })
      },
      startGate,
    )
    this.persistence = new SessionPersistence(
      this.transactions.controllerClient,
      () =>
        activeCourseIdFromSurface(
          this.snapshot.settings.preferences.activeSurface,
        ),
      (status) => this.dispatch({ type: "set-course-sync-status", status }),
      startGate,
    )
    this.bodies = {
      getSnapshot: this.getSnapshot,
      dispatch: (event, effect) => this.dispatch(event, effect),
      persistence: this.persistence,
      workflowClient: this.transactions.controllerClient,
    }
  }

  get operations() {
    return this.transactions.gateway
  }

  start(): void {
    if (this.started || this.snapshot.lifecycle.kind === "disposed") return
    this.started = true
    this.startBootstrap()
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): SessionControllerSnapshot => this.snapshot

  retryBootstrap(): void {
    if (
      this.snapshot.bootstrap.status !== "error" ||
      this.snapshot.lifecycle.kind !== "live"
    )
      return
    this.persistence.clearCourse()
    this.settings.disposeWorkers()
    this.startBootstrap()
  }

  async activateSurface(
    start: SessionStart,
    surface: PersistedActiveSurface,
  ): Promise<boolean> {
    const targetSurface = normalizeActiveSurface(surface)
    return await this.transactions.enqueue(
      { start, kind: "enter", targetSurface },
      async (scope) => await enterSurface(this.bodies, scope, targetSurface),
    )
  }

  setActiveTab(tab: ActiveTab): void {
    const backing = selectActiveTabBacking(
      this.snapshot,
      useCourseStore.getState().course,
    )
    this.preference({
      type: "set-active-tab",
      tab: resolveSupportedActiveTab(tab, backing),
    })
  }

  /** Returns the refusing issues. An empty list means the inputs changed or
   * the session refused the preference change. */
  setFolderViewAnalysisInputs(
    patch: Partial<AnalysisInputs>,
  ): ValidationIssue[] {
    const admission = admitAnalysisInputs(
      this.snapshot.settings.preferences.folderViewAnalysisInputs,
      patch,
    )
    if (!admission.ok) return admission.issues
    this.preference({
      type: "set-folder-analysis-inputs",
      inputs: admission.value,
    })
    return []
  }

  dismissSyncError(scope: "settings" | "course"): void {
    this.dispatch({ type: "dismiss-sync-error", scope })
  }

  clearCommandError(): void {
    this.dispatch({ type: "clear-command-error" })
  }

  async waitForIdle(): Promise<void> {
    await this.transactions.flush()
    await this.persistenceIdle()
  }

  private async persistenceIdle(): Promise<void> {
    await Promise.all([
      this.settings.waitForIdle(),
      this.persistence.waitForIdle(),
    ])
  }

  /** The host sends one close request per session; an accepted close never
   * returns the session to live use. */
  async requestClose(commit: CommitPersistencePreparation): Promise<void> {
    if (!this.dispatch({ type: "close-start" }))
      throw new Error("The session is not available for close.")
    try {
      await this.transactions.enqueue({ kind: "close" }, (scope) =>
        this.preparePersistence(scope, commit),
      )
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  private async preparePersistence(
    scope: SessionTransactionScope,
    commit: CommitPersistencePreparation,
  ): Promise<void> {
    try {
      await prepareSessionPersistence(
        this.settings,
        this.persistence,
        commit,
        () => scope.canContinue(),
      )
    } catch (error) {
      this.dispose()
      throw error
    }
  }

  dispose(): void {
    if (this.snapshot.lifecycle.kind === "disposed") return
    this.dispatch({ type: "dispose" }, () => {
      void this.bootstrapReservation?.cancel().catch(() => undefined)
      this.bootstrapReservation = null
      this.settings.disposeWorkers()
      this.persistence.dispose()
    })
    this.listeners.clear()
  }

  async createCourse(
    start: SessionStart,
    input: CreateCourseInput,
  ): Promise<PersistedCourse> {
    const targetSurface: PersistedActiveSurface = {
      kind: "course",
      courseId: generateCourseId(),
    }
    return await this.transactions.enqueue(
      { start, kind: "create", targetSurface },
      async (scope) => {
        const course = await createCourseBody(
          this.bodies,
          scope,
          input,
          targetSurface,
        )
        await refreshCoursesBody(this.bodies, scope)
        return course
      },
    )
  }

  async duplicateCourse(
    start: SessionStart,
    sourceId: string,
    displayName: string,
  ): Promise<PersistedCourse> {
    return await this.transactions.enqueue(
      { start, kind: "duplicate" },
      (scope) => duplicateCourseBody(this.bodies, scope, sourceId, displayName),
    )
  }

  async renameCourse(
    start: SessionStart,
    courseId: string,
    displayName: string,
  ): Promise<void> {
    await this.transactions.enqueue({ start, kind: "rename" }, (scope) =>
      renameCourseBody(this.bodies, scope, courseId, displayName),
    )
  }

  async deleteCourse(start: SessionStart, courseId: string): Promise<void> {
    await this.transactions.enqueue(
      {
        kind: "delete",
        start,
        courseId,
        blocksCourseMutation: false,
      },
      (scope) => deleteCourseBody(this.bodies, scope, courseId),
    )
  }

  private startBootstrap(): void {
    const attempt = ++this.bootstrapAttempt
    if (!this.dispatch({ type: "bootstrap-start", attempt })) return
    const reservation = this.transactions.reserve<void>({ kind: "bootstrap" })
    if (reservation === null) {
      this.dispatch({
        type: "bootstrap-failed",
        attempt,
        message: "The session is not accepting bootstrap work.",
      })
      return
    }
    this.bootstrapReservation = reservation
    void this.bootstrap(attempt, reservation)
  }

  private async bootstrap(
    attempt: number,
    reservation: SessionTransactionReservation<void>,
  ): Promise<void> {
    let settings: AppSettingsLoadResult
    try {
      settings = await this.transactions.controllerClient.run(
        "settings.loadApp",
        undefined,
      )
    } catch (error) {
      await reservation.cancel(error).catch(() => undefined)
      if (this.bootstrapReservation === reservation)
        this.bootstrapReservation = null
      this.dispatch({
        type: "bootstrap-failed",
        attempt,
        message: getErrorMessage(error, "Could not load app settings."),
      })
      return
    }

    try {
      await reservation.run(async (scope) => {
        if (
          !this.dispatch({
            type: "bootstrap-seed",
            attempt,
            credentials: settings.credentials,
            preferences: settings.preferences,
          })
        )
          throw new Error("The bootstrap attempt is no longer active.")

        emitSettingsRecoveryToasts(settings)

        const surface = normalizeActiveSurface(
          settings.preferences.activeSurface,
        )
        const commit = await prepareBootstrapSurfaceCommit(
          this.bodies,
          scope,
          surface,
          settings.preferences.activeTab,
        )
        if (!commitSurface(this.bodies, scope, commit))
          throw new Error("The bootstrap surface could not be committed.")
        await refreshCoursesBody(this.bodies, scope)
        if (!scope.canContinue()) return
        await this.onBootstrapReady()
        if (!scope.canContinue()) return
        this.settings.replaceWorkers(settings)
        this.dispatch({ type: "bootstrap-ready", attempt })
      })
    } catch (error) {
      if (this.snapshot.lifecycle.kind !== "disposed") {
        this.dispatch({
          type: "bootstrap-failed",
          attempt,
          message: getErrorMessage(error, "Could not load app settings."),
        })
      }
    } finally {
      if (this.bootstrapReservation === reservation)
        this.bootstrapReservation = null
    }
  }

  private classifyTransaction(
    descriptor: Parameters<SessionSurfaceTransactions["reserve"]>[0],
  ): typeof descriptor {
    const activeCourseId = activeCourseIdFromSurface(
      this.snapshot.settings.preferences.activeSurface,
    )
    if (descriptor.kind === "delete") {
      return {
        ...descriptor,
        blocksCourseMutation: activeCourseId === descriptor.courseId,
      }
    }
    return descriptor
  }

  protected withCourseTarget(
    expectedCourseId: string,
    apply: (actions: CourseMutationActions) => void,
  ): void {
    const targetCourseId = useCourseStore.getState().course?.id ?? null
    if (
      targetCourseId !== expectedCourseId ||
      !canAdmitCourseMutation(this.snapshot, targetCourseId)
    )
      return
    apply(useCourseStore.getState())
  }

  protected preference(event: PreferenceEvent): boolean {
    return this.dispatch({ type: "preference", event })
  }

  protected credential(event: CredentialEvent): boolean {
    const removed = credentialRemovalFromEvent(event)
    return this.dispatch({ type: "credential", event }, () => {
      if (removed?.kind === "lms")
        useConnectionsStore.getState().removeLmsConnectionStatus(removed.id)
      if (removed?.kind === "git")
        useConnectionsStore.getState().removeGitStatus(removed.id)
      if (removed?.kind === "llm")
        useConnectionsStore.getState().removeLlmStatus(removed.id)
    })
  }

  private dispatch(event: SessionReducerEvent, effect?: () => void): boolean {
    const next = sessionReducer(this.snapshot, event)
    if (next === this.snapshot) return false
    this.snapshot = next
    effect?.()
    this.notifySubscribers()
    return true
  }

  private notifySubscribers(): void {
    if (this.notifying) {
      this.notificationRequested = true
      return
    }
    this.notifying = true
    const errors: unknown[] = []
    do {
      this.notificationRequested = false
      for (const listener of [...this.listeners]) {
        try {
          listener()
        } catch (error) {
          errors.push(error)
        }
      }
    } while (this.notificationRequested)
    this.notifying = false
    for (const error of errors) {
      console.error("Session subscriber failed", error)
    }
  }
}

function emitSettingsRecoveryToasts(settings: AppSettingsLoadResult): void {
  for (const entry of settings.recovery) {
    useToastStore
      .getState()
      .addToast(
        `${entry.unit} settings were ${entry.reason}: ${entry.backupPath}`,
        { tone: "warning", durationMs: 10_000 },
      )
  }
}
