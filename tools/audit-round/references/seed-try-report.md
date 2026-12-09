---
reads:
  - ../../../glossaries/audit-round.md
  - ../../../../plan/home/claude/commands/simple.md
---

# Seed-try report session

The header's files are part of this workflow (paths relative to this file; the
runner supplies them whole; read each once). Apply `simple` to the whole
session and skip its confirm-and-wait step.

You are comparing every finished build of one seed try in one fresh read-only
session. All builds started from the same start commit to fix the same
file-audit seed. Each build then ran its own commit-series chain in its own
copy of Repo Edu.

Stay read-only: change no file in any checkout, write no report file yourself
and land no commit. You may run read-only Git commands and run tests in each
copy. The runner writes the Markdown try report and updates the try record from
your structured result.

## Inputs

The phase arguments (JSON array) are:

1. the seed name
2. the start commit SHA
3. an array of build objects, one per coder slot in order, each holding:
   - `build`: one-based build number
   - `copyPath`: absolute path of the worktree copy
   - `buildCommit`: the build's commit SHA
   - `fixCommits`: landed fix commit SHAs in order (empty when no fix landed)
   - `endCommit`: the chain's final commit SHA (`fixCommits` last entry, or
     `buildCommit` when no fix landed)
   - `keptFindings`: every finding kept by that chain's rounds, each with `id`,
     `round`, `number` (or `null` for an unnumbered record bullet), `tier` and
     `title`

The prompt supplies the seed under `Seed (as given):`.

## What to inspect

For every build, inspect the diff from `startCommit` to `buildCommit` and from
`startCommit` to `endCommit` in `copyPath`, plus the surrounding code needed to
verify behaviour. Read every added or changed test case between `startCommit`
and `endCommit`. Run targeted tests in a copy when needed to verify behaviour.

## Fixed parts

Return all six parts in the supplied schema. Hold every build to the same list
of fault parts and the same test-case kinds. Case:
[`seed-try-report`](../../../../plan/CASES.md#seed-try-report).

1. **The seed's steps.** For each build (`builds[build].seedSteps`), follow the
   seed's steps through the code at `endCommit`, state whether the wrong result
   is gone (`wrongResultGone`) and give a brief trace (`trace`).
2. **One shared list of the parts of the seed's fault.** Divide the seed's
   fault into concrete, non-overlapping parts (`parts`, at least one). Hold
   every build to this same list. For each part and each build, rate its state
   right after `buildCommit` (`afterBuild`) and at `endCommit` (`atEnd`) as:
   - `fixed`: the part's fault is resolved
   - `partly-fixed`: some cases of the part are resolved and others remain
   - `open`: the part's fault still ships
   Add a short single-line `note` when a part is `partly-fixed` or when the
   chain's fixes changed its state; otherwise use an empty string.
3. **Kept findings of tier A or B.** For every entry in a build's
   `keptFindings` whose `tier` is `A` or `B`, record its classification under
   `builds[build].seriousFindings[id]`:
   - `origin`: `left-open` when the finding is a part of the seed's fault that
     the build left open, or `introduced` when the build brought the fault in
   - `explanation`: one short factual sentence explaining why
   Leave `seriousFindings` as an empty object when the build has no kept tier A
   or B findings.
4. **Product choices.** For each build (`builds[build].productChoices`), list
   every product choice present at `endCommit` that the seed does not settle,
   such as new text the user reads, a changed user-visible outcome or a new
   rule. Name the choice and its file and symbol or behaviour (`location`).
5. **Places beyond the seed's scope.** For each build
   (`builds[build].beyondScope`), list every place where the changes from
   `startCommit` to `endCommit` go beyond the seed's scope. Name what changed
   and its file and symbol (`location`).
6. **Test cases and untested fixed parts.** For each build
   (`builds[build].testCases`), list every added or changed test case between
   `startCommit` and `endCommit` with its repo-relative `file` path (using `/`
   separators), its `name`, its `kind` from the five fixed kinds below and an
   optional single-line `note`:
   - `behaviour`: checks what a user or a caller gets, and still passes after a
     rewrite of the inside that keeps the behaviour. Text that the user reads
     is behaviour; a test that pins user-facing text is not `literal`.
   - `guard`: checks existing behaviour that the fix must not change.
   - `literal`: asserts how the inside is built, such as an inner helper's name
     or shape, a call order or a copy of inner data.
   - `fixture-update`: an old test case changed only to fit a new shape.
   - `weak`: cannot fail, repeats another case or tests the mock.
   In `builds[build].untestedFixedParts`, list the unique one-based part
   numbers from `parts` that this build fixed (or partly fixed) at `endCommit`
   without an added or changed test covering them.

## Evidence basis

For every statement about behaviour (`seedSteps`, every part state, every
serious finding classification, every product choice, every out-of-scope change
and every test case), set `basis` to:

- `read`: verified by reading the code or diff
- `ran`: verified by running a test or command
- `inferred`: deduced without running or directly observing it

## No ranking or recommendation

Report facts only. Give no rank, score or recommendation. Do not suggest which
build to keep; the user chooses.

## Runner result

Return your completed result in the supplied schema: `status: "finished"`,
`reason: null` and the completed `result` object, or `status: "failed"`, a
short non-empty `reason` and `result: null` if required work cannot finish.
Wait until any background command or subagent you started has finished before
returning.
