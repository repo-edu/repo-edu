import assert from "node:assert/strict"
import { test } from "node:test"
import {
  listenForRuling,
  rulingSocketPath,
  waitingRun,
} from "../ruling-socket.js"
import {
  admitAnswer,
  answerFormText,
  type RulingQuestion,
  rulingAnswerText,
  rulingQuestionSchema,
  waitingRulingText,
} from "../ruling-wait.js"
import { shortCacheRoot as cacheRoot, socketRequirement } from "./helpers.js"
import { exists, send, waiting } from "./ruling-wait-fixture.js"

/** Questions that ask only for winners, on the given findings. */
const winners = (...findings: number[]): RulingQuestion[] =>
  findings.map((finding) => ({ finding, needs: "winner" }))

test("a complete answer is accepted, keeps winners apart from choices and ends the wait", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await cacheRoot(t)
  const wait = await listenForRuling({
    cacheRoot: cache,
    ruling: waiting("example"),
  })
  const { ruling } = await waitingRun(cache, undefined)
  assert.deepEqual(ruling, waiting("example"))
  const sent = await send(cache, "example", {
    rulings: [
      {
        finding: 1,
        winner: ["abh"],
        reason: "  The vet read the contract.  ",
        choice: " Keep the field.\nDrop the test. ",
      },
      { finding: 2, choice: "Take the smaller rule." },
    ],
    reply: "",
  })
  assert.equal(sent.accepted, true)
  assert.match(sent.text, /^Accepted: /)
  assert.deepEqual(await wait.answer, {
    rulings: [
      { finding: 1, winner: ["abh"], reason: "The vet read the contract." },
    ],
    choices: [
      { finding: 1, choice: "Keep the field.\nDrop the test." },
      { finding: 2, choice: "Take the smaller rule." },
    ],
    reply: "",
  })
  // Closing the server removes its file, so no command finds the run again.
  assert.equal(await exists(rulingSocketPath(cache, "example")), false)
  await assert.rejects(waitingRun(cache, "example"), {
    message: "No run waits for a ruling on example.",
  })
})

test("every winner word answers a finding that needs a winner", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await cacheRoot(t)
  const wait = await listenForRuling({
    cacheRoot: cache,
    ruling: waiting("example", winners(1, 2, 3)),
  })
  const sent = await send(cache, "example", {
    rulings: [
      { finding: 1, winner: "report", reason: "The finding stands." },
      { finding: 2, winner: "neither", reason: "A later commit resolved it." },
      { finding: 3, winner: ["abh", "oth"], reason: "Both vets were right." },
    ],
    reply: "",
  })
  assert.equal(sent.accepted, true)
  assert.deepEqual((await wait.answer)?.choices, [])
})

test("the notice names the round reports and what each finding needs", () => {
  const text = waitingRulingText(waiting("example"))
  assert.doesNotMatch(text, /^Ruling:/m)
  assert.match(
    text,
    /^Round reports:\n {2}\/active\/example-audit\.md\n {2}\/active\/example-vet\.abh\.md$/m,
  )
  assert.match(text, /^Findings that need a winner: 1$/m)
  assert.match(text, /^Findings that need a choice: 2$/m)
  assert.match(
    text,
    /^Winner words: report, neither or one or more of the vetter tags abh, oth$/m,
  )
  const worker = waitingRulingText(waiting("example", []))
  assert.match(worker, /^Ruling: \/active\/example-ruling\.md$/m)
  assert.doesNotMatch(worker, /^Round reports:|^Winner words:/m)
})

test("the answer form writes vetter tags as a list and an implementation ruling as its reply", () => {
  const form = answerFormText(waiting("example"))
  assert.match(
    form,
    /with report and neither as strings and vetter tags as a list, as \["abh"\]; add a choice when it also needs a choice or when the winning side leaves one open\. Give each finding that needs only a choice the choice alone\. The reply stays empty:$/m,
  )
  assert.match(form, /"rulings":\[\{"finding":1,"winner":"report"/)
  assert.match(form, /\{"finding":2,"choice":/)
  assert.match(
    answerFormText(waiting("example", [])),
    /This ruling asks about no finding, so its answer is the reply alone:$/m,
  )
})

test("a finding needing both winner and choice appears under both lines, shows both in its example and refuses missing parts", () => {
  const bothWaiting = waiting("example", [
    { finding: 1, needs: "winner-and-choice" },
    { finding: 2, needs: "choice" },
  ])
  const notice = waitingRulingText(bothWaiting)
  assert.match(notice, /^Findings that need a winner: 1$/m)
  assert.match(notice, /^Findings that need a choice: 1, 2$/m)
  assert.match(
    notice,
    /^Winner words: report, neither or one or more of the vetter tags abh, oth$/m,
  )

  const form = answerFormText(bothWaiting)
  assert.match(form, /add a choice when it also needs a choice/)
  assert.match(
    form,
    /Give each finding that needs only a choice the choice alone\./,
  )
  const exampleLine = form.split("\n").at(-1) ?? ""
  const example = JSON.parse(exampleLine) as {
    rulings: {
      finding: number
      winner?: string
      reason?: string
      choice?: string
    }[]
  }
  assert.equal(example.rulings[0]?.finding, 1)
  assert.equal(example.rulings[0]?.winner, "report")
  assert.ok(example.rulings[0]?.reason)
  assert.ok(example.rulings[0]?.choice)
  assert.equal(example.rulings[1]?.finding, 2)
  assert.equal(example.rulings[1]?.winner, undefined)
  assert.ok(example.rulings[1]?.choice)
  assert.ok("answer" in admitAnswer(bothWaiting, exampleLine))

  const missingChoice = admitAnswer(
    bothWaiting,
    JSON.stringify({
      rulings: [
        { finding: 1, winner: "report", reason: "Real fault." },
        { finding: 2, choice: "Drop it." },
      ],
      reply: "",
    }),
  )
  assert.deepEqual(missingChoice, {
    refusal: "Finding 1 also needs a choice.",
  })

  const missingBoth = admitAnswer(
    bothWaiting,
    JSON.stringify({
      rulings: [{ finding: 1 }, { finding: 2, choice: "Drop it." }],
      reply: "",
    }),
  )
  assert.deepEqual(missingBoth, {
    refusal:
      "Finding 1 needs a winner; use report, neither or one or more of the vetter tags abh, oth.\nFinding 1 also needs a choice.",
  })

  const omitted = admitAnswer(
    bothWaiting,
    JSON.stringify({
      rulings: [{ finding: 2, choice: "Drop it." }],
      reply: "",
    }),
  )
  assert.deepEqual(omitted, {
    refusal:
      "Finding 1 has no answer; use report, neither or one or more of the vetter tags abh, oth and give the user's choice.",
  })

  const accepted = admitAnswer(
    bothWaiting,
    JSON.stringify({
      rulings: [
        {
          finding: 1,
          winner: ["abh"],
          reason: "The vet read the contract.",
          choice: "Store as a seed.",
        },
        { finding: 2, choice: "Drop it." },
      ],
      reply: "",
    }),
  )
  assert.deepEqual(accepted, {
    answer: {
      rulings: [
        { finding: 1, winner: ["abh"], reason: "The vet read the contract." },
      ],
      choices: [
        { finding: 1, choice: "Store as a seed." },
        { finding: 2, choice: "Drop it." },
      ],
      reply: "",
    },
  })
})

test("an implementation ruling takes a free reply alone", {
  skip: socketRequirement,
}, async (t) => {
  const cache = await cacheRoot(t)
  const wait = await listenForRuling({
    cacheRoot: cache,
    ruling: waiting("example", []),
  })
  const sent = await send(cache, "example", {
    rulings: [],
    reply: "Use the existing parser.",
  })
  assert.equal(sent.accepted, true)
  assert.deepEqual(await wait.answer, {
    rulings: [],
    choices: [],
    reply: "Use the existing parser.",
  })
})

const winnerWords = "report, neither or one or more of the vetter tags abh, oth"

for (const { name, questions, answer, refusal } of [
  {
    name: "a finding that is not asked",
    questions: winners(1),
    answer: {
      rulings: [
        { finding: 1, winner: ["abh"], reason: "Fine." },
        { finding: 3, winner: ["abh"], reason: "Fine." },
      ],
      reply: "",
    },
    refusal: "Finding 3 is not asked.",
  },
  {
    name: "a finding answered twice",
    questions: winners(1),
    answer: {
      rulings: [
        { finding: 1, winner: ["abh"], reason: "Fine." },
        { finding: 1, winner: "report", reason: "Fine." },
      ],
      reply: "",
    },
    refusal: "Finding 1 is answered more than once.",
  },
  {
    name: "a finding without an answer",
    questions: winners(1, 2),
    answer: {
      rulings: [{ finding: 1, winner: ["abh"], reason: "Fine." }],
      reply: "",
    },
    refusal: `Finding 2 has no answer; use ${winnerWords}.`,
  },
  {
    name: "a choice in place of a winner",
    questions: winners(1),
    answer: { rulings: [{ finding: 1, choice: "Keep it." }], reply: "" },
    refusal: `Finding 1 needs a winner; use ${winnerWords}.`,
  },
  {
    name: "a winner on a finding that needs a choice",
    questions: [{ finding: 1, needs: "choice" }],
    answer: {
      rulings: [{ finding: 1, winner: "report", reason: "Fine." }],
      reply: "",
    },
    refusal:
      "Finding 1 needs a choice, which names no winner and takes no reason.",
  },
  {
    name: "an empty choice",
    questions: [{ finding: 1, needs: "choice" }],
    answer: { rulings: [{ finding: 1, choice: " " }], reply: "" },
    refusal: "Finding 1 has an empty choice.",
  },
  {
    name: "a finding that needs a choice without one",
    questions: [{ finding: 1, needs: "choice" }],
    answer: { rulings: [{ finding: 1 }], reply: "" },
    refusal: "Finding 1 needs a choice.",
  },
  {
    name: "a vetter tag outside the round's panel",
    questions: winners(1),
    answer: {
      rulings: [{ finding: 1, winner: ["abh", "atx"], reason: "Fine." }],
      reply: "",
    },
    refusal: `Finding 1 names atx, which is no vetter of this round; use ${winnerWords}.`,
  },
  {
    name: "a winner without a reason",
    questions: winners(1),
    answer: { rulings: [{ finding: 1, winner: ["abh"] }], reply: "" },
    refusal: "Finding 1 needs a one-line reason for its winner.",
  },
  {
    name: "a reason over two lines",
    questions: winners(1),
    answer: {
      rulings: [
        {
          finding: 1,
          winner: "report",
          reason:
            "Decision 4 and its old reason must be named in the\nBaseline.",
        },
      ],
      reply: "",
    },
    refusal: "Finding 1 needs its reason on one line.",
  },
  {
    name: "a reply before the fix",
    questions: winners(1),
    answer: {
      rulings: [{ finding: 1, winner: "report", reason: "Fine." }],
      reply: "Explain finding 1.",
    },
    refusal:
      "The reply must be empty, because no session reads it before the fix; put the user's words in a finding's reason or choice.",
  },
  {
    name: "an implementation ruling without a reply",
    questions: [],
    answer: { rulings: [], reply: "" },
    refusal:
      "The reply is empty; this ruling asks about no finding, so its answer is the reply.",
  },
  {
    name: "the removed word that left a finding open",
    questions: winners(1),
    answer: { rulings: [{ finding: 1, winner: "not yet" }], reply: "" },
    refusal: "The answer does not have the answer form:",
  },
  {
    name: "the single vetter's old winner word",
    questions: winners(1),
    answer: {
      rulings: [{ finding: 1, winner: "auditor", reason: "Fine." }],
      reply: "",
    },
    refusal: "The answer does not have the answer form:",
  },
  {
    name: "a winner without a choice when both are required",
    questions: [{ finding: 1, needs: "winner-and-choice" }],
    answer: {
      rulings: [{ finding: 1, winner: "report", reason: "Fine." }],
      reply: "",
    },
    refusal: "Finding 1 also needs a choice.",
  },
  {
    name: "an omitted finding needing both winner and choice",
    questions: [
      { finding: 1, needs: "winner" },
      { finding: 2, needs: "winner-and-choice" },
    ],
    answer: {
      rulings: [{ finding: 1, winner: ["abh"], reason: "Fine." }],
      reply: "",
    },
    refusal: `Finding 2 has no answer; use ${winnerWords} and give the user's choice.`,
  },
  {
    name: "a choice in place of a winner when both are required",
    questions: [{ finding: 1, needs: "winner-and-choice" }],
    answer: {
      rulings: [{ finding: 1, choice: "Store as a seed." }],
      reply: "",
    },
    refusal: `Finding 1 needs a winner; use ${winnerWords}.`,
  },
  {
    name: "a document that is not JSON",
    questions: winners(1),
    answer: "auditor — the finding stands",
    refusal: "The answer is not JSON:",
  },
] as const satisfies readonly {
  name: string
  questions: readonly RulingQuestion[]
  answer: unknown
  refusal: string
}[]) {
  test(`the waiting run refuses ${name} and keeps waiting`, {
    skip: socketRequirement,
  }, async (t) => {
    const cache = await cacheRoot(t)
    const wait = await listenForRuling({
      cacheRoot: cache,
      ruling: waiting("example", questions),
    })
    const refused = await send(cache, "example", answer)
    assert.equal(refused.accepted, false)
    assert.ok(
      refused.text.startsWith(`Refused: ${refusal}`),
      `${refused.text} should start with ${refusal}`,
    )
    // A refusal leaves the run waiting for a complete answer.
    const accepted = await send(cache, "example", {
      rulings: questions.map(({ finding, needs }) =>
        needs === "winner"
          ? { finding, winner: ["abh"], reason: "The vet read the contract." }
          : needs === "winner-and-choice"
            ? {
                finding,
                winner: ["abh"],
                reason: "The vet read the contract.",
                choice: "Keep it.",
              }
            : { finding, choice: "Keep it." },
      ),
      reply: questions.length === 0 ? "Go on." : "",
    })
    assert.equal(accepted.accepted, true)
    assert.notEqual(await wait.answer, null)
  })
}

test("per-finding winner questions validate source and panel, print winner words per finding and enforce each finding's own panel", () => {
  assert.ok(
    rulingQuestionSchema.safeParse({
      finding: 1,
      source: { auditor: 1, finding: 2 },
      needs: "winner",
      panel: ["obx"],
    }).success,
  )
  assert.equal(
    rulingQuestionSchema.safeParse({
      finding: 1,
      source: { auditor: 1, finding: 2 },
      needs: "winner-and-choice",
      panel: ["obx"],
    }).success,
    false,
  )
  assert.equal(
    rulingQuestionSchema.safeParse({
      finding: 1,
      needs: "choice",
      panel: ["obx"],
    }).success,
    false,
  )

  const splitWaiting = {
    ...waiting("example", [
      {
        finding: 1,
        source: { auditor: 1, finding: 2 },
        needs: "winner",
        panel: ["obx"],
      },
      {
        finding: 1,
        source: { auditor: 2, finding: 1 },
        needs: "winner",
        panel: ["abx"],
      },
      { finding: 1, needs: "choice" },
      { finding: 2, needs: "winner", panel: ["obx"] },
    ]),
    panel: ["obx", "abx"],
  }

  const notice = waitingRulingText(splitWaiting)
  assert.match(
    notice,
    /^Findings that need a winner: 1 \(auditor 1 finding 2\), 1 \(auditor 2 finding 1\), 2$/m,
  )
  assert.match(notice, /^Findings that need a choice: 1$/m)
  assert.match(
    notice,
    /^Winner words per finding:\n {2}Finding 1 \(auditor 1 finding 2\): report, neither or one or more of the vetter tags obx\n {2}Finding 1 \(auditor 2 finding 1\): report, neither or one or more of the vetter tags abx\n {2}Finding 2: report, neither or one or more of the vetter tags obx$/m,
  )

  const form = answerFormText(splitWaiting)
  assert.match(
    form,
    /Keep each source object as shown and use that finding's own winner words\./,
  )
  const exampleJson = form.split("\n").at(-1) ?? ""
  assert.ok("answer" in admitAnswer(splitWaiting, exampleJson))

  // A tag from another slot's panel (even though present in waiting.panel) is refused on that finding.
  const wrongPanel = admitAnswer(
    splitWaiting,
    JSON.stringify({
      rulings: [
        {
          finding: 1,
          source: { auditor: 1, finding: 2 },
          winner: ["abx"],
          reason: "Wrong slot's vetter.",
        },
        {
          finding: 1,
          source: { auditor: 2, finding: 1 },
          winner: ["obx"],
          reason: "Wrong slot's vetter.",
        },
        { finding: 1, choice: "Apply the direct fix." },
        { finding: 2, winner: ["abx"], reason: "Wrong solo slot vetter." },
      ],
      reply: "",
    }),
  )
  assert.deepEqual(wrongPanel, {
    refusal: [
      "Finding 1 (auditor 1 finding 2) names abx, which is no vetter of this finding's panel; use report, neither or one or more of the vetter tags obx.",
      "Finding 1 (auditor 2 finding 1) names obx, which is no vetter of this finding's panel; use report, neither or one or more of the vetter tags abx.",
      "Finding 2 names abx, which is no vetter of this finding's panel; use report, neither or one or more of the vetter tags obx.",
    ].join("\n"),
  })

  // Putting a choice on a source entry when the merged entry already asks for its choice separately is refused.
  const duplicateChoice = admitAnswer(
    splitWaiting,
    JSON.stringify({
      rulings: [
        {
          finding: 1,
          source: { auditor: 1, finding: 2 },
          winner: ["obx"],
          reason: "Vetter obx was right.",
          choice: "Duplicate choice.",
        },
        {
          finding: 1,
          source: { auditor: 2, finding: 1 },
          winner: ["abx"],
          reason: "Vetter abx was right.",
        },
        { finding: 1, choice: "Apply the direct fix." },
        { finding: 2, winner: ["obx"], reason: "Vetter obx was right." },
      ],
      reply: "",
    }),
  )
  assert.deepEqual(duplicateChoice, {
    refusal:
      "Finding 1 (auditor 1 finding 2) already asks for its choice separately; put the choice on finding 1 without a source.",
  })

  // Valid per-finding winners with each finding's own panel tags are admitted with their source preserved.
  const admitted = admitAnswer(
    splitWaiting,
    JSON.stringify({
      rulings: [
        {
          finding: 1,
          source: { auditor: 1, finding: 2 },
          winner: ["obx"],
          reason: "Codex vetter caught the bug.",
        },
        {
          finding: 1,
          source: { auditor: 2, finding: 1 },
          winner: ["abx"],
          reason: "Claude vetter caught the bug.",
        },
        { finding: 1, choice: "Apply the direct fix." },
        { finding: 2, winner: ["obx"], reason: "Codex vetter stands." },
      ],
      reply: "",
    }),
  )
  assert.ok("answer" in admitted)
  assert.deepEqual(admitted.answer, {
    rulings: [
      {
        finding: 1,
        source: { auditor: 1, finding: 2 },
        winner: ["obx"],
        reason: "Codex vetter caught the bug.",
      },
      {
        finding: 1,
        source: { auditor: 2, finding: 1 },
        winner: ["abx"],
        reason: "Claude vetter caught the bug.",
      },
      {
        finding: 2,
        winner: ["obx"],
        reason: "Codex vetter stands.",
      },
    ],
    choices: [{ finding: 1, choice: "Apply the direct fix." }],
    reply: "",
  })
  assert.equal(
    rulingAnswerText(admitted.answer),
    [
      "Finding 1 (auditor 1 finding 2) winner: obx. Codex vetter caught the bug.",
      "Finding 1 (auditor 2 finding 1) winner: abx. Claude vetter caught the bug.",
      "Finding 2 winner: obx. Codex vetter stands.",
      "Finding 1 choice: Apply the direct fix.",
    ].join("\n"),
  )

  // When no separate choice question exists, one optional choice on a source entry is allowed, while two are refused.
  const optionalChoiceWaiting = {
    ...waiting("example", [
      {
        finding: 1,
        source: { auditor: 1, finding: 1 },
        needs: "winner",
        panel: ["obx"],
      },
      {
        finding: 1,
        source: { auditor: 2, finding: 1 },
        needs: "winner",
        panel: ["abx"],
      },
    ]),
    panel: ["obx", "abx"],
  }
  const oneChoice = admitAnswer(
    optionalChoiceWaiting,
    JSON.stringify({
      rulings: [
        {
          finding: 1,
          source: { auditor: 1, finding: 1 },
          winner: ["obx"],
          reason: "Vetter obx right.",
          choice: "Store as a seed.",
        },
        {
          finding: 1,
          source: { auditor: 2, finding: 1 },
          winner: "report",
          reason: "Report 2 stands.",
        },
      ],
      reply: "",
    }),
  )
  assert.ok("answer" in oneChoice)
  assert.deepEqual(oneChoice.answer.choices, [
    { finding: 1, choice: "Store as a seed." },
  ])
  const twoChoices = admitAnswer(
    optionalChoiceWaiting,
    JSON.stringify({
      rulings: [
        {
          finding: 1,
          source: { auditor: 1, finding: 1 },
          winner: ["obx"],
          reason: "Vetter obx right.",
          choice: "First choice.",
        },
        {
          finding: 1,
          source: { auditor: 2, finding: 1 },
          winner: "report",
          reason: "Report 2 stands.",
          choice: "Second choice.",
        },
      ],
      reply: "",
    }),
  )
  assert.deepEqual(twoChoices, {
    refusal: "Finding 1 has more than one choice.",
  })
})
