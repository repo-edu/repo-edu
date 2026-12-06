import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  defaultAppCredentials,
  defaultAppPreferences,
} from "@repo-edu/domain/settings"
import { savingSyncStatus } from "../persistence/create-persister.js"
import { selectSettingsSyncState } from "../session/selectors.js"
import {
  canAdmitCourseMutation,
  canAdmitSessionChange,
  canAdmitSessionInput,
  createInitialSessionSnapshot,
  sessionReducer,
} from "../session/session-reducer.js"
import { testSessionStart } from "./session-controller.test-support.js"

describe("session reducer", () => {
  it("freezes input while allowing a chained pass and body-owned settings changes", () => {
    let state = createInitialSessionSnapshot()
    const search = {
      start: testSessionStart(),
      kind: "operation",
      operation: "analysis.discoverRepos",
    } as const
    assert.equal(canAdmitSessionInput(state), true)
    state = sessionReducer(state, {
      type: "transaction-enter",
      turnId: 1,
      descriptor: search,
    })
    assert.equal(canAdmitSessionInput(state), false)
    assert.equal(canAdmitSessionChange(state), true)
    state = sessionReducer(state, {
      type: "transaction-start",
      turnId: 1,
      descriptor: search,
    })
    state = sessionReducer(state, {
      type: "transaction-enter",
      turnId: 2,
      descriptor: {
        start: testSessionStart(),
        kind: "operation",
        operation: "analysis.run",
      },
    })
    assert.equal(state.transactions.admitted.size, 2)
    state = sessionReducer(state, {
      type: "preference",
      event: { type: "set-theme", theme: "dark" },
    })
    assert.equal(state.settings.preferences.appearance.theme, "dark")
    state = sessionReducer(state, {
      type: "credential",
      event: { type: "set-active-git-connection", id: "git" },
    })
    assert.equal(state.settings.credentials.activeGitConnectionId, "git")
    state = sessionReducer(state, { type: "transaction-retire", turnId: 1 })
    assert.equal(canAdmitSessionInput(state), false)
    state = sessionReducer(state, { type: "transaction-retire", turnId: 2 })
    assert.equal(canAdmitSessionInput(state), true)
    state = sessionReducer(state, { type: "close-start" })
    assert.equal(canAdmitSessionInput(state), false)
    state = sessionReducer(state, { type: "dispose" })
    assert.equal(canAdmitSessionInput(state), false)
  })

  it("holds one global freeze from command admission through retirement", () => {
    let state = createInitialSessionSnapshot()
    state = {
      ...state,
      settings: {
        ...state.settings,
        preferences: {
          ...state.settings.preferences,
          activeSurface: { kind: "course", courseId: "course-a" },
        },
      },
    }
    const descriptor = {
      start: testSessionStart(),
      kind: "command",
      operation: "repo.clone",
    } as const
    state = sessionReducer(state, {
      type: "transaction-enter",
      turnId: 1,
      descriptor,
    })
    for (const current of [
      state,
      sessionReducer(state, {
        type: "transaction-start",
        turnId: 1,
        descriptor,
      }),
    ]) {
      assert.equal(canAdmitSessionChange(current), false)
      assert.equal(canAdmitSessionInput(current), false)
      assert.equal(canAdmitCourseMutation(current, "course-a"), false)
      for (const event of [
        { type: "preference", event: { type: "set-theme", theme: "dark" } },
        {
          type: "credential",
          event: { type: "set-active-git-connection", id: "git" },
        },
        {
          type: "transaction-enter",
          turnId: 2,
          descriptor: { start: testSessionStart(), kind: "duplicate" },
        },
      ] as const)
        assert.equal(sessionReducer(current, event), current)
    }
    state = sessionReducer(state, { type: "transaction-retire", turnId: 1 })
    assert.equal(canAdmitSessionChange(state), true)
    assert.equal(canAdmitCourseMutation(state, "course-a"), true)
  })

  for (const kind of ["enter", "create"] as const) {
    it(`derives the course edit gate from the active and target courses during ${kind}`, () => {
      let state = createInitialSessionSnapshot()
      state = sessionReducer(state, {
        type: "preference",
        event: {
          type: "set-navigation",
          surface: { kind: "course", courseId: "course-a" },
          tab: "roster",
        },
      })
      const targetSurface = { kind: "course", courseId: "course-b" } as const
      const descriptor = {
        start: testSessionStart("courseOpen"),
        kind,
        targetSurface,
      }
      state = sessionReducer(state, {
        type: "transaction-enter",
        turnId: 1,
        descriptor,
      })
      state = sessionReducer(state, {
        type: "transaction-start",
        turnId: 1,
        descriptor,
      })
      assert.equal(canAdmitCourseMutation(state, "course-a"), false)
      assert.equal(canAdmitCourseMutation(state, "course-b"), false)
      state = sessionReducer(state, {
        type: "surface-commit",
        turnId: 1,
        surface: targetSurface,
        tab: "roster",
        courseLoadStatus: { state: "loaded", message: null },
        preferenceEvents: [],
      })
      assert.equal(canAdmitCourseMutation(state, "course-a"), false)
      assert.equal(canAdmitCourseMutation(state, "course-b"), true)
    })
  }

  it("makes disposal terminal and rejects queued transaction starts", () => {
    let state = createInitialSessionSnapshot()
    state = sessionReducer(state, {
      type: "transaction-enter",
      turnId: 1,
      descriptor: {
        start: testSessionStart(),
        kind: "enter",
        targetSurface: { kind: "course", courseId: "course-b" },
      },
    })
    const disposed = sessionReducer(state, { type: "dispose" })
    assert.equal(disposed.lifecycle.kind, "disposed")
    assert.equal(disposed.transactions.admitted.size, 0)

    const rearmed = sessionReducer(disposed, {
      type: "transaction-start",
      turnId: 1,
      descriptor: { start: testSessionStart(), kind: "duplicate" },
    })
    assert.equal(rearmed, disposed)
  })

  it("closes external settings input in one lifecycle transition", () => {
    let state = createInitialSessionSnapshot()
    state = sessionReducer(state, {
      type: "preference",
      event: { type: "set-theme", theme: "dark" },
    })
    assert.equal(state.settings.preferences.appearance.theme, "dark")

    state = sessionReducer(state, { type: "close-start" })
    const refused = sessionReducer(state, {
      type: "preference",
      event: { type: "set-theme", theme: "light" },
    })
    assert.equal(refused, state)
    const repeated = sessionReducer(state, { type: "close-start" })
    assert.equal(repeated, state)
    assert.equal(repeated.lifecycle.kind, "closing")
  })

  it("admits settings status only for the active worker slot while closing", () => {
    let state = createInitialSessionSnapshot()
    state = sessionReducer(state, {
      type: "settings-workers-installed",
      credentialsWorkerId: 3,
      preferencesWorkerId: 4,
    })
    state = sessionReducer(state, { type: "close-start" })
    const stale = sessionReducer(state, {
      type: "settings-worker-status",
      scope: "preferences",
      workerId: 2,
      status: savingSyncStatus,
    })
    assert.equal(stale, state)

    state = sessionReducer(state, {
      type: "settings-worker-status",
      scope: "preferences",
      workerId: 4,
      status: savingSyncStatus,
    })
    assert.equal(selectSettingsSyncState(state), "saving")
  })

  it("dismisses both document errors with one root event", () => {
    let state = createInitialSessionSnapshot()
    state = sessionReducer(state, {
      type: "settings-workers-installed",
      credentialsWorkerId: 1,
      preferencesWorkerId: 2,
    })
    for (const [scope, workerId] of [
      ["credentials", 1],
      ["preferences", 2],
    ] as const) {
      state = sessionReducer(state, {
        type: "settings-worker-status",
        scope,
        workerId,
        status: { state: "error", message: `${scope} failed` },
      })
    }
    assert.equal(selectSettingsSyncState(state), "error")
    state = sessionReducer(state, {
      type: "dismiss-sync-error",
      scope: "settings",
    })
    assert.equal(state.settings.credentialsSyncStatus.state, "idle")
    assert.equal(state.settings.preferencesSyncStatus.state, "idle")
  })

  it("opens repositories on bootstrap-seed without cloning when already open", () => {
    const loading = sessionReducer(createInitialSessionSnapshot(), {
      type: "bootstrap-start",
      attempt: 1,
    })
    const openPreferences = {
      ...defaultAppPreferences,
      analysisSidebar: {
        ...defaultAppPreferences.analysisSidebar,
        sectionState: {
          ...defaultAppPreferences.analysisSidebar.sectionState,
          repositories: true,
          files: false,
        },
      },
    }
    const cleanSeeded = sessionReducer(loading, {
      type: "bootstrap-seed",
      attempt: 1,
      credentials: defaultAppCredentials,
      preferences: openPreferences,
    })
    assert.equal(
      cleanSeeded.settings.preferences.analysisSidebar,
      openPreferences.analysisSidebar,
    )

    const closedPreferences = {
      ...defaultAppPreferences,
      analysisSidebar: {
        ...defaultAppPreferences.analysisSidebar,
        sectionState: {
          ...defaultAppPreferences.analysisSidebar.sectionState,
          repositories: false,
          files: false,
        },
      },
    }
    const reopenedSeeded = sessionReducer(loading, {
      type: "bootstrap-seed",
      attempt: 1,
      credentials: defaultAppCredentials,
      preferences: closedPreferences,
    })
    assert.equal(
      reopenedSeeded.settings.preferences.analysisSidebar.sectionState
        .repositories,
      true,
    )
    assert.equal(
      reopenedSeeded.settings.preferences.analysisSidebar.sectionState.files,
      false,
    )
    assert.equal(
      reopenedSeeded.settings.preferences.analysisSidebar.blameConfig,
      closedPreferences.analysisSidebar.blameConfig,
    )
    assert.equal(
      closedPreferences.analysisSidebar.sectionState.repositories,
      false,
    )
  })
})
