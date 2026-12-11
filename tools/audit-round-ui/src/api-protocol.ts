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
export const SSE_EVENT_REPLAY_COMPLETE = "replay-complete"
export const SSE_EVENT_RUN_END = "run-end"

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

export function viewerRunsApiPath(): string {
  return "/api/runs"
}

export function viewerEventsApiPath(): string {
  return "/api/events"
}

export function viewerRunEventsApiPath(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}/events`
}

export type { ViewerEvent, ViewerRunEntry }
export { viewerEventSchema, viewerRunEntrySchema }
