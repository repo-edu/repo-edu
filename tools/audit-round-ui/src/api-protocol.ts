import {
  type ViewerEvent,
  type ViewerRunEntry,
  viewerEventSchema,
  viewerRunEntrySchema,
} from "@repo-edu/audit-round/viewer-protocol"
import { z } from "zod"

/** SSE event names shared between the viewer server and the browser client. */
export const SSE_EVENT_RUNS = "runs"
export const SSE_EVENT_VIEWER_EVENT = "viewer-event"
export const SSE_EVENT_EARLIER_RUN_END = "earlier-run-end"
export const SSE_EVENT_REPLAY_COMPLETE = "replay-complete"
export const SSE_EVENT_RUN_END = "run-end"

/** Terminal status carried by an `earlier-run-end` marker on a restarted run's stream. */
export const viewerEarlierRunStatusSchema = z.enum([
  "finished",
  "red-watch",
  "failed",
  "interrupted",
  "disconnected",
])
export type ViewerEarlierRunStatus = z.infer<
  typeof viewerEarlierRunStatusSchema
>

/** Payload sent after replaying one linked earlier run's matching rounds on `GET /api/runs/:runId/events`. */
export const viewerEarlierRunEndSchema = z.strictObject({
  runId: z.string().min(1),
  status: viewerEarlierRunStatusSchema,
})
export type ViewerEarlierRunEnd = z.infer<typeof viewerEarlierRunEndSchema>

/** Payload returned by `GET /api/runs` and sent on `GET /api/events` (`runs`). */
export const viewerRunListResponseSchema = z.strictObject({
  runs: z.array(viewerRunEntrySchema).readonly(),
})
export type ViewerRunListResponse = z.infer<typeof viewerRunListResponseSchema>

/** Payload sent once disk replay finishes on `GET /api/runs/:runId/events`. */
export const viewerReplayCompleteSchema = z.strictObject({
  run: viewerRunEntrySchema,
})
export type ViewerReplayComplete = z.infer<typeof viewerReplayCompleteSchema>

/** Payload sent when a run finishes or disconnects on `GET /api/runs/:runId/events`. */
export const viewerRunEndSchema = z.strictObject({
  run: viewerRunEntrySchema,
})
export type ViewerRunEnd = z.infer<typeof viewerRunEndSchema>

/** Payload returned by `POST /api/runs/:runId/stop-after-round` when the line was written. */
export const viewerStopAfterRoundResponseSchema = z.strictObject({
  ok: z.literal(true),
})
export type ViewerStopAfterRoundResponse = z.infer<
  typeof viewerStopAfterRoundResponseSchema
>

/** Error payload returned by JSON API routes on failure. */
export const viewerApiErrorSchema = z.strictObject({
  error: z.string().min(1),
})
export type ViewerApiError = z.infer<typeof viewerApiErrorSchema>

export function viewerRunsApiPath(): string {
  return "/api/runs"
}

export function viewerEventsApiPath(): string {
  return "/api/events"
}

export function viewerRunEventsApiPath(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/events`
}

export function viewerRunStopAfterRoundApiPath(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/stop-after-round`
}

export type { ViewerEvent, ViewerRunEntry }
export { viewerEventSchema, viewerRunEntrySchema }
