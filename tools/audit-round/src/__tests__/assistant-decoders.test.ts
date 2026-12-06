import assert from "node:assert/strict"
import { test } from "node:test"
import { decodeClaude } from "../claude.js"
import { decodeCodex } from "../codex.js"

test("unrelated events are ignored while malformed consumed fields fail", () => {
  for (const decode of [decodeClaude, decodeCodex])
    assert.deepEqual(decode({ type: "unrelated-event", data: null }), [])
  assert.throws(() =>
    decodeClaude({
      type: "assistant",
      message: { content: [], usage: { input_tokens: -1 } },
    }),
  )
  assert.throws(() =>
    decodeClaude({ type: "result", is_error: false, subtype: "success" }),
  )
  assert.throws(() =>
    decodeCodex({
      type: "item.started",
      item: { type: "command_execution", command: 42 },
    }),
  )
  assert.deepEqual(
    decodeClaude({
      type: "result",
      parent_tool_use_id: "child",
      is_error: false,
    }),
    [],
  )
})

test("a Claude error result names its cause ahead of its text", () => {
  const answer = { status: "finished", reason: null }
  assert.throws(
    () =>
      decodeClaude({
        type: "result",
        is_error: true,
        num_turns: 3,
        subtype: "success",
        stop_reason: "tool_use",
        terminal_reason: "completed",
        api_error_status: null,
        result: JSON.stringify(answer),
        structured_output: answer,
      }),
    {
      message: `Claude marked the turn's result as an error (subtype success, stop reason tool_use, terminal reason completed): ${JSON.stringify(answer)}`,
    },
  )
  assert.throws(
    () =>
      decodeClaude({
        type: "result",
        is_error: true,
        num_turns: 1,
        subtype: "error_during_execution",
        stop_reason: null,
        api_error_status: 529,
        api_error: "server_error",
        errors: ["first", "second"],
      }),
    {
      message:
        "Claude marked the turn's result as an error (subtype error_during_execution, API error status 529, API error server_error): first; second",
    },
  )
  assert.throws(
    () =>
      decodeClaude({
        type: "result",
        is_error: true,
        num_turns: 0,
        subtype: "error_max_turns",
      }),
    {
      message:
        "Claude marked the turn's result as an error (subtype error_max_turns)",
    },
  )
})

test("a Codex error event is a notice that becomes a diagnostic", () => {
  const message =
    "Reconnecting... 2/5 (Selected model is at capacity. Please try a different model.)"
  assert.deepEqual(decodeCodex({ type: "error", message }), [
    { type: "diagnostic", text: message },
  ])
})

test("Codex completion does not depend on unused usage fields", () => {
  for (const record of [
    { type: "turn.completed" },
    { type: "turn.completed", usage: { input_tokens: "100" } },
  ])
    assert.deepEqual(decodeCodex(record), [{ type: "complete" }])
})
