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

export function readAreaOverviewOptions(
  args: readonly string[],
): AreaOverviewOptions {
  const { values } = parseArgs({
    args: [...args],
    options: { "no-tests": { type: "boolean", default: false } },
  })
  return { includeTests: !values["no-tests"] }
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
  const report = buildAreaOverviewReport(
    ROOT,
    readAreaOverviewOptions(process.argv.slice(2)),
  )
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
