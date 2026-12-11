import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { build, type InlineConfig } from "vite"

const serverDir = dirname(fileURLToPath(import.meta.url))
export const defaultPackageRoot = resolve(serverDir, "../..")

export function defaultClientOutDir(packageRoot = defaultPackageRoot): string {
  return resolve(packageRoot, "dist/client")
}

export function createClientViteConfig(
  packageRoot = defaultPackageRoot,
  outDir = defaultClientOutDir(packageRoot),
): InlineConfig {
  return {
    root: packageRoot,
    configFile: false,
    logLevel: "warn",
    plugins: [react(), tailwindcss()],
    resolve: {
      tsconfigPaths: true,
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
