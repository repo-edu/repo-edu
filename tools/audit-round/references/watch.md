# Watch

This file describes the watch that follows a round: the glance that decides whether it is due, the
watch record and the episode evidence. Read
[`glossaries/audit-round.md`](../../../glossaries/audit-round.md) and the runner's
[CLAUDE.md](../CLAUDE.md) first. See [Ownership](ownership.md) for the source files.

## Watch

`concludeFixed` in `round-completion.ts` dispatches the watch that follows a round to
`runPlanWatch` for plan targets and `runChainWatch` for seed-try build chains. The glance decides
from the commit record and the watch's own history whether a watch is due, and only a due glance
runs `watch` to return the finished document and grade.

**When it runs.**

- The watch runs only after a plan round or a seed-try build-chain round with audit findings that
  finished (single-lane, parallel with one non-empty report or merged fix), because a round
  awaiting a ruling has not proved its work landed. Nothing is lost, since the glance counts audit
  correction commits and not rounds. A fix that drops everything still reaches the glance, though
  its clean record contributes nothing.
- A clean audit never calls the glance. Ordinary `round-commits` targets and file audits
  (`file-audit run`) run without a glance or a watch.
- A round given no watch target, which is what `--no-watch` does on a plan round, consults no
  glance at all. Build chains have no `--no-watch` option.
- The glance is a dependency the runner supplies from `glance.ts`, not a phase, so a not-due round
  starts no session for it.

**What it reads.** For a plan round, the audited plan's stem comes from `planStem` and selects both
the glance record and the joined watch evidence. Only a due glance computes and formats the Git
episode and the plan's existing round-kind data files, once after the fix. For a seed-try build
chain, the try folder and original commit label select that chain's history starting at the build
commit in the copy, using the chain's distinct landed Repo Edu commits from
`<commit-label>-rounds.json` and the copy's current area model (excluding unrelated commits, the
main checkout, other chains and plan history). Only a due chain glance projects
`formatChainWatchEvidence` from the exact same selected commits and graded copy head and starts
the watch session, supplying the seed name and scope, build number, series label, build anchor,
single graded Repo Edu head, commits, grouped rounds and earlier watches of this chain. The chain
watch loads `.agents/skills/watch/references/workflow.md` and its `reads` from the runner
installation (so a copy predating this workflow still gets the matching instructions) while keeping
the working directory, code, Git history and area model in the copy. Neither route passes a
transcript or audit report; only the writer's prompt receives the snapshot, separately from its
empty phase-argument list.

**Who writes it.** The watch writer owns both the judgement and the final wording. `watchPhase`
reads the writer directly from the work class's audit level (not through `auditRoles`): its
assistant, model and effort are the `watch` field of `planningAudit` for planning rounds,
`implementationAudit` for plan-scoped implementation rounds and borrowed
`implementationAudit.watch` for seed-try build chains. The watch runs once the transcript holds
the round.

**The result.** The assistant boundary validates the watch's document and grade. Both
`runPlanWatch` and `runChainWatch` publish a finished watch even when its session compacted.

1. On a plan round, it saves the document in `-9-watch.<tag>.md` in `plan-evidence/active/` and
   then atomically replaces only its episode's cadence entry in `watch.json`. A failed document
   write skips the record write. A failed record write leaves the valid document and the earlier
   record in place.
2. On a seed-try build chain, it saves the document in `-9-watch.<tag>.md` inside
   `plan-evidence/file-audits/tries/<seed>/try-<n>/` and only after that succeeds publishes
   `StoredWatchResult` (`grade`, `head` and document basename) beside the watch measurement on the
   fix-owning entry (single report, sole non-empty lane or finished merge entry) in
   `<commit-label>-rounds.json`. It leaves `watch.json` untouched. A new try starts its own watch
   history. Continuing an unfinished try uses the watches already in that try's folder.
3. The runner also shows the document in the terminal and transcript (and emits a `report` event on
   the coder's `chain-<i>` lane for a build chain, or on `laneId: null` for a parallel plan round).

A failed glance, watch session, document write or publication stops the round (`phase: "watch"`)
without advancing the grade while preserving any landed fix; rerunning the eligible stopped round
reuses the settled account and starts a fresh watch if due. If a chain watch succeeded and only the
later series decision failed, rerunning carries the saved `StoredWatchResult` through the rewrite
of the same round without running a second watch on the same head.

A finished round reports the returned grade. On a plan target, the command runner ends the series
on red so no further round starts before the user acts on the watch. On a seed-try build chain, a
red round finishes without a series answer and `seed-try-chain.ts` pauses only that chain as
`red-watch` while sibling chains finish.

### Glance

`glance.ts` decides from an episode and the watch record whether the trajectory watch is due. The
thresholds are code because they apply without the user in the loop.

**What counts.**

- Each file-changing audit correction commit for the selected plan (`P2` or `I2`) or the selected
  build (`T2` with that build's audit opening) counts once per area with an A–C correction across
  all step scopes of a plan or rounds of a chain. Repo Edu groups by finding area and planning
  groups by finding section.
- D-only work, clean records (including `T3`), deferral-only records, planned steps and the chain's
  initial build (`T1`) do not count.
- Off-plan work and other plans' audits remain watch evidence on plans but do not advance the
  count. Otherwise maintenance work could trigger a watch on the first audit of a new step scope.
  Build chains exclude unrelated commits outside the chain's build and series records.
- A subject the grammar refuses or an unreadable finding set supplies no correction count. The
  episode retains the unreadable evidence.

**Thresholds.** Green waits for three audit correction commits in one area. Amber and red wait for
two. Red has no early trigger, because the runner already stops the sequence (or pauses the build
chain) on it, so the user has acted before a next round can run. Severity, reach and growth have
no early trigger.

**The episode.** The episode uses a supplied topic from the audited plan for every plan glance, or
the build commit and chain round data for every seed-try build-chain glance (`runChainGlance`).
The episode reader also serves hand-run default-topic resolution.

The decision's sentence opens its own section of the log and the terminal as `[glance]`.

### The watch record

Plan watches keep their history in `watch.json` in the shared cache, which is how plan cadence
survives between rounds. Seed-try build chains never read or write `watch.json`; they keep each
admitted `StoredWatchResult` (`grade`, `head` and document basename) on the fix-owning entry of
`<commit-label>-rounds.json` in the try folder, so concurrent chains never contend on one file.
The watch workflow and the runner grammar own `watch.json`'s shape. `resolveCacheRoot` in
`startup.ts` is the one owner of where the cache lives, so the update stamps and the watch record
resolve the same way.

- Each plan episode records both repositories' graded heads beside one grade and written date.
- The plan glance counts from the plan head for planning rounds and from the Repo Edu head for
  implementation rounds; the chain glance counts strictly after the last stored graded copy head on
  the chain's history.
- The record is read as data: a missing, unreadable or old-format entry, or a recorded head off
  HEAD's history, is no record.
- No record reads as green and counts from the episode's anchor (the earliest commit carrying the
  stem on a plan, or the build commit on a build chain). Unstemmed history has no eligible audits,
  so a first round never earns a watch by being first.
- `glance.ts` atomically writes the plan cadence entry that `round-completion.ts` has admitted,
  for the runner's sequence decision. `round-completion.ts` orders that write (and, on a build
  chain, the `StoredWatchResult` round-data update) after the admitted document.

### Episode evidence

`episode.ts` owns episode membership and history facts for the glance and the joined watch
evidence. No episode file is written.

- It joins both repos' commits under the plan's stem, includes rework touching the topic's
  artifacts and retains both repositories' heads and anchors.
- `episode-log.ts` reads Git's commit dates, bodies, touched paths and renames.
- `episode-facts.ts` checks body finding counts against subject severity. It derives episode-level
  token counts and repeated-growth evidence without grading them.
- Every member keeps its complete findings or an unreadable reason. Unreadable findings contribute
  no partial counts.
- Current areas resolve directly and retired areas resolve through `splitFrom`. An unknown location
  stays on its original finding.
- Redesigns and widening renames mark their commits as possible new graded windows for the watch
  to judge.

`readWatchEvidence` selects the topic's round-data folder through `planRoundDataFolder` (the round
folder for an active plan, the plan's archive folder once closed, or empty round data when no
active or archived plan has that topic) and joins both histories with that plan's existing planning
and implementation round data. `formatWatchEvidence` projects that into one indented view:

- the repositories, their heads, anchors, episode-level counts and runs;
- each commit's six-character SHA, date, written subject, window candidate, unreadable reason and
  finding prefixes through their titles;
- each round's identity, landed commits, status, applicable findings and phase compaction counts;
- at the joined top level, token counts and repeated-growth evidence across both repos, where
  repeated-growth commits use short `plan@` or `repo-edu@` SHAs.

It returns that serialised view beside the two typed heads from the same projection. The runner
uses both, while the hand-run [episode](commands.md#episode) command pages only the view.

For a seed-try build chain, `readChainEpisode` and `formatChainWatchEvidence` share the same Git
reader, subject and finding readers, area resolution, episode facts and round-compaction rules
against the copy's single history and `<commit-label>-rounds.json`, deriving `tokens` and `runs`
from the chain's audit corrections alone while keeping the build commit in `commits` as context.
`formatChainWatchEvidence` returns the serialised chain view (`seed`, `build`, `label`,
`repository`, `head`, `anchor`, `tokens`, `runs`, `commits`, `rounds` and `earlierWatches`)
beside the single graded copy head.
