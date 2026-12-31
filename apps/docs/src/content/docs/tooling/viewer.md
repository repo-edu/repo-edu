---
title: pnpm audit-round:ui
description: Run the standing local web viewer that watches concurrent audit-round runs in one browser tab
---

`pnpm audit-round:ui` runs one local web server at `http://127.0.0.1:4317` so you can watch
concurrent `audit-round` runs from separate terminal tabs in one pinned browser tab or Dock app.

| Fact | Detail |
| --- | --- |
| Runs in | A terminal at the Repo Edu or plan checkout root (macOS and Linux) |
| Owners | `tools/audit-round-ui/CLAUDE.md`, `tools/audit-round-ui/src/` and `tools/audit-round/references/output.md` |

## Usage

```text
pnpm audit-round:ui              start the standing local viewer at http://127.0.0.1:4317
pnpm audit-round:ui -h | --help  show usage and the fixed viewer URL
```

## Behaviour

1. **Single standing instance.** On startup, the command probes `<cacheRoot>/viewer.sock`. If a
   viewer is already listening, it prints `http://127.0.0.1:4317` and exits `0` without rebuilding.
   Otherwise it builds the React client into gitignored `tools/audit-round-ui/dist/client` via
   Vite, binds `http://127.0.0.1:4317` and listens on `<cacheRoot>/viewer.sock` until stopped with
   Ctrl-C. After a change to the viewer event format, stop the viewer with Ctrl-C, start it again
   and reload its browser tab so both the server and the tab read events with the new schema.
2. **Automatic CLI attachment.** Long-running commands (`run`, `init`, `round`, `round-commits`,
   `implement`, `close`, `split` except `split print`, `file-audit run` and `file-audit build`)
   probe `<cacheRoot>/viewer.sock` at startup and attach automatically unless `--plain` is passed.
   Each attached terminal prints `Viewer: http://127.0.0.1:4317/runs/<runId>` and keeps terminal
   output to milestone lines, warnings, ruling notices, direct-fix notices and closing summaries.
   Quick commands stay plain terminal and never attach.
3. **Stop after round and fault isolation.** The viewer serves `GET` routes and one `POST` route
   (`POST /api/runs/<runId>/stop-after-round`). Pressing **Stop after round** on an attached `run`,
   `round` or `round-commits` run writes `{"type":"stop-after-round"}` to that run's live socket
   alone. The runner confirms with a `stop-requested` event and notice, finishes the current round
   normally and stops before another round, scope, lifecycle call or stage starts. Other runs are
   untouched and the request has no undo. When the request cuts work short, `round` and
   `round-commits` print a `Rerun:` command and `run` prints its own ending line to continue from
   where the run stopped. A call that ends naturally has nothing to continue and prints no
   continuation command.
   Immediate interruption stays with Ctrl-C in the run's own terminal tab. Closing or refreshing
   the browser tab, or stopping the viewer server, never stops or fails a CLI run: the CLI detaches
   cleanly and keeps writing all durable `.log`, `.md`, round-data and Git files. If a CLI process
   is killed (`SIGKILL`) before sending `run-finished`, socket EOF marks that run `disconnected` in
   the viewer.
4. **Per-run logs, restart links and reload recovery.** The viewer appends each watched run's
   validated events to one NDJSON log under `<cacheRoot>/viewer-runs/` and holds no pane state in
   server memory. When a command continues stored work (`file-audit build`, `run`, `round`,
   `round-commits`, `file-audit run` or `implement`), the server finds the latest ended run with a
   round on a continued target and, when that run ended `red-watch`, `interrupted`, `failed` or
   `disconnected` (never `finished` and never a still-live run), links the new run to it and to its
   earlier links.
   A batch (`file-audit run next` or `file-audit build next`) names only its first file or first
   seed (when continuing that try). Any stopped file or seed continued later in the batch shows no
   earlier work, and its original run stays in **History**.
   Those links rebuild in start order when the viewer restarts. Opening or reloading a run replays
   its linked earlier runs' matching rounds oldest first through `GET /api/runs/<runId>/events`
   (including full phase output and phase warnings, while leaving earlier notices outside phases,
   ruling requests and answers in the original run in **History**), sends an `earlier-run-end`
   marker after each earlier run and then replays the run's own log and follows live events.
   Reconnecting with `Last-Event-ID` resumes directly in the run's own log. The server keeps the 20
   newest finished-run logs, never deletes the log of a live run and reads no `plan-evidence` file.
   Links do not protect an earlier log from pruning; pruned or missing earlier logs are skipped.
   Runs executed with `--plain` or while the viewer was stopped stay in `plan-evidence` and do not
   appear in the viewer's list.

## Panes and controls

All viewer clocks show seconds (`s`) below a minute, minutes and seconds (`8:39 min`) from
one minute and hours and minutes (`1:58 h`) from one hour.

1. **Run switcher and per-run links.** Each active tab shows the run status and target.
   The run bar below shows elapsed time. **History** lists recent finished runs numbered from `#1`
   with their durations beside the connection indicator; when a history run is selected, the closed
   **History** button takes the active selection accent and shows the selected run's status dot
   (including red for `red-watch` and `failed`) and position (for example `History · #1/20`), with
   its ending status, title, target and command in the hover tooltip. While free space remains, the
   top bar keeps every item visible;
   as the bar fills, it smoothly collapses secondary labels (`http://127.0.0.1:4317`, `Active` and
   `Connected`, the viewer title beside its monitor icon), reduces active status pills to pulsing
   dots, narrows active target names, and hides decorative icons only at tight widths to keep active
   runs and **History** visible. When concurrent active runs still exceed the row, excess runs move
   into a `+N` menu that keeps the selected run and awaiting-ruling runs visible first and takes an
   amber highlight if an overflowed run awaits a ruling. Each active tab, overflow entry and history
   entry links to `/runs/<runId>`, so clicking switches inside one tab and opening in a new window
   lets you watch two runs side by side. For `file-audit run next` and `file-audit build next`,
   the tab and **History** show **Audit** with the filename or **Build** with the seed name. A batch
   keeps the first name and shows its limit, for example `Audit · validation.ts (up to 2 files)`.
   Hover over the entry for the command and, for an audit, the full file path.

2. **Run bar, reading pane and Run log.** The viewer shows one phase at a time. Before the
   first output it says “Waiting for phase output…” while live or “No phase panes were recorded
   for this run.” if the run has ended.

   The run bar shows the title and status. Hover over the title for the full command. The target
   or selected file path appears beside the title when it adds information. In a
   `file-audit build next` batch, the heading keeps the latest seed's number and full name even
   after a stop or disconnection. Use that name with `build` or `keep`.

   - **Round clock.** The selected round's assistant time sits beside the run clocks. The label
     names the work, such as `round` or `report`. For a coder's round it reads `Build` or
     `Round <n>`. Earlier rounds keep their recorded times.

   - **Run clocks.** Assistant time (`ai`) and wall time cover the current call even when you
     read an earlier round. Only wall time counts ruling waits. Parallel auditors share one
     clock. In a seed try the bar shows the longest reading across builds, chains and the report.

   - **Follow latest.** A click on a stage, phase, ruling or report link holds the pane there.
     Click **Follow latest** to return to the oldest waiting ruling. If none is waiting, you see
     the most recently started phase still running or, if all have ended, the last item started.

   - **Stop after round.** This button appears while the live run's newest round accepts a stop
     request. This applies to rounds opened by `run`, `round` and `round-commits`. The button
     names no round until the runner confirms. The bar then shows
     `Stopping after <live round label>` or `Stop requested` if there is
     no eligible round. The message tracks the live round even while you read an earlier round
     or a ruling waits. It survives reloads, appears in other windows and clears when the run
     ends. If the connection is gone when you click, an error appears beside the button.
     The viewer does not retry.

   - **Run log.** Notices sit above the reading pane so they leave the stage buttons in place.
     Direct-fix notices and general warnings stay visible across rounds. When a red watch stops the
     run, the bar keeps its **red watch** badge. The stop warning appears by default only on the
     round that graded red. In a seed try it belongs to that coder's round.

     The **Run log** button appears for routine notices or a red-watch stop. Expand it from any
     round for all notices outside phases in event order, including the full stop notice, chain
     notices with the coder's name and ruling answer summaries. Earlier notices and ruling answers
     stay with the original run in **History**. Phase warnings such as compaction notices stay
     inside their phase.

3. **Stages and phases.** Read down for work done in sequence and across for work done in
   parallel. Two fixed columns sit beside the reading pane. Selecting a stage opens its phases
   alongside it and leaves the other stages in place. Click any phase button in the shown round
   to read its output. Each column scrolls independently and keeps the selected button in view.
   Below 640 px the columns stack above the pane.

   - **First column · Stages.** A round appears as soon as a phase starts or a ruling arrives.
     Stages run down a 96 px column in start order. Earlier runs come first, with `restart`
     between runs. Hover over a stage for the full title and elapsed time.

     - `Widen 1` and `Detail 1` start the count for each planning phase.
     - `Step 1` implements the first step. `Audit S1` audits it and `Audit S1 ·2` is its
       second audit. `Defer S1` reviews deferred plan corrections for that step.
     - `Round <n>` numbers the rounds of a commit series, file audit or coder's chain.
       Batches group stages under `File <k>` or a heading with the seed's number and name.

   - **First column with several coders.** The column widens to 196 px. Each coder has a lane
     beside the others. Each row has one label on the left. Read down from `Build`
     through the numbered rounds to the shared
     `Report`. The row with the pulsing blue button shows whether that coder is building or
     auditing. Hover for the coder's name, model, effort, status, worktree path and time for
     that seed. Scroll sideways for more than three coders.

     Click a model tag on `Build` or `Report` to open the output directly and hide the second
     column. Click `›` to open a round's phases in the second column. A build that asked for a
     ruling also has a `›` button so you can still open the ruling after the answer.

   - **Second column · Phases.** The column opens directly on the first phase. Each row names
     the phase once, with model tags centred beside it. Outside a try with several coders this
     column stays open even for a single phase. A stage such as `Close` shows the tag alone.
     Runner steps show the command, such as `pnpm check`.

     Parallel auditors sit side by side. Read down from each `Audit` to its own `Vet`, `Rebut`
     and `Rule` buttons as they appear. Hover for the auditor's name, model, effort, review
     status and time. Parallel vetters share an outline, as do numbered designers. A shorter
     branch ends at its last button until shared work begins. Lines then join the branches
     above the shared phases, such as `Merge` and `Fix`. The column grows from 196 to 400 px
     to fit the branches. For wider groups, scroll sideways while the phase labels stay put.

     In a continued round, a `kept` audit appears above its lane's new work once a phase in
     that lane starts. Click it for the earlier output if loaded, otherwise for a summary
     with the report path.

   - **Button colours.** Each button has a gradient in its status colour. Selection deepens
     that colour and adds a matching border, a slight lift and a shadow. A stage shows the
     most urgent state in its round, in this order.

     1. Pulsing amber means a ruling is waiting.
     2. Pulsing blue means work is running.
     3. Red means a failure or a red watch.
     4. Grey means work stopped.
     5. Green means work finished.

     A finished watch and its stage keep the grade colour. An amber watch stays still.

   Selecting a stage keeps the same phase when possible. Ties favour the same auditor position,
   then the same tag, then the latest start. Without a match you see the round's newest item.
   **History** opens on the last item started.

   While following live work, the pane stays on its phase until it ends. It then shows the
   newest phase still running in the same lane of that round. Otherwise it waits for the next
   phase to start. A waiting ruling takes the pane at once, oldest first. After the last answer
   the same lane rule applies.

   The pane header starts with status, any `kept` or `resumed` mark and a short summary such as
   `4 findings: A1 B2 C1`. The columns already name the work. Model, effort, time, context
   (`ctx`) and any `compacted ×<n>` badge follow. A failure shows its reason in the pane.
   A finished watch tints the header and shows the grade on the report card. Output streams
   live as GitHub Flavoured Markdown, including tables.

   - **Tools** shows or hides tool calls without choosing `-v` at startup.
   - **Follow** keeps the latest output in view and pauses when you scroll up. It starts off
     for a watch so you can read the report from the top.

4. **Rulings.** Each request gets a `Ruling` row in the second column. Click its button to read
   the request in the same pane as the phases. While it waits, the first column's stage button
   or `›` and the second column's `waiting` button pulse amber. The run switcher marks the run.
   The run bar has one pulsing amber `ruling` button per wait. It names the coder in a seed try
   and opens that ruling in one click from any round.

   The header gives the open counts (`2 open: 1 winner, 1 choice`) or says `reply needed` for
   a ruling written by a fix or implementer. Copy `/ruling <target>` for Claude or Antigravity
   or `$ruling <target>` for Codex. Report links open the report in the reading pane. They
   look first for output in this run, then a visible kept audit, then loaded earlier output.
   A path with no matching output stays plain text.

   Each request keeps its place in event order, with the questions, fixer side, panel tags,
   full ruling document when present and report links. When the wait ends, its waiting marks,
   run-bar button and copy buttons disappear. The second column keeps the result.

   - **`answered`** opens the answer summary.
   - **`no answer`** means the run stopped without an answer.
   - **`stopped`** opens the message `disconnected, no answer recorded` when the viewer lost
     the run.

## HTTP routes

| Route | Purpose |
| --- | --- |
| `GET /` and `GET /runs/<runId>` | Serve the viewer web app and per-run deep links |
| `GET /api/runs` | Return the current active and logged finished run summaries as JSON |
| `GET /api/events` | Server-Sent Events stream updating the run switcher list |
| `GET /api/runs/<runId>/events` | Server-Sent Events stream replaying linked earlier unfinished runs' matching rounds oldest first, then the run's own log and live events (resuming in the run's own log on `Last-Event-ID`) |
| `POST /api/runs/<runId>/stop-after-round` | Write `{"type":"stop-after-round"}` to that run's live socket (`202` when written, `409` when no live connection exists) |

Requests using any other HTTP method on these routes receive `405 Method Not Allowed` (`Allow: POST`
on stop-after-round and `Allow: GET` elsewhere).

## Refuses when

- Another program holds `127.0.0.1:4317` (exits with status `1` before creating `viewer.sock`, so
  CLI runs keep plain terminal output).
- Unexpected command-line arguments are passed (exits with status `2`).
