import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { submissionSurfaceStateKey } from "../active-surface.js"
import {
  analysisSidebarSectionKeys,
  composeAppSettings,
  defaultAppCredentials,
  defaultAppPreferences,
  defaultAppSettings,
  normalizeRecentAnalysisFolders,
  normalizeRecentSubmissionFolders,
  type PersistedAppCredentials,
  type PersistedAppPreferences,
  persistedAnalysisSidebarSettingsSchema,
  persistedAppCredentialsKind,
  persistedAppPreferencesKind,
  persistedAppPreferencesSchema,
  persistedAppSettingsKind,
  pruneSubmissionStateForRecents,
  splitAppSettings,
} from "../settings.js"

describe("settings defaults", () => {
  it("builds credentials and preferences with their owned kinds", () => {
    assert.equal(defaultAppCredentials.kind, persistedAppCredentialsKind)
    assert.equal(defaultAppPreferences.kind, persistedAppPreferencesKind)
    assert.equal(defaultAppSettings.kind, persistedAppSettingsKind)
    assert.deepEqual(defaultAppCredentials, {
      kind: persistedAppCredentialsKind,
      lmsConnections: [],
      gitConnections: [],
      activeGitConnectionId: null,
      llmConnections: [],
      activeLlmConnectionId: null,
    })
    assert.deepEqual(defaultAppPreferences.examinationModelsByProvider, {})
  })

  it("derives the default preferences from a minimal document", () => {
    assert.deepEqual(
      persistedAppPreferencesSchema.parse({
        kind: persistedAppPreferencesKind,
        appearance: {
          theme: "system",
          windowChrome: "system",
          dateFormat: "DMY",
          timeFormat: "24h",
        },
        examinationModelsByProvider: {},
        lastOpenedAt: null,
      }),
      defaultAppPreferences,
    )
  })

  it("fills domain defaults for analysisSidebar and rejects null or unknown section keys", () => {
    const expectedSectionState = Object.fromEntries(
      analysisSidebarSectionKeys.map((key) => [key, true]),
    )
    assert.deepEqual(defaultAppPreferences.analysisSidebar, {
      searchDepth: 5,
      sectionState: expectedSectionState,
      repoViewMode: "tree",
      fileViewMode: "list",
      fileSortMode: "lines-desc",
      blameConfig: { copyMove: 1 },
    })

    assert.deepEqual(
      persistedAnalysisSidebarSettingsSchema.parse({}),
      defaultAppPreferences.analysisSidebar,
    )
    assert.deepEqual(
      persistedAnalysisSidebarSettingsSchema.parse({
        sectionState: { files: false },
        blameConfig: {},
      }),
      {
        ...defaultAppPreferences.analysisSidebar,
        sectionState: {
          ...expectedSectionState,
          files: false,
        },
        blameConfig: { copyMove: 1 },
      },
    )

    const first = persistedAnalysisSidebarSettingsSchema.parse(undefined)
    const second = persistedAnalysisSidebarSettingsSchema.parse(undefined)
    assert.notEqual(first, second)
    assert.notEqual(first.sectionState, second.sectionState)
    assert.notEqual(first.blameConfig, second.blameConfig)

    assert.equal(
      persistedAppPreferencesSchema.safeParse({
        ...defaultAppPreferences,
        analysisSidebar: null,
      }).success,
      false,
    )
    assert.equal(
      persistedAnalysisSidebarSettingsSchema.safeParse({
        sectionState: { unknownSection: true },
      }).success,
      false,
    )
    assert.equal(
      persistedAnalysisSidebarSettingsSchema.safeParse({ searchDepth: 0 })
        .success,
      false,
    )
    assert.equal(
      persistedAnalysisSidebarSettingsSchema.safeParse({
        blameConfig: { copyMove: 5 },
      }).success,
      false,
    )
  })
})

describe("settings section composition", () => {
  it("round-trips the default sections", () => {
    assert.deepEqual(
      composeAppSettings(defaultAppCredentials, defaultAppPreferences),
      defaultAppSettings,
    )
    assert.deepEqual(splitAppSettings(defaultAppSettings), {
      credentials: defaultAppCredentials,
      preferences: defaultAppPreferences,
    })
  })

  it("round-trips populated sections", () => {
    const credentials: PersistedAppCredentials = {
      ...defaultAppCredentials,
      gitConnections: [
        {
          id: "git-1",
          provider: "github",
          baseUrl: "https://github.com",
          token: "secret",
        },
      ],
      activeGitConnectionId: "git-1",
    }
    const preferences: PersistedAppPreferences = {
      ...defaultAppPreferences,
      activeSurface: {
        kind: "submission",
        path: "/tmp/submission",
        courseId: "course-1",
      },
      recentSubmissionFolders: [
        { path: "/tmp/submission", courseId: "course-1" },
      ],
    }
    assert.deepEqual(
      splitAppSettings(composeAppSettings(credentials, preferences)),
      {
        credentials,
        preferences,
      },
    )
  })
})

describe("recent collection policy", () => {
  it("normalizes, de-duplicates, and limits analysis folders", () => {
    const inputs = [
      "/one/",
      "/one",
      "/two",
      "/three",
      "/four",
      "/five",
      "/six",
      "/seven",
      "/eight",
      "/nine",
    ]
    assert.deepEqual(normalizeRecentAnalysisFolders(inputs), [
      "/one",
      "/two",
      "/three",
      "/four",
      "/five",
      "/six",
      "/seven",
      "/eight",
    ])
    assert.deepEqual(
      normalizeRecentAnalysisFolders(["/tmp/Team", "/tmp/Team "]),
      ["/tmp/Team", "/tmp/Team "],
    )
  })

  it("de-duplicates submission folders by course and normalized path", () => {
    assert.deepEqual(
      normalizeRecentSubmissionFolders([
        { path: "/tmp/submission/", courseId: "course-1" },
        { path: "/tmp/submission", courseId: "course-1" },
        { path: "/tmp/submission", courseId: "course-2" },
        { path: "relative" },
      ]),
      [
        { path: "/tmp/submission", courseId: "course-1" },
        { path: "/tmp/submission", courseId: "course-2" },
      ],
    )
  })

  it("prunes saved submission state outside the recent collection", () => {
    const kept = { path: "/tmp/kept", courseId: "course-1" }
    const removed = { path: "/tmp/removed", courseId: "course-1" }
    const keptKey = submissionSurfaceStateKey(kept)
    const removedKey = submissionSurfaceStateKey(removed)
    assert.notEqual(keptKey, null)
    assert.notEqual(removedKey, null)
    assert.deepEqual(
      pruneSubmissionStateForRecents({
        recentSubmissionFolders: [kept],
        submissionSurfaceStates: {
          [keptKey as string]: { includedFiles: ["src/main.ts"] },
          [removedKey as string]: { includedFiles: null },
        },
      }),
      {
        recentSubmissionFolders: [kept],
        submissionSurfaceStates: {
          [keptKey as string]: { includedFiles: ["src/main.ts"] },
        },
      },
    )
  })
})
