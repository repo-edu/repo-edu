# Output

This file describes what the audit-round runner prints and records while a run is in progress: the
settings header, the status line, the log, the transcript and the notices. Read
[`glossaries/audit-round.md`](../../../glossaries/audit-round.md) and the runner's
[CLAUDE.md](../CLAUDE.md) first. See [Ownership](ownership.md) for the source files.

The runner documentation owns the neighbouring subjects: file names and round data under
[Round files](targets-and-files.md#round-files), the continued round under
[Stopped rounds](targets-and-files.md#stopped-rounds) and the token readings of each assistant under
[Assistant sessions](sessions.md#assistant-sessions).

## Owners

- `output.ts` owns terminal presentation, incremental run recording and slot-level viewer event
  emission. It uses `round-paths.ts` for file names and round identity.
- `run-clock.ts` owns what the time readings count.
- `terminal.ts` renders assistant Markdown for the terminal, classifies writes as `milestone` or
  `detail` and supplies the attached milestone-only terminal adapter (`createAttachedTerminal`).
- `viewer-protocol.ts`, `viewer-host.ts`, `viewer-events.ts` and `viewer-client.ts` own the typed
  hierarchical run-event stream, viewer-to-runner request schema, run-switcher entry schemas, fixed
  viewer URL, cache-root/socket path helpers and best-effort NDJSON Unix-socket client.
- `model-change.ts` owns the non-blocking model and effort notice.
- `run-files.ts` completes each required write before returning to its caller. No complete
  transcript accumulates in memory.

## Run description

A run description names the run, lists the phases it may run and locates its files:

- Every audit round and every started implementation step records a log and a transcript.
- A round on an active plan updates one machine-readable per-plan data file.
- A commit audit updates its label's machine-readable series data file.
- A file audit updates its source's machine-readable round data file in
  `plan-evidence/file-audits/<source path>/`.
- A seed try records each build's transcript and log (`build-<n>.md`/`.log`), each chain's `commit-`
  round files and round data, `report.log`, `report.md` and `try.json` in
  `plan-evidence/file-audits/tries/<seed>/try-<n>/`. Concurrent builds and chains multiplex their
  live status lines through `seed-try-output.ts`. Both `build` and `keep` name the try and
  [archive entry](commands.md#archiving-a-seed-try) to push on `repo-edu-tries/main`.
  An open try stays local. A failed archive or removal names the saved work and the retry
  command. If the kept commits landed but the record was not saved, the runner names the chain
  and every ID it read. If the read failed or the count differed, it gives the range from the
  previous `HEAD` to inspect. The user removes only the picked commits from Repo Edu and repeats
  the keep once the record can be saved. A stopped try must wait for that repair before `build`.
- A close, a split call and a plan init call record only their log.

Startup messages go only to the terminal. The terminal and log show the run title before the
models table. Each later phase repeats the title above its start line, including each vetter and
a fix resuming after a ruling.

## Settings header

Each entry of the run description carries its phase, so the settings header reports the model and
effort that phase will run on, each in its own aligned column.

- The rows keep the order the round runs its phases in, with the vetters in panel order, so the
  header reads as the round runs. Concurrent rows carry the slot names in
  [Recorder slots](#recorder-slots) (such as `vet <tag>` and, on a multi-auditor round,
  `audit <n>`, `vet <n> <tag>`, `rebut <n>` and `rule <n>`).
- A pinned model reads as the release its assistant resolved it to at startup, so every row names a
  release.
- A phase whose two fields came from different places names both, model first.

Each row names what set its model and effort:

| Source text | Meaning |
| --- | --- |
| `--auditor` | The option named the field |
| `--models` or `--model` | The split call's option named the field |
| `audit-round auditors` | A listed auditor |
| `audit-round seed-try auditors` | The seed-try auditor running a seed-try report session |
| `audit-round seed-try coders` | A coder in `fileAudit.seedTry.coders` building or fixing a seed try |
| `audit-round <class> vetters` | A vetter (`planning`, `implementation`, `file-audit` or `seed-try`) |
| `stored round panel` | The vetter selection saved before the round stopped |
| `stored round ruler` | The ruler selection saved before the round stopped |
| `audit-round <class> merger` | The merger (`planning`, `implementation` or `file-audit`) |
| `audit-round <class> ruler` | The ruler |
| `audit-round <class> watch` | The watch |
| `audit-round plan-design designers` | A designer in `planDesign.designers` |
| `audit-round plan-design picker` | The picker in `planDesign.picker` |
| `audit-round split designers` | A designer in the split settings |
| `audit-round split picker` | The picker in the split settings |
| `audit-round settings` | The close's own pin |
| `audit-round defaults` | The field reads the assistant's default selection |

## Recorder slots

The output holds its round mark. `start` returns a recorder for one assistant invocation. The phase
name identifies its slot. In five concurrent cases the slot name also identifies the session.

- `vet <tag>` uses the vetter's tag from its vet report's filename.
- `audit <n>`, `vet <n> <tag>`, `rebut <n>` and `rule <n>` use the auditor's 1-based position in
  the round's auditor list on a multi-auditor round so parallel report pipelines hold their texts
  until each finishes and prefix their tool lines cleanly.
- `design <n>` uses the split designer's position in this call, starting at 1. Saved design numbers
  continue across calls.
- `plan-design <n>` uses the plan designer's 1-based position in `planDesign.designers`.
- `implement <n>` uses the coder's 1-based position in `fileAudit.seedTry.coders` during a seed-try
  build (a plan-step `implement` uses bare `implement`).

Status stamps and tool lines for those concurrent sessions carry the session's slot name. The runner
holds each vetter's text until that vetter ends, so the text stands together under the vetter's
transcript heading. A designer's or seed-build coder's text prints as it arrives under its own
stamp. A split keeps no transcript, and held text would leave a design call silent until its first
designer ends; each seed build writes to its own transcript file.

- The live status line joins every running slot's stamp and every running
  [runner step](#runner-steps).
- `finish` accepts an optional compact outcome summary line built from the phase's checked result
  in `phase-outcome.ts` and passed from `assistant.ts`. `setSlotOutcome` publishes a slot's summary
  line after post-phase settlement finishes (used by `runFix` once landed records and seeds settle).
- Releasing an invocation that never finished fixes its time and closing stamp in memory only, so a
  failed record write cannot hide the phase's outcome. The round's finish writes its held text and
  stamp.

## Runner steps

`step` reports one piece of the runner's own work the way a phase is reported. It prints
`[<name>] starting`, joins the live status line with the step's three time readings and ends with
`[<name>] <time>  <outcome>`. A step that throws ends as `did not finish`. A split call's steps
are:

- `lock wait`, only when another call holds the split lock, ending as `acquired`;
- `try <n>`, the move tool's trial of design `n`, ending as `clean`, `changed` or `refused`;
- `pnpm check` and `pnpm test <package>`, each ending as `passed` or `failed`;
- `commit`, ending with the split commit's hash and subject.

Without these lines, the time a call spends outside its sessions has no line that explains it.

`keep` writes a text to the log alone and returns the log's path. A split call keeps a failed
check's output this way, and its result message names the path in place of the output.

## Measurements

The output keeps context observations and each started slot's model selection, time, tokens, peak
context and compaction count.

- A phase starts with its launch selection, then its assistant's model feedback replaces it.
- Each finished assistant invocation adds its elapsed time to the phase's time.
- Each assistant's latest session totals replace the earlier reading, so a resumed fix counts each
  token once.
- Each phase prints its per-model input, cached input and output totals beside its elapsed time.
- Round data includes the compaction count for each round phase, including the watch.
  It warns once when audit, vet, rebuttal, merge, ruler or fix first compacts.

## Time readings

Every status stamp shows three assistant times, as `[fix] 01:00  round 03:05  run 42:10`: the
phase's, the round's and the run's. A split call is no round, so its stamps name the middle
reading `split`, as `[pick] 02:16  split 02:20  run 02:24`, and a plan init call names it `init`,
as `[plan-pick] 01:40  init 03:10  run 03:12`.

- Every logged tool line opens with its step's own time: the assistant time since the previous
  tool line, or since the phase start for the first. The round's and the run's totals
  follow it.
- The run's ending lines repeat its reading, so it survives the last stamp.
- Every ending of a split call prints `Split time <split>, run time <run>.` above its last line,
  because the split result or a try's ending stays last. Every ending of a plan init call prints
  `Plan init time <init>, run time <run>.` above its closing line.
- Minutes count on past the hour, as `102:10`, so every such reading keeps one shape.
- A `split run` with a selector and a `file-audit run next` call end with a line of their own for
  the run's reading and that reading divided by the files the count line names, as
  `Run time 1:12 h, average 14:31 min per file.` Each reads in hours and minutes from the hour on,
  in minutes and seconds from the minute on and in seconds below it, as `42 s`. A call on many
  files runs for hours, and the unit names the leading field so that total cannot be read as
  minutes.
- The readings are display only. Round data keeps per-phase milliseconds and no run total.

`runCommand` creates one clock per run and hands it to every output, so a chained run's
rounds, implementation and close share it. Each output takes its round mark at construction.

A round measures its assistants, so time the user holds is not the run's. Printing the ruling
notice opens a wait, and an accepted answer or an ended wait closes it. Each phase, each round and
the run read the same waiting total through their own mark. A wait therefore leaves all
three alike, and one rule serves every reading.

## Context growth

Two baselines measure context growth:

- A written status stamp reports the tokens added since the previous written stamp.
- A logged tool line reports the tokens added since the previous tool line, beside the time since
  it.

Both chain into the totals beside them. A fresh phase starts its stamp baseline at zero, and a
resumed phase reports no first change.

## Terminal rendering

`terminal.ts` renders assistant Markdown through the `pi-tui` Markdown component
(`@earendil-works/pi-tui`, which replaced Glow) at the current terminal width.

- It preserves paragraph spacing, nested lists and source finding numbers, and it keeps tables
  aligned.
- It uses cyan for inline code without background blocks.
- It honours `NO_COLOR`; set `NO_COLOR=1` to disable colour.
- It writes the rendered document directly and uses log-update only for the live status line, so
  permanent text is not wrapped twice.
- Redirected output retains the original Markdown.

Preserve these qualities when changing terminal rendering.

## What reaches the terminal, the log and the transcript

- The log records each tool invocation once, with shell wrappers removed. Invocation lines stay
  complete in the log. Only terminal tool lines shorten.
- Assistant texts stay complete in Markdown.
- Text the runner prints for the user to read is prose, never a JSON object. A reader has to
  take an object apart before reading it. A split result is its word and its message, and a failed
  schema check lists its issues one per line. `errorMessage` in `feedback.ts` owns the text of an
  error, so a schema failure reads the same wherever it surfaces. The log's result objects, the
  tool lines and the answer form that `ruling` prints for a chat assistant are not such text.
- The runner shows the Markdown it writes from a phase result in the terminal and in the
  transcript when the run has one, except that a ruler report saves its full `# Ruler report`
  (including `## Evidence`) to `-6-rule.<tag>.md` while emitting only its optional drift note,
  rulings and `Full evidence: \`<basename>\`` pointer to the terminal, transcript and viewer. It
  keeps the result object in the log. For `plan-design` it logs only `status` and `reason` from
  that object to avoid copying the four answers into the log.
- A split call prints the paths of the designs and the pick report it saves in place of their
  text, and a plan init call prints the paths of the independent designs it saves in place of their
  Markdown text. The files read better in an editor, and their text would bury the lines that
  follow.
- Assistant output goes through the normal phase output, so launch prompts stay in the log and
  never reach the terminal. Supplied instruction files appear in the log by path only; their full
  contents go to the assistant.

## Ruling notice

`beginRuling` releases the live status display and prints the ruling notice in place of the
ruling's text. The notice names:

- the round or step;
- the target;
- the ruling file, when a fix or implementer wrote one;
- the round's reports, when the runner asks before the fix;
- the findings that need a winner and the findings that need a choice;
- whose model runs the fix;
- the command for each of Claude, Codex and Antigravity, using the wording shared with the
  dialog under [Ruling wait](rounds.md#ruling-wait).

`endRuling` excludes the user's waiting time and records an accepted answer's winners, choices and
reply in the log and the transcript before any fix process starts or resumes.

## Model-change notice

Each assistant's reported model line is followed by the model-change notice when the comparison
below differs. Every round phase and the close compare the same way.

- The notice reads every active and archived plan's checked round data. It compares the reported
  model and effort with the newest earlier reading by the same assistant on the same launched
  selection, whatever phase ran it.
- The launched selection is what the settings named before the assistant resolved any alias. An
  alias that now resolves to another release therefore warns, and so does a tool running another
  release or effort than it did on that selection before.
- A changed launched selection is already visible in the settings header, so a coder rotation or an
  edited default is no warning.
- A first observation, a different assistant and an unchanged reading produce no notice.
- A phase entry recorded before the launched selection was kept matches nothing.
- Invalid round data still stops the run before an assistant starts.

## Direct-fix notice

When a file audit finishes and its fix landed one or more commits in Repo Edu,
`file-audit-output.ts` prints a boxed notice of its own after the file-audit result line. No session
writes it; the runner builds it from the fix's settled findings and the landed Repo Edu commits:

- it states that code changed in Repo Edu with no plan and that no audit has read the commit;
- it names each landed commit by its six-character ID;
- it lists each applied finding (`kept` or `unmatched`) with its final tier and title;
- it prints the `pnpm audit-round round-commits` command that audits the commit(s).

A file audit that landed no commit (sound or seed-only) prints no such notice. At the end of a
`file-audit run next` call, `fileAuditRunSummary` repeats each file's landed direct-fix commit(s)
and `round-commits` command directly under that file's entry.

## Seed notice

When a file audit finishes and its record holds one or more seeds, `file-audit-output.ts` prints
the seed notice after the file-audit result line and any direct-fix notice. No session writes it;
the runner builds it from the record's seeds:

- it states that the findings need a plan and that no code changed for them;
- it lists each seed with its tier, name, rarity and harm (harm only when rarity is not
  `ordinary`), followed by the `pnpm audit-round file-audit build` command that tries it;
- it prints the `pnpm audit-round file-audit print` command that shows scope and files;
- it names the two other choices: open a plan from a seed in a chat, or leave it stored.

The notice has no rule of its own, so it reads on from the result line or the direct-fix notice's
closing rule. A file audit whose record holds no seed prints no such notice. At the end of a
`file-audit run next` call, `fileAuditRunSummary` repeats each file's seed names under that file's
entry. Both name the seeds because `file-audit build` takes a seed's name and the result line gives
only a count.

## Event stream

Alongside durable `.log`, `.md`, `round-data` and `commitStamps` recording, `tools/audit-round`
emits a typed hierarchical run-event stream to an optional `ViewerSink` passed beside the
terminal.

The shared contract is exported through two narrow subpaths:

- `@repo-edu/audit-round/viewer-protocol` (`viewer-protocol.ts`): browser-safe Zod schemas (zero
  `node:*` imports) for all 21 event types, the viewer-to-runner request schema
  (`viewerRequestSchema`, accepting `{"type":"stop-after-round"}`), `WaitingRuling`, run-switcher
  entries (`ViewerRunEntry`) and the fixed viewer URL constant (`http://127.0.0.1:4317`).
- `@repo-edu/audit-round/viewer-host` (`viewer-host.ts`): Node-only wrapper around
  `resolveCacheRoot` (`resolveViewerCacheRoot`) and `<cacheRoot>/viewer.sock` (`viewerSocketPath`).

### Hierarchy and events

Events model every long-running command (see [Viewer attachment](#viewer-attachment)) across four
levels:

1. `run` covers one CLI invocation (`run-started`, `stop-requested`, `run-finished`) with a unique
   `runId` and wall-clock timestamps. `run-started` carries the invocation's start time so the wall
   clock includes target selection even when the viewer attaches later, plus `continues` (defaulting
   to `[]`) listing the round targets whose earlier work the run continues: the plan stem for `run`,
   `round` and `implement`; the commit label for `round-commits`; the file label for
   `file-audit run` and the first file of `file-audit run next`; the chain targets `try-<seed>-<i>`
   for `file-audit build` and the first seed of `file-audit build next` when `isContinuingSeedTry`
   holds; and `[]` for `init`, `split`, `close` and new seed tries.
   For `file-audit run next` and `file-audit build next`, the run target names the operation and
   the first selected filename or seed. A batch adds its upper limit. The label stays fixed
   because later selections can change. The title gives the full source path for file audits.
   `stop-requested` carries no round; the runner emits it once, beside an ordinary `notice`, when
   an attached `run`, `round` or `round-commits` run accepts `{"type":"stop-after-round"}` (later
   requests are ignored, and earlier-run replay skips it because it names no round).

2. `lane` identifies a branch. The viewer shows parallel coders (`chain-<i>`) side by side in
   the first column and parallel auditors (`auditor-<n>`) side by side in the second. Shared
   work follows below the branches. Single-lane commands use `default`.
   Every `lane-updated` event carries `roundId`. Auditor updates use the round's ID. So do
   `default` updates for a file audit with one auditor, starting after `round-started`.
   Run-wide `default` and `chain-<i>` updates use `null`. In a seed batch each coder update
   belongs to the seed named by the latest run-wide `section` notice.

   The labels `Auditor <n>` and `Coder <n>` name the role in the viewer's tooltips. Assistant,
   model and effort have their own fields. The `default` label gives the run target or audited
   file path. `emitSeedTryLanes` compares every field before skipping a duplicate update.
   A coder's lane sends `building` during the build and `auditing` during the chain's rounds.
   Before resuming an unfinished build, `completeBuild` sets it to `in-progress` and keeps its
   session and elapsed time. It leaves landed builds and waiting rulings alone. Auditor lanes
   and `default` use `in-progress` for running work.

   `RoundOutput` updates auditor lanes when a parallel round opens, when each review ends and
   on `finish` for any unsettled lanes. This applies to plan, commit, file and seed-try chain
   rounds. With `laneId: null` it routes `audit <n>`, `vet <n> <tag>`, `rebut <n>` and `rule <n>`
   to `auditor-<n>`. Shared `merge`, `fix`, `watch` and ruling events keep `laneId: null`.
   Inside a seed try, each slot, `report` and ruling stays on its coder's `chain-<i>` lane.
   Auditor updates still carry the chain round's `roundId`. Only the shared `try-report` runs
   with `laneId: null`.

   A red watch pauses the chain and sets its lane status to `red-watch`. The run takes that
   status unless a failure, ruling wait or interruption takes precedence. The chain notice
   names the seed, coder number, watch path and build command. The stopped-try summary gives
   the watch path and the paused chain's `keep` command.
   The closing notice gives the build command. Plan rounds and chained deferral rounds stopping
   on a red watch also emit `red-watch` on `default` and `run-finished` with exit code `0`.

3. `round` is one opened `RoundOutput`. Its `round-started` event carries the title, stage
   `label`, target, `spanLabel`, log and transcript paths, planned phase selections and
   `stopAfter`. The runner supplies the stage label shown in the first column. The full title
   stays in the tooltip.

   | Work | Stage label |
   | --- | --- |
   | Plan init | `init` |
   | Planning round | `Widen <n>` or `Detail <n>`, counting from the latest settle or reopen marker |
   | Implementation step | `Step <n>` |
   | Implementation audit | `Audit S<scope>` for round 1 of that scope, then `Audit S<scope> ·<n>` |
   | Chained planning round for deferrals | `Defer S<scope>` with a step scope, otherwise `Defer` |
   | Commit series, file audit or seed-try chain round | `Round <n>` |
   | Seed build or try report | `Build` or `Report` |
   | Close | `Close` |
   | Split | `file <k>` for a selector, `design` or `pick` for a single entry, otherwise `split` |

   Without an explicit label, `RoundOutput` uses the run's `span` or, if absent, `round`.
   The viewer orders parallel coders' rows by the number in `Round <n>`. The counter in
   `roundId` counts the whole run.

   Batch headings travel separately as `notice` events with level `section` and `null` for
   `laneId`, `roundId` and `slotKey`. `file-audit run next` sends `File <k>` before each file.
   `file-audit build next` sends `Seed <k> of <total>: <name>` before each seed. The viewer
   groups the following stages under that heading. A round's own `section` notice carries
   its `roundId` and starts no batch group.

   `stopAfter` defaults to `false`. Every round opened by `run`, `round` or `round-commits`
   sends `true`, including chained deferral rounds and `--auditor` rounds. Standalone
   `implement`, `init`, `close` and `split` calls, file audits and seed tries send `false`.

4. `slot`: individual phase invocations, kept audits and runner steps (`slot-kept`, `slot-started`,
   `session`, `model`, `context`, `tokens`, `compaction`, `text`, `tool`, `diagnostic`,
   `slot-finished`, `slot-outcome`).

Key emission rules:

- **Kept audits (`slot-kept`).** When `roundRun` or `multiFileRoundRun` continues a stopped round,
  its run names each finished audit that the round keeps and `RoundOutput` emits one `slot-kept`
  event per kept audit right after `round-started`. Each carries the round, lane (`auditor-<n>` on
  parallel non-chain rounds, else the output's lane), `slotKey` (`audit` or `audit <n>`, matching
  `RoundOutput.start`), `phase: "audit"`, `auditor` (1-based auditor position on multi-auditor
  rounds, else `null`), `assistant`, `selection` (`model`, `effort` and capability `tag`),
  `reportPath` and `outcome` (the kept audit's finding summary line from `auditOutcomeSummary` in
  `phase-outcome.ts`, excluding any unmatched fix record bullets). Only kept audits emit the event.
- **Auditor position (`auditor`).** Every `slot-started` and `slot-kept` event carries a required
  `auditor` field holding the 1-based auditor position for multi-auditor `audit`, `vet`, `rebut`
  and `rule` slots (both outside a chain and inside a seed-try chain) and `null` for single-auditor
  phases, converging phases and runner steps.
- **Summary lines (`slot-finished.outcome` and `slot-outcome`).** `phase-outcome.ts` builds each
  assistant phase's compact summary line from its checked result. `assistant.ts` passes that line
  to `PhaseRecorder.finish`, so `slot-finished.outcome` carries it for `audit`, `vet`, `rebut`,
  `rule`, `merge`, `design`, `pick`, `try-report` and a `fix` that stops with `needs-ruling`
  (`needs ruling`), while failed phases, `watch` (whose grade badge is its summary), `implement`,
  `plan-design`, `plan-pick`, `close` and a finished `fix` send `null`. Once `runFix` validates
  landed commits and calls `settleRoundFindings`, it sends the settled fix summary (and any
  widening settling advice) through `RoundOutput.setSlotOutcome` as a `slot-outcome` event carrying
  `laneId`, `roundId`, `slotKey` and a non-empty `outcome`.
- **Unheld live prose and unconditional tool events.** `RoundOutput` emits `text` events
  immediately even for phases whose plain terminal and `.md` output stays buffered in `held`
  (`vet` and multi-report `audit`/`vet`/`rebut`/`rule`), and emits structured `tool` events
  regardless of `-v`.
- **Runner-written documents.** `report` events carry the Markdown of documents that send no
  `text` event: the watch document, split design and pick documents, plan design documents and the
  seed-try report. Watch `report` events also carry `grade` (`green`, `amber` or `red`) when
  admitted (rejected on non-watch reports, omitted on older logs), and `watchDocument` logs plain
  `[watch] grade: <grade>` while writing a `grade:<grade>` milestone to the terminal before the
  Markdown document. Their path field is a display label only.
- **Runner messages.** `notice` events carry every runner message (`info`, `warning` or `section`),
  whether printed through `RoundOutput` (`message`, `section`, `warning`, `cleanCompletion`,
  `dialogFailed`, model-change/compaction warnings, closing lines) or straight to the terminal by
  `command.ts` or a stage output. Red-watch stop notices in `command.ts` and `seed-try-chain.ts`
  emit at `warning` level so the viewer keeps them prominent.
- **Report paths on `slot-started`.** `audit`, `vet`, `rebut`, `rule` and `merge` slots carry the
  output report path built by **Phase routing**, matching the paths listed in `ruling-requested`.
- **Capability tags on `slot-started` and `model`.** Each AI slot carries its three-letter
  capability `tag` inside `selection` (`null` when a runtime `model` event reports an unsupported
  effort; runner `step` slots emit `selection: null`).
- **Slot clocks.** Every slot event except `slot-kept` and `slot-outcome` carries
  `{ slotMs, spanLabel, spanMs, runMs }` in milliseconds from the emitting output's `RunClock`
  (excluding ruling waits). A kept audit did no work in the new run and `slot-outcome` arrives after
  the slot finished, so both omit the clock.
- **Rulings.** `beginRuling` emits `ruling-requested` with `WaitingRuling` and the ruling file's
  text read once when the wait starts (`null` for pre-fix questions with no ruling file).
  `endRuling` emits `ruling-answered` keyed by the ruling's target.

### Terminal line kinds

`RoundOutput` and stage outputs format each terminal line once and classify every `Terminal.write`
as either `milestone` (the default when omitted) or `detail`. Markdown writes (`"markdown"`) are
always `detail`.

- `detail` writes: the models table, session and model lines, the stamp before a text, assistant
  Markdown prose, the watch document, diagnostics, tool lines and the try report's Markdown.
- `milestone` writes: everything else (the opening box, phase start blocks, closing stamps,
  `[<slot>] <status>` lines, `[watch] grade: <grade>` lines styled on a TTY via `grade:<tone>`
  and honouring `NO_COLOR`, runner step lines, `Warning:` lines, ruling notices, direct-fix
  notices, seed notices, failure/`Session:`/`Rerun:` lines, closing summaries including
  `Report: <path>` and runner messages).

### Viewer attachment

Long-running commands (`run`, `init`, `round`, `round-commits`, `implement`, `close`, `split` except
`split print`, `file-audit run` and `file-audit build`) probe `<cacheRoot>/viewer.sock` at startup
and attach unless `--plain` is passed. Quick read-only and chat-helper commands (`plan`, `models`,
`replay`, `disprove`, `settle`, `ready`, `mark`, `episode`, `ruling`, `answer`, `split print`,
`file-audit print`, `file-audit keep`, `file-audit pass` and `file-audit fixed`) never attach, stay
plain terminal and refuse `--plain`.

- **Best-effort NDJSON client (`viewer-client.ts`).** The CLI writes each event as one JSON line
  to `<cacheRoot>/viewer.sock`. Only `run`, `round` and `round-commits` supply a request handler;
  when supplied, the client reads newline-delimited JSON via `node:readline`, validates each line
  against `viewerRequestSchema`, drops every other line and detaches on read faults as on write
  faults. Commands without a handler drain the socket without reading, so they never confirm a
  request they would not act on. The standing viewer (`tools/audit-round-ui/CLAUDE.md`) keeps each
  bound run's live socket, accepts `POST /api/runs/<runId>/stop-after-round` to write
  `{"type":"stop-after-round"}` to that run's socket alone (`202` when written, `409` when no live
  connection exists) and renders **Stop after round**, `Stopping after <live round label>` (while
  the live round carries `stopAfter: true`) or `Stop requested` (while the current stage has no
  eligible round) in the run bar solely from `round-started.stopAfter` and the runner's
  `stop-requested` event. If no
  viewer listens (`ENOENT`, `ECONNREFUSED` or probe timeout),
  the command runs with plain terminal output. If the viewer stops, fails a socket read or write or
  falls behind the client buffer cap mid-run, the client detaches cleanly without dropping or
  delaying execution or durable `.log`, `.md`, round-data or Git writes. Normal exit and Ctrl-C
  emit `run-finished` and flush the socket within a bounded timeout; a run cut short by a
  stop-after-round request emits `run-finished` with `interrupted` and exit code `0` (while a round
  that ends the command anyway still emits `finished`); `SIGKILL` closes the socket at OS exit
  without `run-finished`.
- **Attached terminal output (`createAttachedTerminal`).** While attached, the CLI prints
  `Viewer: http://127.0.0.1:4317/runs/<runId>` (reading `VIEWER_URL` from `viewer-protocol.ts`) as
  its opening line, passes `milestone` writes unchanged and drops `detail` writes (see
  [Terminal line kinds](#terminal-line-kinds)), live `status` updates and `clear`. Durable `.log`
  and `.md` writes stay unchanged. Passing `--plain` or running when no viewer listens restores
  full plain terminal output.
