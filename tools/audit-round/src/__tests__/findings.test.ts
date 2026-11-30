import assert from "node:assert/strict"
import { test } from "node:test"
import areaModel from "../../../architecture-check/src/area-model.json" with {
  type: "json",
}
import { readFindings, readRecordBullets } from "../findings.js"
import { findingSequence, printSequence } from "../sequence.js"
import { roundGrammarExamples } from "./round-grammar.js"

const strict = "plan-audit"
const rating =
  "[growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none]"

/** Record bullets the reader refuses, each with the refusal it must name. */
const refusedRecordBullets = [
  {
    id: "record/repo-edu-invalid-applies",
    refusal:
      "expected 40 lowercase commit sha characters and a position from 1",
    source:
      "- [C] [area:tool-audit-round] [applies:ABC123/0] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Citation shape: the token names a full lowercase commit ID and a position from one.",
  },
  {
    id: "record/plan-audit-applies-out-of-order",
    refusal: "unexpected [applies:...] at 5",
    source:
      "- B [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [applies:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/1] [reach:end-user] [rarity:rare] [harm:low] [complexity:minus-low] Citation placement: the applies token follows the location.",
  },
  {
    id: "record/plan-stands-reason",
    refusal: 'must say exactly "The plan stands."',
    source:
      "- [applies:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/1] The plan probably stands.",
  },
  {
    id: "record/repo-edu-finding-not-first",
    refusal: "unexpected [finding:...] at 2; expected [growth-pattern:...]",
    source:
      "- [C] [area:tool-audit-round] [finding:1] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Number placement: the finding number opens the tokens.",
  },
  {
    id: "record/repo-edu-misplaced-field",
    refusal: "unexpected [field:...] at 2; expected [growth-pattern:...]",
    source:
      "- [C] [area:tool-audit-round] [field:excess] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Field placement: Repo Edu records have no search direction.",
  },
  {
    id: "record/repo-edu-out-of-order",
    refusal: "unexpected [reach:...] at 2; expected [growth-pattern:...]",
    source:
      "- [C] [area:tool-audit-round] [reach:developer] [growth-pattern:none] [rarity:ordinary] [complexity:none] Token order: Rating tokens keep grammar order.",
  },
  {
    id: "record/repo-edu-missing-harm",
    refusal: "no [harm:...] token after [rarity:very-rare]",
    source:
      "- [B] [area:tool-audit-round] [growth-pattern:none] [reach:developer] [rarity:very-rare] [complexity:low] Missing harm: A finding that needs a condition rates its harm.",
  },
  {
    id: "record/plan-audit-ordinary-harm",
    refusal: "a [harm:...] token after [rarity:ordinary]",
    source:
      "- C [finding:1] [field:missing] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [harm:low] [complexity:none] Ordinary harm: A finding that needs no condition carries no harm level.",
  },
] as const

/** The repository and role a record example's ID stands for. */
function recordContext(id: string) {
  return {
    repository: id.startsWith("record/repo-edu") ? "repo-edu" : "plan",
    role: id.startsWith("record/plan-audit") ? "plan-audit" : "impl-audit-1",
  } as const
}

test("the round grammar's record-bullet examples are parser fixtures", () => {
  for (const example of roundGrammarExamples("record/")) {
    const { repository, role } = recordContext(example.id)
    assert.equal(example.outcome, "parsed", example.id)
    assert.equal(
      readRecordBullets(example.source, repository, role).length,
      1,
      example.id,
    )
  }
})

test("a refused record bullet names its refusal", () => {
  for (const example of refusedRecordBullets) {
    const { repository, role } = recordContext(example.id)
    assert.throws(
      () => readRecordBullets(example.source, repository, role),
      (error: unknown) =>
        error instanceof Error && error.message.includes(example.refusal),
      example.id,
    )
  }
})

test("graded and untiered bullets expose deferral citations", () => {
  const firstSha = "a".repeat(40)
  const secondSha = "b".repeat(40)
  const standingSha = "c".repeat(40)
  const graded = `- C [section:decisions] [applies:${firstSha}/1] [applies:${secondSha}/2] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Apply: the plan changes.`
  const standing = `- [applies:${standingSha}/3] The plan stands.`
  const bullets = readRecordBullets(
    `${graded}\n${standing}`,
    "plan",
    "impl-audit-1",
  )
  assert.deepEqual(
    bullets.map((bullet) => bullet.applies),
    [
      [
        { sha: firstSha, position: 1 },
        { sha: secondSha, position: 2 },
      ],
      [{ sha: standingSha, position: 3 }],
    ],
  )
  assert.equal(
    readFindings(`${graded}\n${standing}`, "plan", "impl-audit-1").length,
    1,
  )
})

test("a leading finding token carries the audit report finding number", () => {
  const [numbered] = readFindings(
    "- [B] [finding:12] [area:area-a] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Any title: Explanation.",
    "repo-edu",
    strict,
  )
  assert.equal(numbered.number, 12)
  const [planning] = readFindings(
    "- C [finding:2] [field:excess] [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Any title: Explanation.",
    "plan",
    "plan-audit",
  )
  assert.equal(planning.number, 2)
  const [plain] = readFindings(
    "- C [section:decisions] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Any title: Explanation.",
    "plan",
    "impl-audit-1",
  )
  assert.equal(plain.number, null)
  for (const value of ["0", "x", "1.5", ""])
    assert.throws(
      () =>
        readFindings(
          `- [B] [finding:${value}] [area:area-a] [growth-pattern:none] [reach:developer] [rarity:ordinary] [complexity:none] Title: Explanation.`,
          "repo-edu",
          strict,
        ),
      /report finding number from 1/,
    )
})

test("the record-bullet examples' area tokens use current area IDs", () => {
  const areaKinds = new Map(areaModel.areas.map((area) => [area.id, area.kind]))
  const examples = [...roundGrammarExamples("record/"), ...refusedRecordBullets]
  for (const example of examples) {
    for (const match of example.source.matchAll(/\[(area|cover):([^\]]+)\]/g)) {
      const [, token, id] = match
      assert.equal(
        areaKinds.get(id),
        token === "area" ? "partition" : "cover",
        `${example.id} [${token}:${id}]`,
      )
    }
  }
})

test("both bullet forms derive sorted tier counts, every reach and rarity and D findings", () => {
  const cases = [
    ["D", "[reach:developer] [rarity:ordinary]"],
    ["C", "[reach:end-user] [rarity:rare] [harm:low]"],
    ["A", "[reach:developer] [rarity:very-rare] [harm:medium]"],
    ["B", "[reach:end-user] [rarity:ordinary]"],
    ["C", "[reach:end-user] [rarity:extremely-rare] [harm:high]"],
    ["D", "[reach:developer] [rarity:ordinary]"],
  ]
  for (const repository of ["repo-edu", "plan"] as const) {
    const body = cases
      .map(([tier, reach]) =>
        repository === "repo-edu"
          ? `- [${tier}] [area:area-a] [growth-pattern:none] ${reach} [complexity:none] Concern: Explanation.`
          : `- ${tier} [field:missing] [section:decisions] [growth-pattern:none] ${reach} [complexity:none] Concern: Explanation.`,
      )
      .join("\n")
    const findings = readFindings(body, repository, strict)
    assert.equal(findings.length, 6)
    assert.equal(printSequence(findingSequence(findings)), "!B1C2a1d2")
    assert.equal(printSequence(findingSequence([])), "clean")
  }
  // A condition keeps the letter case of its reach and never sets the `!`.
  const rare = (reach: string) =>
    readFindings(
      `- [D] [area:area-a] ${rating.replace("[reach:developer] [rarity:ordinary]", `[reach:${reach}] [rarity:very-rare] [harm:low]`)} Wording: Explanation.`,
      "repo-edu",
      strict,
    )
  assert.equal(printSequence(findingSequence(rare("end-user"))), "D1")
  assert.equal(printSequence(findingSequence(rare("developer"))), "d1")
})

test("strict reads require each token and name the offending bullet", () => {
  const valid = `- [C] [area:area-a] ${rating} Correct: the record.`
  for (const [body, reason] of [
    ["- [C]", /needs location/],
    [valid.replace("[area:area-a] ", ""), /location/],
    [valid.replace("area-a", "Area A"), /location/],
    [valid.replace("[area:area-a]", "[area:area-a] [area:area-b]"), /location/],
    [
      valid.replace("[area:area-a]", "[area:area-a] [plan:elsewhere]"),
      /location/,
    ],
    [
      valid.replace("[area:area-a]", "[area:area-a] [section:elsewhere]"),
      /location/,
    ],
    ...["growth-pattern", "reach", "rarity", "complexity"].flatMap((key) => [
      [valid.replace(new RegExp(`\\[${key}:[^\\]]+\\] `), ""), new RegExp(key)],
      [valid.replace(" Correct", ` [${key}:none] Correct`), new RegExp(key)],
    ]),
    [valid.replace("reach:developer", "reach:none"), /invalid \[reach/],
    [valid.replace("reach:developer", "reach:ordinary"), /invalid \[reach/],
    [valid.replace("rarity:ordinary", "rarity:common"), /invalid \[rarity/],
    [
      valid.replace("rarity:ordinary", "rarity:rare"),
      /no \[harm:\.\.\.\] token after \[rarity:rare\]/,
    ],
    [
      valid.replace("[rarity:ordinary]", "[rarity:ordinary] [harm:low]"),
      /a \[harm:\.\.\.\] token after \[rarity:ordinary\]/,
    ],
    [
      valid.replace("[rarity:ordinary]", "[rarity:rare] [harm:severe]"),
      /invalid \[harm/,
    ],
    [
      valid.replace(
        "[rarity:ordinary] [complexity:none]",
        "[rarity:rare] [complexity:none] [harm:low]",
      ),
      /unexpected \[harm/,
    ],
    [valid.replace(" Correct", " [reach:] Correct"), /reach/],
    [valid.replace(" Correct", " [area:] Correct"), /location/],
    [valid.replace("area:area-a", "plan: "), /location/],
    [
      valid.replace("complexity:none", "complexity:state"),
      /invalid \[complexity/,
    ],
    [
      valid.replace("growth-pattern:none", "growth-pattern:bad label"),
      /invalid \[growth/,
    ],
    [valid.replace(" Correct: the record.", ""), /followed by prose/],
    [valid.replace("Correct: the", "Correct the"), /Title: prose/],
    [valid.replace("Correct: the", ": the"), /Title: prose/],
    [valid.replace("Correct: the record.", "Correct: "), /Title: prose/],
    [valid.replace("[C]", "[D]").replace("[reach:developer] ", ""), /reach/],
  ] as const) {
    assert.throws(
      () => readFindings(`Model\n${body}`, "repo-edu", strict),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /finding bullet on body line 2/)
        assert.match(error.message, reason as RegExp)
        return true
      },
    )
  }
  for (const field of [
    "",
    "[field:other] ",
    "[field:missing] [field:excess] ",
  ]) {
    assert.throws(
      () =>
        readFindings(
          `- C ${field}[section:decisions] ${rating} Correct: it.`,
          "plan",
          strict,
        ),
      /field/,
    )
  }
  const plan = `- C [field:missing] [section:decisions] ${rating} Correct: it.`
  for (const key of [
    "section",
    "growth-pattern",
    "reach",
    "rarity",
    "complexity",
  ]) {
    assert.throws(
      () =>
        readFindings(
          plan.replace(new RegExp(`\\[${key}:[^\\]]+\\] `), ""),
          "plan",
          strict,
        ),
      key === "section" ? /location/ : new RegExp(key),
    )
  }
})

test("a Repo Edu tier opening cannot hide a finding as prose", () => {
  for (const tier of ["A", "B", "C", "D"]) {
    for (const remainder of [
      `[area:area-a] ${rating} Missing: space.`,
      "Prose without tokens.",
    ]) {
      assert.throws(
        () =>
          readFindings(
            `- [C] [area:area-a] ${rating} Valid: bullet.\n- [${tier}]${remainder}`,
            "repo-edu",
            strict,
          ),
        /finding bullet on body line 2.*needs location/,
      )
    }
  }
})

test("strict reads retain retired area and cover IDs without consulting the model", () => {
  for (const repository of ["repo-edu", "plan"] as const) {
    const opening = repository === "repo-edu" ? "- [C]" : "- C [field:missing]"
    const valid = `${opening} [area:area-a] [cover:cover-x] [cover:cover-y] ${rating} Correct: it.`
    assert.equal(readFindings(valid, repository, strict).length, 1)
    for (const [from, to] of [
      ["area:area-a", "area:retired-area"],
      ["area:area-a", "area:cover-x"],
      ["cover:cover-y", "cover:retired-cover"],
      ["cover:cover-y", "cover:area-a"],
    ] as const) {
      const findings = readFindings(valid.replace(from, to), repository, strict)
      assert.equal(findings.length, 1, to)
    }
  }
})

test("deferred findings retain ratings but contribute no local corrections", () => {
  for (const repository of ["repo-edu", "plan"] as const) {
    const body =
      repository === "repo-edu"
        ? `- [B] [plan:../plan/example.md#decisions] ${rating} Defer: it.\n- [C] [area:area-a] [cover:cover-x] ${rating} Correct: it.`
        : `- B [field:excess] [area:area-a] ${rating} Defer: it.\n- C [field:missing] [section:decisions] ${rating} Correct: it.`
    const findings = readFindings(body, repository, strict)
    assert.equal(findings[0].title, "Defer")
    assert.equal(findings[0].deferred, true)
    assert.equal(findings[0].reach, "developer")
    assert.equal(findings[1].deferred, false)
  }
})

test("old bullets without ratings are unreadable under the one current form", () => {
  const body =
    "- [C] [area:retired-area] First.\n- [C] [area:retired-area] Second.\n- [D] Wording."
  assert.throws(() => readFindings(body, "repo-edu", null), /growth/)
})

test("ungraded prose and the other repository's bullet opening are not findings", () => {
  const body =
    "Model\n\n- A decision.\n- [Note] Explanation.\n- Ordinary prose."
  assert.deepEqual(readFindings(body, "repo-edu", strict), [])
  assert.deepEqual(readFindings(body, "plan", strict), [])
  for (const tier of ["A", "B", "C", "D"]) {
    assert.deepEqual(
      readFindings(`- ${tier} prose bullet.`, "plan", strict),
      [],
    )
  }
  assert.deepEqual(
    readFindings("- C Prose in the other form.", "repo-edu", strict),
    [],
  )
  assert.deepEqual(
    readFindings("- [C] Prose in the other form.", "plan", strict),
    [],
  )
})
