# Shared round protocol

This reference owns core judging rules shared by round phases in Repo Edu and
the plan repo: tiers, severity sequences, metadata, ratings, evidence, mechanism
cases, handoffs, real choices, audit reports, direct clean completion, tooling
mirrors and runner results. Post-audit review and reconciliation live in
[round-review.md](round-review.md); implementation-only rules live in
[implementation-protocol.md](implementation-protocol.md). Text forms live in
[round-grammar.md](round-grammar.md), [plan-grammar.md](plan-grammar.md),
[runner-grammar.md](runner-grammar.md) and
[subject-grammar.md](subject-grammar.md); paths, arguments and command effects
live in [the runner documentation](../../tools/audit-round/CLAUDE.md). Plan-repo
workflows reach this file at `../repo-edu/.agents/references/round-protocol.md`.

## Finding tiers

Use the rubric for the work being judged.

### Planning tiers

- **A**: architectural or scope-changing. The wrong shape would ship silently or
  cost a session or more of rework. In widening, also covers a real alternative
  that displaces the current shape or a structural flaw that invalidates it.
- **B**: a real bug or missing decision in code needed to ship the user-facing
  task, so the implementer would ship a wrong but passing answer. In widening, a
  substantive but fixable issue in the shape.
- **C**: detail or clarification of a settled decision where plausible readings
  conflict and the implementer would pick wrong, subject to the planning C
  admission rule.
- **D**: wording. Floor.

The shared planning rules in `../plan/.agents/references/planning-rules.md` own
admission and grading discipline, including C admission.

### Implementation tiers

- **A**: data loss, corruption, a broken core workflow or an architectural flaw
  likely to ship silently or require broad rework.
- **B**: a real user-visible bug, reliability issue or unresolved code decision
  that must be settled before shipping.
- **C**: a narrow correctness, maintainability or test-coverage issue in a
  non-critical path.
- **D**: wording, style, formatting or low-risk polish.

## Severity sequence

The sequence is a sorted run-length count of graded concerns, with zero tiers
omitted. It exposes severity, reach and burden change in the commit graph.
Steps, split commits and markers carry no graded concerns and no sequence.

The [subject grammar](subject-grammar.md) owns the shape and slots. The commit
hook derives counts, letter case and leading `!` from graded body bullets,
overwriting authored values. Leave the sequence slot to the hook.

- Uppercase tier letters mark `end-user` reach; lowercase marks `developer`.
- A leading `!` marks at least one `end-user` concern with `ordinary` rarity.
- A leading `growth-<level>` or `pruning-<level>` states the whole commit's net
  change in maintenance burden (`growth-none` means no material net change).
  Measure the commit as a whole rather than summing finding tokens. Deferral
  records change no code and carry no burden mark.

Burden levels follow [Reach and complexity](#reach-and-complexity):
`growth-high` matches `[complexity:high]`, `pruning-high` matches
`[complexity:minus-high]` and `growth-none` matches `[complexity:none]`.

Every file-changing Repo Edu commit (including off-plan work and primary-area
docs) grades every closed concern, D included, under the implementation tiers
with [Finding metadata](#finding-metadata) and the round grammar's
[commit record bullet](round-grammar.md#commit-record-bullet), whether an audit
surfaced it or not.

In Repo Edu, tier A uses `redesign`, `refactor`, `feat` or `docs`. `fix` is
essentially never tier A: an A-tier bug fix is a redesign and commits as `A1`
with `redesign` and the bug named in the subject.

Explain a graded commit's net burden change in one untiered body bullet naming
the obligations added and removed and why one side outweighs the other (the
commit-level instance of the account rule in
[Reach and complexity](#reach-and-complexity)).

## Finding metadata

Every graded concern carries its audit finding number and rating tokens into the
record bullet. The runner writes the audit report token line; the fix copies
those tokens into its
[commit record bullet](round-grammar.md#commit-record-bullet).

Location names the owner of the correction:

- Planning finding: search direction and artifact section.
- Local plan-repo implementation finding: plan section.
- Local Repo Edu finding: primary area and optional cover areas from
  `tools/architecture-check/src/area-model.json`.
- Cross-repo finding: destination owner. It is a deferral only when that
  destination sits outside the judged repo set.

| Judged repos | Plan section | Repo Edu area and optional cover areas | Plan target |
| --- | --- | --- | --- |
| Plan | Local | Deferral into Repo Edu | |
| Repo Edu | | Local | Deferral into the plan repo |
| Both | Local | Local | |

A deferral records a proved defect outside the round's authorised repos and
never treats a judged repo as outside.
[Shared implementation forms](implementation-protocol.md#shared-implementation-forms)
owns placement, directed cross-repo fixes and follow-up.

An implementation audit lands a plan correction without user direction when
implementation history made text in any section false, one correction is plainly
right and it changes no decision's meaning or reason (for example a stale name,
path, count, cross-reference or sentence saying which steps have landed). The fix lands it as its
own plan-repo commit under
[Shared implementation forms](implementation-protocol.md#shared-implementation-forms),
not a deferral. Substantive corrections, such as changing a decision, adding a missing rule or
row or choosing among sensible options, still defer when the plan repo is
outside the judged repo set. The plan is the audit's reference and cannot be
rewritten on disputed points to make the code pass.

Search direction is `excess` (can be shed or simplified) or `missing` (lacked),
showing whether an artifact is growing or shedding. Bullets written before the
search-direction (`field`) token read as `missing`, because `excess` was not yet
a search duty then.

Numbered record bullets join round data by finding number, so short titles may
differ. Every accepted graded concern, D included, gets one numbered bullet; an
unnumbered bullet records work no finding asked for; carried decisions and trade
rulings take no tier or metadata.

Name the abstraction touched, not only the fix, so the watch can cluster related
findings. When reversing or narrowing a prior decision, name that decision, the
new evidence, its seriousness and why the new direction holds; hiding a reversal
as an ordinary fix hides instability from the watch.

## Growth-pattern tags

Every finding lists the patterns in `../plan/GROWTH-PATTERNS.md` it could
violate, in file order, or `none` (token shape in
[round-grammar.md](round-grammar.md#common-terminals)).

Tag the flagged work, never the correction: a guard added control by control
carries `growing-lists` even when the correction removes the copies. Tags stay
in the audit report and record so the watch can spot runs.

The bar is "could match", not proof. A false positive costs one token or a trade
check; a false negative can hide a run of locally defensible growth. A tag is a
suspicion, never a verdict, and blocks nothing alone. Under
[History reads](#history-reads), each finding prices its own trade while the
watch judges the cross-round signal.

## Coined names

Each Repo Edu project term has one defining entry under Repo Edu's `CLAUDE.md`
**Vocabulary**. An audit grades a coined name without an entry, or a second name
for an existing concept, under the ordinary tiers. Unlisted names spread across
code, tests, instructions and plans; unwinding three such names once took a plan
of about 700 lines across more than 50 files.

## Reach and complexity

Every finding carries reach, rarity and complexity. A finding whose rarity is
not `ordinary` also carries harm. Floor values (`developer`, `ordinary`, `none`)
are explicit so a forgotten rating cannot pass as a floor; readers refuse
non-`ordinary` without harm and harm beside `ordinary`.

Reach asks one question: can an end user (a person using the shipped desktop or
CLI program) meet the harm? This mirrors `developer-tool-platforms` in
`../plan/BOUNDARIES.md`.

- `end-user`: an end user can meet it, including a tool fault that ships a wrong
  program.
- `developer`: every other case, including developer-only tools, rework,
  re-derivation or a higher chance of breaking something later.

**Changes to what a plan holds** in `../plan/.agents/references/plan-changes.md`
uses "the user" for whoever a plan serves (the developer for a tooling plan).
Reach never reads through that; a tool fault stays `developer` in tooling plans.

Rarity counts independent rare conditions that must hold together, giving a
checkable measure: `ordinary` (0, including plain upkeep costs paid on every
change), `rare` (1), `very-rare` (2) and `extremely-rare` (3 or more).

1. Each counted condition can arise while every part honours its contract (such
   as unusual timing, an unusual user action, resource exhaustion or an outage).
   Count an unusual user action only after showing how it fits the task under
   [What a round raises](#what-a-round-raises).
2. Independent conditions neither follow from each other nor share a cause; one
   cause counts as one.
3. A platform breaking its own contract (such as an OS or filesystem guarantee
   failing) counts as two conditions: `very-rare` alone, `extremely-rare` with
   one more independent condition.

A non-`ordinary` finding names every condition so vetters can check the count.
Case: `rarity-token` in `../plan/CASES.md`.

Harm rates how bad the consequence under
[Finding explanations](#finding-explanations) is for the person its reach names:

- `low`: visible, and an ordinary action undoes it (rerun, retry, reload or
  restart).
- `medium`: visible, and fixing it takes real work (such as redoing unsaved
  work).
- `high`: cannot be undone (such as lost or damaged saved data or a leaked
  secret) or invisible (such as reporting success for work that did not happen).
  Invisible harm is `high` because nobody undoes or reports what nobody sees.

The finding names what puts the person back so vetters can check the level.
`rare` carries harm too so one rule governs when the token stands: exactly when
the finding names a condition. `ordinary` omits harm because plain upkeep has no
undo action and the tier already rates it. Case:
`harm-token` in `../plan/CASES.md`.

Complexity measures net change in whole maintenance burden: what future work
must understand, preserve and coordinate, never the effort of making the change.

| Level | Meaning | Practical anchor |
| --- | --- | --- |
| Low | A small additional maintenance burden. | Few obligations whose interactions remain contained. |
| Medium | A substantial additional maintenance burden. | A sizeable body of conditions to preserve or several agreements that must change together. |
| High | An extensive additional maintenance burden. | A large body of conditions to preserve, constraints spread through the system or extensive coordination between changes. |

Choose an increase, reduction or no material change by comparing the whole
before and after ([round-grammar.md](round-grammar.md) owns spellings). A
finding compares with existing code and instructions; a commit compares before
and after; a yield report compares with the simplest coherent alternative that
omits the decision. Moving a responsibility adds or removes none; an unbuilt
alternative gives no removal credit.

Weigh amount and interaction together: many independent rules or a small piece
of tightly coupled code can both carry substantial burden. Rules, state, tests
and ownership are evidence, not automatic levels; replication signals agreement
and coordination costs, not automatic escalation. Include workflow instructions,
and do not double-count test machinery and the mechanism it covers.

Account for the concrete obligations added and removed in the finding or yield
explanation (or the commit's untiered decision bullet), so the rating stays
inspectable rather than hiding behind a label. Anchors guide judgement, not
numeric thresholds. Case: `burden-account` in `../plan/CASES.md`.

Pairing `developer` reach or non-`ordinary` rarity with increasing complexity on
the same machinery exposes growth pattern 6 for the watch; a complexity
reduction does not join the run. These tokens rate facts, not worth: rarity and
harm gate raising under [What a round raises](#what-a-round-raises), and rarity
alone directly selects an option under case 2 of [Real choices](#real-choices).

## What a round raises

In every audit, establish the trigger before rating or reporting a runtime
claim. Calling a condition rare cannot explain how it arises. Start with an
operation or input the program must handle or reject, however unusual. In the
trigger explanation, trace at least one path through the code or proposed
design to the wrong outcome. Show how all necessary conditions can arise on
the same path. No prior incident or intent to cause trouble is needed.

1. For a failure or interruption, name the operation that can fail or the
   point where work can stop. Trace recovery back to that event.
2. For timing claims, show how the operations can occur in the claimed order.
3. A test can show the path through a real entry point or inject an error the
   operation can return. Account independently for any state it sets directly.
4. For an outside change to internal state, name who or what makes it.
   The ability to run a command by hand is insufficient. Repeating an earlier
   finding's assumption in a plan, reference, comment or test adds no evidence.
   Give one independent basis for that specific change.
   1. Show the step in a supported task.
   2. Show actual use within scope.
   3. Cite a duty to handle it, such as a user decision or interface contract.
      A broad promise to preserve work cannot establish a duty to handle a
      reset of a private build branch.
5. A trigger named by a plan stays in scope. See **Trace discipline** under
   **Severity grading** in `../plan/.agents/references/planning-rules.md`.
   Check the implementation against that requirement. Further protection
   still needs independent grounds for the outside action.

Discard each unsupported path. If none remains, omit the runtime claim.
Apply the boundaries and rate what stands. Limit the correction to that
evidence. Judge other costs on their own evidence under their own rules. Case:
`finding-reachability` in `../plan/CASES.md`.

The rarer a harm is, the worse it must be before a round raises it:

| Rarity | `low` harm | `medium` harm | `high` harm |
| --- | --- | --- | --- |
| `rare` | raised | raised | raised |
| `very-rare` | not raised | raised | raised |
| `extremely-rare` | not raised | not raised | `end-user` reach: raised; `developer` reach: not raised |

An `ordinary` harm has no harm token and is raised. For any "not raised" cell,
write no finding and add no correction in a revision. Never downgrade to a lower
tier; even an A-tier harm is dropped.

Lines follow whether a dropped finding comes back:

1. `rare` is raised at every level.
2. `low` and `medium` harms are visible and recoverable, so a real occurrence is
   reported and fixed then: drop `low` from two conditions on and `medium` from
   three.
3. `high` harm does not come back (unrecoverable or invisible), so raise it up
   to `extremely-rare` for `end-user`.
4. `developer` at `extremely-rare` has no exception because the developer who
   meets it reports and fixes it.

A miscount by one moves only one row: it never drops an end-user `high` harm and
drops a harm with one condition only if `low`.

A boundary duty keeps no finding alive in a "not raised" cell.
`../plan/BOUNDARIES.md` still governs every raised cell, and `quick-failure`
itself states that "a clean restart is successful containment, not a defect".

This rule stops new findings only. It never removes an existing guard, which
leaves only under
**Changes to what a plan holds** in `../plan/.agents/references/plan-changes.md`.
Case: `raise-rule` in `../plan/CASES.md`.

## Finding explanations

State the problem, consequence and correction briefly, backed by decisive
evidence, paths and short quotes (quotes and code blocks stay inside their
finding).

At tiers A to C, an implementation finding states what wrong behaviour ships
without the fix; a planning finding states what the implementer would do
differently, the wrong outcome and how often a person meets it. Name the trigger
and concrete outcome for runtime defects. When the cost is only rework or
re-derivation, say so (`developer`, `ordinary`). A D finding derives its
consequence for grading but need not report it. Drop any finding whose trace
ships the same behaviour.

For a plan rule that reads existing records, state what the rule gives on real
records read by hand and whether the finding's case appears in them. If not, say
so and explain why the records will change; a constructed case alone is not
evidence. Without this rule, rounds churn on argument while real records give
the same result. Case:
`record-reading-findings` in `../plan/CASES.md`.

Every premise is one of three kinds: a text claim (backed by a quote and
location), a recorded-behaviour claim about rounds, models or people (backed by
named records or code read by hand) or a design judgement (stated as a choice
with its reason, going to the user if real under [Real choices](#real-choices)).
An unnamed behaviour claim is a conjecture regardless of wording. Strip it and
grade only what evidence still carries, because conjectures bypass quote checks.
A hypothetical action must pass the trigger check in
[What a round raises](#what-a-round-raises) even when nobody claims it happened.
When a correction removes or contradicts evidence the artifact already holds,
state what that evidence says and why the correction wins. Case:
`premise-kinds` in `../plan/CASES.md`.

At tiers A to C, explain the trade whenever growth-pattern is not `none`, the
finding is not `end-user` with `ordinary` rarity and complexity increases. State
the simplest mechanism within `../plan/BOUNDARIES.md` (deletion or doing nothing
counts), the proposed machinery's build and ownership cost (concrete obligations
and interactions), what it adds over the simpler option and whether a boundary
or user decision settles the choice. Keep this inside the explanation (separate
block optional). When the correction is already the simplest mechanism, one
sentence naming the settling boundary or decision suffices. D findings need no
trade explanation.

Check the simpler option against the plan's recorded reasons and code: explain
why a valid reason rules it out, or quote and refute a wrong reason. A plan
settles whether a mechanism works; only a boundary or user decision settles
whether machinery is worth its cost. Real choices go to the user under
[Reconciliation](round-review.md#reconciliation). Without this rule, risk tags
flag trades nobody prices. Case:
`trade-explanation` in `../plan/CASES.md`.

## Mechanism cases

Record a five-answer case before adding either mechanism:

- A plan guard: code whose sole purpose is detecting a situation and changing
  how it ends, whoever meets the refusal. Even when enforcing an integrity rule
  (which needs no case itself), the enforcing guard code records one.
- A mechanical doctrine rule: a new required record, check or gate the AI
  applies on its own (advice leaving judgement to the round is excluded).

A user-directed mechanism needs no case because the user judged its cost. An
AI-proposed mechanism accepted by the user is not directed, however short the
acceptance; the proposer still records its case in the plan decision or commit
body. Without this line, a one-word acceptance carried a write ceiling into a
ready plan past the case, and a later round sized the ceiling instead of pricing
it (failure entry
`accepted-proposal-without-case` in `../plan/FAILURES.md`).

Rule text (including `CLAUDE.md`) states decisions and reasons, never who
directed them or when. Commits record origin; read origin from Git under
[History reads](#history-reads). Repeated examples do not create requirements.

Answer five questions: what triggers the mechanism, how often it is expected,
what goes wrong without it, why accepting that outcome was rejected and what it
charges each time (including frequency). Accepting the outcome with its bound is
the default. Plan guards record their case in **Decisions** (implementation,
runtime, audit and reading costs). Doctrine rules record an entry in
`../plan/CASES.md`, cite its label beside the rule and count
added audit surfaces, findings and extra rounds drawn, and user reading and
ruling time. AI writing time is excluded. Without a case, reflex rules impose
standing costs unseen until much later. Case:
`mechanism-cases` in `../plan/CASES.md`.

Whoever puts a ruling to the user (fix or implementer in a ruling, ruling chat before
the fix) prices the question first: how rare the defended event is, what the
mechanism costs to build and own, the cheapest alternative and what the user
notices in each case. An unpriced ruling request is not ready: an unpriced
boundary ruling once let a costly mechanism stand (failure entry
`unpriced-session-exit-ruling` in `../plan/FAILURES.md`).

## History reads

Cross-round scans belong to the automatic-series decision, glance and watch.
Other phases read history only for a specific finding, prior ruling, rule origin
or implementation departure, plus required lifecycle, scope discovery and
handoff lookups. This keeps current-work review separate from series and
trajectory judgement without withholding evidence a finding needs.

[Handoff](#handoff) owns round handoffs. The phase landing the record writes it,
and the next audit reads it under the ancestry gate.

## Handoff

`<stem>-handoff.<sha>.md` lives in `plan-evidence/active/`, never in the plan
repo. `<sha>` is the first six characters of the described commit (the fix
commit, or current `HEAD` when nothing lands; truncate to six if Git widens it),
with no writer tag. A round selects handoffs on its chain via
`git merge-base --is-ancestor <sha> HEAD`.

- Content: what the round did, considered and rejected, what to check first and
  findings deferred, blocked or deliberately not fixed. Keep briefing not
  visible in the artifact or Git log. The first line names the stem as context.
- Read: the most recent handoff whose commit is an ancestor of `HEAD` or `HEAD`
  itself. The check uses ancestry rather than equality so a commit landing
  between the writing and reading rounds does not strand the handoff. Absence is
  normal; non-ancestors belong to paused chains and stay untouched.
- Write: after the round commit lands, or against `HEAD` when nothing lands.
  Never use a constant filename, so ancestry stays verifiable.
- Keep: never delete a handoff. Loop-close moves it to
  `plan-evidence/archive/<stem>/`; a finished commit series moves it to
  `plan-evidence/commits/<series>/` and brings it back on re-audit. Keeping it
  preserves rejected reasoning and avoids cleanup work while the ancestry gate
  ignores older chains.

An audit with no findings leaves handoffs untouched and writes none. A round made
clean after vetting or discussion follows the rules above. See
**Round completion** in `../plan/.agents/references/planning-rules.md`
and [Direct clean completion](#direct-clean-completion).

## Completed commit metadata

Plan and implementation audits exclude completed commits' metadata (kinds,
scopes, tags, model records, severity, reach, rarity, harm and complexity),
including commits named as audit targets. Incorrect old metadata creates no
finding, correction, reporting, deferral or follow-up because repairing it adds
work without improving judged code.

Keep targeted history reads for decision reasons, defect causes, user rulings or
behavioural claims exposing live defects. Rules for new records and the watch's
use of old labels stay intact. Recurring metadata errors require a separate
authorised plan to improve future records and never rewrite completed commits.

## Real choices

A choice about cost goes to the user only when it is real. Weigh every option on
evidence-backed costs (build and upkeep, user or developer impact, material risk
such as provider charges) and on what each option gives. Doing nothing counts;
options breaking a boundary drop out; identical costs cancel. Check every cost
against its sources first.

Three cases settle the choice:

1. One option is at least as good as every other on every cost and benefit
   (ruled out if evidence is unclear).
2. The finding's rarity is `rare` or `very-rare` (any reach). The least-upkeep
   option wins under [Reach and complexity](#reach-and-complexity), counting
   doing nothing and wording-only changes; on equal upkeep, pick the better
   option for the person meeting the harm. Waiting for a ruling on a rare case
   costs more than its answer is worth. `extremely-rare` stays outside this
   case because doing nothing nearly always has least upkeep, which would empty
   its raised cell; weigh its cost against the loss (cases 1 and 3 still apply).
3. The costlier option's only gain is a guard against a mistake no round has
   found; least upkeep wins, because a crumb of yield is not a real choice.

The winner becomes the correction. Any other choice is real, though a boundary
or user decision still settles it.

Every grounding phase applies this test: vet before referring, rebuttal on
referrals, ruler before naming a winner, ruling chat before recommending and fix
during reconciliation. Any later phase overturns an unsupported referral on
evidence, avoiding unnecessary rulings. Exception: a serious contest or split
still goes to the user for its winner, with the settled option as the ruling
chat's recommendation.

## Audit reports

Return opening evidence and findings in the supplied schema. The runner writes
the heading, target, judged repos and heads, finding numbers and empty fields.
Workflows own opening evidence (such as coverage), and the widening workflow
owns the settling recommendation.

Planning audit reports place excess before missing so an accepted removal can
make gaps inside it moot. Empty fields are checked verdicts. Implementation
audit reports keep local and cross-repo findings in one field because the
location table names owners.

Include only what the workflow requires: planned edits no finding asked for join the opening for
vetting; next-round notes go in the handoff; dropped findings stay out of both. The coverage table
and empty findings show passed checks. Do not list passed checks, files read or verified claims.
Evidence lives only inside its finding. Chat carries nothing about judged work outside the audit
report and handoff; keep only setup or tooling problems in chat.

Return the complete result under [Runner result](#runner-result) (paths and
argument order in
[Phase routing](../../tools/audit-round/CLAUDE.md#phase-routing)). With no
findings, follow [Direct clean completion](#direct-clean-completion).

## Direct clean completion

An audit with no findings skips vet, rebuttal, merge, ruler, fix, glance and
watch, avoiding an empty fix session while automatic series still run. On a
parallel round, direct clean completion applies only when every audit report is
empty. Return a finished result with empty findings under
[Runner result](#runner-result). The runner keeps the audit report or reports in
the evidence repo and lands a clean record.
[Shared implementation forms](implementation-protocol.md#shared-implementation-forms)
and
**Round completion** in `../plan/.agents/references/planning-rules.md`
grant that empty record without separate permission. Its subject uses the
auditing session's tag (or the tag of the first listed auditor that ran on a
clean parallel round) and names every audit in its model record under
[subject-grammar.md](subject-grammar.md). See [Handoff](#handoff) for the
handoff exception. A round made clean via reconciliation uses ordinary fix
completion.

## Tooling mirrors

The design document in `../plan/notes/tooling-design.md`
explains system structure and reasons. The
[user guide](../../apps/docs/src/content/docs/tooling/index.md) explains
purpose, loops, commands and user decisions. Both mirror the AI spec in
doctrine, workflows, launchers and runner (the spec wins on conflict). Update
affected mirror text in the same step whenever a workflow, launcher, shared
reference or runner option changes.

## Runner result

Every unattended phase returns its result in the supplied schema on every
ending, including early stops. The runner writes Markdown from report, watch,
design and pick results. It displays the report and watch Markdown and prints
the paths of the design and pick files. Fix, implementer and close put
their Markdown in `closingNote`. A finished widening fix returns `settling`
(recommendation and one-line reason); other fixes use `null`.

An ending is the end of the phase's work, not the end of a turn. While work
the session started is still running, such as a subagent or a background
command, the phase has not ended. If the assistant's program asks for the
result during such a wait, answer in one line of text that the work is
still running. Return the result once, after all of that work has reported
or the session has stopped it. Without this rule an audit that paused for
its own readers returned `failed` and stopped its run. Case:
`waiting-turn-result` in `../plan/CASES.md`.

- `finished`: all required work is complete.
- `needs-ruling`: only fix or implementer, after writing the final
  ruling for an open decision. The runner displays it, collects the reply and
  resumes the session.
- `failed`: required work remains incomplete. Give a short non-empty `reason`;
  use `null` for `reason` on other statuses.

Each phase judges its own outcome. A clean audit or a vetter accepting every
finding finishes. A permission refusal, missing input, failed required write or unmet gate is
`failed` even when the turn ends normally. A permitted retry that completes all
work is `finished`. Judge what remains blocked, not whether an earlier tool call
failed. Results grant no permission to bypass gates or decide for the user. The
runner validates results and landed subjects without judging tool failures.
