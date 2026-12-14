import type {
  ViewerEvent,
  ViewerNoticeLevel,
  ViewerPhase,
  ViewerReportKind,
  ViewerSink,
} from "./viewer-protocol.js"

/** Distributive Omit so discriminated union payloads keep every branch's exact fields. */
export type ViewerEventPayload = ViewerEvent extends infer E
  ? E extends ViewerEvent
    ? Omit<E, "runId" | "timestamp">
    : never
  : never

/** Lane ID for a seed-try coder chain (1-based). */
export function seedTryLaneId(index: number): string {
  return `chain-${index}`
}

/** Lane ID for a parallel round's auditor lane (1-based). */
export function auditorLaneId(index: number): string {
  return `auditor-${index}`
}

/**
 * Level-2 phase-group key for a viewer slot inside its lane or converging
 * container. Parallel vetters and designers share a group by phase; when
 * multi-auditor `audit`, `vet`, `rebut` and `rule` slots share one Level-1
 * lane (such as a seed-try `chain-<i>` column), they group by phase too so
 * sibling auditors stack as Level-2 panes without imposing an execution barrier.
 */
export function slotPhaseGroupKey(
  phase: ViewerPhase,
  slotKey: string,
  groupedMultiAuditor = false,
): string {
  if (phase === "vet") return "vet"
  if (phase === "design") return "design"
  if (phase === "step") return `step:${slotKey}`
  if (
    groupedMultiAuditor &&
    (phase === "audit" || phase === "rebut" || phase === "rule")
  ) {
    return phase
  }
  return slotKey
}

/**
 * Stamps one invocation's `runId`, wall-clock timestamps and monotonic round
 * IDs onto structured viewer events before forwarding them to a `ViewerSink`.
 */
export class ViewerRunEmitter {
  private roundCounter = 0

  constructor(
    readonly runId: string,
    private readonly now: () => number,
    private readonly sink: ViewerSink,
  ) {}

  nextRoundId(prefix = "round"): string {
    this.roundCounter += 1
    return `${prefix}-${this.roundCounter}`
  }

  emit(payload: ViewerEventPayload): void {
    const event = {
      ...payload,
      runId: this.runId,
      timestamp: Math.max(0, Math.round(this.now())),
    } as ViewerEvent
    this.sink.emit(event)
  }

  emitNotice(
    laneId: string | null,
    roundId: string | null,
    slotKey: string | null,
    level: ViewerNoticeLevel,
    text: string,
  ): void {
    this.emit({
      type: "notice",
      laneId,
      roundId,
      slotKey,
      level,
      text,
    })
  }

  emitReport(
    laneId: string | null,
    roundId: string | null,
    slotKey: string | null,
    kind: ViewerReportKind,
    path: string | null,
    content: string,
  ): void {
    this.emit({
      type: "report",
      laneId,
      roundId,
      slotKey,
      kind,
      path,
      content,
    })
  }
}
