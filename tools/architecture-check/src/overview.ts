import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

import { buildAreaStructureAggregate } from "./overview-aggregate.js"
import { serveAreaOverviewOnce } from "./overview-delivery.js"
import {
  createReconciliationFreshnessClaim,
  readLocalGitStamp,
} from "./overview-freshness.js"
import {
  type AreaOverviewReport,
  renderAreaOverviewHtml,
} from "./overview-html.js"
import { ROOT } from "./repo-paths.js"

export type AreaOverviewOptions = {
  readonly includeTests: boolean
}

export const AREA_OVERVIEW_USAGE = `Usage: pnpm area-view [--no-tests]

Opens the area overview in the browser.

  --no-tests  Leave test code out of every number and list on the page
  -h, --help  Show this text`

// Returns "help" when the caller asked for the usage text.
export function readAreaOverviewOptions(
  args: readonly string[],
): AreaOverviewOptions | "help" {
  const { values } = parseArgs({
    args: [...args],
    options: {
      "no-tests": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })
  if (values.help) return "help"
  return { includeTests: !values["no-tests"] }
}

function readAreaOverviewOptionsOrExplain(
  args: readonly string[],
): AreaOverviewOptions | undefined {
  try {
    const options = readAreaOverviewOptions(args)
    if (options !== "help") return options
    console.log(AREA_OVERVIEW_USAGE)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    console.error(AREA_OVERVIEW_USAGE)
    process.exitCode = 1
  }
  return undefined
}

export function buildAreaOverviewReport(
  root = ROOT,
  options: AreaOverviewOptions = { includeTests: true },
): AreaOverviewReport {
  const structure = buildAreaStructureAggregate(root, options)
  return {
    generatedAt: new Date(),
    structure,
    freshness: createReconciliationFreshnessClaim(structure.reconciliation),
    localStamp: readLocalGitStamp(root),
  }
}

async function main(): Promise<void> {
  const options = readAreaOverviewOptionsOrExplain(process.argv.slice(2))
  if (!options) return

  const report = buildAreaOverviewReport(ROOT, options)
  const html = renderAreaOverviewHtml(report)
  const served = await serveAreaOverviewOnce(html)
  console.log(`Area overview opened at ${served.url}`)
}

function isMainModule(
  moduleUrl: string,
  argvPath: string | undefined,
): boolean {
  return argvPath !== undefined && moduleUrl === pathToFileURL(argvPath).href
}

if (isMainModule(import.meta.url, process.argv[1])) {
  void main()
}
