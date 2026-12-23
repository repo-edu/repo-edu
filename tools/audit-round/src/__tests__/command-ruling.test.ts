import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import type { RulingDialog } from "../ruling-dialog.js"
import { runCommand } from "./configured-runner.js"
import { commitFixture } from "./git-fixture.js"
import {
  shortCacheRoot as cacheRoot,
  codexImplementerUsage,
  phaseStream,
  socketRequirement,
} from "./helpers.js"
import { roundFixture } from "./round-fixture.js"

type Fixture = Awaited<ReturnType<typeof roundFixture>>

/**
 * Record each dialog the run shows. Like the real one, it stays until the
 * wait's end aborts its signal, and only then does its record say it closed.
 */
function dialogRecorder(): {
  readonly dialog: RulingDialog
  readonly shown: readonly { readonly message: string; closed: boolean }[]
} {
  const shown: { message: string; closed: boolean }[] = []
  return {
    shown,
    dialog: async (message, signal) => {
      const entry = { message, closed: false }
      shown.push(entry)
      await new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      )
      entry.closed = true
      return null
    },
  }
}

/** Run one hidden chat command against the fixture and capture what it prints. */
async function chat(
  f: Fixture,
  cache: string,
  argv: readonly string[],
): Promise<{ readonly code: number; readonly text: string }> {
  const written: string[] = []
  const code = await runCommand(argv, f.runtime, {
    ...f.options,
    cacheRoot: cache,
    terminal: {
      write: (text: string) => {
        written.push(text)
      },
      status() {},
      clear() {},
    },
    emergency: (text: string) => {
      written.push(text)
    },
  })
  return { code, text: written.join("\n") }
}

/**
 * Ask as the chat does until the run listens, then return what it asks. A run
 * that has ended will never listen, so its ending fails the wait with what the
 * run printed last.
 */
async function untilWaiting(
  f: Fixture,
  cache: string,
  run: Promise<number>,
): Promise<string> {
  for (;;) {
    const asked = await chat(f, cache, ["ruling"])
    if (asked.code === 0) return asked.text
    const ended = await Promise.race([
      run.then(
        () => true,
        () => true,
      ),
      delay(20, false),
    ])
    if (ended)
      throw new Error(
        `The run ended before it waited for a ruling:\n${f.visible.slice(-8).join("\n")}`,
      )
  }
}

async function answer(
  f: Fixture,
  cache: string,
  document: unknown,
): Promise<{ readonly code: number; readonly text: string }> {
  const file = join(f.root, "answer.json")
  await writeFile(file, JSON.stringify(document))
  return chat(f, cache, ["answer", "example", file])
}

async function finishFixOnAnswer(f: Fixture): Promise<void> {
  await f.configure({
    phases: {
      ...f.phases,
      fix: {
        ...(f.phases.fix as Record<string, unknown>),
        assistants: {
          codex: {
            stream: await phaseStream(
              "codex",
              {
                status: "finished",
                reason: null,
                closingNote: "Applied the ruling.",
                settling: null,
              },
              "fix-session",
            ),
          },
        },
        commits: [
          {
            cwd: f.repoRoot,
            subject:
              "example/impl-audit-1 oth growth-none c1 fix(audit-round): apply ruling",
          },
        ],
      },
    },
  })
}

test("the chat reads the waiting ruling, is refused an incomplete answer and resumes the fix with a complete one", {
  skip: socketRequirement,
}, async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const cache = await cacheRoot(t)
  // A failed assertion must not leave the run listening, or the test never ends.
  const interruption = new AbortController()
  t.after(() => interruption.abort(new Error("Interrupted")))
  const recorder = dialogRecorder()
  const run = runCommand(
    ["round", "example.md", "1", "--auditor", "codex", "--no-watch"],
    { ...f.runtime, signal: interruption.signal },
    {
      ...f.options,
      cacheRoot: cache,
      awaitAnswer: undefined,
      dialog: recorder.dialog,
    },
  )
  const asked = await untilWaiting(f, cache, run)
  assert.match(
    asked,
    /^Your ruling is needed: Implementation audit of .+\/example\.md, step 1 \(round 1\)$/m,
  )
  assert.match(asked, /^Target: example$/m)
  assert.match(asked, /^Ruling: .+-ruling\..+\.md$/m)
  assert.match(asked, /^Findings that need a winner: none$/m)
  assert.match(asked, /^Findings that need a choice: none$/m)
  assert.doesNotMatch(asked, /^Winner words:/m)
  assert.match(asked, /^The fix runs on the auditor's model\.$/m)
  assert.match(asked, /^Answer with: pnpm audit-round answer example <file>$/m)

  const refused = await answer(f, cache, { rulings: [], reply: "" })
  assert.equal(refused.code, 1)
  assert.match(
    refused.text,
    /^Refused: The reply is empty; this ruling asks about no finding/,
  )

  await finishFixOnAnswer(f)
  const accepted = await answer(f, cache, {
    rulings: [],
    reply: "Choose option 1.",
  })
  assert.equal(accepted.code, 0, accepted.text)
  assert.match(accepted.text, /^Accepted: /)
  assert.equal(await run, 0, f.errors.join("\n"))

  const visible = f.visible.join("\n")
  // The notice and the dialog give the same command for each app, with the
  // waiting run's target.
  const commands =
    "In a chat on the Repo Edu or plan checkout, type:\nClaude: /ruling example\nCodex: $ruling example\nAntigravity: /ruling example"
  assert.ok(visible.includes(`${commands}\n`))
  assert.match(visible, /Applied the ruling/)
  // The dialog names the round and the commands to type, and the answer closed it.
  assert.equal(recorder.shown.length, 1)
  assert.match(
    recorder.shown[0].message,
    /^Implementation audit of .+\/example\.md, step 1 \(round 1\)\n\n/,
  )
  assert.ok(recorder.shown[0].message.endsWith(`\n\n${commands}`))
  assert.equal(recorder.shown[0].closed, true)
  const { markdown } = await f.records()
  assert.ok(markdown.includes("## User ruling\n\nChoose option 1."))
  assert.equal((await chat(f, cache, ["ruling"])).code, 1)
})

test("ruling and answer report that no run waits", {
  skip: socketRequirement,
}, async (t) => {
  const f = await roundFixture(t)
  const cache = await cacheRoot(t)
  assert.deepEqual(await chat(f, cache, ["ruling"]), {
    code: 1,
    text: "audit-round: No run waits for a ruling.",
  })
  assert.deepEqual(await chat(f, cache, ["ruling", "example"]), {
    code: 1,
    text: "audit-round: No run waits for a ruling on example.",
  })
  assert.deepEqual(await answer(f, cache, { rulings: [], reply: "Go on." }), {
    code: 1,
    text: "audit-round: No run waits for a ruling on example.",
  })
})

test("Ctrl-C during the wait ends the round as an unanswered ruling", {
  skip: socketRequirement,
}, async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  const cache = await cacheRoot(t)
  const interruption = new AbortController()
  const recorder = dialogRecorder()
  const run = runCommand(
    ["round", "example.md", "1", "--auditor", "codex", "--no-watch"],
    { ...f.runtime, signal: interruption.signal },
    {
      ...f.options,
      cacheRoot: cache,
      awaitAnswer: undefined,
      dialog: recorder.dialog,
    },
  )
  await untilWaiting(f, cache, run)
  interruption.abort(new Error("Interrupted"))
  await run
  const visible = f.visible.join("\n")
  assert.match(
    visible,
    /Stopped without a ruling\. The round files are retained\./,
  )
  assert.match(
    visible,
    /^Rerun: pnpm audit-round round example\.md 1 --auditor codex --no-watch$/m,
  )
  assert.doesNotMatch(visible, /Resume: /)
  assert.equal((await chat(f, cache, ["ruling"])).code, 1)
  // Ending the wait closed the dialog, so no stale one stays on screen.
  assert.deepEqual(
    recorder.shown.map(({ closed }) => closed),
    [true],
  )
})

test("a dialog that cannot show is reported and the run keeps waiting", async (t) => {
  const f = await roundFixture(t, "codex", "repo-edu", true)
  let asked = 0
  const code = await runCommand(
    ["round", "example.md", "1", "--auditor", "codex", "--no-watch"],
    f.runtime,
    {
      ...f.options,
      dialog: async () => "no window server",
      awaitAnswer: async () => {
        asked += 1
        return null
      },
    },
  )
  assert.equal(code, 0, f.errors.join("\n"))
  assert.equal(asked, 1)
  assert.match(
    f.visible.join("\n"),
    /The ruling dialog did not show: no window server/,
  )
})

test("an implementation ruling waits with no finding and no panel", async (t) => {
  const f = await roundFixture(
    t,
    "codex",
    "repo-edu",
    false,
    null,
    false,
    "repo-edu",
    false,
    false,
    false,
  )
  await writeFile(
    join(f.activeRoot, "example.md"),
    `# Example plan\n\n## Implementation plan\n\n1. **Fixture step.** Hosted in Repo Edu.\n\n### Execution and audits\n\nAudit ranges: 1.\n`,
  )
  await commitFixture(
    f.planRoot,
    "example/ready: assign the coder\n\nCoder: codex gpt-5.6-sol xhigh",
  )
  f.phases.implement = {
    document: { text: "Which parser should the step use?" },
    stream: await phaseStream(
      "codex",
      {
        status: "needs-ruling",
        reason: null,
        closingNote: "A ruling is needed.",
      },
      "implementation-session",
    ),
    usage: {
      path: `${f.root}/rollout-implementation-session.jsonl`,
      text: await codexImplementerUsage(),
    },
  }
  await f.configure({ phases: f.phases })
  const rulings: unknown[] = []
  await runCommand(["implement", "example"], f.runtime, {
    ...f.options,
    awaitAnswer: async (ruling) => {
      rulings.push(ruling)
      return null
    },
  })
  assert.equal(rulings.length, 1)
  assert.deepEqual(
    {
      ...(rulings[0] as Record<string, unknown>),
      ruling: undefined,
      title: undefined,
    },
    {
      target: "example",
      title: undefined,
      ruling: undefined,
      reports: [],
      fixerSide: null,
      questions: [],
      panel: [],
    },
  )
  assert.match(
    f.visible.join("\n"),
    /Your ruling is needed: Implementation of example\.md, step 1/,
  )
})
