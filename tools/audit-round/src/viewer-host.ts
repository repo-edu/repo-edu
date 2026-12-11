import { join } from "node:path"
import { resolveCacheRoot } from "./startup.js"

/**
 * Resolve the shared `audit-round` cache root that holds `viewer.sock`,
 * per-run event logs and `rulings/`.
 */
export function resolveViewerCacheRoot(
  cacheRoot?: string,
  env?: Readonly<Record<string, string | undefined>>,
): string {
  const definedEnv =
    env === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(env).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        )
  return resolveCacheRoot({ cwd: "", env: definedEnv }, cacheRoot)
}

/** Local Unix domain socket where the standing viewer server listens. */
export function viewerSocketPath(cacheRoot: string): string {
  return join(cacheRoot, "viewer.sock")
}
