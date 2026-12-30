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
- `src/client/`: React 19 + Tailwind CSS v4 + `@repo-edu/ui` browser client. Must import only
  browser-safe modules (`src/api-protocol.ts` and `@repo-edu/audit-round/viewer-protocol`). One pure
  reducer (`run-reducer.ts`) owns all run, round, lane, slot, kept-audit and ruling state from log
  replay followed by live SSE events: events whose `runId` differs from the shown run are read as
  earlier work (prefixing earlier round IDs with their run ID, recording earlier ending statuses and
  closing open earlier slots on `earlier-run-end`, leaving earlier-created chain lanes without a
  status until the shown run's `lane-updated`, keeping run-bar and coder clocks scoped to the shown
  run while earlier rounds keep recorded times, keeping earlier non-slot notices and rulings out of
  the shown run's notices and alerts while keeping slot warnings in their slot and keying
  `slot-kept` audits by round and slot key without adding rounds or lanes on their own, and
  recording per-round `stopAfter`, current-run `stopRequested` and stop-request `POST` state so
  `resolveLiveRunRound` and `resolveStopAfterControl` expose **Stop after round** only while the run
  is live and its newest current-run round carries `stopAfter: true`, and switch to confirmed
  `Stopping after <label>` when that live round carries `stopAfter: true` or `Stop requested` when
  the current stage has no eligible round, only from the runner's `stop-requested` event). The
  reducer holds one selection for the run (`follow` on a live slot or ruling, or `held` on one
  slot, kept audit or ruling) and keeps every current-run ruling request as an ordered entry
  (`rulings`), closing the newest waiting request of its target and round on `ruling-answered`
  (`answered` or `no-answer`) and ending still-open requests on `run-finished`, `run-end` and
  terminal `replay-complete` (`disconnected` on a `disconnected` run, else `no-answer`) while
  preserving questions, report links and prior answers. While following, the pane stays on its
  phase until that phase ends, moves to a running phase that started last in the same lane if one
  exists, and otherwise rests on the ended phase until the next phase starts; a waiting ruling
  takes the pane at once (oldest wait first), advances to another waiting ruling or continues by
  the lane rule after its answer; any click holds, **Follow latest** returns to live work (oldest
  waiting ruling, else running phase started last, else item started last) and a run opened from
  **History** shows the item that started last. Clicking a round, audit lane or coder selects the
  matching phase narrowed by auditor position, capability tag and last start, else the target's
  newest item (a coder opens on its newest round). Every notice outside a slot (including seed-try
  chain notices and answered ruling summaries) routes into `runNotices` in event order. Watch slots
  record `watchGrade` from `report` events, `isSlotAutoFollow` keeps watch slots at the top by
  default unless the user toggles **Follow**, and `resolveRoundWatchGrade` surfaces finished watch
  grades on round buttons. `navigation.ts` (`buildRunNavigation`) is the pure projection beside the
  reducer that builds the round strip (from the first round with a slot or ruling, folding
  single-phase rounds without kept audits or rulings), the two-level lane bar (`C1`/`C2`/`Σ` coders
  and `L1`/`L2`/`Σ` audit lanes, with `Σ` shown once shared phases or shared rulings exist, hidden
  when a level has fewer than two branches and indented under the selected coder in multi-auditor
  chain rounds), the phase row (lowercase labels with capability tags, `ruling` items in event
  order, shared parallel sibling outlines for `vet`, `design` and `plan-design`, kept marks before
  live phases once a lane has its own slot) and urgency marks/tooltips from events and the one
  selection without storing them. `format.ts` formats clocks, context and routes; `App.tsx`,
  `RunSwitcher.tsx` (including the closed **History** button dot, `#N/total` position and hover
  tooltip showing ending status, title, target and command), `RunView.tsx` (including **Stop after
  round**, **Follow latest**, amber `ruling` chips per waiting ruling naming the coder in a seed
  try, **Run log** with coder badges on chain notices, prominent warnings and the single-pane
  workspace with no resizable panels), `LaneBar.tsx` (slim left bar
  with `Button` and `Tooltip` from `@repo-edu/ui`, coder status words and lane running-phase
  subtitles), `LaneColumn.tsx` (retaining only the shared `RoundPhaseStrip` with scrolling-row
  visibility tracking), `SlotPane.tsx` (pane header with status, optional `kept` or `resumed` mark,
  phase summary line, model/effort, clock, context and compaction mark, omitting round/lane/phase
  prefixes, slot keys and the `Outcome:` body box while keeping failure reasons, `WatchGradeBadge`
  on watch report cards, tinted finished watch headers and `KeptSlotPane` fallback),
  `RulingPane.tsx` (rendering a ruling item in the reading pane with status, formatted ruling
  summary line, copy buttons while waiting, answered/ended notice once closed, fixer side, panel
  tags, questions, full ruling document without collapsing and report links resolved to live
  current-run slots, then visible kept audits, then loaded earlier slots, else plain text),
  `MarkdownContent.tsx` and `StatusBadge.tsx` (including `red-watch` status styling, `statusLabel`,
  `WatchGradeBadge` and `watchGradeStyles`) render the single-phase viewer, live GFM Markdown
  (`react-markdown` + `remark-gfm`) and live tool toggles.

`RunView.tsx` shows a red-watch stop above the workspace only for the round that graded red.
The run badge and the full **Run log** stay available across rounds. A coder's stop lacks a
round ID and a chained deferral's summary can name its parent round. For those notices the
viewer uses the red grade in the shown run, matching the coder for a seed try.

This package consumes only `@repo-edu/audit-round/viewer-protocol` and
`@repo-edu/audit-round/viewer-host`. `tools/audit-round` must never import `tools/audit-round-ui`.

## Verification

Verify under the root
[Build and Development Commands](../../CLAUDE.md#build-and-development-commands). Run
`pnpm test tools/audit-round-ui` for this package's Node test suite (covering server, reducer and
`happy-dom` UI tests in `.test.ts` and `.test.tsx`). Server tests pass `port: 0` to
`startViewerServer` and skip Unix-socket or loopback listens cleanly when a sandbox refuses them.
The default Windows workspace test run excludes `!@repo-edu/audit-round-ui` in
`scripts/run-tests.mjs`.
