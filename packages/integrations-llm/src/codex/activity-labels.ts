import type { ThreadItem } from "@openai/codex-sdk"

export function codexActivityLabel(
  item: ThreadItem,
  phase: "started" | "updated" | "completed",
): string | null {
  switch (item.type) {
    case "reasoning":
      return phase === "completed"
        ? "Codex finished reasoning."
        : "Codex is reasoning."
    case "agent_message":
      return "Codex is writing a response."
    case "command_execution":
      return codexCommandActivityLabel(item.command, item.status)
    case "mcp_tool_call":
      return codexToolActivityLabel(item.server, item.tool, item.status)
    case "web_search":
      return phase === "completed"
        ? `Codex finished web search: ${shortActivityText(item.query)}`
        : `Codex is searching the web: ${shortActivityText(item.query)}`
    case "file_change":
      return item.status === "completed"
        ? "Codex applied file changes."
        : "Codex file changes failed."
    case "todo_list": {
      const activeTodo = item.items.find((todo) => !todo.completed)
      return activeTodo
        ? `Codex is planning: ${shortActivityText(activeTodo.text)}`
        : "Codex updated its task list."
    }
    case "error":
      return "Codex reported an error."
  }
  return null
}

function codexCommandActivityLabel(
  command: string,
  status: "in_progress" | "completed" | "failed",
): string {
  const formatted = shortActivityText(unwrapShellCommand(command).trim())
  if (status === "completed") return `Codex finished: ${formatted}`
  if (status === "failed") return `Codex command failed: ${formatted}`
  return `Codex is inspecting files: ${formatted}`
}

function codexToolActivityLabel(
  server: string,
  tool: string,
  status: "in_progress" | "completed" | "failed",
): string {
  const name = `${server}.${tool}`
  if (status === "completed") return `Codex finished tool: ${name}`
  if (status === "failed") return `Codex tool failed: ${name}`
  return `Codex is using tool: ${name}`
}

export function shortActivityText(text: string): string {
  const singleLine = text.replaceAll(/\s+/g, " ").trim()
  if (singleLine.length <= 96) return singleLine
  return `${singleLine.slice(0, 93)}...`
}

function unwrapShellCommand(command: string): string {
  const match = command.match(/^\/bin\/(?:zsh|bash|sh)\s+-lc\s+(.+)$/)
  if (!match) return command
  return stripOuterQuotes(match[1])
}

function stripOuterQuotes(value: string): string {
  if (value.length < 2) return value
  const first = value[0]
  const last = value[value.length - 1]
  if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
    return value.slice(1, -1).replaceAll(`\\${first}`, first)
  }
  return value
}
