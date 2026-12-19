import type { OperationResult } from "./use-repo-operations.js"

export function formatOperationResult(result: OperationResult): string {
  const time = new Date(result.result.completedAt).toLocaleTimeString()
  if (result.operation === "update") {
    const { prsCreated, prsSkipped, prsFailed } = result.result
    const prs = `${prsCreated} pull request${prsCreated === 1 ? "" : "s"}`
    return `${prs} created (${prsSkipped} skipped, ${prsFailed} failed) at ${time}.`
  }
  if (result.operation === "create") {
    const { repositoriesCreated, repositoriesAdopted, repositoriesFailed } =
      result.result
    if (repositoriesAdopted > 0) {
      return `${repositoriesCreated} created, ${repositoriesAdopted} adopted (${repositoriesFailed} failed) at ${time}.`
    }
    const noun = `repositor${repositoriesCreated === 1 ? "y" : "ies"}`
    return `${repositoriesCreated} ${noun} created (${repositoriesFailed} failed) at ${time}.`
  }
  const { repositoriesCloned, repositoriesFailed } = result.result
  const noun = `repositor${repositoriesCloned === 1 ? "y" : "ies"}`
  return `${repositoriesCloned} ${noun} cloned (${repositoriesFailed} failed) at ${time}.`
}
