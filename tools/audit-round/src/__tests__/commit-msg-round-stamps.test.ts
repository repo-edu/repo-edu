import assert from "node:assert/strict"
import { test } from "node:test"
import { stampCommitMessage } from "../commit-msg.js"
import {
  areaKinds,
  codeFinding,
  message,
  planFinding,
  stamp,
} from "./commit-msg-fixture.js"

test("round stamps compose with the derived sequence and retain every finding", () => {
  const stamps = {
    auditor: "otx",
    phases:
      "audit, rebut: gpt-6-astra xhigh\nvet: claude-fable-5-1 high\nfix: gpt-6-astra high",
    form: null,
  }
  assert.equal(
    stampCommitMessage(
      message(
        "example/impl-audit-1 o growth-none clean fix(x): s",
        codeFinding,
      ),
      "repo-edu",
      stamps,
      areaKinds,
    ),
    message(
      "example/impl-audit-1 otx growth-none c1 fix(x): s",
      codeFinding,
      stamps.phases,
    ),
  )
  assert.equal(
    stampCommitMessage("example/plan-audit o: s\n", "plan", stamps, areaKinds),
    message("example/plan-audit otx clean: s", "", stamps.phases),
  )
  assert.equal(
    stampCommitMessage(
      `example/impl-audit-2 a growth-none docs(x): s\n\n${planFinding}\n`,
      "plan",
      { ...stamps, auditor: "ath" },
      areaKinds,
    ),
    message(
      "example/impl-audit-2 ath growth-none c1 docs(x): s",
      planFinding,
      stamps.phases,
    ),
  )
  assert.equal(
    stampCommitMessage(
      message("commit-804833/commit-audit a growth-low fix(x): s", codeFinding),
      "repo-edu",
      stamps,
      areaKinds,
    ),
    message(
      "commit-804833/commit-audit otx growth-low c1 fix(x): s",
      codeFinding,
      stamps.phases,
    ),
  )
  const step = message(
    "example/impl-3 obm feat(x): s",
    "",
    "gpt medium\nImplementation took 5 min.",
  )
  assert.equal(
    stampCommitMessage(
      step,
      "repo-edu",
      { auditor: "otx", phases: null, form: null },
      areaKinds,
    ),
    step,
  )
  assert.throws(
    () =>
      stampCommitMessage(
        step.replace("gpt medium", "gpt high"),
        "repo-edu",
        { auditor: "otx", phases: null, form: null },
        areaKinds,
      ),
    /disagree/,
  )
  for (const repository of ["repo-edu", "plan"] as const)
    assert.throws(
      () =>
        stamp(
          message("example/impl-3 obm feat(x): s", "", "gpt medium"),
          repository,
        ),
      /implementation time/,
    )
})

test("a seed build credits its coder and its audit records credit the round", () => {
  const build = "roster-match/try-2-build-1"
  const audit = `${build}-audit`
  const stamps = {
    auditor: "abx",
    phases:
      "audit: claude-opus-5 xhigh\nfix: gpt-6-astra high\nAudit took 3 min.",
    form: null,
  }
  const subject = `${build} oth growth-low fix(x): s`
  assert.equal(
    stampCommitMessage(
      message(subject, codeFinding),
      "repo-edu",
      stamps,
      areaKinds,
    ),
    message(`${build} oth growth-low c1 fix(x): s`, codeFinding),
  )
  assert.throws(() => stamp(message(subject)), /graded finding bullet/)
  assert.throws(
    () => stamp(message(subject, codeFinding, "gpt-6-astra medium")),
    /disagree on the effort/,
  )
  assert.throws(
    () => stamp(message(subject, codeFinding, stamps.phases)),
    /single model record/,
  )
  for (const [authored, finding, expected] of [
    ["oth growth-none B9 fix(x)", codeFinding, "abx growth-none c1 fix(x)"],
    ["oth", "", "abx clean"],
  ]) {
    const result = stampCommitMessage(
      message(`${audit} ${authored}: s`, finding),
      "repo-edu",
      stamps,
      areaKinds,
    )
    assert.equal(
      result,
      message(`${audit} ${expected}: s`, finding, stamps.phases),
    )
    assert.equal(stamp(result), result)
  }
  assert.throws(
    () => stamp(message(`${audit} oth growth-none fix(x): s`)),
    /graded finding bullet/,
  )
})

test("a commit round's label opens every record its fix lands, in place of any form the fix wrote", () => {
  const stamps = {
    auditor: "otx",
    phases: "audit, rebut: gpt-6-astra xhigh\nfix: gpt-6-astra high",
    form: "commit-83bde0+3095d1/commit-audit",
  }
  for (const repository of ["repo-edu", "plan"] as const) {
    const finding = repository === "repo-edu" ? codeFinding : planFinding
    const expected = message(
      "commit-83bde0+3095d1/commit-audit otx growth-none c1 docs(x): s",
      finding,
      stamps.phases,
    )
    for (const subject of [
      "a growth-none docs(x): s",
      "commit-804833/commit-audit a growth-none docs(x): s",
      "example/impl-audit-1 a growth-none docs(x): s",
    ]) {
      const stamped = stampCommitMessage(
        message(subject, finding),
        repository,
        stamps,
        areaKinds,
      )
      assert.equal(stamped, expected)
      assert.equal(
        stampCommitMessage(stamped, repository, stamps, areaKinds),
        expected,
      )
    }
  }
  assert.throws(
    () =>
      stampCommitMessage(
        message("a growth-none docs(x): s"),
        "repo-edu",
        stamps,
        areaKinds,
      ),
    /graded/,
  )
})

test("a file round's label opens every fix commit it lands, in place of any form the fix wrote", () => {
  const stamps = {
    auditor: "abx",
    phases:
      "audit, vet: claude-opus-5-5 xhigh\nfix: gemini-4-neon xhigh\nAudit and vet took 10 min.",
    form: "file-roster.ts-58b58/file-audit",
  }
  const expected = message(
    "file-roster.ts-58b58/file-audit abx growth-none c1 fix(pkg-domain): s",
    codeFinding,
    stamps.phases,
  )
  for (const subject of [
    "o growth-none fix(pkg-domain): s",
    "commit-804833/commit-audit o growth-none fix(pkg-domain): s",
    "example/impl-audit-1 o growth-none fix(pkg-domain): s",
    "file-other.ts-12345/file-audit o growth-none fix(pkg-domain): s",
  ]) {
    const stamped = stampCommitMessage(
      message(subject, codeFinding),
      "repo-edu",
      stamps,
      areaKinds,
    )
    assert.equal(stamped, expected, subject)
    assert.equal(
      stampCommitMessage(stamped, "repo-edu", stamps, areaKinds),
      expected,
      subject,
    )
  }
  assert.throws(
    () =>
      stampCommitMessage(
        message("o growth-none fix(pkg-domain): s"),
        "repo-edu",
        stamps,
        areaKinds,
      ),
    /graded finding bullet/,
  )
  assert.throws(
    () =>
      stampCommitMessage(
        message("o growth-none docs(x): s", planFinding),
        "plan",
        stamps,
        areaKinds,
      ),
    /belongs to the Repo Edu repository/,
  )
  assert.throws(
    () =>
      stampCommitMessage(
        message("o growth-none fix(pkg-domain): s", codeFinding),
        "repo-edu",
        { ...stamps, form: "file-bad/file-audit" },
        areaKinds,
      ),
    /file-audit label file-bad/,
  )
})

test("round stamps replace the whole opening model record and time line without changing on a second stamp", () => {
  const stamps = {
    auditor: "ath",
    phases:
      "audit: claude-fable-5-1 high\nvet, fix: gpt-6-astra high\nAudit and vet took 7 min.",
    form: null,
  }
  const previous =
    "audit: claude-fable-5-1 medium\nvet, fix: gpt-6-astra medium\nAudit and vet took 9 min."
  for (const repository of ["repo-edu", "plan"] as const) {
    const finding = repository === "repo-edu" ? codeFinding : planFinding
    for (const body of [
      "",
      `${finding}\n\nRecord details\n\ngpt-6-astra low`,
    ]) {
      const input = message("example/impl-audit-1 ath: s", body, previous)
      const expected = message(
        `example/impl-audit-1 ath ${body === "" ? "clean" : "c1"}: s`,
        body,
        stamps.phases,
      )
      const first = stampCommitMessage(input, repository, stamps, areaKinds)
      assert.equal(first, expected)
      assert.equal(
        stampCommitMessage(first, repository, stamps, areaKinds),
        expected,
      )
      assert.equal(stamp(first, repository), expected)
    }
  }
})
