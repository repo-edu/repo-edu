import type { CommitStamps } from "./commit-msg.js"
import { commitOnly } from "./git-commit.js"
import type { OpenDeferral } from "./open-deferrals.js"
import type { LandedCommit } from "./round-data.js"
import { targetLabel } from "./round-paths.js"
import { parseSubject, type Repository } from "./subject.js"
import { type AuditTarget, planStem, type RoundContext } from "./target.js"

export type CleanInput = RoundContext &
  AuditTarget & {
    readonly report: string
    /** All audit reports retained when several auditors ran in one file round. */
    readonly reports?: readonly string[]
    readonly judgedRepos: readonly Repository[]
    /** The open deferrals this clean record must settle. */
    readonly deferrals?: readonly OpenDeferral[]
  }

export type CleanCompletion = {
  readonly message: string
  readonly commits: readonly LandedCommit[]
}

/**
 * Record an audit report with no findings without starting another assistant.
 * Keep the audit report as evidence and leave handoffs untouched: no correction
 * consumed their reasoning. A file audit lands no commit because clean rounds
 * are kept in round data and the file record instead. Plan and commit targets
 * land one empty record in the sole judged repo, or in Repo Edu when both were
 * judged. A plan's record opens with its stem and a commit audit's record opens
 * with its series label.
 */
export async function completeClean(
  input: CleanInput,
  stamps: CommitStamps,
): Promise<CleanCompletion> {
  if ("source" in input) {
    const reports = input.reports ?? [input.report]
    const retained =
      reports.length === 1
        ? `Audit report retained: ${reports[0]}`
        : `Audit reports retained: ${reports.join(", ")}`
    return {
      message: `Clean file audit completed with no commit. ${retained}`,
      commits: [],
    }
  }
  const repository: Repository =
    input.judgedRepos.length === 1 ? input.judgedRepos[0] : "repo-edu"
  const cwd = repository === "plan" ? input.planRoot : input.repoEduRoot
  if (stamps.auditor === null || stamps.phases === null)
    throw new Error(
      "The clean record needs the audit's model and capability tag",
    )
  const form =
    "groups" in input
      ? `${targetLabel(input)}/commit-audit`
      : `${planStem(input.plan)}/${input.roundKind === "planning" ? "plan-audit" : `impl-audit-${input.scope}`}`
  const subject = `${form} ${stamps.auditor} clean: record audit with no findings`
  parseSubject(subject, repository)
  const citations = (input.deferrals ?? []).map(
    (deferral) =>
      `- [applies:${deferral.sha}/${deferral.position}] The plan stands.`,
  )
  const body = [stamps.phases, citations.join("\n")]
    .filter(Boolean)
    .join("\n\n")
  const { sha } = await commitOnly({ cwd, subject, body, stamps })
  return {
    message: `Clean audit recorded. Audit report retained: ${input.report}`,
    commits: [{ repository, sha }],
  }
}
