---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - ../../../../../plan/BOUNDARIES.md
  - ../../../../../plan/GROWTH-PATTERNS.md
---

# Watch workflow

The header's files are part of this workflow, with paths relative to this file.
The runner supplies them whole; hand-run sessions read them whole, including any
listed workflow's header. Read each file once. Apply `simple` to the whole
session and skip its confirm-and-wait step.

This workflow governs hand-run watches and automated watches after planning,
plan-scoped implementation or seed-try build-chain rounds.
[round-protocol.md](../../../references/round-protocol.md) owns severity
sequences and ratings;
[Round files](../../../../tools/audit-round/CLAUDE.md#round-files) owns file
names and writer tags. Use the supplied checkout paths. No route reads or writes
an episode file.

Hand-run watches return in chat and write no file or cadence record. Automated
watches return the finished document and grade under **Output** and **Runner
result**.

## Hand-run entry

For `help`, `-h`, `--help` or `?`, show `/watch` or `$watch` usage and stop: an
optional stem or commit selects the episode, omission selects the newest stem
commit across both repos by commit date and `help` shows usage. The `episode`
command resolves commits before stems; a SHA anchors its hosting repo and `HEAD`
forms mean Repo Edu.

Pass the target unchanged (or omit when absent) to
`pnpm audit-round episode [target] --lines <start>-<end>`. Request lines 1-200
first, then subsequent 200-line pages in order until reaching the reported
total. Each call rebuilds the view; if a later call returns `none` after the
view shrinks, stop when the prior range already covers the new total. Do not pin
heads between calls.

Read every returned page. Return the watch in chat in the form **Shape** gives
its grade, following **Voice**: on green the short form, otherwise the grounded
description, grade with evidence and suggested response with reason. On red or
when suggesting a targeted fix plan, add the certainty level and its seed under
**Shape**. On amber, name the area and the horizon in iterations for looking
again under **Watch step**. Ask for the user's decision and stop; never stop an
iteration or schedule a watch yourself. All rules below apply to both routes.

## Watch step

Hand-run watches use `/watch` (Claude, Antigravity) or `$watch` (Codex).
Automated watches run after a planning, plan-scoped implementation or seed-try
build-chain round with findings finishes; clean audits skip them even if due
(hand-run watches remain available). Watches are never serial gates: Claude's
`/watch` runs in a background session (green lets the round finish; red lets the
user stop or pause it), while the runner's watch runs after the round ends and a
red grade stops queued rounds (or pauses only that build chain in a seed try)
until the user decides. Under `/watch`, cadence is advice (look sooner on amber,
skip a couple on green).

The writer owns judgement and final wording. Evidence is bounded to commits reachable from each
repo's `HEAD` (other branches and refs are excluded). Inspect named commits and current artifacts to
ground claims without recomputing membership or counts. Judge whether the correction commits the
glance counted share an unresolved cause; off-plan work and other plans' audits remain evidence.

Grades summarise [Trajectory diagnostic](#trajectory-diagnostic):

- **Green**: converging. Severity is at C or below with no new A, counts shift
  toward low tiers and burden shrinks, holds steady or grows less. No drift and
  no near-term watch needed.
- **Amber**: a yellow flag is forming. A severity max repeated once, a new issue
  kind appeared in one area or substantial or extensive burden increases
  repeated there. Name the area to watch; the glance owns automated cadence.
- **Red**: a yellow flag is conclusive. The same severity max recurs across many
  rounds in one area, new issue kinds keep appearing, extensive burden increases
  go unpaid or drift survives repeated reframes (pointing at the objective).
  Surface for the user to act on now.

Lead with a grounded description: which abstraction is unstable (from commit
clustering) and the structural reason rounds keep reopening it (from reading the
artifact at that cluster).

Grades and response classes are suggestions; the user owns the call, and runner
repeat limits only decide when to look again. Response classes: continue, start
a targeted fix plan, redesign the shape, delete an over-scoped section, hold an
unstable area until evidence arrives, spin off a peer plan or question the
objective when drift persists across reframes.

Useful individual fixes do not prove convergence. When a bounded fix can address
a repeated shared cause across its scope, suggest a targeted fix plan: a small
peer plan owning that part of the parent step with its own steps and audits
(unplanned fixes lack a stem and scope, so audits cannot trace them). On a
seed-try build chain there is no plan or parent step: if a plan would help,
ground the proposed scope and completion test in the seed and build, and never
open a plan, create a stored seed or rank any coder. If the
four-part cost check shows zero recorded occurrences of the defended event, put
a keep-or-delete question first, followed by the seed the certainty level allows, and
suggest a fix plan only if the user keeps the mechanism (do not strongly suggest
a fix plan after finding the event never happened).

On red, and whenever suggesting a targeted fix plan, state certainty grounded in
cited evidence:

1. **Strong**: one shared cause explains the latest rounds, and a later round
   confirmed the scope an earlier watch predicted.
2. **Possible**: one shared cause is visible, but scope rests on this run alone.
3. **None yet**: red, but findings share no single cause or bounded scope. Name
   the missing evidence and suggest another response class.

Certainty sets seed depth under [Shape](#shape). Seeds never design the
implementation (they may recommend a correction method); the user starts the
plan via `init`.

Unlike an audit (which reads the whole artifact and lands fixes or `clean`), the
watch consumes settled commit records and reduced round data after the fact,
reads the artifact only at drifting areas and never sees audit, vet or rebuttal
reports or round transcripts. Read plan-side and implementation-side
trajectories together, including reactive off-plan rework where drift often
shows.

Read finding metadata tokens as follows: `[section:<heading>]` clusters plan
rounds; repeating `[growth-pattern:<label>]` marks growth drift; `[reach:...]`,
`[rarity:...]` and `[harm:...]` state harm facts; `low`, `medium` or `high`
`[complexity:...]` beside `[reach:developer]` or non-`ordinary` `[rarity:...]`
marks an `unpriced-complexity` run (`minus-` reductions never join). On Repo Edu
commits, subject burden marks show `growth-medium` or `growth-high` runs from
`git log --oneline`.

Use only three fields from `roundData` (or `rounds` on a build chain) (never
take over series decisions, model read-out comparisons or Git episode ownership):

- Dropped findings: recognise returning concerns (not accepted; add no severity
  or area counts).
- Round status: distinguish finished from failed, interrupted, awaiting-ruling
  or in-progress rounds; keep unfinished findings visible without treating them
  as completed evidence.
- A phase whose `compactions` value is above zero resumed from a summary. State
  that limit when relying on its audit and discount the completeness of the
  read. Compaction alone changes no grade or response.

Unreadable bullets (including every bullet written before the rarity token) give no partial counts,
though their subjects still supply severity evidence. Current area IDs resolve directly, retired IDs
resolve once into each current area naming them under `splitFrom` and unknown IDs stay unresolved
(no area count, other tokens kept). Broad counts alone never justify redesign; read the named
bullets and artifact to establish a shared structural cause.

When growth repeats or rating/complexity pairs show a run, price it in four parts.

1. How often the defended event occurred or what conditions it needs
   (ground developer reach in recorded events).
2. The simplest mechanism meeting `../plan/BOUNDARIES.md`.
3. The amount and interaction of added obligations.
4. User benefit over that simpler mechanism.

Check alternatives against recorded reasons and user rulings. AI-authored
requirements alone do not settle whether machinery is worth its cost.

Bullets form a run on one piece of machinery only when they name the same
standing rule, state or owner concern (not merely the same section, area or
file). Quote the relevant bullets and price only what they name. Carrying an
existing rule to another surface is not new machinery; grade added agreement and
coordination under common levels without escalating for replication. The step 7
audit at Repo Edu `5c321b66` priced a listing counter that none of its three
bullets named; each had carried session admission to another clone-all surface.
This reading stays advisory after the round (never stops an audit, applies a fix
or settles the user's choice); individual findings still price their own trades.

Graded commits can be narrower than the full episode. In Repo Edu, a file-changing `redesign` commit
whose body says it retires the prior shape starts a new graded window (from the latest such redesign
through `HEAD`). In the plan repo, a fix commit reopening a settled shape plays the same role.
Earlier commits stay only as cross-reframe-drift evidence so settling work after a redesign is not
misgraded as drift of the retired shape.

## Trajectory diagnostic

The watch alone applies this diagnostic to the supplied written subjects and
candidate window-start marks, grounding claims in named commits and current
artifacts without recomputing the episode. On a seed-try build chain, keep the
initial build (`anchor`) as context only. Exclude it from the severity, reach
and burden trajectories, which follow only the chain's audit corrections
(`clean` records still count as direct convergence evidence). Report three
trajectories separately:

- **Severity**: the first tier letter (after skipping optional `!`) before the
  conventional kind, or before the colon when no kind appears. Exclude `init`,
  `settle`, `clean`, `ready`, `implemented`, `closed` and `impl-<n>` (`clean`
  still counts as direct convergence evidence). Convergence trends maximum A to
  D, shifts counts toward low tiers and shrinks round size.
- **Reach**: tier letter case. Uppercase means end-user, lowercase means
  developer and a leading `!` marks an ordinary end-user fault. Zero uppercase
  across rounds shows user-facing faults have stopped regardless of severity
  max.
- **Burden**: leading `growth-<level>` or `pruning-<level>`, with `growth-none`
  for unchanged burden, graded under
  [common complexity levels](../../../references/round-protocol.md#reach-and-complexity).
  Convergence prunes, holds steady or trends growth levels down. A `pruning` run
  shows burden leaving without proving repeated audits are an effective fix
  method. Read each mark against its round's severity, not alternation.

Yellow flags:

- Same severity max across many rounds in the graded window: architectural
  drift; the clustered area is the problem.
- New issue kinds in one area round after round: over-scoped area; recommend
  deletion over patching.
- Run of `growth-medium` or `growth-high` in one area: the
  `../plan/GROWTH-PATTERNS.md` ratchet is
  turning (not any single mark; weigh against serious findings). Respond by
  pricing the machinery under growth pattern 6, not by grading prior rounds.
- Drift surviving two or more reframes or redesigns: the objective or problem
  class is wrong; question the objective rather than redesigning again. Compare
  post-reframe runs without merging counts. This flag warns only and never gates
  the premise, because trying to falsify a judgement produces noise rather than
  a converging pass.
- Decision reversing and re-reversing: insufficient evidence, not misbehaviour.
  Hold the area and gather evidence (codebase, probe or user ruling) instead of
  redesigning or stiffening wording.
- Plan length growing alone is not a stop signal; trajectory and distribution
  are.

**Readiness stop condition**: severity stabilised at C or below across
consecutive rounds with no new A. The user owns the call; stabilisation is the
principle, not a numeric threshold the AI applies on its own. This governs
readiness, not settling (see
**Artifact lifecycle** in `../plan/CLAUDE.md`).

This diagnostic assumes a convergent problem. A diminishing-returns problem
(open-ended coverage over an irregular population) has no fixed point: its
health signal is new findings trending toward zero, and forcing convergence
reads permanent red (surfacing via cross-reframe drift; the user owns the class
call).

## Independence

Judge from the commit record and code, never the doer's reasoning:

- Read supplied evidence, the current artifact or copy code at drifting areas,
  the area model, the named plan (when present) and earlier watch docs in
  `plan-evidence/active/` (or earlier watches of this chain in the try folder).
  Inspect named commits to verify claims without recomputing walks or counts.
- Never read the round transcript, audit, vet or rebuttal reports, fix session,
  other chains or the try comparison report. The latest round enters only
  through landed commits and its retained entry.
- Stay read-only: change nothing, run no writing commands and land no commit.
  The runner publishes admitted automated results.

## Input

The prompt supplies one indented JSON view:

- `repositories`: topic, graded head, anchor, episode token counts, growth and
  complexity runs, and member commits (short sha, date, subject, optional window
  start, unreadable reason and finding prefixes through titles). Bodies, file
  lists and parsed copies stay out of the view; read them from Git only when
  grounding requires them.
- Top-level `tokens` and `growthPatterns`: joined across both repos, naming
  commits with `plan@` or `repo-edu@` short shas.
- `roundData`: reduced per round kind (target, round number, landed commits,
  status, applicable findings and phase compaction counts). Finished rounds keep
  dropped findings only; unfinished rounds keep all findings. An absent key
  means that round kind has no file.

On a seed-try build chain, `Chain watch evidence:` supplies one indented JSON
view for that copy alone: `seed` (`name` and `scope`), `build`, `label`,
`repository`, single graded Repo Edu `head`, build `anchor`, `tokens`, `runs`,
`commits`, grouped `rounds` (with the same status, findings and phase compaction
rules; the current entry is still `in-progress`) and `earlierWatches` of this
chain. `tokens` and `runs` count only the chain's audit corrections, while
`commits` keeps the build `anchor` as context.

Take topic (or label) and graded head or heads from the view without rereading
`HEAD`. Automated runs receive this after the fix when glance says watch is due;
hand-run watches page it under **Hand-run entry**.

## Output

Automated watches return the finished Markdown document and grade in the
supplied schema; hand-run watches return in chat under **Hand-run entry**. Write
no file or cadence record and verify wording before returning (no separate
editing phase).

## Voice

`simple` governs, plus:

- Lead with the grounded description (unstable abstraction and structural
  reason), except on green where the grade leads.
- Explain mechanisms in words; include paths, identifiers or SHAs only where
  needed to verify claims.
- Expand every acronym and coined term on first use.
- Turn tiers into plain words from the rubric with the letter after (`a real bug
  [B]`, never `B-tier`).
- A watch that only restates the severity sequence re-narrates `git log` and
  fails this workflow.

## Shape

Use these sections in order:

1. **Title**: `# <episode stem>: trajectory watch`, then graded heads labelled
   `repo-edu` and `plan`; on a build chain, `# <seed> build <n> (<label>):
   trajectory watch`, then the single graded `repo-edu` head.
2. **What is drifting**: one or two paragraphs of grounded description (one
   unstable abstraction per paragraph, cluster, structural reason, one commit
   per claim). No round-by-round commit walk; state a count or test the watch runs itself only as
   a one-sentence conclusion without method or raw figures.
3. **The grade**: green, amber or red, then one sentence each for severity run,
   clustered area, reach trajectory and burden trajectory (conclusion plus one
   commit; no round-by-round list). Include the four-part price only when it
   bears on a user question. Outside observations take at most one sentence or
   are omitted.
4. **What to do about it**: suggested response class and reason under
   [Watch step](#watch-step).
5. **Targeted fix plan**: on red or when suggesting a targeted fix plan. Open
   with plain certainty ("I strongly suggest a targeted fix plan", "You might
   consider a targeted fix plan" or "The watch is red, but I cannot yet propose
   a targeted fix plan"), then the seed allowed:
   - **Strong**: **name** (problem area, never fix, under
     **Prior attempts** in `../plan/.agents/references/planning-rules.md`),
     **Baseline** (drift evidence with commits), **scope** (complete owned part of parent step, or
     the seed and build on a build chain), **done-test** (the completion condition one audit round
     can check) and **owner note** (parent step sentence naming the new plan; omit on a build chain,
     where no parent step exists).
   - **Possible**: scope and done-test only (grounded in the seed and build on a build chain).
   - **None yet**: no seed; name the missing evidence.
6. **When to look again**: amber names the area to watch; red says to act now;
   green omits this section.

A green watch publishes only the title, **The grade** (one paragraph: grade, what converges and all
three trajectories in one sentence each) and **What to do about it** (one or two sentences),
omitting **What is drifting**, four-part prices, dropped or unfinished findings and every evidence
limit except a compaction note. Still read and price in full to reach green; the short output avoids
unused text because on green nothing reads past grade and response (glance reads the record and the
next watch rebuilds from the view). Keep findings in the round transcript.

## Final wording

Read the watch as the user will and fix unclear wording (on green, skip 1 and
4):

1. Does it explain the unstable abstraction and why rounds keep reopening it?
2. Does each cited piece of evidence clearly support its claim?
3. Is the reason for the suggested response clear?
4. Does certainty match cited evidence, and is the seed free of design?
5. Can the reader follow every sentence without `git log` open beside it?

Keep wording consistent with evidence and judgement. Never append critiques,
change lists or draft notes.

## Runner result

For an automated watch, follow
[Runner result](../../../references/round-protocol.md#runner-result).
