import { errorMessage, type ModelReleases } from "./feedback.js"
import { roundPhases, targetAuditLevel } from "./phase-runs.js"
import { concludeClean, concludeFixed } from "./round-completion.js"
import type { LandedCommit } from "./round-data.js"
import type { RoundDependencies } from "./round-dependencies.js"
import { fixRound } from "./round-fix.js"
import { documentTag } from "./round-paths.js"
import { reviewRound } from "./round-review.js"
import {
  type PanelRun,
  phaseContext,
  type RoundInput,
  type RoundResult,
  settledAccount,
  storedAccount,
} from "./round-setup.js"
import { type Assistant, noOverride } from "./selection.js"
import type { RoundSettings } from "./settings.js"

/**
 * Run one round, new or continued. Reuse report results when the stored
 * entries, report files and inputs still match. Then start a fresh fix,
 * followed by the watch and the series rules. A continued round with a
 * recorded fix or clean completion resumes after that work.
 */
export async function runRound(
  input: RoundInput,
  dependencies: RoundDependencies,
  releases: Record<Assistant, ModelReleases>,
  settings: RoundSettings,
): Promise<RoundResult> {
  const phases = roundPhases(
    input.auditor,
    input.override ?? noOverride,
    settings,
    input,
    targetAuditLevel(input),
    input.fast,
  )
  const stored = input.stored
  if (stored !== undefined && settledAccount(stored)) {
    const account = storedAccount(stored)
    const completion = { ...input, report: input.documents.report }
    return stored.findings.length === 0
      ? concludeClean(
          completion,
          phases,
          stored.commits,
          account,
          dependencies,
          settings,
        )
      : concludeFixed(
          completion,
          phases,
          stored.commits,
          account,
          dependencies,
          settings,
          undefined,
          "watch" in stored ? (stored.watch ?? null) : null,
        )
  }
  const report = input.documents.report
  // The run names one vet report per vetter of the panel, in panel order, each
  // with the tag of the vetter that writes it.
  const panel: readonly PanelRun[] = input.documents.vets.map(
    (vetReport, index) => ({
      run: phases.vet[index],
      report: vetReport,
      tag: documentTag(vetReport),
    }),
  )
  const review = await reviewRound(input, phases, panel, dependencies)
  if ("status" in review) return review
  const { account } = review
  if (account.findings.length === 0) {
    let landedClean: readonly LandedCommit[]
    try {
      landedClean = (
        await dependencies.completeClean({
          ...input,
          report,
          judgedRepos: account.judgedRepos,
        })
      ).commits
    } catch (error) {
      return {
        status: "failed",
        sessionId: null,
        phase: "complete",
        ...phases.audit,
        ...phaseContext(input),
        reason: errorMessage(error),
        commits: [],
        account,
      }
    }
    return concludeClean(
      { ...input, report },
      phases,
      landedClean,
      account,
      dependencies,
      settings,
    )
  }
  return fixRound(
    input,
    phases,
    panel,
    review,
    dependencies,
    releases,
    settings,
  )
}
