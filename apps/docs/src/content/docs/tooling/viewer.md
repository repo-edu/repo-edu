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

2. **Run bar, one reading pane and Run log.** The viewer always shows one phase at a time in one
   shared reading pane (or “Waiting for phase output…” while live and “No phase panes were recorded
   for this run.” once ended before any output arrives). The run bar always shows assistant time
   (`ai`) alongside wall-clock duration for the current command call, even when you select an
   earlier round (earlier rounds keep their recorded times and never tick). Only the wall clock
   counts time spent waiting for a ruling. Parallel auditors share one run clock. In a seed try,
   builds, chains and the report have separate clocks, so the bar shows the longest reading from
   the current call. The bar also shows the run title (hover for the full CLI command), live status
   badge, target or shown-round `default` label when the title does not already include it and one
   amber `ruling` chip per waiting ruling (naming the coder in a seed try; clicking selects that
   ruling). In a
   `file-audit build next` batch, the heading shows the number and full name of the latest seed
   started. The name stays visible after a stop or disconnection so you can use it with `build` or
   `keep`. **Follow latest** appears whenever the run is held by a click; clicking it returns to
   live work (the oldest waiting ruling, else the running phase that started last, else the item
   that started last). While a run
   is live and its newest round accepts a stop request (rounds opened by `run`, `round` and
   `round-commits`, excluding seed tries, file audits, `implement`, `split`, `init` and `close`),
   the run bar shows a **Stop after round** button naming no round before the click. Once the
   runner confirms via `stop-requested`, the button switches to `Stopping after <live round label>`
   while the live round accepts a stop request, or `Stop requested` while the current stage has no
   eligible round (staying on the live round's status even while you read an earlier round or a
   ruling waits, and surviving reloads or second windows), and clears when the run ends. If the
   run's connection is gone when clicked, a short error appears beside the button without claiming
   `Stopping` or retrying.

   When a red watch stops the run, the run bar keeps its **red watch** badge as you browse.
   The detailed warning appears above the workspace only while you read a phase of the round
   whose watch graded red. In a seed try it belongs to that coder's round. Other warnings and
   direct-fix notices from the shown run stay prominent across rounds.

   **Run log** appears whenever the shown run has routine notices or a red-watch stop notice.
   Expand it from any round to see every notice outside a slot in event order, including the
   full stop notice, seed-try chain notices tagged with the coder's name and answered ruling
   summaries. Earlier run notices and ruling answers stay in the original run in **History**.
   Phase warnings such as compaction notices stay inside their slot pane across round switches.

3. **Round strip, phase row and slim lane bar.** As soon as a round has a started phase or a ruling
   request, one horizontally
   scrollable strip under the run bar lists every round of the run (or of the selected coder in a
   multi-coder seed try, or the try-report rounds under `Σ`) in start order, placing earlier runs'
   rounds first, a `restart` mark at each run boundary and then the current run's rounds. Every
   round button carries a state dot for the most urgent state inside it (`awaiting ruling`, then
   `running`, then `failed` or red watch, then `stopped`, then `finished`, preserving watch-grade
   dots). The right end of the round strip shows the selected round's assistant time (excluding
   ruling waits), labelled with its span (such as `round` or `report`). A single-phase round such
   as `S1` or `build 1` with one planned phase, one live slot and no kept audits or rulings folds
   its status dot and capability tag onto its round button alone (`S1 (gbx)`).

   Below the round strip, one horizontally scrollable phase row lists each started phase and each
   ruling request of the shown lane in event order with lowercase names and capability tags in
   brackets (`audit (atx)`, `vet (otx)`, `vet (gtx)`, `rebut (atx)`, `rule (atx)`, `merge (atx)`,
   `ruling`, `fix (otx)`, `watch (atx)`, numbered designers such as `design 2 (otx)` or
   `plan-design 1 (atx)` and plain runner steps such as `pnpm check`). Parallel siblings in the
   same lane (`vet`, `design` and `plan-design`) stand next to each other inside a shared outline,
   while runner steps stay separate. The row scrolls to keep the selected phase button in view when
   selection or width changes. In a continued round, a kept audit (`slot-kept`) appears before its
   lane's new phases with a `kept` mark once that lane has a live phase of its own, opening the
   linked earlier audit pane when loaded or a kept-audit summary with its report path otherwise.

   A slim bar on the left lists work running side by side and hides completely when neither level
   has two or more branches so the reading pane takes the full width:
   - **Audit lanes (`L1`, `L2`, … and `Σ`).** Shown when the shown round has two or more parallel
     auditors with output; `Σ` follows once shared phases (`merge`, `fix` or `watch`) or a shared
     ruling exist. Each
     entry carries the lane's most urgent state dot, names its running phase below its label (such
     as `vet`) and shows the auditor's full name, assistant, model, effort, review status (settled
     to the round's own run status on earlier runs) and time reading in a tooltip. A round with one
     or no audit lane hides the bar and lists the lane's phases followed by shared phases and
     rulings in the phase row.
   - **Seed-try coders (`C1`, `C2`, … and `Σ`).** Shown when a seed try has two or more coders;
     `Σ` for try reports follows once a report starts. Each coder entry shows the runner's status
     word below its label (`building`, `auditing`, `red watch`, `awaiting ruling` and others,
     omitted before the shown run sends its lane update) and gives the coder's model, worktree path
     and time reading in a tooltip. When the selected coder's shown round has two or more auditors,
     its `L1`, `L2` and `Σ` lanes sit indented directly beneath that coder. A one-coder seed try
     hides the coder entries and lists the coder's rounds and report rounds together on the round
     strip.

   While a run is live and unheld, the reading pane stays on its phase until that phase ends; a
   phase still running in the same lane then takes the pane (newest first), or else the pane waits
   on the ended phase until the next phase starts. When a ruling starts to wait while following,
   the pane shows it at once (the one that has waited longest when several wait), and after the
   answer it moves to any remaining waiting ruling or continues by the same-lane rule. Any click on
   a phase item, round button, lane entry, coder entry, ruling chip or report link holds the pane
   on the chosen item until you click **Follow latest**. Clicking a round, lane or coder opens the
   matching phase narrowed by auditor position, capability tag and last start, or else the target's
   newest item (a coder opens on its newest round). Opening a finished run from **History** shows
   the item that started last.

   The reading pane header omits round, lane, phase and slot-key names and starts with the status
   (tinted without repeating a status pill on a finished watch), any `kept` or `resumed` mark and
   the compact summary line (such as `4 findings: A1 B2 C1` for an audit or kept audit,
   `2 accept, 1 revise, 1 drop` for a vet, `3 kept, 1 dropped` for a settled fix or `passed` for a
   runner step), followed by model and effort, time, context (`ctx`) and any `compacted ×<n>`
   badge. Failed phases still display their failure reason in the pane body. Each slot pane streams
   live GitHub Flavoured Markdown (including tables) without holding concurrent prose back and
   shows a colour-coded grade badge (`watch: green`, `watch: amber` or `watch: red`) on watch
   report cards. Per-pane controls stay compact:
   - **Tools** toggles structured tool invocations on or off live without choosing `-v` at startup.
   - **Follow** pins scrolling to the bottom as output streams in and pauses when you scroll up
     (off by default on `watch` slots so the finished report stays at the top until toggled on).

4. **Rulings.** Each ruling request appears as a `ruling` item in its round's phase row and opens
   in the shared reading pane rather than a separate banner above the workspace. Every request of
   the shown run stays in event order after it ends: an answered request shows `answered` and its
   answer summary, a request left open when the run stopped shows `no answer` (“The run stopped
   without an answer.”) and a request left open when the viewer lost the run shows
   `disconnected, no answer recorded` (“The viewer disconnected without recording an answer.”),
   clearing its waiting marks, run-bar chip and copy buttons while keeping its questions, fixer
   side, panel tags, full ruling document (when present) and report links. While a ruling waits,
   its header shows its open counts (`2 open: 1 winner, 1 choice`) or `reply needed` (for a ruling
   document written by a fix or implementer) beside one-click copy buttons for `/ruling <target>`
   (Claude and Antigravity) and `$ruling <target>` (Codex), its item, round button, lane or coder
   entry and run switcher entry carry waiting marks and the run bar shows an amber `ruling` chip
   (naming the coder in a seed try). Report paths link straight to their slot in the shown run,
   else to a visible kept audit, else to a matching slot in a loaded earlier run, and stay plain
   text otherwise; clicking a report link opens that report in the reading pane and the run bar's
   amber `ruling` chip returns to the waiting ruling in one click.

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
