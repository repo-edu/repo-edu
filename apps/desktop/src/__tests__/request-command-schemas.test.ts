import assert from "node:assert/strict"
import { it } from "node:test"
import {
  type ExclusiveCommandId,
  exclusiveCommandDeclarations,
} from "@repo-edu/application-contract"
import { workflowInputs } from "../../../../packages/application-contract/src/__tests__/workflow-input-fixtures"
import { commandPayloadSchemas } from "../request-command-schemas"
import { createRequestMessageParser } from "../request-port-protocol"
import { input, settlement } from "./request-port-harness"

it("validates command-specific result and input payloads", () => {
  const parse = createRequestMessageParser<unknown, unknown, unknown, unknown>(
    commandPayloadSchemas("userFile.exportPreview"),
  )
  assert.deepEqual(parse({ type: "input", input }), { type: "input", input })
  assert.deepEqual(parse({ type: "settlement", settlement }), {
    type: "settlement",
    settlement,
  })
  assert.throws(() =>
    parse({ type: "input", input: { ...input, workflowId: "repo.clone" } }),
  )
  assert.throws(() =>
    parse({
      type: "settlement",
      settlement: {
        ...settlement,
        outcome: { disposition: "uncertain", message: "unknown" },
      },
    }),
  )
  assert.throws(() =>
    parse({ type: "output", output: { channel: "info", message: 42 } }),
  )
})

it("validates the prepared input of every declared exclusive command", () => {
  for (const command of Object.keys(
    exclusiveCommandDeclarations,
  ) as ExclusiveCommandId[]) {
    const prepared = structuredClone(workflowInputs[command])
    const operation = {
      workflowId: command,
      input: prepared,
      settlementInput:
        command === "examination.archive.import"
          ? {
              summaries: workflowInputs["examination.lookupQuestionSummaries"],
              questions: [workflowInputs["examination.lookupQuestions"]],
            }
          : undefined,
    }
    const parse = createRequestMessageParser<
      unknown,
      unknown,
      unknown,
      unknown
    >(commandPayloadSchemas(command))
    assert.equal(parse({ type: "input", input: operation }).type, "input")
    assert.throws(() =>
      parse({ type: "input", input: { ...operation, input: null } }),
    )
  }
})
