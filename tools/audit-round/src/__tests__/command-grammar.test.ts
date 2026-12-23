import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { runCommand } from "./configured-runner.js"
import { roundFixture } from "./round-fixture.js"

test("argument errors and help start no assistant processes", async (t) => {
  const f = await roundFixture(t)
  for (const argv of [
    ["round", "example.md", "1", "--auditor", "codex,claude"],
    ["round", "example.md", "1", "--auditor", "codex claude"],
    ["round-commits", "HEAD", "--auditor", "codex,claude"],
    ["round-commits", "HEAD-2..HEAD", "--auditor", "codex,claude"],
    ["round-commits", "23674f", "--auditor", "codex,claude"],
    ["round-commits"],
    ["round-commits", "--auditor", "codex"],
    ["round-commits", "example.md"],
    ["round-commits", "HEAD--1"],
    ["round-commits", "HEAD", "3"],
    ["round", "example.md", "HEAD"],
    ["round", "example.md", "3-1"],
    ["round", "example.md", "0"],
    ["round", "example.md", "1", "--auditor", "other"],
    ["round", "example.md", "1", "--auditor", ""],
    ["round", "example.md", "1", "--auditor", ","],
    ["round", "example.md", "1", "--auditor", " , "],
    ["round", "example.md", "1", "--auditor", "codex,other"],
    // --first was removed when automatic series switched to parallel lanes.
    ["round", "example.md", "1", "--first", "codex"],
    ["round", "example.md", "--fast", "--first", "codex"],
    ["round-commits", "HEAD", "--first", "codex"],
    ["round-commits", "HEAD", "--first", "codex", "--fast"],
    ["round", "example.md", "--chain"],
    // A tag names its fields by letter, in order, and never asks for `u`.
    ["round", "example.md", "1", "--auditor", "claudex"],
    ["round", "example.md", "1", "--auditor", "xa"],
    ["round", "example.md", "1", "--auditor", "aux"],
    ["round", "example.md", "1", "--auditor", "atxx"],
    ["round", "example.md", "--chain", "extra", "3"],
    ["round", "example.md", "--unknown"],
    ["init"],
    ["init", "example", "extra"],
    ["init", "../example"],
    ["init", " "],
    ["init", "example", "--fast"],
    ["-v", "init", "example"],
    ["--plain", "init", "example"],
    ["settle", "example", "extra"],
    ["ready", "example", "extra"],
    ["implement", "example", "1", "extra"],
    ["close", "example", "extra"],
    ["close", "example", "--aborted"],
    ["close", "example", "--aborted", " "],
    ["run"],
    ["run", "../example"],
    ["run", " "],
    ["run", "two words"],
    ["run", "example", "extra"],
    ["run", "example", "--auditor", "codex"],
    ["run", "example", "--first", "codex"],
    ["run", "example", "--no-watch"],
    ["-v", "round", "example"],
    ["-v", "run", "example"],
    ["--plain", "round", "example"],
    ["--plain", "run", "example"],
    ["--fast", "round", "example"],
    ["--fast", "round-commits", "HEAD"],
    ["--fast", "run", "example"],
    ["implement", "example", "--fast"],
    ["close", "example", "--fast"],
    ["settle", "example", "--fast"],
    ["ready", "example", "--fast"],
    ["split", "run", "next", "--fast"],
    ["file-audit", "run", "next", "--fast"],
    ["models", "--fast"],
    ["plan", "--plain"],
    ["models", "--plain"],
    ["replay", "--plain"],
    ["settle", "--plain"],
    ["ready", "--plain"],
    ["ruling", "--plain"],
    ["answer", "--plain", "answer.json"],
    [
      "disprove",
      "example",
      "example-plan-audit",
      "1",
      "1",
      "reason",
      "--plain",
    ],
    ["mark", "reopen", "--plain"],
    ["episode", "--lines", "1-10", "--plain"],
    ["split", "unknown"],
    ["split", "run"],
    ["split", "design"],
    ["split", "try"],
    ["split", "try", "packages/missing/src/missing.ts"],
    ["split", "try", "packages/missing/src/missing.ts", "0"],
    ["split", "try", "packages/missing/src/missing.ts", "1", "2"],
    ["split", "try", "next"],
    ["split", "apply"],
    ["split", "apply", "packages/missing/src/missing.ts"],
    ["split", "apply", "packages/missing/src/missing.ts", "0"],
    ["split", "apply", "packages/missing/src/missing.ts", "1", "2"],
    ["split", "apply", "next"],
    ["split", "run", "packages/missing/src/missing.ts", "2"],
    ["split", "run", "next", "1", "2"],
    ["split", "design", "next", "1"],
    ["split", "pick", "next"],
    ["split", "-v", "print", "next"],
    ["split", "print", "next", "-v"],
    ["split", "print", "next", "--plain"],
    ["split", "--plain", "print", "next"],
    ["split", "print"],
    ["split", "print", "blocked"],
    ["split", "run", "next-retry", "1", "2"],
    ["split", "design", "next-retry", "1"],
    ["split", "pick", "packages/missing/src/missing.ts"],
    ["split", "pick", "packages/missing/src/missing.ts", "0"],
    // --models names the designers of a design and --model one picker.
    ["split", "design", "packages/missing/src/missing.ts", "--models", "nope"],
    ["split", "design", "packages/missing/src/missing.ts", "--models", ","],
    ["split", "design", "next", "--model", "atx"],
    ["split", "pick", "packages/missing/src/missing.ts", "1", "--model", "a,g"],
    ["split", "pick", "packages/missing/src/missing.ts", "1", "--models", "a"],
    ["split", "run", "next", "--models", "atx"],
    ["split", "try", "packages/missing/src/missing.ts", "1", "--model", "a"],
    ["split", "apply", "packages/missing/src/missing.ts", "1", "--model", "a"],
    ["split", "../outside.ts"],
    ["split", "packages/missing/src/missing.ts"],
    ["split", "run", "../outside.ts"],
    ["split", "run", "packages/missing/src/missing.ts"],
    ["file-audit", "unknown"],
    ["file-audit", "run"],
    ["file-audit", "run", "packages/missing/src/missing.ts", "2"],
    [
      "file-audit",
      "run",
      "packages/missing/src/missing.ts",
      "--area",
      "pkg-domain",
    ],
    ["file-audit", "run", "next", "0"],
    ["file-audit", "run", "next", "-1"],
    ["file-audit", "run", "next", "1", "2"],
    ["file-audit", "run", "next", "--area", " "],
    ["file-audit", "run", "../outside.ts"],
    ["file-audit", "run", "packages/missing/src/missing.ts"],
    ["file-audit", "build"],
    ["file-audit", "build", "bad/seed"],
    ["file-audit", "build", "BadSeed"],
    ["file-audit", "build", "create-result", "extra"],
    ["file-audit", "build", "create-result", "next"],
    ["file-audit", "build", "seed", "2"],
    ["file-audit", "build", "seed", "next"],
    ["file-audit", "build", "next", "0"],
    ["file-audit", "build", "next", "-1"],
    ["file-audit", "build", "next", "1", "2"],
    ["file-audit", "build", "next", "--area", "pkg-domain"],
    ["file-audit", "keep"],
    ["file-audit", "keep", "create-result"],
    ["file-audit", "keep", "bad/seed", "gemini"],
    ["file-audit", "keep", "create-result", " "],
    ["file-audit", "keep", "create-result", "gemini", "extra"],
    ["file-audit", "keep", "create-result", "gemini", "-v"],
    ["file-audit", "keep", "create-result", "gemini", "--plain"],
    ["file-audit", "pass"],
    ["file-audit", "pass", "bad/seed"],
    ["file-audit", "pass", "create-result", "1"],
    ["file-audit", "pass", "create-result", "-v"],
    ["file-audit", "pass", "create-result", "--plain"],
    ["file-audit", "fixed"],
    ["file-audit", "fixed", "create-result"],
    ["file-audit", "fixed", "bad/seed", "8838c7"],
    ["file-audit", "fixed", "create-result", " "],
    ["file-audit", "fixed", "create-result", "8838c7", "-v"],
    ["file-audit", "fixed", "create-result", "8838c7", "--plain"],
    ["file-audit", "print", "--area", "pkg-domain"],
    ["file-audit", "print", "--all"],
    ["file-audit", "print", "unknown"],
    ["file-audit", "print", "areas", "1"],
    ["file-audit", "print", "areas", "--all"],
    ["file-audit", "print", "areas", "--area", "pkg-domain"],
    ["file-audit", "print", "pending", "1"],
    ["file-audit", "print", "pending", "--all"],
    ["file-audit", "print", "pending", "--area", "pkg-domain"],
    ["file-audit", "print", "seeds", "0"],
    ["file-audit", "print", "seeds", "next"],
    ["file-audit", "print", "seeds", "1", "2"],
    ["file-audit", "print", "seeds", "--area", "pkg-domain"],
    ["file-audit", "print", "next", "--all"],
    ["file-audit", "print", "next", "0"],
    ["file-audit", "print", "next", "1", "2"],
    ["file-audit", "print", "next", "-v"],
    ["file-audit", "print", "next", "--plain"],
    ["file-audit", "-v", "print"],
    ["file-audit", "--plain", "print"],
  ])
    assert.equal(await runCommand(argv, f.runtime, f.options), 2)
  assert.match(f.errors.join("\n"), /Expected one auditor\./)
  assert.match(f.errors.join("\n"), /Auditor entry 2 \(other\): expected/)
  assert.match(f.errors.join("\n"), /Designer entry 1 \(nope\): expected/)
  assert.match(f.errors.join("\n"), /Expected at least one designer\./)
  assert.match(f.errors.join("\n"), /Expected one picker\./)
  for (const argv of [
    ["round", "example.md", "--first", "codex"],
    ["round-commits", "HEAD", "--first", "codex"],
    ["run", "example", "--first", "codex"],
  ]) {
    assert.equal(await runCommand(argv, f.runtime, f.options), 2)
    assert.ok(f.errors.at(-1)?.includes("unknown option '--first'"))
  }
  for (const argv of [
    ["example"],
    ["commit-round", "8838c7", "--auditor", "abx"],
  ]) {
    assert.equal(await runCommand(argv, f.runtime, f.options), 2)
    assert.ok(f.errors.at(-1)?.includes(`unknown command '${argv[0]}'`))
  }
  // A bare command line, -h and --help all reach the same help.
  for (const argv of [
    [],
    ["-h"],
    ["--help"],
    ["run", "--help"],
    ["init", "--help"],
    ["settle", "--help"],
    ["ready", "--help"],
    ["implement", "--help"],
    ["close", "--help"],
    ["round", "--help"],
    ["round-commits", "--help"],
    ["models", "--help"],
    ["replay", "--help"],
    ["disprove", "--help"],
    ["split", "--help"],
    ["file-audit", "--help"],
    ["file-audit"],
    ["file-audit", "run", "--help"],
    ["file-audit", "build", "--help"],
    ["file-audit", "keep", "--help"],
    ["file-audit", "pass", "--help"],
    ["file-audit", "fixed", "--help"],
    ["file-audit", "print", "--help"],
    ["plan", "--help"],
  ])
    assert.equal(await runCommand(argv, f.runtime, f.options), 0)
  await assert.rejects(readFile(join(f.root, "calls.jsonl")), {
    code: "ENOENT",
  })
  const visible = f.visible.join("\n")
  const roundForms = [
    "audit-round round [options]",
    "audit-round round [options] <stem>",
    "audit-round round [options] <stem> plan",
    "audit-round round [options] <stem> <step-scope>...",
  ]
  const commitForms = [
    "audit-round round-commits [options] <commits>",
    "audit-round round-commits [options] [<commits>] plan@<commits>",
  ]
  const splitForms = [
    "audit-round split run [options] <source>",
    "audit-round split run [options] (next | next-retry) [n]",
    "audit-round split design [options] (<source> | next | next-retry)",
    "audit-round split pick [options] (<source> | next | next-retry) <number>...",
    "audit-round split try [options] (<source> | next | next-retry) <number>",
    "audit-round split apply [options] (<source> | next | next-retry) <number>",
    "audit-round split print (next | next-retry) [n]",
  ]
  const fileAuditForms = [
    "audit-round file-audit run [options] <source>",
    "audit-round file-audit run [options] next [n] [--area <area>]",
    "audit-round file-audit build [options] <seed>",
    "audit-round file-audit build [options] next [n]",
    "audit-round file-audit keep <seed> <coder>",
    "audit-round file-audit pass <seed>",
    "audit-round file-audit fixed <seed> <commit>...",
    "audit-round file-audit print next [n] [--area <area>]",
    "audit-round file-audit print areas",
    "audit-round file-audit print pending",
    "audit-round file-audit print seeds [n] [--all]",
    "audit-round file-audit print",
  ]
  const rootForms = [
    "audit-round run [options] <stem>",
    ...roundForms,
    ...commitForms,
    "audit-round models [options]",
    "audit-round replay",
    "audit-round disprove [options] <stem> <target> <round> <finding> <reason>",
    "audit-round init [options] <stem>",
    "audit-round settle [stem]",
    "audit-round ready [stem]",
    "audit-round implement [options] <stem> [scope]",
    "audit-round close [options] [stem]",
    ...splitForms,
    ...fileAuditForms,
    "audit-round plan",
  ]
  for (const forms of [
    rootForms,
    roundForms,
    commitForms,
    splitForms,
    fileAuditForms,
  ]) {
    assert.ok(visible.includes(`Usage: ${forms.join("\n       ")}\n\n`))
  }
  const helpFor = (command: string) =>
    (
      visible
        .split(new RegExp(`Usage: audit-round ${command}(?: |\\n)`))
        .at(-1) ?? ""
    ).split("Usage:")[0]
  assert.match(helpFor("round"), /\n {2}<step-scope>\n/)
  for (const name of ["run", "round", "round-commits"])
    assert.match(
      helpFor(name).replace(/\s+/g, " "),
      /--fast use only the first listed auditor and first eligible vetter/,
    )
  assert.doesNotMatch(helpFor("round"), /<commits>|plan@/)
  assert.match(helpFor("round-commits"), /\n {2}<commits>\n/)
  assert.doesNotMatch(helpFor("round-commits"), /<step-scope>|<stem>/)
  for (const form of [
    "split run <source>",
    "split run (next | next-retry) [n]",
    "split design (<source> | next | next-retry)",
    "split pick (<source> | next | next-retry) <number>...",
    "split try (<source> | next | next-retry) <number>",
    "split apply (<source> | next | next-retry) <number>",
    "split print (next | next-retry) [n]",
  ])
    assert.ok(helpFor("split").includes(`  ${form}`))
  for (const name of ["<stem>", "<step-scope>", "<commits>"])
    assert.ok(visible.includes(`\n  ${name}\n`))
  assert.match(visible, /<stem> alone\n +Before any step has landed/)
  assert.match(
    visible,
    /With no positional arguments\n +Select the active plan/,
  )
  assert.match(visible, /<stem> plan\n +Audit the plan document/)
  // Chats and the reopen step call the hidden commands; help shows what a user runs.
  assert.doesNotMatch(visible, /^\s+(episode|mark|ruling|answer)\s/m)
  for (const name of [
    "run",
    "init",
    "models",
    "replay",
    "disprove",
    "settle",
    "ready",
    "implement",
    "close",
    "round",
    "round-commits",
    "split",
    "file-audit",
    "plan",
  ])
    assert.match(visible, new RegExp(`^\\s+${name}\\s`, "m"))
  assert.match(visible, /--aborted <reason>/)
  for (const name of [
    "run",
    "init",
    "round",
    "round-commits",
    "implement",
    "close",
  ]) {
    assert.match(helpFor(name), /--plain\s+keep full terminal output/)
  }
  assert.ok(helpFor("init").includes("<stem>.requirements.<chat>.md"))
  assert.ok(helpFor("run").includes("<stem>.requirements.<chat>.md"))
  assert.match(helpFor("file-audit run"), /--plain\s+keep full terminal output/)
  assert.match(
    helpFor("file-audit build"),
    /--plain\s+keep full terminal output/,
  )
  // The overview introduces the viewer that --plain opts out of.
  assert.match(
    visible,
    /\nViewer:\n {2}pnpm audit-round:ui starts the standing local web viewer at\n {2}http:\/\/127\.0\.0\.1:4317\./,
  )
  assert.match(
    visible,
    /every command that takes --plain\n {2}attaches on its own/,
  )
  assert.doesNotMatch(helpFor("run"), /Viewer:/)
  assert.match(helpFor("run"), /audit-round:ui\)/)
  assert.doesNotMatch(helpFor("file-audit keep"), /--plain/)
  assert.doesNotMatch(helpFor("file-audit pass"), /--plain/)
  assert.doesNotMatch(helpFor("file-audit fixed"), /--plain/)
  assert.doesNotMatch(helpFor("file-audit print"), /--plain/)
  assert.doesNotMatch(helpFor("plan"), /--plain/)
  assert.doesNotMatch(helpFor("models"), /--plain/)
  assert.match(
    helpFor("models"),
    /--all-models\s+include excluded models and all reasoning efforts instead of keeping\s+only xhigh/,
  )
  assert.match(
    helpFor("models"),
    /--winners\s+include the ruling and ruler winner tables/,
  )
  assert.match(helpFor("models"), /--all\s+include the winner tables/)
  assert.match(
    helpFor("disprove"),
    /--vet\s+record that the finding stood as written/,
  )
  assert.match(
    helpFor("disprove"),
    /--revision <tag>\s+credit this vetter's revision of the finding/,
  )
  assert.match(
    helpFor("disprove"),
    /--vetters <tags>\s+credit these vetters' verdicts on the finding/,
  )
  assert.match(visible, /HEAD-<n>/)
  assert.match(visible, /assistant set in settings\.json\s+fixes/)
  assert.match(visible, /--auditor <selection>\s+one auditor for one round/)
  assert.doesNotMatch(visible, /--chain/)
  assert.match(visible, /<effort>\s+l = low, m = medium, h = high, x = xhigh/)
  assert.doesNotMatch(visible, /--first/)
  assert.match(
    visible,
    /automatic series over the target work\s+class's auditor list in settings\.json/,
  )
  assert.match(
    visible,
    /opens with every listed auditor\s+without a current read, side by side/,
  )
  assert.doesNotMatch(
    visible,
    /audit pair|alternate default|member of the pair/,
  )
  assert.match(visible, /Auditor selection \(--auditor <selection>\):/)
  assert.match(visible, /<selection> names one auditor and runs one round\./)
  assert.match(visible, /<assistant>\[<tier>\]\[<effort>\]/)
  assert.match(visible, /--auditor atx/)
  assert.match(visible, /Round sequence:/)
  assert.match(visible, /Scope list \(2,3-5,6-7\):/)
  assert.doesNotMatch(
    visible,
    /--auditor atx,obm|--auditor codex,claude|<target>-queue\.md/,
  )
  assert.match(visible, /Examples \(from either checkout\):/)
  assert.ok(visible.split("\n").every((line) => line.length <= 88))
  // Each command carries its own help.
  assert.doesNotMatch(visible, /^\s+help\b/m)
})
