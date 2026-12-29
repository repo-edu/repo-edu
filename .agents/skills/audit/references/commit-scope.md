# Commit-scoped round

`workflow.md` routes here when the invocation names commit references instead of
a plan, judging work no plan covers. This file replaces **Ready gate**,
**Round strategy**, **Coverage**, **Episode settlement** and the plan reads in
**Evidence** of `workflow.md`; follow the rest of `workflow.md` unchanged.
[round-protocol.md](../../../references/round-protocol.md) owns tiers, metadata,
growth-pattern tags and trade pricing;
[round-grammar.md](../../../references/round-grammar.md) owns record bullets.

The round's repo set is the repositories of the parsed commit groups. The phase
arguments keep the group boundary, `repository`, `references`, `startingHead`,
exact current `commits`, `originalCommits` and `shortReferences`.
`originalCommits` passed the first gate and owns the series label; `commits`
advances with landed fixes. Do not re-derive repo boundaries or re-read `HEAD`.
Outside repos may be read as evidence, never as intent.

## Range

Follow the user's original scope exactly; never select, propose or replace it.
The runner resolves ranges, lists or single commits into `originalCommits`
against the captured head and refuses invalid references beforehand.

Verify `originalCommits` is contiguous in first-parent history. Later rounds
audit the exact runner-built `commits` set (originals plus earlier landed
fixes); do not turn it into a span or run a gap check, since intervening commits
are outside scope. The scope is each group's current `commits` and touched files
read at `startingHead`. `references` is the spelling repeated on `Target:`.

## Gate

Check three facts before auditing:

- No file a group touched has uncommitted changes in that repo's working tree.
  The round reads touched files from the tree, so an uncommitted edit there
  would be judged as the range's work. Dirty untouched files do not block. On
  failure, name the repo and dirty touched paths and stop.
- Every current commit in each group is reachable from that repo's `HEAD`.
- No commit in `originalCommits` carries a plan stem. A series label and the
  [try form](../../../../glossaries/audit-round.md#seed-tries) carry no plan
  stem. This holds for a build and its audits even when a plan shares the
  seed's name. Earlier fixes already passed validation. Plan-stem commits
  belong to plan-scoped rounds. Name them, state they are out of scope and
  stop. Continue only on the user's explicit word, leaving named commits out
  of the coverage table while judging their touched files like other read code.

## Baseline

Inspect each commit's complete change against repo requirements and the
substantive intent in its subject and body at `startingHead`, excluding
[completed-commit metadata](../../../references/round-protocol.md#completed-commit-metadata).

Standing sources replace the plan:

- Repo Edu: `CLAUDE.md` of each touched package, `../plan/BOUNDARIES.md`,
  `../plan/GROWTH-PATTERNS.md` and `tools/architecture-check/src/area-model.json`.
- Plan repo: `../plan/CLAUDE.md`, `../plan/.agents/references/planning-rules.md`,
  `../plan/.agents/references/plan-changes.md`,
  `.agents/references/round-protocol.md`, `.agents/references/round-review.md`,
  `.agents/references/implementation-protocol.md`,
  `.agents/references/subject-grammar.md`, `../plan/BOUNDARIES.md`,
  `../plan/GROWTH-PATTERNS.md`, plus `../plan/home/README.md` if `home/` is
  touched (no area model).

Boundaries and user rulings in touched commit bodies are settled: reopen only on
correctness or quality evidence, never taste.

## Coverage

Before drafting findings, build one coverage table across all groups with one
row per commit (commit, changed code, whole-commit disposition), inspecting
every touched file whether named in the commit message or not:

- `holds`: code at `HEAD` delivers the commit's substantive intent.
- `overreached`: the change materially exceeds that intent.
- `short`: the substantive intent is not fully delivered.
- `superseded`: a later commit in the range undid the change.

Prefix each six-character ID with its repo (`repo-edu@c5c651` or `plan@e8128b`).
Close the table with:

`Commit coverage: C/T commits hold; V overreached; N short; R superseded.`

## What this round looks for

Judge shipped code against standing sources and each commit's substantive
intent. Material scope and code defects use the same tiers and tokens.
Behavioural claims matter when exposing a live defect; omitted filenames or old
metadata do not. In Repo Edu, a new tracked source file without a primary area
is a finding under the `CLAUDE.md` source growth gate.

## Pre-existing code

Defects in untouched parts of touched files still land as findings; mark them as
pre-existing in prose so readers can distinguish them from the range's work.

## Report

Follow [Audit reports](../../../references/round-protocol.md#audit-reports). In
place of plan and step evidence, supply each group's references, original
commits, exact current commits and the statement that no plan covers the
original work, plus the commit coverage table. The runner writes judged repos
with each `startingHead`; see
[Round files](../../../../tools/audit-round/CLAUDE.md#round-files) and
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing).

## Record

Write the subject from the tag onward. The hook replaces any opening with
the one the runner supplies so the log ties each record to its target.

- Outside a seed try, records open with `<label>/commit-audit`. See
  `commit-audit-form` in `../plan/CASES.md`.
- In a seed try, records open with `<seed>/try-<n>-build-<i>-audit`. The
  series label still names the round files. See `seed-try-form` in
  `../plan/CASES.md`.

A fix carries the tag, burden mark, severity sequence and kind after the
opening.

Land one record per judged repo with accepted findings and none without (a
both-repo round defers nothing between them), using **Finding metadata** and
[commit record bullets](../../../references/round-grammar.md#commit-record-bullet).

The fix never applies a finding whose correction changes a listed file
(see **Route** under **Doctrine changes** in `../plan/.agents/references/planning-rules.md`).
This round is neither a plan nor a chat. Name the finding in the handoff (for
a chat if wording, for a plan otherwise) and omit it from the record. If all
accepted findings are listed-file, land no record.

A clean round (direct clean or all findings dropped) lands one empty record
with the same opening, the tag and `clean` under the single-placement rule in
[Shared implementation forms](../../../references/implementation-protocol.md#shared-implementation-forms)
(sole judged repo, or Repo Edu when both were judged). Clean records change no
file and never join later audited sets.

## Settlement

A commit target runs as a series under its `commit-` label with no close, plan
episode or `implemented`/`closed` marker. Ordinary `round-commits` targets run
without a trajectory watch; a seed-try build chain runs its own glance and
watch on the build's copy and series records.
