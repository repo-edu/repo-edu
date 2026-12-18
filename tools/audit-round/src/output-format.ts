import type { ModelReleases, ModelSelection } from "./feedback.js"
import type { Context } from "./output-readings.js"
import type { Phase } from "./phase.js"
import type { PinnedModel } from "./phase-runs.js"
import type { ModelTokenUsage } from "./round-data.js"
import { type Assistant, type Effort, selectionTag } from "./selection.js"
import type { RoundSettings } from "./settings.js"

function effortText(effort: string | null): string {
  return effort === "xhigh" ? "extra high" : (effort ?? "effort unavailable")
}

export function modelText(selection: ModelSelection): string {
  return `${selection.model} ${effortText(selection.effort)}`
}

/**
 * What one phase runs on, and what named it. A phase whose fields came from
 * different places names both sources, model first.
 */
export function phaseText(
  pinned: PinnedModel,
  releases: ModelReleases,
): {
  readonly model: string
  readonly effort: string
  readonly source: string
} {
  const { model, effort } = phaseSelection(pinned, releases)
  const modelSource = pinned.model.source
  const effortSource = pinned.effort.source
  return {
    model,
    effort: effortText(effort),
    source:
      modelSource === effortSource
        ? modelSource
        : `${modelSource}/${effortSource}`,
  }
}

/**
 * The selection a phase's settings named, before the assistant resolved any
 * alias.
 */
export function pinnedSelection({
  model,
  effort,
}: PinnedModel): ModelSelection {
  return { model: model.value, effort: effort.value }
}

/**
 * What a phase requests before its own assistant reports the applied selection. A
 * named model reads as the release its assistant resolved it to at startup.
 */
export function phaseSelection(
  { model, effort }: PinnedModel,
  releases: ModelReleases,
): { readonly model: string; readonly effort: Effort } {
  return {
    model: releases.get(model.value) ?? model.value,
    effort: effort.value,
  }
}

/** One phase of a run, as the commit body and the settings header list it. */
export type RunEntry = {
  readonly phase: Phase
  readonly assistant: Assistant
  readonly model: PinnedModel
  /** Tells concurrent sessions apart in the phase's slot key: vetter tag, auditor's 1-based position (with vetter tag for multi-auditor vets), split or plan designer's 1-based position or seed-try build's 1-based coder position. */
  readonly tag?: string
}

/**
 * A slot key starts with the phase name and adds the tag that tells concurrent
 * sessions apart: vet slots add the vetter's tag, multi-auditor lanes add the
 * auditor's 1-based position (plus the vetter's tag on `vet`), split and plan
 * design slots add the designer's 1-based position in this call and seed-try
 * build slots add the coder's 1-based position in `fileAudit.seedTry.coders`.
 */
export function slotKey(phase: Phase, tag?: string): string {
  return tag === undefined ? phase : `${phase} ${tag}`
}

/** One started phase: what it ran on and the assistant time it took. */
export type RanPhase = {
  readonly phase: Phase
  /** Tells concurrent sessions apart: vetter tag, auditor's 1-based position (with vetter tag for multi-auditor vets), split or plan designer's 1-based position or seed-try build's 1-based coder position. */
  readonly tag?: string
  /** The assistant that ran this phase; omitted only in hand-built test doubles. */
  readonly assistant?: Assistant
  /** What the settings named for the phase; the round data keeps it. */
  readonly launched: ModelSelection
  readonly selection: ModelSelection
  /** The finished invocations' total; null until one finishes. */
  readonly spent: number | null
  /** Tokens attributed to this phase, grouped by the model that spent them. */
  readonly tokens: readonly ModelTokenUsage[]
  /** The fullest context observed across every invocation of this phase. */
  readonly peakContext: Context | null
  /** Compaction events observed across every invocation of this phase. */
  readonly compactions: number
}

/**
 * A phase's capability tag: the assistant's letter, the strength's letter and
 * the effort's letter, each from its own alphabet so a character decodes
 * without its position. Every phase names one of the four efforts, so the tag
 * is always known before the phase starts.
 */
export function capabilityTag(
  entry: RunEntry,
  releases: ModelReleases,
  settings: RoundSettings,
): string {
  const { model, effort } = phaseSelection(entry.model, releases)
  return selectionTag(entry.assistant, model, effort, settings)
}
