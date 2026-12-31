# CLAUDE.md

Read [`glossaries/audit-round.md`](../../glossaries/audit-round.md) first: it defines the words
of the rounds and of the runner.

This is the standing local web viewer (`@repo-edu/audit-round-ui`) for `tools/audit-round`. Its
primary area is `tool-audit-round-ui`. It targets macOS and Linux and has no product consumers.

## Startup and transport

Run `pnpm audit-round:ui` from either the Repo Edu or plan checkout.

1. Startup probes `<cacheRoot>/viewer.sock` first (`probeViewerSocket`). If a live server accepts
   the probe, it prints `http://127.0.0.1:4317` (from `@repo-edu/audit-round/viewer-protocol`) and
   exits `0` without rebuilding.
2. Otherwise it runs Vite's programmatic `build()` into gitignored `dist/client`, binds
   `http://127.0.0.1:4317` first (so a port clash fails before touching `viewer.sock`) and then
   removes any stale socket file and listens on `<cacheRoot>/viewer.sock`.
3. The HTTP server serves `GET` routes and one `POST` route
   (`POST /api/runs/:runId/stop-after-round`), rejecting other methods on each route with `405`
   (`Allow: POST` or `Allow: GET`). `socket-server.ts` keeps each bound run's live `viewer.sock`
   connection and writes `{"type":"stop-after-round"}` to that run alone when asked; the runner
   owns the one-way stop flag and confirms via `stop-requested`. Immediate interruption stays with
   Ctrl-C in the run's own terminal tab.

## Ownership and boundaries

- `src/api-protocol.ts`: browser-safe Zod schemas and path helpers for HTTP/SSE payloads
  built on `@repo-edu/audit-round/viewer-protocol` (zero `node:*` imports), including the
  `earlier-run-end` marker payload (`SSE_EVENT_EARLIER_RUN_END`, `viewerEarlierRunEndSchema`)
  closing each replayed earlier run with its ID and ending status, and the stop-after-round route
  helper and response/error schemas (`viewerRunStopAfterRoundApiPath`,
  `viewerStopAfterRoundResponseSchema`, `viewerApiErrorSchema`).
- `src/server/run-store.ts`: per-run NDJSON log persistence under `<cacheRoot>/viewer-runs/`,
  startup reload, live `ViewerRunEntry` summaries, ordered earlier-run linking (recording each
  run's `continues` targets and `round-started` target map, linking a starting run to the latest
  ended run on any named target when its ending status is not `finished` (covering `red-watch`,
  `failed`, `interrupted` and `disconnected`) plus that run's earlier links, never linking to a
  live run, rebuilding links in start order on startup reload and
  guarding linked earlier logs against unlinking during replay without protecting them from
  pruning), gap-free replay-to-live subscription handoff and pruning to the 20 newest finished
  runs. Never deletes a live run's log, never reads `plan-evidence` files and never holds pane
  state or full transcripts in memory.
- `src/server/socket-server.ts`: `<cacheRoot>/viewer.sock` probe, stale-socket cleanup, NDJSON
  event ingestion, per-run live socket registry (`sendRequest` writing validated `ViewerRequest`
  JSON lines back to a bound run's live connection alone) and `disconnected` transition when an
  active CLI socket closes before `run-finished`.
- `src/server/http-server.ts`: loopback `node:http` server serving `GET /api/runs`,
  `GET /api/events` (run-switcher SSE), `GET /api/runs/:runId/events` (on an initial load without
  `Last-Event-ID`, replays linked earlier runs' matching rounds oldest first with no SSE `id`,
  filtering by the store's round map so lane updates before `round-started` pass, skipping
  roundless events including `stop-requested`, `ruling-requested`, `ruling-answered`, notices with
  `slotKey: null` and pruned or missing logs and closing each replayed earlier run with
  `earlier-run-end`, then replays the run's own disk log with line-index IDs and follows live SSE
  events; `Last-Event-ID` reconnects resume directly in the run's own log),
  `POST /api/runs/:runId/stop-after-round` (forwarding `{"type":"stop-after-round"}` to that
  run's live socket, returning `202` when written and `409` when no live connection exists, with no
  cross-origin headers), static assets from `dist/client` and SPA fallback for `/` and
  `/runs/:runId`.
- `src/server/build-client.ts`: programmatic Vite + React 19 + Tailwind CSS v4 build into
  `dist/client`, resolving workspace imports with Vite's `tsconfigPaths` option.
- `src/server/viewer-server.ts` and `src/main.ts`: server composition (wiring
  `socketServer.sendRequest` into the HTTP server while binding HTTP before touching
  `viewer.sock`), CLI startup probe and signal shutdown.
- `src/client/` uses React 19, Tailwind CSS v4 and `@repo-edu/ui`. Import only browser-safe
  modules such as `src/api-protocol.ts` and `@repo-edu/audit-round/viewer-protocol`.

This package consumes only `@repo-edu/audit-round/viewer-protocol` and
`@repo-edu/audit-round/viewer-host` from the runner. `tools/audit-round` must never import
`tools/audit-round-ui`.

### Run state and selection

One pure reducer (`run-reducer.ts`) owns run, round, lane, slot, kept-audit and ruling state.
It reads the replayed log and then live events.

- **Earlier runs.** A different `runId` identifies earlier work. Prefix earlier round IDs with
  their run ID. On `earlier-run-end`, record that run's ending status and close its open slots.
  Keep earlier slot warnings with their slots. Earlier rulings and notices outside slots stay
  in the original run. Key `slot-kept` audits by round and slot key. They add no lane or round
  on their own.
- **Batches.** A `section` notice with no round or lane opens a group. Assign round starts and
  run-wide coder updates to the current group. Replayed earlier rounds belong to the first
  group. Coder lane IDs repeat across seeds, so keep each coder's facts, waits and clock
  separate by seed and lane. A coder has no status until the shown run sends its update.
- **Stopping.** Track each round's `stopAfter`, the shown run's `stopRequested` and the stop
  request's `POST` state. `resolveLiveRunRound` and `resolveStopAfterControl` offer **Stop after
  round** only when the live run's newest round has `stopAfter: true`. Only the runner's
  `stop-requested` confirms it. Show `Stopping after <label>` for an eligible live round and
  `Stop requested` otherwise.
- **Rulings.** Keep every request of the shown run in event order in `rulings`.
  `ruling-answered` closes the newest wait for its target and round as `answered` or
  `no-answer`. On `run-finished`, `run-end` or a terminal `replay-complete`, close open requests
  as `disconnected` on a disconnected run and `no-answer` otherwise. Keep questions, report
  links and prior answers. Store all notices outside slots in event order in `runNotices`,
  including chain notices and answer summaries.
- **Following.** One selection follows a slot or ruling (`follow`) or holds a slot, kept audit
  or ruling (`held`). Follow a phase until it ends, then take the newest phase still running
  in the same lane of that round. Otherwise stay until the next start. Waiting rulings take
  priority at once, oldest first. After the last answer apply the same lane rule.
  **Follow latest** opens the oldest wait or, if none is waiting, the newest running phase.
  If neither exists it takes the last item started. **History** opens on the last item started.
- **Selecting.** A click holds the selection. `select-item` opens that item directly.
  `select-round` tries to match the shown phase in the chosen round. Narrow ties by auditor
  position, then capability tag, then latest start. Without a match take the round's newest item.

### Navigation and reading pane

`buildRunNavigation` in `navigation.ts` derives both fixed vertical columns from the events and
the one selection. Opening a stage leaves the other stages in place. Each column scrolls on
its own and reveals its selected button on selection or resize. Below 640 px the columns
stack above the pane.

1. `StageColumn.tsx` lists rounds with a slot or ruling in start order, earlier runs first,
   with `restart` between runs. Use the runner's
   [stage labels](../audit-round/references/output.md#hierarchy-and-events) as sent.
   Group batches under the file or seed headings. With at most one coder, show just the
   labels down a 96 px column, including `Detail 1`, `Step 1` and `Audit S1`. Keep the second
   column open. A stage with one planned phase, one slot and no visible kept audit or ruling
   shows its lone model tag there without a row label.
2. With several coders the first column is a 196 px grid. Put the coders side by side with
   one label on the left per row, from `Build` through the numbered `Round <n>` rows to the shared
   `Report`. Sort by the number in the label. Scroll sideways beyond three coders. In this
   grid alone, a stage meeting the single-phase test above shows its tag in the first column
   and hides the second. Every other stage has a `›` button that opens the second column,
   including a build with a ruling. Stage tooltips keep the full title and elapsed time.
   Coder tooltips also give the coder's status, model, effort, worktree path and time.
3. `PhaseGraphColumn.tsx` starts with the first phase. Label each row once beside the centred
   model tags. Parallel auditors sit side by side. Their tooltips include the auditor's name,
   model, effort, review status and time. Group parallel vetters or numbered designers in one
   outline. Show a kept audit above its lane's new phases once that lane has a slot. Shorter
   branches end at their last button until a shared row joins them. Centre shared phases and
   rulings below the join in event order. Runner steps show the command. The column grows
   from 196 to 400 px to fit the widest row of each branch. Beyond that, keep the phase
   labels fixed while the buttons scroll sideways.
4. Both columns use `GraphRows` with `Button` and `Tooltip` from `@repo-edu/ui`. In `styles.css`,
   buttons use a gradient in their status colour. Selection deepens the colour and adds a
   matching border, a slight lift and a shadow. A stage takes its most urgent state first.
   In order, these are pulsing amber for a waiting ruling, pulsing blue for running, red for failure
   or a red watch, grey for stopped and green for finished. Watch slots record `watchGrade`
   from `report` events. A finished watch and its finished stage keep the grade colour
   (`resolveRoundWatchGrade`). An amber grade stays still.

`App.tsx` and `RunSwitcher.tsx` show the runs. The closed **History** button shows the status
dot and `#N/total` position for the selected history run. Its tooltip gives the ending status,
title, target and command. `format.ts` formats clocks, context and routes.

`SlotPane.tsx` leads with status, any `kept` or `resumed` mark and a phase summary. Model,
effort, clock, context and compaction count follow. Omit round, lane and phase prefixes,
slot keys and a separate outcome box. Keep failure reasons. A finished watch tints the
header and has a `WatchGradeBadge` on its report card. `isSlotAutoFollow` leaves a watch at
the top until the user enables **Follow**. `KeptSlotPane` covers an unavailable earlier log.
`MarkdownContent.tsx` renders live GitHub Flavoured Markdown with `react-markdown` and
`remark-gfm`. Tool calls can be toggled live. `StatusBadge.tsx` supplies status labels,
including `red watch`, and watch grade styles.

`RulingPane.tsx` shows the status, summary, fixer side, panel tags, questions and full ruling.
Show copy buttons during the wait and its outcome afterwards. Resolve report links first
to live slots in the shown run, then visible kept audits, then loaded earlier slots.
Unmatched paths stay plain text.

`RunView.tsx` puts the selected round's clock beside the run clocks in the run bar.
A coder's round uses its stage label (`Build` or `Round <n>`) there. The original span label
stays in the tooltip. Run and coder clocks count only the shown run. Earlier rounds keep
their recorded times. The bar holds the stop control, **Follow latest**, **Run log** and
one pulsing amber button per waiting ruling, naming the coder in a seed try.

Notices sit above the single reading pane so they cannot move the stage buttons.
`RunView.tsx` highlights a red-watch stop only on the round that graded red. A coder's stop
lacks a round ID and a chained deferral's summary can name its parent round. For those
notices use the red grade in the shown run, matching the coder for a seed try. The run
badge and full **Run log** stay available across rounds. Chain notices name the coder.

## Verification

Verify under the root
[Build and Development Commands](../../CLAUDE.md#build-and-development-commands). Run
`pnpm test tools/audit-round-ui` for this package's Node test suite (covering server, reducer and
`happy-dom` UI tests in `.test.ts` and `.test.tsx`). Server tests pass `port: 0` to
`startViewerServer` and skip Unix-socket or loopback listens cleanly when a sandbox refuses them.
The default Windows workspace test run excludes `!@repo-edu/audit-round-ui` in
`scripts/run-tests.mjs`.
