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

2. **Run bar and one round at a time.** The run bar always shows assistant time (`ai`) alongside
   wall-clock duration for the current command call, even when you select an earlier round (earlier
   rounds keep their recorded times and never tick). Only the wall clock counts time spent waiting
   for a ruling. Parallel auditors share one run clock. In a seed try, builds, chains and the report
   have separate clocks, so the bar shows the longest reading from the current call. The bar also
   shows the run title (hover for the full CLI command), live status badge and target or shown-round
   `default` label when the title does not already include it. In a `file-audit build next` batch,
   the heading shows the number and full name of the latest seed started. The name stays visible
   after a stop or disconnection so you can use it with `build` or `keep`. Selecting an earlier
   round in a coder's column leaves the heading on the latest seed. **Follow latest** appears
   whenever the run is held, even beside a maximised slot or ruling document. While a run is live
   and its newest round accepts a stop request (rounds opened by `run`, `round` and `round-commits`,
   excluding seed tries, file audits, `implement`, `split`, `init` and `close`), the run bar shows a
   **Stop after round** button naming no round before the click. Once the runner confirms via
   `stop-requested`, the button switches to `Stopping after <live round label>` while the live round
   accepts a stop request, or `Stop requested` while the current stage has no eligible round
   (staying on the live round's status even while you read an earlier round or a ruling waits, and
   surviving reloads or second windows), and clears when the run ends. If the run's connection is
   gone when clicked, a short error appears beside the button without claiming `Stopping` or
   retrying. **Run log** appears when routine notices exist in the shown run. It lists notices
   outside seed-try chains and slots in event order, including answered ruling summaries (earlier
   run notices and ruling answers stay in the original run in **History**, while phase warnings such
   as compaction notices stay inside their slot pane when switching rounds). Warnings, red-watch
   stop notices (styled in red) and direct-fix notices from the shown run stay prominent above the
   workspace. The viewer shows one round of the
   run at a time and opens only the panes that have output in the shown round (or “Waiting for phase
   output…” while live and “No phase panes were recorded for this run.” once ended before any output
   arrives). When the shown round's only pane is the `default` lane, the run bar and lane header
   collapse into one unified bar showing that round's lane label and model metadata. Each parallel
   audit column has a sticky `Audit lane <n>` header with its review status and assistant time in
   the shown round. The lane covers `audit`, `vet`, `rebut` and `rule`. The audit chip identifies
   the auditor by tag. Each phase pane shows its own assistant, model, effort and context (`ctx`)
   when available. A `default` lane beside converging output keeps the run target or audited file
   path, status, assistant time, context and model details in its header. Both types of header omit
   the status badge until the runner supplies a status for that round. Unfinished lanes show
   `interrupted` or `disconnected` according to how their own run ended, even while a restarted run
   is live. Each seed-try `chain-<n>` column renders a sticky header with `Coder <n>`, its chain
   status badge (`building` while the build runs, `auditing` while its audit rounds run,
   `awaiting ruling` while any waiting ruling names that chain whichever round is shown, omitted
   when earlier rounds created the column before the shown run sends its lane update, settling
   unfinished statuses the same way on ended runs and showing `red watch` on a red-watch pause
   while the notice gives the reason and watch path), assistant, model, effort and worktree path
   (when present) on the line below and the current call's chain-wide assistant clock and context
   (`ctx`) reading. Headers omit cumulative `in · cached · out` token totals.

3. **Run round strip, chain strips and Level-2 nested panes.** As soon as a run's first round has
   output, one horizontally scrollable strip under the run bar lists every round of the run in start
   order (such as `detail R1`, `detail R2`, `S1`, `S2` and `S1-2 R1`), placing earlier runs' rounds
   first, a `restart` mark at each run boundary and then the current run's rounds, and marks any
   waiting round on its button. A seed try's run strip still needs two or more rounds with output
   so a lone `try-report` adds no row above the coder columns. The right end of the run round strip
   shows the selected round's assistant time (excluding ruling waits), labelled with its span (such
   as `round` or `report`). In a `file-audit build next` batch, each seed's number identifies its
   builds, audit rounds and report across all coders. For example, `seed 2 R1` is the first audit
   round for the second seed. **Run log** lists each number with the full seed name.

   Phase buttons and kept audits have their own row below the rounds. In a single-lane run,
   the two rows scroll sideways independently. Each parallel pane has its own phase row.
   Seed-try `chain-<n>` columns span the whole run. Each coder has separate round and phase
   rows, **Follow latest** and **Notices**. Round buttons appear from the coder's first round
   with output, with earlier builds and rounds before each `restart` mark. A single-phase round
   such as `S1` or `build 1` with one planned phase, one phase group, one slot and no kept audits
   shows its status dot and capability tag on the round button alone.

   Choosing an earlier round or phase (including a kept audit) holds the run's round while
   other panes of that round keep advancing. Switching rounds keeps each pane's phase choice
   or selects its newest phase if that choice is absent. **Follow latest** in the run bar
   returns to the newest round of the current run, clears every phase choice and exits any
   maximised pane or ruling document.

   In a continued round, kept audits (`slot-kept`) appear before the new phases once the pane
   has a phase group of its own. A kept audit alone adds no round button and opens no column.
   Its chip shows the finished status, slot key and tag, such as `audit (otx)` or `audit 2 (otx)`.
   Select it to open the earlier audit's pane if the earlier run is loaded. Otherwise the viewer
   shows a summary with the kept facts and report path.

   Multi-phase rounds keep separate phase buttons with capability tags in
   parentheses (for example `audit (abx)`, `vet (gbx otx)` and `fix (otx)`), while runner steps
   stay plain; finished `watch` rounds also mark their round button and `watch` phase chip with a
   grade dot, tint the finished `watch` slot header without repeating a status pill and show a
   colour-coded grade badge (`watch: green`, `watch: amber` or `watch: red`) on the watch report
   card; inside
   a shared seed-try chain pane, a numbered live vet chip names the report
   number and tag of the audit it checks (for example `vet (abx on 2 otx)` or
   `vet (abx on 2 otx, otx on 1 abx)`) when that live or kept audit is held. Parallel sibling slots
   sharing a phase group (`vet <tag>`, `design <n>`, `plan-design <n>` or parallel `audit`, `vet`,
   `rebut` and `rule` slots grouped by `phaseGroupKey` inside a seed-try `chain-<n>` column) render
   together inside nested resizable panes (stacked vertically in multi-column views with no
   cross-auditor execution barrier) and display their slot key in each slot header; a single
   unmaximised slot pane omits the repeated slot key heading while keeping it when maximised. Each
   slot pane streams live GitHub Flavoured Markdown (including tables) without holding concurrent
   prose back, scrolls independently, shows context (`ctx`) and compaction badges without
   cumulative token totals and provides per-pane controls:
   - **Tools** toggles structured tool invocations on or off live without choosing `-v` at startup.
   - **Follow** pins scrolling to the bottom as output streams in and pauses when you scroll up
     (off by default on `watch` slots so the finished report stays at the top until toggled on).
   - **Maximise** / **Restore** expands one pane across the whole workspace (`Escape` restores;
     while a slot of the run is maximised, its round stays on the run bar and counts as held once
     newer work starts).

4. **Converging phases.** When the shown round has converging output (`merge`, `fix` or `watch` on a
   parallel round outside a chain, or `try-report` below seed-try `chain-<n>` columns), a resizable
   full-width pane opens below the lane columns (or at full width alone when a continued round ran
   only its shared fix) and never carries over from another round. The converging pane opens
   directly with its phase strip and slot pane, without a separate `Converging phases` header row.
   Inside a seed-try `chain-<n>` column, chain `merge`, `fix` and `watch` stay inside that coder's
   column rather than opening a shared converging pane.

5. **Waiting-ruling alerts.** A waiting ruling stays above the workspace for every shown round,
   highlights its run in the switcher, its round button on the strip and only the waiting round's
   unified run bar, lane column or converging pane (leaving earlier rounds and finished auditors
   unmarked, and opening no empty pane), shows the waiting round's lane label chip (falling back to
   the lane's run-wide label for chains, and omitted for converging waits), open questions, fixer
   side, panel tags and rendered ruling document (when one exists) and offers one-click copy buttons
   for `/ruling <target>` (Claude and Antigravity) and `$ruling <target>` (Codex). When a waiting
   ruling shows a ruling document, it opens in a resizable top pane (`65%` by default) above the
   workspace panes, collapses to a compact strip when hidden or absent and provides a **Maximise** /
   **Restore** toggle (`Escape` restores, and **Follow latest** exits it too when the run is held)
   to read the ruling document in full. Report paths written in the current run link straight to
   their round, pane and phase (leaving other panes' phase choices intact); paths naming a kept
   audit open its chip when shown, or else the matching slot of a loaded earlier run (which also
   handles other kept reports), and stay plain text when neither exists.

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
