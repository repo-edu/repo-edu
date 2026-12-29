# Commit hooks

This file describes the commit-message hook both repositories run: the subject reader, the record
bullet reader, the stamps and the refusals. Read
[`glossaries/audit-round.md`](../../../glossaries/audit-round.md) and the runner's
[CLAUDE.md](../CLAUDE.md) first. See [Ownership](ownership.md) for the source files.

## Commit hooks

`commit-msg-main.ts` is the entry both repositories' hooks run, as
`<repo-edu|plan> <message file>` with the NUL-separated changed paths on standard input. A refusal
names the grammar file.

### Subjects

`subject.ts` is the one reader of the commit subject grammar in
[the subject grammar](../../../.agents/references/subject-grammar.md). It parses a subject under
either repository's form, names the class it matched and refuses with the first slot that does not
fit. The commit hooks and the glance both read through it.

Its two loose reads split the first token at its slash. They are the only reads that reach
subjects older than the settled grammar, because episode scoping and auditor stamping need nothing
else from them.

- Every reader that groups commits by plan uses the plan-form read. It skips both roles of the
  [try form](../../../glossaries/audit-round.md#seed-tries) as well as `commit-audit`,
  `file-audit` and `split`. The role tells them apart even if a seed or label shares a plan's name.
- The plan-form read also reads a chat's form as no plan form, though the form opens with a
  plan's stem. A chat may land the same plan edit without the form, so no reader that groups
  commits by plan counts the commit as the plan's own. A reader that needs that edit finds it by
  the plan file's path instead.
- The role read returns the role of any form, for the hook and the record bullet readers.

### Record bullets

`findings.ts` reads the complete current bullet form for commit hooks and episodes, D included.

- It validates token values without consulting the area model. `commit-msg.ts` checks primary and
  cover IDs against the current model at write time.
- It requires the `Title: prose` form.
- It reads the optional leading `[finding:<n>]` token that names the audit report finding the
  bullet lands, `[applies:<full-sha>/<position>]` citations on graded bullets and the untiered
  `The plan stands.` form. A citation keeps the full commit ID.
- The hook therefore refuses a malformed bullet before the round-data join or the deferral owner
  reads it.

`sequence.ts` derives severity from the strict read and fills the subject's severity slot under
its role and repository rules. The growth mark remains authored and is required beside every
sequence outside a deferral record.

### The hook's rule

`commit-msg.ts` is the hook's rule. It derives severity from the graded bullets before parsing the
subject. It then stamps and refuses as follows.

The try form belongs to Repo Edu. Each role sets whose work the commit records.

1. A build (T1) keeps the coder's tag and single model record. Its effort must match the tag.
   The build needs at least one graded bullet, just like an off-plan Repo Edu commit.
2. An audit fix (T2) or clean record (T3) takes the round's tag and model record.
   The same rules apply as for other commit audits.

Stamps the runner supplies:

- It replaces an audit record's auditor tag with `COMMIT_AUDITOR` when the runner supplies it. A
  commit audit's or file audit's record is an audit record like a plan's. On a multi-auditor round,
  `COMMIT_AUDITOR` carries the merger's tag after a merge, the sole non-empty auditor's tag when
  one report held findings or the tag of the first listed auditor that ran on a clean multi-lane
  round.
- It replaces the body's opening phase lines and time line with `COMMIT_PHASES` when a round
  supplies it, so a second stamp repeats neither. It requires a model line otherwise.
- It opens the subject with `<label>/commit-audit` for a commit round's `commit-` label or
  `<label>/file-audit` for a file round's `file-` label when the runner supplies the label as
  `COMMIT_SERIES`, in place of any form the subject opened with. The fix session never types the
  label: a mistyped one would leave the record outside the round without a sign, because a commit
  or file round may land nothing. The subject is then an audit record, so the other stamps and the
  derived severity apply to it; a file round lands fix commits in Repo Edu only and admits no
  `clean` record. A plan round supplies an empty label.
- Every assistant child carries the round's commit stamps, overriding any inherited ones, so a
  phase that commits records the round that ran rather than whatever started it.
- The stamps are read when the child starts, from the output's record of the phases that have run.
  A clean round that skipped the vet and the rebuttal therefore stamps neither into its record, and
  a round whose vetters accepted every finding stamps no rebuttal.
- Commit stamps use the phase selections the output recorded (naming every audit that ran on a
  multi-auditor round) and add a time line for every audit, vetter and rebuttal that finished. The
  commit-record set is the four recorded phases and leaves the merge and ruler out, because the
  subject grammar's model record names those four alone.

Refusals:

- a commit while `COMMIT_OPEN_CONTESTS` names serious findings that still need the user's winner;
- a single-model record whose effort disagrees with the tag;
- a step record without active implementation time;
- a ready marker without its coder;
- a commit that changes a listed file unless the subject has an `impl-<n>` or
  `impl-audit-<scope>` role, or is off-plan, class O1 or O2, with at least one graded bullet and
  every graded bullet at tier D. This wording exception excludes both try roles and every other
  subject with a form. The D grades are the writer's claim that the change is wording.
  The hook cannot see whether it alters what a session does.
  That refusal names `FAILURES.md` and the plan repo's **Route** under
  **Doctrine changes**, which owns the route.

### Listed files

`listed-files.json` keeps each repository's listed paths apart. A path ending in `/` names a
folder and covers every path under it, and any other path names one file. The list names its own
path, so the same route covers a change to the list.

Each hook collects the paths the commit changes in its own repository, both names of a rename
included, and passes them on standard input; the reader asks Git nothing. The plan repo's hook
collects them before it moves to the Repo Edu checkout, where Git would answer for Repo Edu's
index.
