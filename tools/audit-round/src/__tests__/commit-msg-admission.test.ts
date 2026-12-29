import assert from "node:assert/strict"
import { test } from "node:test"
import { stampCommitMessage } from "../commit-msg.js"
import { type Repository, SubjectError } from "../subject.js"
import {
  areaKinds,
  codeFinding,
  message,
  none,
  planFinding,
  planningFinding,
} from "./commit-msg-fixture.js"

test("the hook blocks both repositories while serious contests need winners", () => {
  for (const repository of ["repo-edu", "plan"] as const)
    assert.throws(
      () =>
        stampCommitMessage(
          message("example/impl-audit-1 oth clean: s"),
          repository,
          none,
          areaKinds,
          { openContests: [2, 5], changedPaths: [] },
        ),
      /findings 2, 5 still need the user's contest winner/,
    )
})

test("a plan step or an implementation-audit fix changes a listed path of its repository", () => {
  const changing = (
    subject: string,
    repository: Repository,
    changedPaths: readonly string[],
    model = "gpt-6-astra high",
  ) =>
    stampCommitMessage(
      message(
        subject,
        subject.startsWith("oth ")
          ? repository === "repo-edu"
            ? codeFinding
            : planFinding
          : "",
        model,
      ),
      repository,
      none,
      areaKinds,
      { openContests: [], changedPaths },
    )
  const listed = {
    "repo-edu": ".agents/references/round-protocol.md",
    plan: ".agents/references/planning-rules.md",
  } as const
  const otherRepository = {
    "repo-edu": "GROWTH-PATTERNS.md",
    plan: "tools/audit-round/src/listed-files.json",
  } as const
  for (const repository of ["repo-edu", "plan"] as const) {
    const offPlan = "oth growth-none docs(x): s"
    for (const path of [
      listed[repository],
      ".agents/skills/vet/references/new-judgement.md",
    ])
      assert.throws(
        () => changing(offPlan, repository, ["README.md", path]),
        (error: unknown) =>
          error instanceof SubjectError &&
          error.message.startsWith(`${path} is a listed file`) &&
          /FAILURES\.md/.test(error.message) &&
          /Doctrine changes in \.agents\/references\/planning-rules\.md/.test(
            error.message,
          ),
      )
    assert.doesNotThrow(() =>
      changing(
        "example/impl-3 oth docs(x): s",
        repository,
        [listed[repository]],
        "gpt-6-astra high\nImplementation took 3 min.",
      ),
    )
    assert.doesNotThrow(() =>
      changing("example/impl-audit-1-3 oth: s", repository, [
        listed[repository],
      ]),
    )
    assert.throws(
      () =>
        changing("commit-804833/commit-audit oth: s", repository, [
          listed[repository],
        ]),
      (error: unknown) =>
        error instanceof SubjectError &&
        error.message.startsWith(`${listed[repository]} is a listed file`),
    )
    for (const path of [
      ".agents/skills/implement/references/workflow.md",
      ".agents/skills/vet/referencesx/workflow.md",
      otherRepository[repository],
    ])
      assert.doesNotThrow(() => changing(offPlan, repository, [path]))
  }
  assert.throws(
    () =>
      changing("example/plan-audit oth: s", "plan", [
        "GROWTH-PATTERNS.md",
        ".agents/skills/fix/references/workflow.md",
      ]),
    /GROWTH-PATTERNS\.md, \.agents\/skills\/fix\/references\/workflow\.md are listed files/,
  )
})

test("an off-plan commit whose graded bullets are all tier D changes a listed path", () => {
  const listed = {
    "repo-edu": ".agents/references/round-protocol.md",
    plan: ".agents/references/planning-rules.md",
  } as const
  const changing = (
    subject: string,
    body: string,
    repository: Repository,
    form: string | null = null,
  ) =>
    stampCommitMessage(
      message(subject, body),
      repository,
      { ...none, form },
      areaKinds,
      { openContests: [], changedPaths: [listed[repository]] },
    )
  const refused = (repository: Repository) => (error: unknown) =>
    error instanceof SubjectError &&
    error.message.startsWith(`${listed[repository]} is a listed file`) &&
    /off-plan commit with at least one graded bullet and every graded bullet at tier D/.test(
      error.message,
    )
  for (const repository of ["repo-edu", "plan"] as const) {
    const finding = repository === "repo-edu" ? codeFinding : planFinding
    const wording = (
      repository === "repo-edu"
        ? finding.replace("- [C] ", "- [D] ")
        : finding.replace("- C ", "- D ")
    ).replace("Correct: the record.", "Wording: the sentence reads plainer.")
    assert.match(
      changing(
        "oth growth-none docs(x): s",
        `${wording}\n${wording}`,
        repository,
      ),
      /^oth growth-none d2 docs\(x\): s\n/,
    )
    assert.throws(
      () =>
        changing(
          "oth growth-none docs(x): s",
          `${wording}\n${finding}`,
          repository,
        ),
      refused(repository),
    )
    // The round hands its opening to the hook, which opens the subject
    // with the commit-audit form whatever the fix session typed.
    assert.throws(
      () =>
        changing(
          "oth growth-none docs(x): s",
          wording,
          repository,
          "commit-804833/commit-audit",
        ),
      refused(repository),
    )
  }
  // Neither a file round nor a seed try gets the wording exception.
  const repoEduWording = codeFinding
    .replace("- [C] ", "- [D] ")
    .replace("Correct: the record.", "Wording: the sentence reads plainer.")
  for (const [subject, body, form] of [
    ["example/try-1-build-1 oth growth-none docs(x): s", repoEduWording, null],
    [
      "example/try-1-build-1-audit oth growth-none docs(x): s",
      repoEduWording,
      null,
    ],
    [
      "file-roster.ts-58b58/file-audit oth growth-none fix(x): s",
      codeFinding,
      null,
    ],
    [
      "file-roster.ts-58b58/file-audit oth growth-none docs(x): s",
      repoEduWording,
      null,
    ],
    [
      "oth growth-none docs(x): s",
      repoEduWording,
      "file-roster.ts-58b58/file-audit",
    ],
  ] as const)
    assert.throws(
      () => changing(subject, body, "repo-edu", form),
      refused("repo-edu"),
    )
  assert.throws(() => changing("oth docs(x): s", "", "plan"), refused("plan"))
  assert.throws(
    () =>
      changing(
        "example/plan-audit oth growth-none: s",
        planningFinding.replace("- C ", "- D "),
        "plan",
      ),
    refused("plan"),
  )
})

test("a chat's plan-file commit takes an off-plan plan-repo commit's severity and changes no listed file", () => {
  const wording = planFinding
    .replace("- C ", "- D ")
    .replace("Correct: the record.", "Wording: the sentence reads plainer.")
  const changing = (
    subject: string,
    body: string,
    repository: Repository,
    changedPaths: readonly string[],
  ) =>
    stampCommitMessage(message(subject, body), repository, none, areaKinds, {
      openContests: [],
      changedPaths,
    })
  const plan = ["active/example.md"]
  // Without graded bullets the subject carries no sequence, and an authored
  // one is removed.
  for (const subject of ["example/chat oth: s", "example/chat oth C9: s"])
    assert.equal(
      changing(subject, "", "plan", plan),
      message("example/chat oth: s"),
    )
  // A graded bullet takes its sequence beside the authored burden mark.
  assert.equal(
    changing("example/chat oth growth-low: s", planFinding, "plan", plan),
    message("example/chat oth growth-low c1: s", planFinding),
  )
  assert.throws(
    () => changing("example/chat oth: s", planFinding, "plan", plan),
    /carries a growth or pruning mark/,
  )
  // Only planning-audit bullets carry a search direction.
  assert.throws(
    () =>
      changing("example/chat oth growth-low: s", planningFinding, "plan", plan),
    /field.*only to a planning audit/,
  )
  for (const body of ["", codeFinding])
    assert.throws(
      () => changing("example/chat oth: s", body, "repo-edu", []),
      /belongs to the plan repository/,
    )
  // The wording pass admits only an off-plan subject, so a chat's plan-file
  // commit leaves a listed file to a commit of its own.
  for (const [subject, body] of [
    ["example/chat oth: s", ""],
    ["example/chat oth growth-none: s", wording],
  ] as const)
    assert.throws(
      () =>
        changing(subject, body, "plan", [
          ...plan,
          ".agents/references/planning-rules.md",
        ]),
      (error: unknown) =>
        error instanceof SubjectError &&
        error.message.startsWith(
          ".agents/references/planning-rules.md is a listed file",
        ),
    )
})
