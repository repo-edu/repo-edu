import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach } from "node:test"
import { fileURLToPath } from "node:url"
import { resolveWindowsChildProcessLifetimeLauncherEntryUrl } from "../windows-child-lifetime.js"

export const fixturePath = fileURLToPath(
  new URL("./fixtures/child-process-tree.cjs", import.meta.url),
)
export const windowsLauncherEntryPath = fileURLToPath(
  resolveWindowsChildProcessLifetimeLauncherEntryUrl(),
)
const temporaryRoots = new Set<string>()

function delay(durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, durationMs)
  })
}

export async function valueWithin<T>(
  promise: Promise<T>,
  durationMs: number,
): Promise<T> {
  let timeout: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          reject(new Error("Pending child-process shutdown timed out."))
        }, durationMs)
      }),
    ])
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout)
    }
  }
}

export async function markerPath(name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "repo-edu-containment-"))
  temporaryRoots.add(root)
  return join(root, name)
}

export async function readMarker(path: string): Promise<string> {
  return await readFile(path, "utf8")
}

export async function waitForMarker(
  path: string,
  pattern: RegExp,
): Promise<string> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const content = await readFile(path, "utf8").catch(() => "")
    if (pattern.test(content)) {
      return content
    }
    await delay(20)
  }
  throw new Error(`Timed out waiting for marker ${pattern}.`)
}

export async function assertMarkerStable(path: string): Promise<void> {
  const content = await readMarker(path)
  await delay(120)
  assert.equal(await readMarker(path), content)
}

afterEach(async () => {
  await Promise.all(
    [...temporaryRoots].map(async (root) => {
      await rm(root, { force: true, recursive: true })
    }),
  )
  temporaryRoots.clear()
})
