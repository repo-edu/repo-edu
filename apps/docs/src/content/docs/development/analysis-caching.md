---
title: Analysis Execution
description: Current analysis and blame execution behavior, snapshot pinning, and why there is no persistent analysis cache
---

The analysis workflows currently run directly against `GitCommandPort` and `FileSystemPort`. There
is no application-level persistent cache for `analysis.run` or `analysis.blame`.

Persistent analysis and blame caching was removed after measurement showed recomputation was fast
enough on representative student-repo cohorts. Reintroducing a cache would require a measured stress
case and a full correctness plan for key normalization, schema versioning, and invalidation.

## Workflow behavior

`analysis.resolveSnapshotHead` resolves the canonical snapshot OID.
`analysis.readRepositoryAuthors` reads every commit reachable from branches, tags, remote branches,
`HEAD` and that snapshot OID without filters, builds the repository's PersonDB baseline and
computes its SHA-256 checksum. `analysis.run` computes log-based repository statistics from that
fixed OID and baseline. `analysis.blame` computes per-file blame output from the same fixed OID
and looks every line's author up in that baseline, failing if an author is missing.
`analysis.discoverRepos` and `analysis.listFolderFiles` provide the
folder/repository browsing support used by the renderer.

Repository inputs are a strict union:

- Course-relative repository paths require clone-target source data.
- Absolute repository paths run without course data.

The handlers use cooperative cancellation for analysis and blame work. The desktop runtime wires
these handlers; the CLI does not expose the analysis workflows.

## Snapshot Selection and Dates

The renderer resolves a stable Git snapshot before running log or blame workflows:

1. `asOfCommit` wins when provided.
2. Otherwise, `until` reads the commit timestamps reachable from `HEAD` in Git's order and selects
   the first commit whose local calendar day is on or before that date. When no commit qualifies,
   repository `HEAD` is used and dated figures stay empty.
3. Otherwise, repository `HEAD` is used.

`since` and `until` are whole local days on the computer's clock. The app applies both bounds to
the repository-wide and per-file history reads after Git returns them, so Git receives no date
options. `until` stays part of the analysis query key because it still filters commits in the
history of the resolved snapshot commit. Daily activity groups each counted commit under its local
calendar day using the same day calculation, so dated views and the daily activity chart depend on
the computer's time zone.

The resolved OID is an input to `analysis.readRepositoryAuthors`, `analysis.run`, `analysis.blame`
and repository examination identity. Pinning `asOfCommit` fixes the commit history and files being
analysed, though it does not create a persistent cache hit.

## Renderer State

The renderer keeps session state so switching between repositories is cheap for the user:

- React Query holds settled discovery, snapshot-head, repository-authors, analysis and blame
  results for the renderer session. Each explicit run refreshes the snapshot head and the
  repository author list (kept per source and repository path) and includes the author checksum in
  the analysis and blame query keys, reusing kept results when the key is unchanged.
- Author grouping depends on the current repository-wide author list and `.mailmap` (including a
  teacher's configured mailmap file). A new commit on another branch or a changed mailmap changes
  the author list returned by `analysis.readRepositoryAuthors` and therefore its SHA-256 checksum,
  which changes the analysis and blame query keys so a re-run computes fresh figures.
- Per-repository analysis view intent is held in memory while the app session is active.
- Syntax highlighting and comment-line classification use component-local `WeakMap` memoisation
  keyed by current blame objects.
- Sidebar preferences, display mode, sort mode, blame options and analysis concurrency are
  persisted in app settings.

Some external inputs stay outside the renderer query key and can change figures or line
authorship without invalidating kept session results until the app restarts:

- Git's comparison settings (such as `diff.algorithm` and `diff.indentHeuristic`), rename search
  limit (`diff.renameLimit`) and binary-file settings or drivers (such as `core.bigFileThreshold`
  and `diff.<driver>.binary`).
- File attribute rules outside the analysed commit: personal (`core.attributesFile`), private
  repository (`.git/info/attributes`) and system attribute files.
- Repository graft files (`.git/info/grafts`) and the remaining checked-out `.gitmodules`
  submodule case (`ignore = all` on a followed file that replaced a submodule).
- The computer's time zone, which determines local calendar days for `since`, `until` and daily
  activity.

These are renderer conveniences, not persistent workflow result caches. Closing the app drops the
in-memory query data.

## Related Storage

The desktop app does keep a SQLite-backed examination archive at
`{storageRoot}/examinations/archive.db`. That archive stores LLM-generated examination records and
is separate from analysis execution. It is not used to memoize `analysis.run` or `analysis.blame`.

## Implementation Pointers

- `packages/application/src/analysis-workflows/analysis-handler.ts` — `analysis.run`
- `packages/application/src/analysis-workflows/repository-authors-handler.ts` —
  `analysis.readRepositoryAuthors`
- `packages/application/src/analysis-workflows/blame-handler.ts` — `analysis.blame`
- `packages/application/src/analysis-workflows/snapshot-engine.ts` — snapshot resolution
- `packages/application/src/analysis-workflows/CLAUDE.md` — cache reintroduction policy
