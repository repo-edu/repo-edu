import { format } from "date-fns"
import type { ExecutionContext } from "./context.js"
import { auditorFloor } from "./model-comparison.js"
import { readModelEvidence } from "./model-evidence.js"
import {
  auditorPlanReadings,
  auditorPlanTable,
  auditorSection,
  classRows,
  pairedAuditorSection,
} from "./models-auditors.js"
import {
  admittedCoders,
  coderReading,
  coderTable,
  excludedSection,
} from "./models-coders.js"
import {
  disprovedSection,
  rulerSection,
  rulingSection,
} from "./models-rulings.js"
import {
  auditorJudgeSection,
  auditorVetterSection,
  vetPairSection,
  vetterTimeSection,
} from "./models-vetters.js"
import { type TierRange, tierRanges } from "./round-data-findings.js"
import type { RoundSettings } from "./settings.js"

/** One section per tier range, each titled with its range and closed by a blank line. */
function rangeSections(
  title: string,
  body: (range: TierRange) => readonly string[],
): string[] {
  return tierRanges.flatMap((range) => [
    `## ${title}, ${range} findings`,
    "",
    ...body(range),
    "",
  ])
}

function filterNotice(excludedModels: readonly string[]): string {
  const unique = [...new Set(excludedModels)]
  if (unique.length === 0)
    return "Comparing xhigh effort models (pass --all-models to include all models and efforts)."
  const list =
    unique.length === 1
      ? unique[0]
      : `${unique.slice(0, -1).join(", ")} and ${unique.at(-1)}`
  return `Comparing xhigh effort models, excluding ${list} (pass --all-models to include all models and efforts).`
}

export type ModelsReportOptions = {
  readonly from?: Date
  readonly winners?: boolean
  readonly all?: boolean
  readonly allModels?: boolean
}

/** Render the model comparisons and the requested detail tables from retained records. */
export async function modelsReport(
  context: ExecutionContext,
  settings: RoundSettings,
  options: ModelsReportOptions = {},
): Promise<string> {
  const evidence = await readModelEvidence(context, {
    from: options.from,
    allModels: options.allModels,
    excludedModels: settings.modelReadOutExclusions,
  })
  const planning = classRows(evidence.auditors, "planning")
  const implementation = classRows(evidence.auditors, "implementation")
  const coders = admittedCoders(evidence.coders)
  const lines = [
    "# Model read-out",
    "",
    ...(options.from
      ? [
          `Runs from ${format(options.from, "dd-MM-yyyy")} (local midnight).`,
          "",
        ]
      : []),
    ...(!options.allModels
      ? [filterNotice(settings.modelReadOutExclusions), ""]
      : []),
    ...rangeSections("Planning auditors", (range) =>
      auditorSection(planning, "planning", settings, range),
    ),
    ...rangeSections("Implementation auditors", (range) =>
      auditorSection(implementation, "implementation", settings, range),
    ),
    `Auditor rows sort by the gap between the two per-read figures, then by time. A model with fewer than ${auditorFloor} shared plans in a section is printed in a second table below the main one. Each per-read figure divides the kept findings by the reads in the count cell beside it, over all shared plans. The reported tier determines the section. A kept C finding counts as downgraded only if it ended at D. Wrong claims is the percentage of claims that were dropped, downgraded or later disproved across all complete reads. The A/B figures also include later disprovals with no recorded tier. Auditor time includes audit and rebuttal only.`,
    "",
    ...rangeSections("Planning paired auditors", (range) =>
      pairedAuditorSection(evidence.pairedAuditors, "planning", range),
    ),
    ...rangeSections("Implementation paired auditors", (range) =>
      pairedAuditorSection(evidence.pairedAuditors, "implementation", range),
    ),
    "Paired auditor summaries count only complete parallel rounds where two or more included auditors read the same head. Rows sort by net solo catches minus misses per paired read, then by time. Alone, Shared and Missed count kept faults whose settled tier falls in the section's range after later rulings. Vet survival counts the auditor's reported findings of that range that stayed kept (not dropped, downgraded or disproved). Ruling wins counts findings of that range with a round winner or attached later ruling that proved the auditor right. Auditor time includes audit and rebuttal only.",
    "",
    "Auditor pairs are listed by name. Each row compares two auditors on the same reads. Found by 1 and Found by 2 count each auditor's kept faults at their settled tier, including faults both found. The last three columns count how often each auditor found more faults and how often they tied, including ties at zero.",
    "",
    ...rangeSections("Planning vetter pairs", (range) =>
      vetPairSection(evidence.vetPairs, "planning", range),
    ),
    ...rangeSections("Implementation vetter pairs", (range) =>
      vetPairSection(evidence.vetPairs, "implementation", range),
    ),
    "A vetter is a model and an effort. Each row counts the findings that both vetters judged on one panel. The highest tier given by the audit report or any vetter determines the section. Ruled splits counts the shared findings where the two vetters split and a winner is stored. The user names the winner on an A or B finding and the ruler on a C finding. The four Split columns show how those ruled splits ended. A winner that names vetters proves them right, and with them every vetter that gave the same accept, drop or referral. A later ruling takes precedence. A wrong finding credits the vetters who dropped it. A finding that stood as written credits the vetters who accepted it. A winning revision credits only its vetter.",
    "",
    ...rangeSections("Planning vetters by auditor", (range) =>
      auditorVetterSection(evidence.vetPairs, "planning", range),
    ),
    ...rangeSections("Implementation vetters by auditor", (range) =>
      auditorVetterSection(evidence.vetPairs, "implementation", range),
    ),
    ...(options.all
      ? [
          "## Planning vetters by auditor and judge, C findings",
          "",
          ...auditorJudgeSection(evidence.vetPairs, "planning"),
          "",
          "## Implementation vetters by auditor and judge, C findings",
          "",
          ...auditorJudgeSection(evidence.vetPairs, "implementation"),
          "",
        ]
      : []),
    `Auditor as vetter ran on the model and effort the round's audit reported, and the other vetter on another model or effort of the same panel. A row counts the findings both judged in that auditor's audit reports, so a row and its reverse show whether the result changes with the auditor. A missing row means no such finding, not a zero. A challenge is a revise, a drop or a referral to the user, and an accept with a note counts as an accept. Ruled splits and their four endings follow the vetter-pair rule above and sum to ruled splits.${options.all ? " The tables by judge group each ruled C split by who named its latest ruling. They show the ruler's recorded model and effort when the ruler decided. A later ruling always counts under the user. The totals add back to the C rows." : ""}`,
    "",
    ...vetterTimeSection(evidence.vetterTimes.planning, "planning"),
    "",
    ...vetterTimeSection(evidence.vetterTimes.implementation, "implementation"),
    "",
    "Each row covers the rounds in which that vetter ran. The last column averages every included vetter run in those rounds, including the vetter's own.",
    "",
    ...rangeSections("Coders", (range) => [
      ...coderReading(coders, settings, range),
      "",
      ...coderTable(coders, range),
    ]),
    "Rows sort by the per-step figure, the mean over plans of accepted findings per step, fewest first, then by time. Each section's verdict rests on its own figures. One coder example is one closed plan with a readable model record for every hosted step share, one recorded coder and a complete whole-plan implementation audit after the final step. A ready assignment, when present, must name that coder's assistant and effort. The assignment may be a family alias, so the records name the release. A step without recorded active time uses the span from the ready marker or previous step to its own later share commit, and a plan whose step time cannot be read is excluded. Time adds step time and implementation-round fix time. Planning-round fixes do not enter coder evidence.",
    "",
    ...(options.winners || options.all
      ? [
          ...rulingSection(evidence.rulings, "planning"),
          "",
          ...rulingSection(evidence.rulings, "implementation"),
          "",
          ...rulerSection(evidence.rulerWinners, "planning"),
          "",
          ...rulerSection(evidence.rulerWinners, "implementation"),
          "",
        ]
      : []),
    ...disprovedSection(evidence.disproved),
    ...(options.all
      ? [
          "",
          ...rangeSections("Planning rounds by plan", (range) =>
            auditorPlanTable(
              auditorPlanReadings(evidence.auditors, "planning", range),
              range,
            ),
          ),
          ...rangeSections("Implementation rounds by plan", (range) =>
            auditorPlanTable(
              auditorPlanReadings(evidence.auditors, "implementation", range),
              range,
            ),
          ),
          ...excludedSection(evidence.coders),
        ]
      : []),
  ]
  return `${lines.join("\n")}\n`
}
