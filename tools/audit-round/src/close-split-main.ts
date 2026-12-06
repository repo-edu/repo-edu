import { Command } from "commander"
import { planBlockedSplits, recordResolvedSplit } from "./close-split.js"
import { executionContext } from "./context.js"
import { errorMessage } from "./feedback.js"

const command = new Command("audit-round:close-split").description(
  "Record a shipped plan's decision to keep a source file whole.",
)
command
  .command("list")
  .description("Show the plan-blocked split records a close would receive.")
  .action(async () => {
    console.log(
      JSON.stringify(
        await planBlockedSplits(await executionContext()),
        null,
        2,
      ),
    )
  })
command
  .command("fine <source> <key> <reason>")
  .description(
    "Settle the reviewed blocker. Cite the plan and landed change in the reason.",
  )
  .action(async (source: string, key: string, reason: string) => {
    console.log(
      await recordResolvedSplit(await executionContext(), source, key, reason),
    )
  })
try {
  await command.parseAsync()
} catch (error) {
  process.stderr.write(`close-split: ${errorMessage(error)}\n`)
  process.exitCode = 1
}
