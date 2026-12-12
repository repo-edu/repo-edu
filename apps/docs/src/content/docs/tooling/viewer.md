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
   Ctrl-C.
2. **Automatic CLI attachment.** Long-running commands (`run`, `round`, `round-commits`,
   `implement`, `close`, `split` except `split print`, `file-audit run` and `file-audit build`)
   probe `<cacheRoot>/viewer.sock` at startup and attach automatically unless `--plain` is passed.
   Each attached terminal prints `Viewer: http://127.0.0.1:4317/runs/<runId>` and keeps terminal
   output to milestone lines, warnings, ruling notices, direct-fix notices and closing summaries.
   Quick commands stay plain terminal and never attach.
3. **Watch only and fault isolation.** The viewer serves read-only `GET` routes and never stops or
   changes a run. Stop a run with Ctrl-C in its own terminal tab. Closing or refreshing the browser
   tab, or stopping the viewer server, never stops or fails a CLI run: the CLI detaches cleanly and
   keeps writing all durable `.log`, `.md`, round-data and Git files. If a CLI process is killed
   (`SIGKILL`) before sending `run-finished`, socket EOF marks that run `disconnected` in the
   viewer.
4. **Per-run logs and reload recovery.** The viewer appends each watched run's validated events to
   one NDJSON log under `<cacheRoot>/viewer-runs/` and holds no pane state in server memory.
   Opening or reloading a run replays its log through `GET /api/runs/<runId>/events` and then
   follows live events. The server keeps the 20 newest finished-run logs, never deletes the log of
   a live run and reads no `plan-evidence` file. Runs executed with `--plain` or while the viewer
   was stopped stay in `plan-evidence` and do not appear in the viewer's list.

## Panes and controls

1. **Run switcher and per-run links.** The top bar lists active runs as tabs with live status
   badges, wall-clock run duration and waiting-ruling badges, and groups recent finished runs into a
   vertical **History** menu so the top bar stays on one line. Each active tab and history entry
   links to `/runs/<runId>`, so clicking switches inside one tab and opening in a new window lets
   you watch two runs side by side.
2. **Level-1 lane columns.** Parallel level-1 branches (each seed-try coder's worktree and chain,
   or each multi-auditor file-audit reader) render as side-by-side resizable columns. Single-lane
   commands use one full-width column. Each sticky lane header shows the lane label, assistant,
   model, effort, worktree path (when present), active phase, lane assistant clock (paused while
   that lane waits for a ruling) and context and token totals.
3. **Level-2 nested panes and round/phase strip.** Inside each column, a compact round and phase
   history strip lets you inspect earlier builds, rounds or phases and return to live output with
   **Follow latest**. Manually selecting a phase keeps that phase selected when switching between
   rounds, falling back to a round's last phase when absent and resetting on **Follow latest** or
   live auto-advance. In the strip, AI phase labels display their capability tags in parentheses
   (for example `audit (abx)`, `vet (gbx otx)`, `implement (gbx)` and `fix (otx)`), while runner
   steps stay plain. Parallel sibling slots (`vet <tag>` or `design <n>`) render together inside
   nested resizable panes. Each slot pane streams live GitHub Flavoured Markdown (including tables)
   without holding concurrent prose back, scrolls independently and provides per-pane controls:
   - **Tools** toggles structured tool invocations on or off live without choosing `-v` at startup.
   - **Follow** pins scrolling to the bottom as output streams in and pauses when you scroll up.
   - **Maximise** / **Restore** expands one pane across the whole workspace (`Escape` restores).
4. **Converging phases.** When parallel lanes converge into `merge`, `fix` or `try-report`, a
   resizable full-width pane opens below the lane columns to stream the merged phase and render its
   final report.
5. **Waiting-ruling alerts.** A waiting ruling highlights its run in the switcher, its lane header
   and its pane, shows the open questions, fixer side, panel tags and rendered ruling document (when
   one exists) and offers one-click copy buttons for `/ruling <target>` (Claude and Antigravity) and
   `$ruling <target>` (Codex). When a waiting ruling shows a ruling document, it opens in a
   resizable top pane (`65%` by default) above the workspace panes, collapses to a compact strip
   when hidden or absent and provides a **Maximise** / **Restore** toggle (`Escape` restores) to
   read the ruling document in full. Report paths written in the current run link straight to their
   pane; reports carried over from an earlier stopped run stay plain text.

## HTTP routes

| Route | Purpose |
| --- | --- |
| `GET /` and `GET /runs/<runId>` | Serve the viewer web app and per-run deep links |
| `GET /api/runs` | Return the current active and logged finished run summaries as JSON |
| `GET /api/events` | Server-Sent Events stream updating the run switcher list |
| `GET /api/runs/<runId>/events` | Server-Sent Events stream replaying one run's log and then forwarding live events |

All non-`GET` requests receive `405 Method Not Allowed`.

## Refuses when

- Another program holds `127.0.0.1:4317` (exits with status `1` before creating `viewer.sock`, so
  CLI runs keep plain terminal output).
- Unexpected command-line arguments are passed (exits with status `2`).
