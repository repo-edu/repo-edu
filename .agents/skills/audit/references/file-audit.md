---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - ../../../references/implementation-protocol.md
  - ../../../../../plan/GROWTH-PATTERNS.md
  - ../../../../../plan/BOUNDARIES.md
---

# File audit workflow

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

You are auditing one standing source file of the Repo Edu codebase as it stands
today. This is a read-only phase: change no file, run no command that writes,
commit nothing and start no dev server, build or test run.

[round-protocol.md](../../../references/round-protocol.md) owns implementation
tiers, ratings, what a round raises, finding explanations, metadata,
growth-pattern tags, history reads, audit reports and runner results.
[implementation-protocol.md](../../../references/implementation-protocol.md) owns
implementation record rules.
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing) owns
target resolution and argument order. A file target has no plan, no ready gate,
no coverage table, no deferral and no watch.

## Read first

1. Repo Edu's root `CLAUDE.md`.
2. Every `CLAUDE.md` on the path from the repo root down to the file's folder,
   plus every glossary, ownership table and reference those files tell you to
   read for this file.
3. The file itself, whole, every line.
4. Any stored seeds the runner supplied for this file.

## What to look for

Look for serious faults of implementation tier A or B as the code stands today.
Any kind of fault counts. Press in two places:

1. **Promises.** Take each documented rule that names this file's job, and each
   promise the file's own comments, types and names make. Look for a path on
   which a promise does not hold.
2. **Least used paths.** Check an error, a cancel or abort, a late async answer,
   a second way in and an empty or odd input.

These fault kinds are an open aid, not a closed list and not a bar:

1. Two places hold or work out the same fact, and steps exist after which they
   differ.
2. A guard that one path goes around.
3. A late answer that lands on newer state.
4. A failure that is hidden or shown as success.
5. A handle, process, lock or listener that one way out does not release.
6. Data that is dropped or changed between memory and disk.

## How to read

- The file is where you start, not where you stop. Follow state and calls into
  the files it imports and the files that import it, as far as you need to prove
  a finding or rule one out. A fault you meet on that way in another file gets
  the same bar and the same report.
- Do not hunt in other files for faults that this file does not lead to. Each of
  those files gets its own read.
- Do not read `../plan/active`, `../plan-evidence` or the state files under
  `tools/sweep/`. The stored seeds the runner supplies are the one exception.
  Git history and `../plan/archive` serve the settled-design check below only,
  under **History reads**; do not hunt in them.
- Do not report style, naming, wording, file size, missing tests or a file that
  holds more than one job (that is the split's question).
- "No finding" is a full and welcome answer. Do not strain, and do not lower the
  bar to have something to report.

## The bar

1. Report a finding only at tier A or B under **Implementation tiers** in
   `round-protocol.md`. Grade by the wrong behaviour that ships, not by how
   untidy the code is. Leave out a design that ships the right behaviour today
   and only costs rework.
2. Name each finding's trigger as numbered steps and the concrete wrong outcome:
   what the user sees, or what the program does with a wrong value. Follow
   **Finding explanations** in `round-protocol.md`.
3. Drop a finding in three cases:
   1. Its trace ships the same behaviour.
   2. Its cell in **What a round raises** in `round-protocol.md` says "not
      raised". State reach, rarity and harm with the protocol's words.
   3. Its outcome is accepted by a governing boundary in `../plan/BOUNDARIES.md`.
      Code that crosses a current boundary is a finding when raised, and no
      correction may cross a boundary.
4. Before reporting a finding, check whether a shipped plan settled the design.
   Search `../plan/archive` for the files and names the finding involves and
   read the decisions of each plan that covers them. You may also read `git log`
   for those files. Drop the finding when a shipped decision settles the design
   and the code still follows it. Case:
   [`file-audit-shipped-plans`](../../../../../plan/CASES.md#file-audit-shipped-plans).
5. Ground every finding in the code. Name each place by file and line. Say for
   each statement about behaviour whether you read it from the code or inferred
   it.
6. Do not report a finding that repeats a stored seed the runner supplied for
   this file.

## Whether a finding needs a plan

For each finding, answer once whether fixing it needs a plan, with one sentence
of reason. That answer decides: no vetter, rebuttal, fix or later audit asks
again. Only a file audit asks this question.

1. **Needs a plan.** The correction changes which part owns state or what other
   files call, pass or read (the redesign line of
   [Name the cure](../../design/references/workflow.md#name-the-cure)), or it
   changes a listed file in
   [listed-files.json](../../../../tools/audit-round/src/listed-files.json)
   ([Doctrine changes](../../../../../plan/.agents/references/planning-rules.md#doctrine-changes)).
2. **Needs no plan.** Any other correction.

A finding that needs no plan carries its correction, its complexity rating under
**Reach and complexity** and any trade explanation **Finding explanations**
requires, as every implementation finding does.

A finding that needs a plan names no correction. Instead it carries three seed
fields, which the vetter checks with the finding:

1. **Name.** Names the problem area and never the fix, following
   [Prior attempts](../../../../../plan/.agents/references/planning-rules.md#prior-attempts).
2. **Scope.** The part of the code the plan would own, following
   [Shape](../../watch/references/workflow.md#shape). A seed designs nothing and
   holds no done-test.
3. **Files.** The repo-relative paths of every file the finding names, matching
   the files of its `file:line` places.

Case: [`file-audit-seed`](../../../../../plan/CASES.md#file-audit-seed).

## Audit report

Return the audit in the supplied schema under **Audit reports** and **Runner
result** in `round-protocol.md`.

In the report's opening, list every issue you met while looking for tier A and B
findings and dropped. Give each one line with a short title and the reason:
`tier C`, `tier D`, `same behaviour`, `not raised`, `accepted by boundary` or
`settled by <plan name>`. Do not hunt for these; list only what you met. The
runner leaves this list out of the file's record. Case:
[`file-audit-dropped-list`](../../../../../plan/CASES.md#file-audit-dropped-list).

Use **Finding metadata** for each finding's Repo Edu area and optional cover
areas from `tools/architecture-check/src/area-model.json` (no plan deferrals)
and its growth-pattern and rating tokens. In each finding's evidence, state:

1. Why the finding holds its tier, A or B.
2. The broken promise: quote the rule with its file and heading, or state the
   invariant in one sentence.
3. Each place as `file:line`.
4. The numbered trigger steps and the concrete wrong outcome.
5. The archived plans or commits checked for the finding and what they say.
6. What you read from the code and what you inferred.

For a finding that needs no plan, put the correction, its burden account and any
required trade explanation in the schema's `correction` field instead of
`evidence`.

When no finding passes the bar, return an empty findings list. That ends this
report without vet or rebuttal; the round ends without a fix and lands no
commit in Repo Edu only when every auditor's report is empty.

## Vet

The implementation vet workflow routes file targets here. Follow that workflow's
three axes against the current code, with these file-target rules:

1. A file target has no plan, no coverage table and no deferrals.
2. Never ask again whether a finding needs a plan, and never change that answer.
   You cannot turn a seed into a fix or a fix into a seed.
3. For a finding that needs a plan, check its three seed fields (name, scope and
   files) with the finding. Verify the name names the problem area and not a
   fix, the scope names the owned code without designing and the files list
   matches the finding's named places.
4. Drop a finding that repeats a stored seed supplied for this file.
5. Keep a finding you grade down to tier C or D in the round with that tier, as
   on every other target. Do not drop it solely for falling below the auditor's
   tier A and B bar.
6. For a finding that needs no plan, cut back a correction that goes past what
   the fault needs under axis 3, as on every other target.

## Fix

The implementation fix workflow routes file targets here. Follow that workflow's
grounding, verification and runner-result rules against current Repo Edu code,
with these file-target rules:

1. A file target has no plan and no deferrals. When a merge report is supplied,
   work from its merged list and use its merged entry numbers in commit bullets
   and returned seeds; otherwise work from the single audit report and its
   finding numbers. Ground every finding against the named files at `HEAD`,
   their covering tests and each touched package's `CLAUDE.md`.
2. Apply only the kept findings that need no plan. Leave every kept finding that
   needs a plan untouched in the code. When you finish, return `seeds` with one
   entry for each uncited finding or merged entry that needs a plan, plus any
   uncited finding or merged entry turned into a seed by a user choice (such as
   a merged entry whose joined findings gave two plan answers) or by a ruling
   under item 4. Return `seeds: null` when you do not finish. Each entry names
   the finding or merged entry number and either `outcome: "dropped"` with
   `seed: null` or `outcome: "seed"` with `{ tier, name, scope, files }` as kept
   vet revisions, winners and user choices left it. When a merged entry carried
   a no-plan correction and a user choice stores it as a seed, write `name`,
   `scope` and `files` under
   [Whether a finding needs a plan](#whether-a-finding-needs-a-plan). The runner
   stores each kept seed in the file's record. The fix workflow's rule to apply
   a structural change in full does not reach a finding that needs a plan.
3. Never apply a finding whose correction changes a listed file in
   [listed-files.json](../../../../tools/audit-round/src/listed-files.json)
   ([Doctrine changes](../../../../../plan/.agents/references/planning-rules.md#doctrine-changes)
   **Route**).
4. If working on a finding marked as needing no plan shows its correction needs
   a plan after all (it changes state ownership, what other files call, pass or
   read, or a listed file), stop and write a ruling under
   [Writing a ruling](../../fix/references/ruling.md) instead of applying it.
   When the ruling decides the finding needs a plan and should be stored as a
   seed, leave the code untouched and return that finding in `seeds` with
   `outcome: "seed"` and `{ tier, name, scope, files }`, following
   [Whether a finding needs a plan](#whether-a-finding-needs-a-plan) for `name`,
   `scope` and `files`.
5. Every fix commit uses the `file-audit` form (`<label>/file-audit` plus tag,
   burden mark, severity sequence and kind). Write from the tag onward (such as
   `abx growth-none fix(pkg-domain): ...`): the commit hook prepends
   `<label>/file-audit` in place of any opening form so no session types the
   label and the log links fixes to the audited file. Use **Finding metadata**
   and [commit record bullets](../../../references/round-grammar.md#commit-record-bullet)
   for the applied findings only. Case:
   [`file-audit-form`](../../../../../plan/CASES.md#file-audit-form).
6. Land no commit when no finding is applied: neither when reconciliation drops
   every finding nor when every kept finding needs a plan. The runner keeps the
   round data and writes the file's record in the evidence repo.
7. Write no handoff. A file round's files never enter `plan-evidence/active/`,
   and no later file round's auditor reads `../plan-evidence`.
