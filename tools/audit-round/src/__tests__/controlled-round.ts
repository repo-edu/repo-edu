import assert from "node:assert/strict"
import { join } from "node:path"
import type { CleanInput } from "../clean.js"
import type { CommitGroup } from "../commit-target.js"
import type { ChainEpisodeInput } from "../episode.js"
import type { WatchEvidenceInput } from "../episode-watch-evidence.js"
import type { LifecycleCommit } from "../git-commit.js"
import type {
  ChainGlanceResult,
  GlanceDecision,
  GlanceInput,
  WatchGrade,
} from "../glance.js"
import type {
  PhaseInput,
  PhaseResult,
  RoundPhase,
  RulerScope,
} from "../phase.js"
import type { AuditReport } from "../report.js"
import { runRound as runRoundCore } from "../round.js"
import type {
  ImplementationRoundData,
  LandedCommit,
  RoundAccount,
  StoredWatchResult,
} from "../round-data.js"
import type {
  FindingRebuttal,
  FindingReview,
  ReportFinding,
} from "../round-data-findings.js"
import type {
  LandedRecord,
  RoundDependencies,
  RulingRequest,
} from "../round-dependencies.js"
import type { RulingInput } from "../ruling-wait.js"
import type { Assistant } from "../selection.js"
import type { SeriesEvidence } from "../series-evidence.js"
import { releases, testSettings } from "./configured-runner.js"
import { testSetup } from "./helpers.js"

export const repoRoot = "/workspace/repo-edu"
const transcript = `${repoRoot}/example-impl-audit-01..01-01-1-round.oth.md`
export const ruling = `${repoRoot}/example-impl-audit-01..01-01-7-ruling.abx.md`
export const watch = `${repoRoot}/example-impl-audit-01..01-01-9-watch.abx.md`
export const cacheRoot = "/cache/audit-round"
export const watchEvidenceText = "joined watch evidence"
const seriesSelection = { model: "fixture-model", effort: "high" }
export function implementationRead(
  assistant: Assistant,
  round: number,
  status: ImplementationRoundData["status"] = "finished",
): ImplementationRoundData {
  const auditor = testSettings.implementationAudit.auditors.find(
    (entry) => entry.assistant === assistant,
  )
  assert.ok(auditor)
  return {
    target: "example-impl-audit-01..01",
    round,
    tag: assistant === "claude" ? "abh" : "obh",
    started: `2026-11-08T1${round}:00:00Z`,
    status,
    settings: {
      vetters: [{ assistant: "claude", ...seriesSelection }],
      fix: { assistant: "codex", ...seriesSelection },
    },
    auditor: { ...auditor, chosenBy: "settings" },
    phases: [],
    commits: [{ repository: "repo-edu", sha: String(round).repeat(40) }],
    findings: [],
    judge: null,
    scope: "1",
    judgedRepos: ["repo-edu"],
  }
}
export const reportFinding: ReportFinding = {
  number: 1,
  title: "Fixture finding",
  tier: "B",
  reach: "developer",
  rarity: "ordinary",
  complexity: "none",
  growthPattern: "none",
  location: { kind: "repo-edu", area: "tool-audit-round", covers: [] },
}
export const fixPhaseStamp = [
  "audit, rebut: gpt-5.6-sol high",
  "vet: claude-opus-5 high",
  "fix: gpt-5.6-sol high",
  "Audit, vet and rebuttal took 3 min.",
].join("\n")
export function commitTarget(group: CommitGroup) {
  return { originalGroups: [group] as const, groups: [group] as const }
}
export const secondReportFinding: ReportFinding = {
  ...reportFinding,
  number: 2,
  title: "Second fixture finding",
  tier: "C",
}
export const landedRecords = (
  repository: "repo-edu" | "plan",
  subjects: readonly string[],
) =>
  subjects.map((subject, index) => ({
    repository,
    sha: String(index + 1).padStart(40, "0"),
    subject,
    message: `${subject}\n\n${fixPhaseStamp}\n`,
  }))
/** The round's one vet report; its name carries the vetter's tag. */
export const vetTag = "abh"
export const vetReport = `/distinct-twins/example-impl-audit-01..01-01-3-vet.${vetTag}.md`
/** What every round input carries beyond the plan and the auditor. */
export const files = {
  ...testSetup(repoRoot),
  transcript,
  watch: { file: watch, cacheRoot },
  documents: {
    report: `${repoRoot}/AUDIT-example.md`,
    vets: [vetReport],
    rebut: "/distinct-twins/REBUT-example.md",
    ruler: "/distinct-twins/RULE-example.md",
    ruling,
  },
}
/** The phases up to the fix, where an open decision returns to the user. */
export const phases = ["audit", "vet", "rebut", "fix"] as const
/** Every phase in order when the round finishes and the glance calls a watch due. */
export const watchPhases = [...phases, "watch"] as const
export function withoutAccount<T extends object>(
  result: T,
): Omit<T, "account"> {
  const { account: _account, ...rest } = result as T & {
    readonly account?: unknown
  }
  return rest
}
type TestRoundDependencies = RoundDependencies & {
  readonly auditResult?: () => Promise<AuditReport>
  readonly vetResult?: (
    file: string,
  ) => Promise<{ readonly reviews: readonly FindingReview[] }>
  readonly rebutResult?: () => Promise<readonly FindingRebuttal[]>
}
export function runRoundOn(
  input: Parameters<typeof runRoundCore>[0],
  dependencies: TestRoundDependencies,
  roundReleases: Parameters<typeof runRoundCore>[2] = releases,
  settings: Parameters<typeof runRoundCore>[3] = testSettings,
) {
  const phases = dependencies.runPhase
  return runRoundCore(
    input,
    {
      ...dependencies,
      runPhase: {
        ...phases,
        async audit(call) {
          const result = await phases.audit(call)
          return result.status === "failed" ||
            dependencies.auditResult === undefined
            ? result
            : { ...result, report: await dependencies.auditResult() }
        },
        async vet(call) {
          const result = await phases.vet(call)
          return result.status === "failed" ||
            dependencies.vetResult === undefined
            ? result
            : {
                ...result,
                ...(await dependencies.vetResult(call.arguments[1])),
              }
        },
        async rebut(call) {
          const result = await phases.rebut(call)
          return result.status === "failed" ||
            dependencies.rebutResult === undefined
            ? result
            : { ...result, answers: await dependencies.rebutResult() }
        },
      },
    },
    roundReleases,
    settings,
  )
}
export const runRoundWithAccount = runRoundOn
export const runRound: typeof runRoundWithAccount = async (...arguments_) =>
  withoutAccount(await runRoundWithAccount(...arguments_)) as Awaited<
    ReturnType<typeof runRoundWithAccount>
  >
/** What the fake close move reports for one plan. */
export function closedFiles(stem: string) {
  return {
    folder: `/evidence/archive/${stem}`,
    names: [`${stem}-close.obh.log`],
  }
}
export function controlledRound(
  settle: (input: PhaseInput) => Promise<void> = async () => {},
) {
  const calls: PhaseInput[] = []
  const completions: CleanInput[] = []
  const glances: GlanceInput[] = []
  const chainGlances: ChainEpisodeInput[] = []
  const watchEvidence: WatchEvidenceInput[] = []
  const watchDocuments: {
    file: string
    document: string
    grade: WatchGrade
  }[] = []
  const watchRecords: Parameters<RoundDependencies["writeWatchRecord"]>[0][] =
    []
  const rulings: RulingRequest[] = []
  const archived: { stem: string; tag: string; record: string }[] = []
  const moved: string[] = []
  // A close finds round data to archive only when a test says it has some.
  let roundDataCommit: LifecycleCommit | null = null
  const settledWrites: {
    commits: readonly LandedCommit[]
    account: RoundAccount
    watch?: StoredWatchResult | null
  }[] = []
  // Most rounds do not move the record far enough, so the watch is off by default.
  let glance: GlanceDecision = { due: false, text: "No rule holds." }
  let chainGlanceResult: ChainGlanceResult = {
    due: false,
    text: "No rule holds.",
    episode: {
      repository: "repo-edu",
      topic: "commit-aaaaaa",
      head: "a".repeat(40),
      anchor: "a".repeat(40),
      history: ["a".repeat(40)],
      commits: [],
      tokens: {
        growthPattern: {},
        reach: {},
        rarity: {},
        harm: {},
        complexity: {},
        sections: {},
        areas: {},
        covers: {},
      },
      runs: { growthPatterns: [], complexity: [] },
    },
    rounds: [],
  }
  // A close that finished moved its plan unless a test leaves it in place.
  let planRemains = false
  const kept = new Set<string>()
  const wrote = (file: string) => kept.add(file)
  // The commits a stopped fix landed, read back by their full IDs.
  const storedRecords = new Map<string, LandedRecord>()
  // The choice the stub ruler leaves open on every finding it is given.
  const ruler: { choice: string | null } = { choice: null }
  const results: {
    [P in RoundPhase]: P extends "audit" | "vet" | "rebut"
      ? PhaseResult<"close">
      : PhaseResult<P>
  } = {
    audit: {
      status: "finished",
      sessionId: "audit-session",
    },
    vet: {
      status: "finished",
      sessionId: "vet-session",
    },
    rebut: {
      status: "finished",
      sessionId: "rebut-session",
    },
    merge: {
      status: "finished",
      sessionId: "merge-session",
      merge: { groups: [], findings: [] },
    },
    // The stub ruler names `report` on every finding it is given.
    rule: {
      status: "finished",
      sessionId: "rule-session",
      reading: { winners: [], sources: [] },
    },
    fix: { status: "finished", sessionId: "fix-session", settling: null },
    watch: {
      status: "finished",
      sessionId: "watch-session",
      document: "# Example: trajectory watch",
      grade: "green",
    },
    close: {
      status: "finished",
      sessionId: "close-session",
    },
  }
  async function record(input: PhaseInput) {
    calls.push(input)
    await settle(input)
    // Only a finished report phase leaves its report behind.
    if (
      input.phase === "implement" ||
      input.phase === "design" ||
      input.phase === "pick" ||
      input.phase === "plan-design" ||
      input.phase === "plan-pick" ||
      input.phase === "try-report" ||
      results[input.phase].status !== "finished"
    )
      return
    if (input.phase === "audit") wrote(input.arguments[0])
    if (input.phase === "vet") wrote(input.arguments[1])
    if (input.phase === "rebut") wrote(input.arguments.at(-1) as string)
    if (input.phase === "merge") wrote(input.arguments[2])
    if (input.phase === "rule") wrote(input.arguments.at(-2) as string)
  }
  const evidence: {
    settling: string
    findings: ReportFinding[]
    accepted: boolean
    vetVerdict: "revise" | "needs-user-ruling"
    revisedTier?: "A" | "B" | "C" | "D"
    rebuttalAnswer: "agree" | "contest" | "for-user-ruling"
    subjects: string[]
  } = {
    settling: "",
    findings: [reportFinding],
    accepted: false,
    vetVerdict: "revise",
    rebuttalAnswer: "agree",
    subjects: ["example/impl-audit-1 oth clean: settled"],
  }
  const vetReading = (): { readonly reviews: readonly FindingReview[] } => ({
    reviews: evidence.findings.map((finding) => ({
      number: finding.number,
      tier: finding.tier,
      verdict: evidence.accepted ? "accept" : evidence.vetVerdict,
      ...(evidence.revisedTier === undefined
        ? {}
        : { revisedTier: evidence.revisedTier }),
    })),
  })
  const rebuttalReading = (): FindingRebuttal[] =>
    evidence.accepted
      ? []
      : [
          {
            number: evidence.findings[0]?.number ?? 1,
            tier: evidence.findings[0]?.tier ?? "B",
            vet: vetTag,
            answer: evidence.rebuttalAnswer,
          },
        ]
  const dependencies: RoundDependencies = {
    watchEvidence: async (input) => {
      assert.equal(calls.at(-1)?.phase, "fix")
      watchEvidence.push(input)
      return {
        evidence: watchEvidenceText,
        heads: { "repo-edu": "def4567", plan: "abc1234" },
      }
    },
    writeWatchDocument: async (file, document, grade) => {
      watchDocuments.push({ file, document, grade })
    },
    writeWatchRecord: async (input) => {
      assert.equal(watchDocuments.length, watchRecords.length + 1)
      watchRecords.push(input)
    },
    checkFile: async () => {},
    completeClean: async (input) => {
      completions.push(input)
      return { message: "Clean audit recorded", commits: [] }
    },
    readSteps: async () =>
      Array.from({ length: 10 }, (_, index) => ({
        number: index + 1,
        repositories: ["repo-edu"],
      })),
    requireCommittedFile: async () => {},
    readHead: async (root) => `before-${root}`,
    resolvePlan: async (roots, stem) => join(roots.activeRoot, `${stem}.md`),
    fileExists: async (file) => planRemains || kept.has(file),
    archiveRoundData: async (stem, tag, record) => {
      assert.equal(planRemains, false)
      archived.push({ stem, tag, record })
      return roundDataCommit
    },
    moveRoundFiles: async (stem) => {
      // The round data leaves for the plan archive before the other files move.
      assert.equal(archived.at(-1)?.stem, stem)
      moved.push(stem)
      return closedFiles(stem)
    },
    // A landed record stays readable by its full ID for a continued round.
    readRecords: async (root, _before, repository) => {
      if (root !== repoRoot) return []
      const records = landedRecords(repository, evidence.subjects)
      for (const record of records) storedRecords.set(record.sha, record)
      return records
    },
    readRecord: async (_root, sha) => {
      const record = storedRecords.get(sha)
      assert.ok(record, `No landed record ${sha}`)
      return record
    },
    seriesEvidence: async (): Promise<SeriesEvidence> => ({
      roundData: { file: "example-impl-rounds.json", rounds: [] },
      roundCommits: new Set(),
      roundCommitTimes: new Map(),
      commits: [],
    }),
    chainDeferrals: async () => "none",
    writeSettledRound: (commits, account, _multiFile, watch) => {
      settledWrites.push({
        commits,
        account,
        ...(watch === undefined ? {} : { watch }),
      })
    },
    runPhase: {
      async audit(input) {
        await record(input)
        return results.audit.status === "failed"
          ? results.audit
          : {
              ...results.audit,
              report: {
                settling: evidence.settling,
                findings: evidence.findings,
                judgedRepos: input.reportScope.heads.map(
                  ({ repository }) => repository,
                ),
              },
            }
      },
      async vet(input) {
        await record(input)
        return results.vet.status === "failed"
          ? results.vet
          : { ...results.vet, ...vetReading() }
      },
      async rebut(input) {
        await record(input)
        return results.rebut.status === "failed"
          ? results.rebut
          : { ...results.rebut, answers: rebuttalReading() }
      },
      async merge(input) {
        await record(input)
        return results.merge
      },
      async rule(input) {
        await record(input)
        const result = results.rule
        if (result.status !== "finished") return result
        const scope = input.arguments.at(-1) as RulerScope
        return {
          ...result,
          reading: {
            winners: scope.findings.map(({ finding, tier }) => ({
              number: finding,
              tier,
              winner: "report",
              reason: "The finding stands.",
              choice: ruler.choice,
            })),
            sources: [],
          },
        }
      },
      async fix(input) {
        await record(input)
        return results.fix
      },
      async watch(input) {
        await record(input)
        return results.watch
      },
      async close(input) {
        await record(input)
        return results.close
      },
    },
    async glance(input) {
      glances.push(input)
      return glance
    },
    async chainGlance(input) {
      chainGlances.push(input)
      return chainGlanceResult
    },
    async requestRuling(request) {
      rulings.push(request)
      return null
    },
  }
  return {
    calls,
    completions,
    glances,
    chainGlances,
    watchEvidence,
    watchDocuments,
    watchRecords,
    settledWrites,
    rulings,
    archived,
    moved,
    results,
    dependencies,
    evidence,
    decide(decision: GlanceDecision) {
      glance = decision
    },
    decideChain(decision: ChainGlanceResult) {
      chainGlanceResult = decision
    },
    grade(recorded: WatchGrade) {
      const watch = results.watch
      if (watch.status !== "finished") throw new Error("Watch did not finish")
      results.watch = { ...watch, grade: recorded }
    },
    leavePlan() {
      planRemains = true
    },
    holdRoundData(commit: LifecycleCommit) {
      roundDataCommit = commit
    },
    kept,
    storedRecords,
    ruler,
  }
}
/** The user's answer that names the vetter the winner of finding 1. */
export const vetWins: RulingInput = {
  rulings: [
    {
      finding: 1,
      winner: [vetTag],
      reason: "The vet read the current contract.",
    },
  ],
  choices: [],
  reply: "",
}
export const dueDecision: GlanceDecision = {
  due: true,
  text: "An area reached the amber limit of 2 (rule 3).",
}
/** A panel of both assistants, each vetter named by the tag its vet report carries. */
export const panelReports = ["abh", "obh"].map(
  (tag) => `/distinct-twins/example-impl-audit-01..01-01-3-vet.${tag}.md`,
)
export const panelSettings = (() => {
  const settings = structuredClone(testSettings)
  settings.implementationAudit.vetters = [
    { assistant: "claude", model: "opus", effort: "high" },
    { assistant: "codex", model: "gpt-5.6-sol", effort: "high" },
  ]
  return settings
})()
/** Run a panel round whose two vetters split on one finding of the given tier. */
export async function panelSplit(
  round: ReturnType<typeof controlledRound>,
  tier: ReportFinding["tier"],
) {
  round.evidence.findings = [{ ...reportFinding, tier }]
  return runRoundOn(
    {
      ...files,
      documents: { ...files.documents, vets: panelReports },
      plan: "example.md",
      scope: "1",
      auditor: "claude",
    },
    {
      ...round.dependencies,
      vetResult: async (vetReport) => ({
        reviews: [
          {
            number: 1,
            tier,
            verdict: vetReport === panelReports[0] ? "accept" : "drop",
          },
        ],
      }),
      rebutResult: async () => [
        { number: 1, tier, vet: "obh", answer: "agree" },
      ],
    },
    releases,
    panelSettings,
  )
}
/** The open contests one fix call receives: those its contest object names without a winner. */
export function openInCall(call: PhaseInput): readonly number[] {
  return call.arguments
    .flatMap((argument) =>
      typeof argument === "object" &&
      argument !== null &&
      "contests" in argument
        ? argument.contests
        : [],
    )
    .filter((contest) => contest.winner === undefined)
    .map((contest) => contest.finding)
}
type ControlledRound = ReturnType<typeof controlledRound>
/** Sends a controlled round down one of the two paths past its fix. */
export function arrange(
  round: ControlledRound,
  ending: "ruling" | "watch",
): void {
  if (ending === "ruling")
    round.results.fix = {
      status: "needs-ruling",
      sessionId: "fix-session",
    }
  else round.decide(dueDecision)
}
