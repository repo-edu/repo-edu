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

- `output.ts` owns terminal presentation and incremental run recording. It uses `round-paths.ts`
  for file names and round identity.
- `run-clock.ts` owns what the time readings count.
- `terminal.ts` renders assistant Markdown for the terminal.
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
- A seed try records each build's transcript and log (`build-<n>.md`/`.log`), each chain's
  `commit-` round files and round data, `report.log`, `report.md` and `try.json` in
  `plan-evidence/file-audits/tries/<seed>/`. Concurrent builds and chains multiplex their live
  status lines through `seed-try-output.ts`.
- A close and a split call record only their log.

Startup messages go only to the terminal. The terminal and log show the run title before the
models table. Each later phase repeats the title above its start line, including each vetter and
a fix resuming after a ruling.

## Settings header

Each entry of the run description carries its phase, so the settings header reports the model and
effort that phase will run on, each in its own aligned column.

- The rows keep the order the round runs its phases in, with the vetters in panel order, so the
  header reads as the round runs. A vetter's row is labelled `vet <tag>`.
- A pinned model reads as the release its assistant resolved it to at startup, so every row names a
  release.
- A phase whose two fields came from different places names both, model first.

Each row names what set its model and effort:

| Source text | Meaning |
| --- | --- |
| `--auditor` or `--first` | The option named the field |
| `--models` or `--model` | The split call's option named the field |
| `audit-round auditors` | A listed auditor |
| `audit-round seed-try auditors` | The seed-try auditor running a seed-try report session |
| `audit-round seed-try coders` | A coder in `fileAudit.seedTry.coders` building or fixing a seed try |
| `audit-round <class> vetters` | A vetter (`planning`, `implementation`, `file-audit` or `seed-try`) |
| `audit-round file-audit merger` | The merger in `fileAudit.merger` |
| `audit-round <class> ruler` | The ruler |
| `audit-round <class> watch` | The watch |
| `audit-round split designers` | A designer in the split settings |
| `audit-round split picker` | The picker in the split settings |
| `audit-round settings` | The close's own pin |
| `audit-round defaults` | The field reads the assistant's default selection |

## Recorder slots

The output holds its round mark. `start` returns a recorder for one assistant invocation. The phase
name identifies its slot. In four concurrent cases the slot name also identifies the session.

- `vet <tag>` uses the vetter's tag from its vet report's filename.
- `audit <n>`, `vet <n> <tag>` and `rebut <n>` use the auditor's 1-based position in
  `fileAudit.auditors` on a multi-auditor file round so parallel report pipelines hold their texts
  until each finishes and prefix their tool lines cleanly.
- `design <n>` uses the designer's position in this call, starting at 1. Saved design numbers
  continue across calls.
- `implement <n>` uses the coder's 1-based position in `fileAudit.seedTry.coders` during a seed-try
  build (a plan-step `implement` uses bare `implement`).

Status stamps and tool lines for those concurrent sessions carry the session's slot name. The runner
holds each vetter's text until that vetter ends, so the text stands together under the vetter's
transcript heading. A designer's or seed-build coder's text prints as it arrives under its own
stamp. A split keeps no transcript, and held text would leave a design call silent until its first
designer ends; each seed build writes to its own transcript file.

- The live status line joins every running slot's stamp and every running
  [runner step](#runner-steps).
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
reading `split`, as `[pick] 02:16  split 02:20  run 02:24`.

- Every logged tool line opens with its step's own time: the assistant time since the previous
  tool line, or since the phase start for the first. The round's and the run's totals
  follow it.
- The run's ending lines repeat its reading, so it survives the last stamp.
- Every ending of a split call prints `Split time <split>, run time <run>.` above its last line,
  because the split result or a try's ending stays last.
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
  transcript when the run has one. It keeps the result object in the log.
- A split call prints the paths of the designs and the pick report it saves in place of their
  text. The files read better in an editor, and their text would bury the lines that follow.
- Assistant output goes through the normal phase output, so launch prompts stay in the log and
  never reach the terminal. Supplied instruction files appear in the log by path only; their full
  contents go to the assistant.

## Ruling notice

`beginRuling` releases the live status display and prints the ruling notice in place of the
ruling's text. The notice names:

- the round or step;
- the target;
- the ruling file, when a fix or worker wrote one;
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
