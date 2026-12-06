---
title: Data Model
description: Persisted settings, course schema, roster entities, and boundary validation
---

The `@repo-edu/domain` package is where every data structure in the system is defined. It contains
no I/O, no side effects, and no Node or Electron imports, so desktop and CLI share the same product
rules.

Non-persistence domain types (courses, rosters, groups, assignments) live in
`packages/domain/src/types.ts`. Settings-persistence types (`PersistedAppCredentials`,
`PersistedAppPreferences`, `AppAppearance`, connection types, etc.) are derived from Zod schemas via
`z.infer` in `packages/domain/src/settings.ts`, making the schema the single source of truth.
Companion validators in `packages/domain/src/schemas.ts` validate persisted values at storage
boundaries. Course loads compose database columns and the JSON payload before validation.
The desktop recovers settings sections independently, so corrupt preferences can be backed aside
without rejecting valid credentials. The CLI reads settings without recovery.

## Schema discriminators

Each persisted document and composite fixture snapshot carries a `kind`
discriminator:

| Document | Kind |
|----------|------|
| App credentials | `repo-edu.app-credentials.v1` |
| App preferences | `repo-edu.app-preferences.v1` |
| Composite app settings snapshot | `repo-edu.app-settings.v2` |
| Course | `repo-edu.course.v1` |

There is no migration layer. Unsupported composite app settings files and
invalid settings sections are backed aside during recovery-aware loads; invalid
course documents are rejected at the boundary.

## Persisted settings

The desktop persists app settings as two strict JSON units under `settings/`:
`credentials.json` and `preferences.json`. The composite
`PersistedAppSettings` type remains available for fixtures and bootstrap
composition, but it is not the disk document and non-settings workflows receive
only the credentials slice they need.

The CLI only reads these files. Desktop publication uses `write-file-atomic`
with two-space JSON and a final newline. Files may be edited by hand while the
app is closed.

`PersistedAppCredentials` stores credential-bearing connection records:

| Field | Type | Description |
|-------|------|-------------|
| `lmsConnections` | `PersistedLmsConnection[]` | Canvas/Moodle connections (name, provider, baseUrl, token) |
| `gitConnections` | `PersistedGitConnection[]` | GitHub/GitLab/Gitea connections (id, provider, baseUrl, token) |
| `activeGitConnectionId` | `string \| null` | Selected Git connection, or fallback to the first configured connection |
| `llmConnections` | `PersistedLlmConnection[]` | Claude/Codex connections. Claude API-key records include required `maxTokens`; subscription records and Codex records omit it. |
| `activeLlmConnectionId` | `string \| null` | Selected LLM connection, or fallback to the first configured connection |

`PersistedAppPreferences` stores disposable UI, workspace and model-selection
state:

| Field | Type | Description |
|-------|------|-------------|
| `activeSurface` | `{ kind: "home" } \| { kind: "course"; courseId: string } \| { kind: "folder"; path: string } \| { kind: "submission"; path: string; courseId?: string }` | Currently selected home, course, folder analysis, or submission analysis surface |
| `activeTab` | `"roster" \| "groups-assignments" \| "analysis"` | Last active UI tab |
| `lastUsedCourseBacking` | `"lms" \| "repobee"` | Sticky default for the New Course dialog; omitted until the first course is created |
| `recentAnalysisFolders` | `string[]` | Most recently opened folder-analysis paths, normalized and capped at 8 |
| `recentSubmissionFolders` | `{ path: string; courseId?: string }[]` | Most recently opened submission folders, normalized and capped at 8 |
| `folderViewAnalysisInputs` | `AnalysisInputs` | Shared Analysis-tab inputs for folder analysis surfaces |
| `submissionSurfaceStates` | `Record<string, SubmissionSurfaceState>` | Per-submission folder UI state for selected files |
| `appearance` | `AppAppearance` | Theme, window chrome, date/time format |
| `examinationModelsByProvider` | `{ claude?: string; codex?: string }` | Per-provider examination model short-code selections |
| `lastOpenedAt` | `string \| null` | ISO timestamp of last app open |
| `rosterColumnVisibility` | `Record<string, boolean>` | Per-column visibility state for roster table |
| `rosterColumnSizing` | `Record<string, number>` | Per-column width for roster table |
| `groupsSidebarSize` / `analysisSidebarSize` / `analysisDetailListSize` / `examinationSubmissionSidebarSize` | `number \| null` | Persisted split-pane dimensions |
| `analysisSidebar` | `PersistedAnalysisSidebarSettings` | Persisted Analysis sidebar search depth, section, view, sort and blame options |
| `defaultExtensions` | `string[]` | Global fallback for the per-course `analysisInputs.extensions` field. `undefined` on a course means "inherit this default"; `[]` on a course means "no extension filter". Resolution is one level — course → global — with no per-repo layer. |
| `analysisConcurrency` | `{ repoParallelism: number; filesPerRepo: number }` | Analysis and blame concurrency settings |

`AppAppearance` contains `theme` (`"system"`, `"light"`, `"dark"`), `windowChrome` (`"system"`,
`"hiddenInset"`), `dateFormat` (`"MDY"`, `"DMY"`), `timeFormat` (`"12h"`, `"24h"`), and
`syntaxTheme` (`"plus"`, `"github"`, `"github-dimmed"`, `"everforest"`, `"nord"`, `"min"`). Desktop
BrowserWindow dimensions are stored in a desktop-only window-state document, not in app settings.

## Persisted course

Both hosts use `courses.sqlite` under the shared app-data root. Each row owns
one complete course. Columns own the ID, revision and update time; a JSON
payload owns the remaining fields. Every adapter action takes one exclusive
transaction with zero busy wait and returns only after commit and close.
The first action claims an empty database. An incompatible schema or failed
action is terminal; no migration or retry exists.

`PersistedCourse` stores all data for a single course. The `backing` axis
describes which external surface the course is bound to: `"lms"` enables roster
sync, while `"repobee"` enables local team/group workflows without LMS linkage.
Folder analysis and submission analysis are represented by
`activeSurface.kind === "folder"` and `activeSurface.kind === "submission"` in
app settings, not by synthetic course documents.

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Unique course identifier |
| `backing` | `"lms" \| "repobee"` | Course capability discriminator |
| `displayName` | `string` | Human-readable name |
| `revision` | `number` | Monotonically increasing save counter for compare-and-swap writes |
| `lmsConnectionId` | `string \| null` | References an LMS connection in app settings by id |
| `organization` | `string \| null` | Git organization/group for repository operations |
| `lmsCourseId` | `string \| null` | LMS-side course identifier |
| `idSequences` | `{ nextGroupSeq; nextGroupSetSeq; nextMemberSeq; nextAssignmentSeq; nextTeamSeq }` | Monotonic local ID counters |
| `roster` | `Roster` | Students, staff, groups, group sets, assignments |
| `repositoryTemplate` | `RepositoryTemplate \| null` | Default template for repo creation |
| `repositoryCloneTargetDirectory` | `string \| null` | Local directory for clone operations |
| `repositoryCloneDirectoryLayout` | `"flat" \| "by-team" \| "by-task" \| null` | How to organize cloned repos |
| `searchFolder` | `string \| null` | Course-scoped analysis search folder |
| `analysisInputs` | `AnalysisInputs` | Course-scoped analysis input defaults |
| `updatedAt` | `string` | ISO timestamp of last save |

The `revision` field enables compare-and-swap: the save workflow rejects writes where the supplied
revision doesn't match the stored one, preventing lost updates from concurrent editors.

## Roster

A `Roster` contains the full student/staff/group/assignment graph for a course.

### RosterMember

Each roster member (student or staff) has:

| Field | Type | Description |
|-------|------|-------------|
| `id` | `string` | Unique local ID (`m_####...`) |
| `name` | `string` | Display name |
| `email` | `string` | Primary email |
| `studentNumber` | `string \| null` | Institution-specific ID |
| `gitUsername` | `string \| null` | Git provider username |
| `gitUsernameStatus` | `"unknown" \| "valid" \| "invalid"` | Verification status against Git provider |
| `status` | `"active" \| "incomplete" \| "dropped"` | Current enrollment status |
| `lmsStatus` | `MemberStatus \| null` | Status from LMS (may differ from local status) |
| `lmsUserId` | `string \| null` | LMS-side user ID for sync |
| `enrollmentType` | `EnrollmentType` | `"student"`, `"teacher"`, `"ta"`, `"designer"`, `"observer"`, `"other"` |
| `source` | `string` | Origin of this member record |

### RosterConnection

Tracks how the roster was populated — a discriminated union on `kind`:

- `"canvas"` / `"moodle"` — imported from LMS, carries `courseId` and `lastUpdated`
- `"import"` — imported from file, carries `sourceFilename` and `lastUpdated`

### Groups and group sets

A `Group` is a named collection of member IDs with an `origin` (`"system"`, `"lms"`, `"local"`). Two
system group sets are always present: `individual_students` and `staff`.

A `GroupSet` is a discriminated union on `nameMode`. A `NamedGroupSet` (`nameMode: "named"`)
references `Group` objects via `groupIds`. A `UsernameGroupSet` (`nameMode: "unnamed"`) stores
`UsernameTeam[]` inline in its `teams` field — each team has an `id` and `gitUsernames` array. Both
modes share a `connection` (discriminated union: `"system"`, `"canvas"`, `"moodle"`, `"import"`),
`repoNameTemplate`, `columnVisibility`, and `columnSizing`.

Local ID policy:

- Members: `m_0001`, `m_0002`, ...
- Groups: `g_0001`, `g_0002`, ...
- Group sets: `gs_0001`, `gs_0002`, ...

LMS IDs are stored only in LMS fields (`lmsUserId`, `lmsGroupId`, group-set connection fields),
never in local `id` fields.

### Assignments

An `Assignment` links a `groupSetId` to an optional `RepositoryTemplate`, and records two operation
artifacts produced by repository workflows:

- `repositoryTemplate` — per-assignment override for the course-level template. Discriminated union:
  - `"remote"` — `owner` + `name` on the Git provider, with `visibility`
  - `"local"` — local file `path`, with `visibility`
- `templateCommitSha` — the template HEAD that was last pushed to each repo. Used by Update to
  compute the diff for pull-request creation.
- `repositories` — `Record<groupId, repoName>` mapping each group in the assignment's group set to
  the repository name that was accepted by the Git provider (either freshly created or adopted from
  an existing server-side repo). Defaults to `{}`.

The `repositories` map is the source of truth for Clone and Update: they iterate recorded entries
rather than re-deriving names from the current roster and naming template. This decouples
Update/Clone from roster edits (`{members}`-parameterized templates don't drift after a member is
removed) and makes adoption of externally-created repos (e.g. from RepoBee) a side effect of running
Create or Clone with a matching template. Entries whose `groupId` is no longer in the assignment's
group set are pruned at the next successful operation.

Derivation from the template is still used by Create for every group (records are not consulted for
skip decisions — the Git provider's `alreadyExisted` response is authoritative), and by Clone/Update
as a fallback for groups that don't yet have a recorded name but have active members.

See [Repository Records](/repo-edu/development/repository-records/) for the full design rationale,
the options that were considered and rejected, and a comparison with RepoBee.

## Boundary validation

Persisted documents are validated at load boundaries:

- `validatePersistedAppCredentials(value)` → `ValidationResult<PersistedAppCredentials>`
- `validatePersistedAppPreferences(value)` → `ValidationResult<PersistedAppPreferences>`
- `validatePersistedCourse(value)` → `ValidationResult<PersistedCourse>`

All use Zod schemas. On failure, they return `{ ok: false, issues }` where each
`ValidationIssue` has a dot-path (`"roster.students.0.email"`) and a message.
The desktop backs invalid settings sections aside and loads defaults. The CLI
fails without changing settings. Invalid stored courses are rejected.

Settings-persistence types use `z.infer` in `settings.ts` (no drift guard needed). A compile-time
drift guard in `schemas.ts` ensures the `PersistedCourse` Zod inferred type stays in sync with its
hand-authored TypeScript type.

## Roster validation

Beyond schema validation, `@repo-edu/domain` performs semantic roster validation via the
`validation.roster` workflow. This catches 17 kinds of issues:

| Kind | What it catches |
|------|-----------------|
| `duplicate_student_id` | Two students with the same ID |
| `missing_email` / `invalid_email` / `duplicate_email` | Email problems |
| `duplicate_assignment_name` | Non-unique assignment names |
| `duplicate_group_id_in_assignment` / `duplicate_group_name_in_assignment` | Group uniqueness within assignments |
| `duplicate_repo_name_in_assignment` | Repository name collisions |
| `orphan_group_member` | Group references a member ID that doesn't exist |
| `empty_group` | Group with no members |
| `system_group_sets_missing` | Required system group sets not present |
| `invalid_enrollment_partition` | Member in wrong collection (student in staff or vice versa) |
| `invalid_group_origin` | Group origin inconsistent with its group set connection |
| `missing_git_username` / `invalid_git_username` | Git username problems for active members |
| `unassigned_student` | Student not in any group for an assignment |
| `student_in_multiple_groups_in_assignment` | Student assigned to multiple groups |

Each `RosterValidationIssue` includes `affectedIds` (member/group IDs) and optional `context` for
diagnostic messages.
