import { fileURLToPath } from "node:url"
import { Argument, Command, CommanderError } from "commander"
import { executionContext } from "./context.js"
import { recordContracts } from "./contract.js"
import { errorMessage } from "./feedback.js"
import { type Assistant, assistants } from "./selection.js"
import { createTerminal } from "./terminal.js"

const command = new Command("audit-round:contract")
  .description(
    "Record the runner's assistant contracts with trivial live shell probes.",
  )
  .addArgument(
    new Argument("[assistant]", "assistant to record")
      .choices([...assistants, "all"])
      .default("all"),
  )
  .exitOverride()
const terminal = createTerminal()
try {
  command.parse()
  await recordContracts(
    (command.args[0] as Assistant | "all") ?? "all",
    { ...(await executionContext()), cwd: process.cwd() },
    fileURLToPath(new URL("./__tests__/fixtures/", import.meta.url)),
    terminal,
  )
} catch (error) {
  if (error instanceof CommanderError) process.exitCode = error.exitCode
  else {
    process.stderr.write(`Contract check failed: ${errorMessage(error)}\n`)
    process.exitCode = 1
  }
} finally {
  terminal.clear()
}
