# Rounds

This file describes one round: its phase sequence, its report results, the winner rule and a
ruling's wait. Read [`glossaries/audit-round.md`](../../../glossaries/audit-round.md) and the
runner's [CLAUDE.md](../CLAUDE.md) first. See [Ownership](ownership.md) for the source files.

## Round sequence

`round.ts` is the coordinator of one round. It runs a fixed sequence of phases: audit, vet,
rebuttal, ruler and fix, and asks the user's questions before the fix. Each phase starts a fresh
session. A round that continues a stopped one skips phases
under [Stopped rounds](targets-and-files.md#stopped-rounds).

1. **Audit.** The runner names every input and output path of the round before the audit starts:
   the audit report, the vet reports, the rebuttal report, the ruler report, the ruling and the
   watch. The coordinator checks the audit result's finding list. An empty list ends the round
   under [Clean audits](#clean-audits).
2. **Vet.** The vetters of the target's panel run side by side, each on the audit report alone.
   The round waits for every vetter. A failed vet fails the round, and the finished vetters'
   vet reports stay. The coordinator checks the vet results to see whether every vetter accepted
   every finding.
3. **Rebuttal.** One rebuttal answers every vetter of the panel. It starts as a new session on the
   audit's launched selection (the model and effort from settings or `--auditor`), because it
   answers for the audit report. Its workflow grounds answers in current sources. Only Accept
   verdicts skip the rebuttal: when every vetter accepted every finding, the rebuttal would have
   nothing to answer, and the fix then reads the audit report with its vet reports alone.
4. **Ruler.** The rule phase runs only when a contest or split falls to the ruler, under
   [The ruler](#the-ruler).
5. **Questions.** The runner asks the user for every winner and choice the reviews leave open,
   under [The user's ruling](#the-users-ruling).
6. **Fix.** The fix lands the round's records. It stops for a ruling only on a decision it meets
   in its own work.

The coordinator has no process, filesystem or terminal side effects of its own. Its dependencies
supply those operations explicitly. A returned phase failure stops the sequence. A rejected phase
invocation also stops it without retrying. The invocation owner must release its resources before
rejecting.

### Multi-auditor rounds

`file-audit-round.ts` coordinates multi-auditor rounds across plan, commit and file targets (used
whenever two or more listed auditors run side by side on an automatic plan, implementation, commit
or seed-try series or a file audit, or when continuing a stopped multi-auditor round):

1. **Parallel lanes.** Every listed auditor runs its own audit, parallel vet panel, optional
   rebuttal and (on plan and commit targets) optional ruler side by side, identified by its 1-based
   position in the round's auditor list. An empty audit ends only its own lane. If any lane fails,
   the round stops after saving every report that finished; a rerun continues and keeps finished
   reports only when every lane finished its audit, and otherwise opens a fresh round.
2. **All empty.** When every report holds zero findings, the round skips merge and fix. A file
   target finishes sound with no Repo Edu commit. Plan and commit targets land one clean record
   carrying the tag of the first listed auditor that ran and naming every audit in its commit model
   record, record that commit on every lane entry and finish through `concludeClean`.
3. **One non-empty report.** When only one report holds findings, no merge runs. The round asks any
   open questions from that report, credits that auditor's reported tag on any fix commit (while
   still listing every audit in the commit model record) and fixes directly from that report. Plan
   and commit targets record the landed commits on every lane entry and finish through
   `concludeFixed`.
4. **Two or more non-empty reports (merge).** The runner runs one fresh read-only `merge` session on
   the target audit level's `merger` (`mergerPhase`):
   `.agents/skills/audit/references/round-merge.md` on plan and commit targets, or
   `.agents/skills/audit/references/file-audit-merge.md` (which reads `round-merge.md`) on file
   targets. The merge joins findings naming the same cause into one numbered list, dropping nothing
   and naming no questions.
5. **Single post-merge wait.** `mergedRulingQuestions` derives every question by rule from the
   merge's groups and each joined finding's stored reviews, ruler winners and (on file rounds) plan
   answer: open contests, splits and referrals (Kind 1); two different plan answers on surviving
   joined findings of one fault on a file round (Kind 2, a choice); and one report's review keeping
   while another's dropped (Kind 3, a choice). Only a winner the user named settles a keep-and-drop
   disagreement; a lane ruler's winner does not, and the user's choice decides the entry for the fix
   over that ruler winner (`mergedContestScope` omits any lane ruler's winner superseded by a
   keep-and-drop choice or a user winner). When every disputed finding of a merged entry had the
   same vet panel, the wait asks one winner for the entry against that panel and stores it against
   each open disputed joined finding; when the disputed findings of one merged entry had different
   vet panels, the wait asks one winner per disputed finding (carrying `source` and that finding's
   `panel`) and stores each answer only on its own finding, while keeping any choice on the merged
   entry without `source`. Choices pass to the fix in the user's words without being stored.
6. **One fix.** The fix receives the merge report first, followed by each non-empty report with its
   vet, rebuttal and ruler reports, plus the merged contest and choice objects. Its `[finding:<n>]`
   commit bullets and (on file targets) returned `seeds` use merged entry numbers. Any landed commit
   carries the merger's tag and names every audit that ran in its commit model record (leaving
   `merge` and `rule` out). On plan and commit targets, `settleMergedLaneFindings` copies each
   merged entry's outcome and relative final ratings onto every joined lane finding, every lane
   records the landed commits and the round finishes through `concludeFixed`.

When `fileAudit.auditors` has one entry and no stopped multi-auditor round waits to continue, the
file audit runs through the ordinary single-report `round.ts` coordinator with no merge.

### Clean audits

A clean audit completes directly through `clean.ts`, without vet, rebuttal, ruler, fix, glance or
watch. An automatic series still applies its decision rules to a clean round.

- Plan and commit targets land one empty clean record in the sole judged repo, or in Repo Edu when
  both repos were judged. The record uses the audit report's judged-repos opening and the audit's
  actual model record and capability tag (or, on a clean multi-lane round where every report is
  empty, the tag of the first listed auditor that ran and every audit in the model record).
  `git commit --only --allow-empty` preserves staged work while using the normal hooks and signing
  settings. Full commit IDs identify any deferrals that the clean record closes.
- A plan target's record opens with its stem. A commit target's record opens with its series label
  and the `commit-audit` role, as the [hook](commit-hooks.md#the-hooks-rule) would open it.
- A file target lands no commit in Repo Edu when its audit reports no findings. Its audit report
  and finished round data stay in `plan-evidence/file-audits/<source path>/`.

The round retains its audit report and leaves existing handoffs untouched. Completion failures
stop the run without a fictitious fix session or resume command. `target.ts` supplies the active
plan stem shared by output naming and clean records, and `round-paths.ts` the series label.

### After the fix

The fix schema asks the assistant to put the final verdict before each finding's title in its
closing note, including findings it drops. The heading gives the merged number when available,
the final tier and `Accept`, `Drop` or `Revise`. A changed tier reads `[C] Revise from [B]` so
the outcome is clear without reading the explanation.

The round records both repositories' HEADs before the fix. After a finished fix it reads the
landed records and validates every subject under its repository's grammar.

- A plan target keeps only the records whose subject carries its stem, because another plan's
  round may land in the same checkout while the fix runs.
- A commit or file target keeps only the records whose subject opens with its series or file-audit
  label, which the [hook](commit-hooks.md#the-hooks-rule) writes into every commit the fix lands.
  Another series or file has another label and hand-run work has none, so neither joins the round.
- A plan target fails when a finished fix landed no commit.
- A commit target may land nothing, because a round whose every accepted finding needs a
  listed-file change lands no record; a finished entry settles the runner's read without a landed
  record. A file target may land nothing too, when every finding is dropped or kept as a seed.
- On a file target, a finished fix returns `seeds` in its phase result (`null` when not finished).
  The list holds one entry for each uncited audit finding (or merged entry when a merge ran) that
  needs a plan, plus any other uncited finding or merged entry turned into a seed by a user choice
  or ruling: either `dropped` or the kept seed (`tier`, `name`, `scope` and `files`) as kept vet
  revisions, winners and user choices left it.
  `settleRoundFindings` settles each listed finding from its entry, dropping any `complexity`
  rating on `seed` and keeping any changed `finalTier`. It fails a finished fix whose list omits
  an uncited seed finding, names a finding twice, names an unknown finding or names a
  finding already cited by a fix commit bullet. Any finding cited by a fix commit bullet
  settles as `kept` from its bullet, even when marked as needing a plan.

Phase failures retain the owning phase and its session for recovery.

After the fix, `round.ts` resolves the plan's current filename. A widening fix must return
settling advice. That advice replaces the audit result's advice as the entry's
retained settling recommendation, because the fix ends the round and has answered every ruling it
asked. A fix outside widening must return none.

Before the watch, `round-completion.ts` publishes the settled findings as the current `in-progress`
round-data entry (carrying any previously saved `StoredWatchResult` on rerun after a failed series
decision). On a plan target or a seed-try build chain, the [watch](watch.md#watch) then runs, and
an automatic series applies its [decision](series.md#automatic-series) unless the watch graded red,
the fix changed the plan's phase or a chained deferral round did not finish (including
`stop-requested` in `DeferralChainOutcome`, when a stop-after-round request withheld the chained
planning round). Ordinary `round-commits` targets run no watch. File targets (`file-audit run`) run
neither a watch nor an automatic series decision. On a plan target, the watch still runs when the
fix changed the plan's phase, while the series decision does not.

## Report results

The runner validates each report result against the schema it gave the session.
It writes the Markdown, displays it and keeps the fields needed for routing in
the round entry. Vet explanations, audit evidence and the ruler's evidence
record stay in the report.

### Audit report

The runner supplies the target and the judged repositories with their heads.
It writes the opening metadata and numbers the findings. In a planning audit it
groups excess before missing. It writes the recommendation last for a widening
audit and retains its value for the series when a clean audit needs no fix.

On a file target, the audit schema admits only implementation tiers A and B and Repo Edu locations.
Each finding carries `needsPlan` and one-line `planReason`: when `needsPlan` is false, it requires
`complexity` and `correction` (`seed: null`); when `needsPlan` is true, it requires `seed`
(`name`, `scope` and repo-relative `files`) with `complexity: null` and `correction: null`, and the
rendered report omits `[complexity:...]` and writes `#### Seed` in place of `#### Correction`.

### Vet and rebuttal reports

The vet schema has a slot for each audit finding and a nullable `headDrift` field (`null` when no
judged repository moved, omitted when null or blank). The rebuttal schema has a slot for each review
that needs an answer. The runner writes findings in audit order and includes the audit's tier. Each
rebuttal finding follows panel order.

### Merge report

`file-audit-merge.ts` owns the merge schema (`fileAuditMergeSchema`) and renderer
(`fileAuditMergeReport`). The schema accepts `entries` (each with `sources`, `chosen`, `tier` and
`reason`) and holds no list of user questions. Validation enforces five checks:

1. Every finding from every supplied report appears in exactly one entry, with no dropped, unknown
   or duplicate finding.
2. `chosen` names one of `sources`.
3. When any joined finding survived its review (was not dropped), `chosen` must name a surviving
   finding.
4. Every group joining two or more findings has a non-empty `reason`, and every single-finding entry
   has `reason: null`.
5. On a file round, when a group's surviving findings give mixed plan answers, `chosen` must name a
   surviving no-plan finding. When every joined finding was dropped and they give mixed plan
   answers, `chosen` must name a dropped no-plan finding.

The runner orders shared entries (two or more distinct auditors) before each supplied auditor's
solo entries, numbers them sequentially `1..N`, writes `5-merge.<tag>.md` (`# Round merge report`
with `Target:` on plan and commit rounds, or `# File-audit merge report` with `Source:` and plan
answers on file rounds) under
`## Shared findings` and one `## Findings from auditor <i> (<tag>)` heading per supplied report
and retains the numbered `groups` and merged `findings` in the merge entry.

Each heading puts the distinct verdicts after the bracketed merged tier and before the title.
It shows the winning verdict where a ruling has settled a dispute and separates different
verdicts with ` / `. A proposed tier change reads `[B] Revise to [C]`. Once the merged tier
reflects that change it reads `[C] Revise from [B]`. An open question from `mergedRulingQuestions`
adds `(needs ruling)`, or `Needs ruling` alone when there is no verdict yet.

Each entry carries a `Review:` block after its token line (and `Needs a plan:` line on file rounds).
Single-finding entries give one line naming the entry status, `reported <tier>` when the source tier
differs from the merged tier, vet reviews and any stored ruler winner. Multi-finding entries list
one bullet per joined finding before `Joined findings:`, `Chosen source:` and `Grouping reason:`.
Single-finding entries show `Source finding: <n>`.

### Ruler report

The ruler schema names each finding the ruler judges, the panel tags available as winners and a
nullable `headDrift` field (`null` when no judged repository moved, omitted when null or blank). A
point may have no opened sources. Each finding must name at least one opened source across its
points. A source is an absolute path or the first six characters of a commit ID. The runner checks
these names against actual tool calls and the files supplied whole in the prompt. It leaves out the
call that returns the result because that call repeats the names. It asks the same session once to
open any missing sources and obtain a new result. A second miss fails the phase.

`rulerReport` writes `# Ruler report` to `-6-rule.<tag>.md` with any drift note, `## Rulings` before
`## Evidence`, heading tags (`(dropped)` or `(needs ruling)`) and `Review:` summaries shared with
`file-audit-merge.ts` via `reviewDisposition` and `formatReview`, and `#### Point <k>:` / `Opened:`
source lists under `### Finding <n>`. Its live `displayText` omits `# Ruler report`, `## Rulings`
and `## Evidence`, showing only any drift note, the rulings and `Full evidence: \`<basename>\``.

### Seed-try report

After every chain of a seed try finishes, the runner runs one fresh read-only `try-report` session
on `fileAudit.seedTry.auditors[0]` under `tools/audit-round/references/seed-try-report.md`.
`seedTryReportSchema` validates the six fixed parts across every build in the try (seed's steps, one
shared list of fault parts with states after the build and at the chain's end, origin of every kept
tier A or B finding, product choices, out-of-scope changes and added or changed test cases
classified into the five fixed kinds plus untested fixed parts). The runner merges those results
with its own phase counts, writes `report.md` beside `try.json` in
`plan-evidence/file-audits/tries/<seed>/try-<n>/`, stores the results in `try.json` and prints the
report without ranking or recommending.

## Winners and rulings

One winner rule holds in every round and both work classes, under the round review protocol's
[Reconciliation](../../../.agents/references/round-review.md#reconciliation): a contest or split
whose highest grade from the audit report or any vetter is A or B goes to the user, and one on C
or D goes to the ruler. `seriousFindings` finds the user's set and `rulerFindings` the ruler's.
`round-data.ts` owns the pairwise split rule and the highest grade. The schema also reads them,
because only a contest or a split may store a ruling.

### The ruler

When the ruler's set is not empty, the rule phase runs after the rebuttal in a fresh session on the
work class's `ruler` selection, which `rulerPhase` names.
[Phase routing](../CLAUDE.md#phase-routing) lists what it receives. The runner records each winner
the ruler names with the ruler as the namer. A failed ruler fails the round before the fix.

### The user's ruling

The runner asks every question the reviews leave to the user before the fix starts, so the fix
begins with each decision it needs. `rulingQuestions` lists them in finding order for single-report
rounds, and `mergedRulingQuestions` in `file-audit-merge.ts` lists them in merged entry order after
a merge (one question per merged entry when its disputed findings share one vet panel, or one
`winner` question per open disputed finding carrying `source` and that finding's `panel` plus any
merged-entry `choice` question when they had different vet panels):

- A serious contest or split without a stored winner needs a winner. On a merged round, it also
  needs a choice when the entry has an undisputed referral, a keep-and-drop disagreement not
  settled by the user or (on a file round) two different plan answers among its surviving joined
  findings.
- A referral that no review disputes needs a choice. `referredFindings` finds them. A referral the
  rebuttal disputes is a contest instead, and a revise or drop all sides agree on needs nothing.
- An open choice in the ruler report needs a choice.
- On a merged round, a fault that one report's review kept while another's dropped (Kind 3, where
  only a user-named winner settles it and a lane ruler's winner does not) or, on a file round,
  whose surviving joined findings gave two different plan answers (Kind 2) needs a choice.
- A stored winner the user gave with a choice needs that choice again, because the choice is not
  stored. The winner stands and is not asked again.

The questions follow one route:

1. The runner waits once for all of them under [Ruling wait](#ruling-wait), with no ruling file.
   Its notice names the round's reports and says which reviewed roles use the fix's model (the
   auditor or each matching auditor position on a merged round, a matching panel vetter named by its
   tag, both when the same model and effort fill both roles, or neither). The runner compares the
   releases startup resolved, so a model alias and its release name the same model.
2. The runner stores each winner and reason on the finding with the user as its namer. It passes
   each choice to the fix in the user's words, in a choice object after the contest object.
3. A choice is not stored, so a stopped round asks for it again. A stored winner stands under
   [Stopped rounds](targets-and-files.md#stopped-rounds) and is not asked again.
4. Ending the wait with Ctrl-C stops the round with no fix session. The round files stay, and the
   rerun asks the open questions again.

A decision the fix meets in its own work takes the ruling route:

1. The fix writes the final ruling to the ruling path it received and checks it for clarity before
   returning `needs-ruling`. A missing or empty ruling fails the fix with its recovery session.
2. The runner checks that file and waits under the same wait. The answer is the user's reply, and
   the same fix session resumes in the background with it.
3. Further open decisions repeat this route and replace the ruling in that same session under
   [Writing a ruling](../../../.agents/skills/fix/references/ruling.md). No separate ruling phases
   run.

Every fix child receives the finding numbers still without winners in `COMMIT_OPEN_CONTESTS`. The
shared commit hook refuses a commit while that value is non-empty, and the coordinator refuses a
finished fix while any remain.

A completed fix follows the same commit checks and watch as an uninterrupted fix. A submitted
answer lets a completed round continue an automatic series. Ending a wait with Ctrl-C retains the
round files and ends the series. A continued round asks only its open questions, and its fresh fix
starts with the stored winners and the commits the stopped fix landed.

### Ruling wait

`ruling-wait.ts` owns a ruling's wait under the ruling-answer plan's Decisions 2 and 3. It serves
the questions before a fix, a fix and an implementer alike.

**The socket.** While a run waits for a ruling, it listens on one
Unix domain socket in the `rulings` folder under the cache root. It serves two `node:http`
requests: what is open, and the answer.

- The socket's name is a short hash of the plan stem or commit label the run serves, because a
  socket path is limited to 103 bytes on macOS and 107 on Linux.
- The run removes any file at its own path before it listens, because a killed run never closes its
  server and its file would block every later wait on the target.
- When two runs of one target wait at once, the later one takes the name, and ending the earlier
  one removes the later one's file. That outcome is accepted.

**The answer.** One `zod` schema covers the waiting ruling and the answer document. The waiting
ruling names the ruling file when a fix or implementer wrote one, the round's reports and each
finding that needs a winner, a choice or both. The winner words are `round-data.ts`'s list. The
waiting ruling carries the round-level panel tags once (the sole report's panel tags on a
single-report round, or the deduplicated union of non-empty slots' panel tags on a merged round).
Any winner question whose own panel differs from that union (and every per-finding `source` winner
question when a merged entry's disputed findings had different panels) carries its own `panel` on
the question; the notice and `ruling` then print winner words per finding instead of one shared
line. The module owns the one check for a complete answer:

- Each question that needs a winner gets one with a one-line reason, and may add a choice unless
  that merged entry already asks for its choice separately (at most one choice per finding).
- Each question that needs both a winner and a choice gets a winner, a one-line reason and a choice.
- Each question that needs only a choice gets a choice alone.
- A winner's vetter tags name vetters of that question's own panel (or the round's panel when the
  question carries none).
- The answer names only asked questions (matching both `finding` and optional `source`), each once.
- A ruling that asks about no finding, such as an implementation ruling, takes the reply as its
  answer.
- Before the fix the reply stays empty, because no session reads it.

The run answers accepted or refused with every missing part named, and a refusal keeps it waiting.
Answer recording completes before the fix starts or resumes. The runner's signal ends the wait
unanswered. The assistant never inherits the terminal.

**The carriers.** The hidden `ruling` and `answer` commands are only carriers, under
[ruling and answer](commands.md#ruling-and-answer). They find the waiting runs through the folder
and count a socket that refuses the connection as no run.

**The commands.** The notice and the dialog use the same wording. They show `/ruling <target>`
for Claude and Antigravity and `$ruling <target>` for Codex. Each line names its app and the
waiting target so the user can choose a chat independently of the model running the phase.

**The dialog.** The ruling dialog names the round and shows the command for each app, with
one OK button. A window that needs a click is hard to miss, while a notice in a busy
terminal is easy to miss.

- On macOS it is AppleScript's `display dialog`, because `display alert` draws a narrow window
  that breaks a file path across several lines.
- `main.ts` supplies the dialog on macOS only. Linux shows none, and the notice alone asks for the
  ruling.
- The run does not wait for the click. The dialog lives as long as the wait: ending the wait closes
  it, so no stale window outlives its ruling.
- A dialog that cannot show prints one line and the wait goes on.

[Output](output.md#ruling-notice) describes the printed notice.
