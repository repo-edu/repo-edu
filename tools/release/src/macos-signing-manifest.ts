import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname } from "node:path"

export type MacosSigningOutputs = {
  readonly CSC_KEYCHAIN: string
  readonly CSC_NAME: string
  readonly MACOS_SIGNING_IDENTITY: string
  readonly APPLE_API_KEY: string
  readonly APPLE_API_KEY_ID: string
  readonly APPLE_API_ISSUER: string
}

export type MacosSigningSessionResource =
  | {
      readonly type: "temporary-directory"
      readonly path: string
    }
  | {
      readonly type: "certificate"
      readonly path: string
    }
  | {
      readonly type: "apple-api-key"
      readonly path: string
    }
  | {
      readonly type: "keychain"
      readonly path: string
    }
  | {
      readonly type: "notarytool-profile"
      readonly keychainPath: string
      readonly name: string
    }

export type MacosSigningSessionManifest = {
  readonly version: 1
  readonly resources: readonly MacosSigningSessionResource[]
  readonly initialUserKeychains?: readonly string[]
  readonly outputs?: MacosSigningOutputs
}

const manifestVersion = 1
export const githubActionOutputKeys = [
  "CSC_KEYCHAIN",
  "CSC_NAME",
  "MACOS_SIGNING_IDENTITY",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_API_ISSUER",
] as const

export async function readMacosSigningSessionManifest(
  manifestPath: string,
): Promise<MacosSigningSessionManifest | null> {
  let contents: string
  try {
    contents = await readFile(manifestPath, "utf8")
  } catch (error) {
    if (isNodeErrorCode(error, "ENOENT")) {
      return null
    }
    throw error
  }

  if (contents.trim().length === 0) {
    return null
  }

  try {
    return normalizeSessionManifest(JSON.parse(contents))
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null
    }
    throw error
  }
}

export function emptySessionManifest(): MacosSigningSessionManifest {
  return {
    version: manifestVersion,
    resources: [],
  }
}

export async function appendSessionResource(
  manifestPath: string,
  resource: MacosSigningSessionResource,
): Promise<void> {
  await updateSessionManifest(manifestPath, (manifest) => ({
    ...manifest,
    resources: [...manifest.resources, resource],
  }))
}

export async function updateSessionManifest(
  manifestPath: string,
  update: (
    manifest: MacosSigningSessionManifest,
  ) => MacosSigningSessionManifest,
): Promise<void> {
  const current =
    (await readMacosSigningSessionManifest(manifestPath)) ??
    emptySessionManifest()
  await writeSessionManifest(manifestPath, update(current))
}

export async function writeSessionManifest(
  manifestPath: string,
  manifest: MacosSigningSessionManifest,
): Promise<void> {
  await mkdir(dirname(manifestPath), { recursive: true })
  const temporaryPath = `${manifestPath}.${randomUUID()}.tmp`
  try {
    await writeFile(
      temporaryPath,
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    )
    await rename(temporaryPath, manifestPath)
  } catch (error) {
    await rm(temporaryPath, { force: true })
    throw error
  }
}

function normalizeSessionManifest(value: unknown): MacosSigningSessionManifest {
  if (!isRecord(value)) {
    return emptySessionManifest()
  }

  const resources = Array.isArray(value.resources)
    ? value.resources.flatMap((resource) => {
        const normalized = normalizeSessionResource(resource)
        return normalized ? [normalized] : []
      })
    : []
  const initialUserKeychains = Array.isArray(value.initialUserKeychains)
    ? value.initialUserKeychains.filter(
        (keychain): keychain is string => typeof keychain === "string",
      )
    : undefined
  const outputs = normalizeOutputs(value.outputs)

  return {
    version: manifestVersion,
    resources,
    ...(initialUserKeychains ? { initialUserKeychains } : {}),
    ...(outputs ? { outputs } : {}),
  }
}

function normalizeSessionResource(
  value: unknown,
): MacosSigningSessionResource | null {
  if (!isRecord(value) || typeof value.type !== "string") {
    return null
  }

  if (
    (value.type === "temporary-directory" ||
      value.type === "certificate" ||
      value.type === "apple-api-key" ||
      value.type === "keychain") &&
    typeof value.path === "string"
  ) {
    return {
      type: value.type,
      path: value.path,
    }
  }

  if (
    value.type === "notarytool-profile" &&
    typeof value.keychainPath === "string" &&
    typeof value.name === "string"
  ) {
    return {
      type: "notarytool-profile",
      keychainPath: value.keychainPath,
      name: value.name,
    }
  }

  return null
}

function normalizeOutputs(value: unknown): MacosSigningOutputs | undefined {
  if (!isRecord(value) || !isMacosSigningOutputs(value)) {
    return undefined
  }

  return value
}

function isMacosSigningOutputs(
  value: Record<string, unknown>,
): value is MacosSigningOutputs {
  for (const key of githubActionOutputKeys) {
    if (typeof value[key] !== "string") {
      return false
    }
  }
  return true
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

export function isNodeErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === code
  )
}
