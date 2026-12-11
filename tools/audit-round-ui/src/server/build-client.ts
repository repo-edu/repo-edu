import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { type Alias, build, type InlineConfig } from "vite"

type TsConfigPaths = Record<string, readonly string[]>

const serverDir = dirname(fileURLToPath(import.meta.url))
export const defaultPackageRoot = resolve(serverDir, "../..")

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function buildWorkspaceAliases(repoRoot: string): Alias[] {
  const tsconfigPath = resolve(repoRoot, "tsconfig.base.json")
  const tsconfig = JSON.parse(readFileSync(tsconfigPath, "utf8")) as {
    readonly compilerOptions?: { readonly paths?: TsConfigPaths }
  }
  const paths = tsconfig.compilerOptions?.paths ?? {}

  return Object.entries(paths).flatMap(([find, targets]): Alias[] => {
    const target = targets[0]
    if (!target) return []
    const normalizedTarget = target.startsWith("./") ? target.slice(2) : target
    if (find.includes("*")) {
      return [
        {
          find: new RegExp(`^${escapeRegex(find).replace("\\*", "(.+)")}$`),
          replacement: resolve(repoRoot, normalizedTarget.replace("*", "$1")),
        },
      ]
    }
    return [
      {
        find: new RegExp(`^${escapeRegex(find)}$`),
        replacement: resolve(repoRoot, normalizedTarget),
      },
    ]
  })
}

export function defaultClientOutDir(packageRoot = defaultPackageRoot): string {
  return resolve(packageRoot, "dist/client")
}

export function createClientViteConfig(
  packageRoot = defaultPackageRoot,
  outDir = defaultClientOutDir(packageRoot),
): InlineConfig {
  const repoRoot = resolve(packageRoot, "../..")
  return {
    root: packageRoot,
    configFile: false,
    logLevel: "warn",
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: buildWorkspaceAliases(repoRoot),
    },
    build: {
      outDir,
      emptyOutDir: true,
      chunkSizeWarningLimit: 1024,
      rollupOptions: {
        input: resolve(packageRoot, "index.html"),
      },
    },
  }
}

/**
 * Build the React + Tailwind viewer bundle into `tools/audit-round-ui/dist/client`
 * via Vite's programmatic `build()` API and return the output directory path.
 */
export async function buildClientAssets(
  packageRoot = defaultPackageRoot,
  outDir = defaultClientOutDir(packageRoot),
): Promise<string> {
  await build(createClientViteConfig(packageRoot, outDir))
  return outDir
}
