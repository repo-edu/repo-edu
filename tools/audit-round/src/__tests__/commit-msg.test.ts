import assert from "node:assert/strict"
import { test } from "node:test"
import { SubjectError } from "../subject.js"
import {
  codeFinding,
  message,
  planFinding,
  planningFinding,
  stamp,
} from "./commit-msg-fixture.js"

test("the hook alone requires current primary and cover IDs, including deferred findings", () => {
  for (const repository of ["repo-edu", "plan"] as const) {
    const finding =
      repository === "repo-edu"
        ? codeFinding
        : codeFinding.replace("- [C]", "- C")
    for (const [location, reason] of [
      ["[area:retired]", /unknown primary area/],
      ["[area:cover-llm-runtime]", /unknown primary area/],
      ["[area:area-x] [cover:retired]", /unknown cover area/],
      ["[area:area-x] [cover:area-x]", /unknown cover area/],
    ] as const) {
      assert.throws(
        () =>
          stamp(
            message(
              "oth growth-none fix(x): change",
              finding.replace("[area:tool-audit-round]", location),
            ),
            repository,
          ),
        reason,
      )
    }
    assert.doesNotThrow(() =>
      stamp(
        message(
          "oth growth-none fix(x): change",
          finding.replace(
            "[area:tool-audit-round]",
            "[area:area-x] [cover:cover-llm-runtime]",
          ),
        ),
        repository,
      ),
    )
  }
})

test("both hooks validate graded and untiered deferral citations", () => {
  const citationSha = "a".repeat(40)
  for (const repository of ["repo-edu", "plan"] as const) {
    const finding = repository === "repo-edu" ? codeFinding : planFinding
    const applied = finding.replace(
      " [growth-pattern:none]",
      ` [applies:${citationSha}/1] [growth-pattern:none]`,
    )
    const subject = `example/impl-audit-1 oth growth-none${repository === "repo-edu" ? " fix(audit-round)" : " docs(claude)"}: s`
    assert.match(stamp(message(subject, applied), repository), / c1 /)

    const clean = message(
      "example/impl-audit-1 oth: s",
      `- [applies:${citationSha}/1] The plan stands.`,
    )
    assert.match(stamp(clean, repository), / oth clean:/)
    for (const invalid of [
      applied.replace(
        `applies:${citationSha}/1`,
        `applies:${citationSha.toUpperCase()}/1`,
      ),
      `- [applies:${citationSha}/0] The plan stands.`,
      `- [applies:${citationSha.slice(0, 6)}/1] The plan stands.`,
      `- [applies:${citationSha}/1] The plan probably stands.`,
    ])
      assert.throws(
        () =>
          stamp(message("example/impl-audit-1 oth: s", invalid), repository),
        /citation|applies|say exactly/,
      )
  }
})

test("the hook inserts and overwrites severity while preserving the burden mark, prose and model records", () => {
  for (const authored of ["", "c9 ", "!B2d3 ", "clean ", "D0C2C1 "]) {
    const input = message(
      `oth pruning-high ${authored}docs(repo): describe clean and A9`,
      codeFinding,
    )
    const expected = message(
      "oth pruning-high c1 docs(repo): describe clean and A9",
      codeFinding,
    )
    assert.equal(stamp(input), expected)
    assert.equal(stamp(expected), expected)
    const plan = message(
      `oth growth-none ${authored}docs(claude): describe the rule`,
      planFinding,
    )
    assert.equal(
      stamp(plan, "plan"),
      message(
        "oth growth-none c1 docs(claude): describe the rule",
        planFinding,
      ),
    )
  }
  const commented = message(
    "oth growth-none docs(repo): s",
    codeFinding,
  ).replace("\n\n", "\n# Git comment\n\n")
  assert.equal(
    stamp(commented),
    commented.replace("oth growth-none docs", "oth growth-none c1 docs"),
  )
  assert.throws(
    () => stamp(message("oth growth-none docs(repo): s", codeFinding, "gpt")),
    /model line/,
  )
  assert.equal(
    stamp(message("oth growth-none docs(repo): s", codeFinding).trimEnd()),
    message("oth growth-none c1 docs(repo): s", codeFinding).trimEnd(),
  )
  assert.equal(
    stamp(
      `oth growth-none docs(repo): s\ngpt-6-astra high\n\n${codeFinding}\n`,
    ),
    message("oth growth-none c1 docs(repo): s", codeFinding),
  )
})

test("every subject class derives only the severity its role admits", () => {
  for (const repository of ["repo-edu", "plan"] as const) {
    const finding = repository === "repo-edu" ? codeFinding : planFinding
    for (const subject of [
      "example/impl-1 oth feat(x)",
      "example/implemented oth",
      "example/closed oth",
      ...(repository === "plan" ? ["example/init oth"] : []),
    ]) {
      const model = subject.includes("/impl-1 ")
        ? "gpt-6-astra high\nImplementation took 3 min."
        : "gpt-6-astra high"
      assert.equal(
        stamp(message(`${subject}: s`, "", model), repository),
        message(`${subject}: s`, "", model),
      )
      assert.throws(
        () => stamp(message(`${subject}: s`, finding), repository),
        /carries no severity/,
      )
    }
    assert.equal(
      stamp(message("example/impl-audit-1 oth: s"), repository),
      message("example/impl-audit-1 oth clean: s"),
    )
    assert.equal(
      stamp(message("example/impl-audit-1 oth clean: s", finding), repository),
      message("example/impl-audit-1 oth c1: s", finding),
    )
    assert.equal(
      stamp(
        message("example/impl-audit-1-2 oth growth-none fix(x): s", finding),
        repository,
      ),
      message("example/impl-audit-1-2 oth growth-none c1 fix(x): s", finding),
    )
    assert.throws(
      () => stamp(message("example/impl-audit-1 oth fix(x): s"), repository),
      /graded finding bullet/,
    )
    // A commit audit's record takes a fix's or a clean record's severity, and
    // no deferral record exists for it.
    const series = "commit-83bde0+3095d1/commit-audit"
    assert.equal(
      stamp(message(`${series} oth: s`), repository),
      message(`${series} oth clean: s`),
    )
    assert.equal(
      stamp(message(`${series} oth growth-low fix(x): s`, finding), repository),
      message(`${series} oth growth-low c1 fix(x): s`, finding),
    )
    assert.throws(
      () => stamp(message(`${series} oth growth-none fix(x): s`), repository),
      /graded finding bullet/,
    )
    assert.throws(
      () => stamp(message(`${series} oth: s`, finding), repository),
      /conventional kind/,
    )
  }
  assert.equal(
    stamp(message("example/plan-audit oth: s"), "plan"),
    message("example/plan-audit oth clean: s"),
  )
  assert.equal(
    stamp(
      message("example/plan-audit oth growth-none: s", planningFinding),
      "plan",
    ),
    message("example/plan-audit oth growth-none c1: s", planningFinding),
  )
  assert.equal(
    stamp(message("oth C9 docs(x): s"), "plan"),
    message("oth docs(x): s"),
  )
  assert.throws(() => stamp(message("oth docs(x): s")), /graded finding bullet/)
})

test("the hook accepts plan-repo lifecycle subjects without attribution", () => {
  for (const role of ["settle", "ready"] as const) {
    const input =
      role === "ready"
        ? "example/ready: record the marker\n\nCoder: gemini gemini-4-neon high\n"
        : "example/settle: record the marker\n"
    assert.equal(stamp(input, "plan"), input)
    assert.throws(
      () => stamp(input, "repo-edu"),
      /belongs to the plan repository/,
    )
  }
  assert.throws(
    () => stamp(message("example/settle oth: record the marker"), "plan"),
    /carries no capability tag/,
  )
  assert.throws(
    () => stamp("example/ready: record the marker\n", "plan"),
    /coder record/,
  )
  const disprove =
    "example/disprove: example-plan-audit round 2 finding 3\n\nThe evidence disproves this claim.\n"
  assert.equal(stamp(disprove, "plan"), disprove)
  const disprovedVet =
    "example/disprove: example-plan-audit round 2 vet finding 3\n\nThe vet verdict disproves the finding.\n"
  assert.equal(stamp(disprovedVet, "plan"), disprovedVet)
  const detailed =
    "example/disprove: example-plan-audit by gpt-5.6-sol xhigh\n\n- The first claim was wrong.\n- The second claim was wrong.\n"
  assert.equal(stamp(detailed, "plan"), detailed)
  assert.throws(() => stamp(disprove, "repo-edu"), /belongs to the plan/)
  assert.throws(
    () =>
      stamp("example/disprove: example-plan-audit round 2 finding 3\n", "plan"),
    /full reason/,
  )
  assert.throws(
    () =>
      stamp(
        message(
          "example/disprove oth: example-plan-audit round 2 finding 3",
          "The evidence disproves this claim.",
        ),
        "plan",
      ),
    /carries no capability tag/,
  )
})

test("only planning-audit findings carry a search direction", () => {
  for (const location of ["[section:decisions]", "[area:area-x]"]) {
    const finding = planFinding.replace("[section:decisions]", location)
    for (const field of ["excess", "missing"]) {
      const planning = finding.replace("- C ", `- C [field:${field}] `)
      assert.equal(
        stamp(
          message("example/plan-audit oth growth-none: s", planning),
          "plan",
        ),
        message("example/plan-audit oth growth-none c1: s", planning),
      )
      for (const subject of [
        "example/impl-audit-1 oth growth-none docs(x)",
        "example/impl-audit-1-2 oth",
        "commit-804833/commit-audit oth growth-none docs(x)",
        "oth growth-none docs(x)",
      ]) {
        assert.doesNotThrow(() =>
          stamp(message(`${subject}: s`, finding), "plan"),
        )
        assert.throws(
          () => stamp(message(`${subject}: s`, planning), "plan"),
          /field.*only to a planning audit/,
        )
      }
    }
    for (const fields of [
      "",
      "[field:other] ",
      "[field:missing] [field:excess] ",
    ]) {
      assert.throws(
        () =>
          stamp(
            message(
              "example/plan-audit oth: s",
              finding.replace("- C ", `- C ${fields}`),
            ),
            "plan",
          ),
        /field/,
      )
    }
  }
})

test("a refused subject, missing model and disagreeing effort still stop the commit", () => {
  for (const [input, repository, reason] of [
    [
      message("oth growth-none docs(repo): s", codeFinding, "gpt medium"),
      "repo-edu",
      /disagree on the effort/,
    ],
    [
      `oth growth-none docs(repo): s\n\n${codeFinding}`,
      "repo-edu",
      /model line, not/,
    ],
    ["example/impl-1 oth feat(x): s\n", "repo-edu", /open with the model/],
    [
      message("oth update(repo): s", codeFinding),
      "repo-edu",
      /not on the list/,
    ],
    [message("c1 docs(repo): s", codeFinding), "repo-edu", /capability tag/],
    [
      message("example/plan-audit oth growth-low: s"),
      "plan",
      /beside a severity/,
    ],
    [
      message("example/impl-0 oth feat(x): s"),
      "repo-edu",
      /step .*not a number/,
    ],
    [
      message("example/plan-audit oth docs(x): s", planningFinding),
      "plan",
      /no conventional kind/,
    ],
    [
      message("oth unknown docs(x): s", codeFinding),
      "repo-edu",
      /fits no slot/,
    ],
  ] as const) {
    assert.throws(
      () => stamp(input, repository),
      (error: unknown) =>
        error instanceof SubjectError && reason.test(error.message),
      input,
    )
  }
})

test("file-audit commits derive severity in Repo Edu only and refuse clean or missing bullets", () => {
  const label = "file-roster.ts-58b58"
  assert.equal(
    stamp(
      message(
        `${label}/file-audit oth growth-low fix(pkg-domain): s`,
        codeFinding,
      ),
      "repo-edu",
    ),
    message(
      `${label}/file-audit oth growth-low c1 fix(pkg-domain): s`,
      codeFinding,
    ),
  )
  assert.equal(
    stamp(
      message(
        `${label}/file-audit oth growth-none clean fix(pkg-domain): s`,
        codeFinding,
      ),
      "repo-edu",
    ),
    message(
      `${label}/file-audit oth growth-none c1 fix(pkg-domain): s`,
      codeFinding,
    ),
  )
  for (const subject of [
    `${label}/file-audit oth growth-none fix(pkg-domain): s`,
    `${label}/file-audit oth: s`,
    `${label}/file-audit oth clean: s`,
  ])
    assert.throws(
      () => stamp(message(subject), "repo-edu"),
      /graded finding bullet/,
      subject,
    )
  assert.throws(
    () =>
      stamp(
        message(`${label}/file-audit oth growth-none: s`, codeFinding),
        "repo-edu",
      ),
    /needs a conventional kind/,
  )
  assert.throws(
    () =>
      stamp(
        message(`${label}/file-audit oth fix(pkg-domain): s`, codeFinding),
        "repo-edu",
      ),
    /carries a growth or pruning mark/,
  )
  for (const body of ["", planFinding])
    assert.throws(
      () =>
        stamp(
          message(`${label}/file-audit oth growth-none docs(x): s`, body),
          "plan",
        ),
      /belongs to the Repo Edu repository/,
    )
})

test("split commits carry no severity", () => {
  const label = "split-roster.ts-58b58"
  const subject = `${label}/split oth refactor(pkg-domain): s`
  assert.equal(stamp(message(subject), "repo-edu"), message(subject))
  assert.throws(
    () => stamp(message(subject, codeFinding), "repo-edu"),
    /carries no severity/,
  )
})

test("an amendment recalculates removed and regraded findings", () => {
  const original = message("example/impl-audit-1 oth: s", codeFinding)
  const first = stamp(original)
  const regraded = first
    .replace("[C]", "[D]")
    .replace("reach:developer", "reach:end-user")
  assert.match(stamp(regraded), /^example\/impl-audit-1 oth !D1: s/)
  assert.equal(
    stamp(first.replace(`\n${codeFinding}\n`, "")),
    "example/impl-audit-1 oth clean: s\n\ngpt-6-astra high\n",
  )
})
