import { parseShortCode } from "@repo-edu/integrations-llm-catalog"
import type { SweepOpts } from "./cli"
import type { Settings } from "./defaults"
import { resolveFrom } from "./fixture-archive"
import { activeCapError, findBlockingCap } from "./fixture-shared"
import { emptyUsage } from "./llm-client"
import { fail, formatSeconds, progress } from "./log"
import {
  bucketLabel,
  type CappedBucket,
  recordCapFromError,
} from "./sweep-buckets"
import {
  archivePlanForEntry,
  runRepoForEntry,
  runRepoForExistingPlan,
} from "./sweep-entry"
import {
  FIXTURE_SWEEP_FILE,
  loadSweepFile,
  materializeSettings,
} from "./sweep-file"
import { resolveSweepFrom } from "./sweep-from"

export async function handleSweep(
  opts: SweepOpts,
  runStart: number,
): Promise<void> {
  const sweepPath = opts.sweepPath
    ? resolveFrom(opts.sweepPath)
    : FIXTURE_SWEEP_FILE()
  const sweep = loadSweepFile(sweepPath)
  const from = resolveSweepFrom(opts, sweep.phase)
  const total = sweep.variants.length
  const sweptLabel = sweep.sweptKeys.join(",")
  const variantLabel = (variant: Partial<Settings>): string =>
    sweep.sweptKeys
      .map((key) => `${key}=${JSON.stringify(variant[key])}`)
      .join(" ")

  if (from.kind === "project") {
    progress(
      `sweep: project "${from.project.name}" from ${from.projectPath}; ` +
        `${sweep.phase}-phase key(s) "${sweptLabel}" × ${total} variant(s)`,
    )
  } else {
    progress(
      `sweep: existing plan ${from.planDir} (project "${from.project.name}"); ` +
        `${sweep.phase}-phase key(s) "${sweptLabel}" × ${total} variant(s)`,
    )
  }

  for (let index = 0; index < total; index++) {
    const variant = sweep.variants[index]
    const entrySettings = materializeSettings(
      sweep.baseSettings,
      variant,
      `${sweepPath}[${index}]`,
    )
    parseShortCode(entrySettings.mp, "mp")
    parseShortCode(entrySettings.mc, "mc")
    parseShortCode(entrySettings.mr, "mc")
  }

  const cappedBuckets: CappedBucket[] = []

  if (sweep.phase === "plan") {
    if (from.kind !== "project") {
      fail("internal: plan-phase sweep reached repo-phase from-resolution")
    }
    for (let index = 0; index < total; index++) {
      const variant = sweep.variants[index]
      const entrySettings = materializeSettings(
        sweep.baseSettings,
        variant,
        `${sweepPath}[${index}]`,
      )
      const variantPlannerSpec = parseShortCode(entrySettings.mp, "mp")
      const variantCoderSpec = parseShortCode(entrySettings.mc, "mc")
      const variantReviewerSpec = parseShortCode(entrySettings.mr, "mc")
      const blocking = findBlockingCap(cappedBuckets, [
        variantPlannerSpec,
        variantCoderSpec,
        variantReviewerSpec,
      ])
      if (blocking) {
        if (index > 0) process.stderr.write("\n")
        progress(
          `sweep: variant ${index + 1}/${total} — ${variantLabel(variant)} skipped (bucket ${bucketLabel(blocking)} ${blocking.kind})`,
        )
        continue
      }
      if (index > 0) process.stderr.write("\n")
      progress(
        `sweep: variant ${index + 1}/${total} — ${variantLabel(variant)}`,
      )
      const planned = await archivePlanForEntry(
        from.project,
        from.projectPath,
        entrySettings,
        opts.verbosity,
        runStart,
      )
      try {
        await runRepoForEntry(
          from.project,
          planned.plan,
          planned.planDir,
          entrySettings,
          opts.verbosity,
          runStart,
          planned.plannerUsage,
        )
      } catch (err) {
        const active = activeCapError(err)
        if (active) {
          const bucket = recordCapFromError(
            cappedBuckets,
            active.error,
            active.spec.provider,
          )
          progress(
            `sweep: cap hit on bucket ${bucketLabel(bucket)} (${bucket.kind}); skipping remaining same-bucket variants`,
          )
          continue
        }
        throw err
      }
    }
  } else if (from.kind === "plan") {
    for (let index = 0; index < total; index++) {
      const variant = sweep.variants[index]
      const entrySettings = materializeSettings(
        sweep.baseSettings,
        variant,
        `${sweepPath}[${index}]`,
      )
      const variantCoderSpec = parseShortCode(entrySettings.mc, "mc")
      const variantReviewerSpec = parseShortCode(entrySettings.mr, "mc")
      const blocking = findBlockingCap(cappedBuckets, [
        variantCoderSpec,
        variantReviewerSpec,
      ])
      if (blocking) {
        if (index > 0) process.stderr.write("\n")
        progress(
          `sweep: repo ${index + 1}/${total} — ${variantLabel(variant)} skipped (bucket ${bucketLabel(blocking)} ${blocking.kind})`,
        )
        continue
      }
      if (index > 0) process.stderr.write("\n")
      progress(`sweep: repo ${index + 1}/${total} — ${variantLabel(variant)}`)
      try {
        await runRepoForExistingPlan(
          from,
          entrySettings,
          opts.verbosity,
          runStart,
        )
      } catch (err) {
        const active = activeCapError(err)
        if (active) {
          const bucket = recordCapFromError(
            cappedBuckets,
            active.error,
            active.spec.provider,
          )
          progress(
            `sweep: cap hit on bucket ${bucketLabel(bucket)} (${bucket.kind}); skipping remaining same-bucket variants`,
          )
          continue
        }
        throw err
      }
    }
  } else {
    const firstSettings = materializeSettings(
      sweep.baseSettings,
      sweep.variants[0],
      `${sweepPath}[0]`,
    )
    progress(
      `sweep: planning once for ${total} repo variant(s); base ${variantLabel(sweep.variants[0])}`,
    )
    const { plan, planDir, plannerUsage } = await archivePlanForEntry(
      from.project,
      from.projectPath,
      firstSettings,
      opts.verbosity,
      runStart,
    )
    for (let index = 0; index < total; index++) {
      const variant = sweep.variants[index]
      const entrySettings = materializeSettings(
        sweep.baseSettings,
        variant,
        `${sweepPath}[${index}]`,
      )
      const variantCoderSpec = parseShortCode(entrySettings.mc, "mc")
      const variantReviewerSpec = parseShortCode(entrySettings.mr, "mc")
      const blocking = findBlockingCap(cappedBuckets, [
        variantCoderSpec,
        variantReviewerSpec,
      ])
      if (blocking) {
        if (index > 0) process.stderr.write("\n")
        progress(
          `sweep: repo ${index + 1}/${total} — ${variantLabel(variant)} skipped (bucket ${bucketLabel(blocking)} ${blocking.kind})`,
        )
        continue
      }
      if (index > 0) process.stderr.write("\n")
      progress(`sweep: repo ${index + 1}/${total} — ${variantLabel(variant)}`)
      try {
        await runRepoForEntry(
          from.project,
          plan,
          planDir,
          entrySettings,
          opts.verbosity,
          runStart,
          index === 0 ? plannerUsage : emptyUsage(),
        )
      } catch (err) {
        const active = activeCapError(err)
        if (active) {
          const bucket = recordCapFromError(
            cappedBuckets,
            active.error,
            active.spec.provider,
          )
          progress(
            `sweep: cap hit on bucket ${bucketLabel(bucket)} (${bucket.kind}); skipping remaining same-bucket variants`,
          )
          continue
        }
        throw err
      }
    }
  }
  process.stdout.write(
    `Sweep complete (${total} variant(s)). ${formatSeconds(Date.now() - runStart)} total.\n`,
  )
}
