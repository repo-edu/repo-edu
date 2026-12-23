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
  status until the shown run's `lane-updated`, keeping run-bar and chain clocks scoped to the shown
  run while earlier rounds keep recorded times, keeping earlier non-slot notices and rulings out of
  the shown run's notices and alerts while keeping slot warnings in their slot and keying
  `slot-kept` audits by round and slot key without adding rounds or columns on their own, and
  recording per-round `stopAfter`, current-run `stopRequested` and stop-request `POST` state so
  `resolveLiveRunRound` and `resolveStopAfterControl` expose **Stop after round** only while the run
  is live and its newest current-run round carries `stopAfter: true`, and switch to confirmed
  `Stopping after <label>` when that live round carries `stopAfter: true` or `Stop requested` when
  the current stage has no eligible round, only from the runner's `stop-requested` event); the run
  owns one round choice for its own rounds, each run round owns its per-pane phase groups, lane
  facts (auditor headers of earlier rounds read their earlier run's ending status), clocks and
  context readings, each run pane keeps only a phase choice, watch slots record `watchGrade` from
  `report` events, `isSlotAutoFollow` keeps watch slots at the top by default unless the user
  toggles **Follow**, `resolvePhaseGroupWatchGrade` and `resolveRoundWatchGrade` surface finished
  watch grades on phase chips and round buttons, non-chain non-slot notices go to
  **Run log** and seed-try `chain-<i>` lanes keep their own container, round list, round choice and
  notices across the whole try. `format.ts` formats clocks, context and routes; `App.tsx`,
  `RunSwitcher.tsx` (including the closed **History** button dot, `#N/total` position and hover
  tooltip showing ending status, title, target and command), `RunView.tsx` (including **Stop after
  round**, the confirmed
  `Stopping after <live round label>` badge while the live round carries `stopAfter: true` or
  `Stop requested` while no eligible round is open, staying on the live round's status even while
  viewing an earlier round or awaiting a ruling, any failed-`POST` error beside the button
  without retrying, and red-accent styling for red-watch stop warnings), `LaneColumn.tsx`
  (including the shared round/phase strip with watch-grade dots and restart marks at run
  boundaries, kept audit chips with their slot keys shown before live phases once their pane has a
  phase group, shared chain vet chips naming the report number and checked auditor, and red-accent
  styling for chain red-watch warning notices),
  `SlotPane.tsx` (including `WatchGradeBadge` on watch report cards and tinted finished watch slot
  headers without a status pill, and `KeptSlotPane` when no earlier log is loaded for a kept audit
  chip),
  `RulingBanner.tsx` (resolving report links to live current-run slots, then shown kept audit chips,
  then loaded earlier slots, else plain text), `MarkdownContent.tsx` and `StatusBadge.tsx`
  (including `red-watch` status styling, `statusLabel`, `WatchGradeBadge` and `watchGradeStyles`)
  render
  the run switcher, run bar with **Follow latest**, run-level round strip (shown from the first
  round with output, folding single-phase rounds without kept chips onto their round button from the
  first round, while a seed try's run strip keeps the two-round rule so a lone `try-report` adds no
  row above the coder columns; each `chain-<i>` strip shows round buttons and applies the fold from
  its first round with output too), per-round resizable panes (`react-resizable-panels` via
  `@repo-edu/ui`), live GFM Markdown (`react-markdown` + `remark-gfm`), live tool toggles and
  waiting-ruling alerts.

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
