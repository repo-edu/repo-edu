# CLAUDE.md

Read [`glossaries/analysis.md`](../../glossaries/analysis.md) before working in this package.

This package contains pure domain types and rules (`@repo-edu/domain`).

## Vocabulary

This term belongs to the domain package alone. It builds on **person database**
from the analysis glossary.

- **identity bridge**: the read-only match from the persons of a person database
  to the members of a course roster. It matches by email first and by normalised name
  second, and reports each match's confidence and every person and member left unmatched.

## Responsibility

`@repo-edu/domain` is side-effect free and host-agnostic. It defines:

- canonical persisted settings section/course/roster/group/assignment types
- `PersistedCourse` as the single persisted course document type; `backing: "lms" | "repobee"`
  controls LMS-backed and RepoBee-backed courses, while folder analysis lives in app preferences
  active-surface state
- course capability helpers (`courseHasRoster`, `courseHasGroups`, `courseSupportsLms`,
  `courseSupportsRepoBeeGroups`) derived from `backing`
- zod validation for boundary payloads
- central ID allocator (`id-allocator.ts`): counter-based local IDs (`g_`, `gs_`, `m_`, `a_`, `ut_`)
  from monotonic `IdSequences`
- roster normalization, validation, reconciliation (`roster-reconciliation.ts`:
  `reconcileRosterFromGitUsernames` for RepoBee import) and LMS-side merge (`roster-lms-merge.ts`)
- system group-set maintenance
- discriminated `GroupSet` union (`NamedGroupSet` / `UsernameGroupSet`) on `nameMode`
- group-set import/export semantics (CSV → named sets, RepoBee → unnamed sets via
  `GroupSetImportFormat`)
- named pattern-matching contracts for repository discovery, analysis filters and group selection
- configured connection records, provider value sets, provider presentation and active selection
  (`connection.ts`)
- repository-provider namespace terminology and pasted-path normalization
  (`repository-namespace.ts`)
- active tab, surface and submission-recent identity (`active-surface.ts`)
- persisted app settings sections (`settings.ts`): credentials and preferences field membership,
  defaults, recent collection policy, appearance, layout, model preferences and section composition
- repository planning and collision semantics
- git analysis primitives (`src/analysis/`):
  - `types.ts` — `AnalysisConfig`, `AnalysisBlameConfig`, `AnalysisResult`, `BlameResult`,
    `PersonDbSnapshot`, `AuthorStats`, `FileStats`, `SupportedLanguage`
  - `schemas.ts` — Zod validation for `AnalysisConfig`/`AnalysisBlameConfig` with cross-field
    checks, normalization, and clamping
  - `local-day.ts` — local calendar day conversion (`Date`), strict `YYYY-MM-DD` parsing,
    numeric comparison and formatting shared by schemas, commit filtering, Until lookup and daily
    activity
  - `person-merge.ts` — union-find identity merging (email OR normalized name), canonical selection
    by commit count
  - `person-db.ts` — stable PersonDB model with deterministic ids, `createPersonDbFromLog()` and
    `lookupPerson()`
  - `identity-bridge.ts` — read-only git-author-to-roster-member matching (`exact-email` |
    `fuzzy-name` | `unmatched`)
  - `comment-detector.ts` — language-aware full-line comment classification for blame filtering

## Rules

- No filesystem/network/process/UI imports.
- No Electron/CLI/runtime assumptions.
- Keep functions deterministic and pure for easy cross-surface reuse.
- Add or update invariant tests when behavior changes.
