# CLAUDE.md

This is the sweep tool (`@repo-edu/sweep`). It drives file-growth triage over
repo-edu source: it surfaces the biggest source file not yet judged at its
current content, then records a verdict so that file stays quiet until it
changes. It runs via `pnpm sweep` from the workspace root, which is
`node --import tsx tools/sweep/src/main.ts`. The `/sweep` and `/refactor` skills are the
intended callers; the CLI is their backend.

## Vocabulary

These terms belong to the sweep tool alone.

- **flag verdict**: a judgement that a source file is worth refactoring,
  recorded with a required reason. It stays in the refactor backlog until the
  refactor is done or a plan that took it over closes.
- **judged content**: a file's exact bytes at the moment a verdict was
  recorded, identified by content hash and path together. A file whose current
  content is judged stays quiet; any edit makes it unjudged and surfaces it
  again.
- **ok verdict**: a judgement that a source file is not worth splitting. It is
  kept only on this machine and silences that exact content until the file
  changes.
- **refactor backlog**: the committed list of outstanding flag verdicts, at
  most one per file, biggest first. It records which files still wait for a
  refactor, not the history of judgements.

## Commands

`src/main.ts` is a Commander program with five subcommands:

- `next` (default): print the biggest source file with no verdict at its
  current content, as `path<TAB>lines`, or `clean:` when every file is judged.
- `ok <path>`: record an ok verdict ("not worth splitting") for the file at its
  current content.
- `flag <path> --reason <why>`: record a flag verdict ("worth refactoring") with
  a required reason.
- `queue`: print the refactor backlog biggest first. Each entry shows
  `path (<line count> lines)` followed by its indented reason, with a blank
  line between entries.
- `done <path>`: drop every backlog entry for a path. It does not check the
  source inventory, so a deleted or renamed file can still be cleared.
- `done --plan <stem>`: drop every row whose reason is exactly
  `planned in <stem>` from the working backlog. It first stages the same
  deletion against the `HEAD` backlog without staging any other working backlog
  change, so a failed staging leaves the working backlog unchanged. It then
  reports the dropped paths and whether a committed row was deleted.

The path argument and `--plan` exclude each other. A plan stem is its filename
without `.md` or `-widen`; the reason stays valid when a widening plan settles.

## State files

`src/sweep-store.ts` owns two tab-separated files with different lifetimes.
Both stay out of the source inventory.

- `tools/sweep/skip-cache.tsv` holds ok verdicts, one row per `hash<TAB>path`.
  It is gitignored because it churns on every edit and costs only machine time
  to rebuild.
- `tools/sweep/refactor-backlog.tsv` holds flag verdicts, one row per
  `lines<TAB>path<TAB>reason<TAB>hash`. It is committed in Repo Edu because its
  reasons are durable work. The line count and hash capture the file at flag
  time; `queue` reports its current line count.

Either file may be absent before its first verdict; a missing file reads as an
empty list. The skip cache is append-only, one new row per ok verdict. The
backlog holds one row per path and is rewritten whole on every flag and done,
in canonical order: flagged line count descending, path as tie-break. One set
of outstanding flags therefore produces one byte-identical file, so its diffs
show only real backlog changes.

## Verdict keying

Every entry is keyed on the pair `(content hash, path)`, where the hash is the
git blob hash of the working-tree bytes (`src/git-hash.ts`, one
`git hash-object --stdin-paths` process). The hash is the file's content
identity: it changes the moment the bytes change.

`findNextCandidate` treats both stores as "judged": a file is skipped when its
current `(hash, path)` appears in either file. So editing a judged file changes
its hash and re-surfaces it for a fresh judgment. An ok verdict does not hide a
file forever; it silences that exact content.

The backlog tracks a file's outstanding refactor, not each judgment event: a
re-flag supersedes the path's prior row at write time (`recordFlag`), so the
stored file never holds two rows for one path.

A route to a plan records the reason as `planned in <stem>`. Loop-close uses
that exact reason through `done --plan`, so the sweep tool remains the backlog's
only writer.

## Source inventory

Sweep does not define its own file list. It imports `readSourceInventory`,
`ROOT`, `normalizeRepoPath` and `countRepoFileLines` from the
architecture-check tool, so sweep and the architecture check agree exactly on
what counts as a tracked source file and how lines are counted. Ranking is by
line count descending, ties broken by path.

## Conventions

- Treat the two `.tsv` files as machine-owned. The skills write them through
  the CLI; do not hand-edit them.
- The `.tsv` extension is deliberate, so editor TSV tooling renders the columns.
- A flag with an empty reason is rejected; `ok` takes no reason.
- The tool shares architecture-check's inventory by direct source import. A
  change to what that tool counts as a source file changes what sweep surfaces.
