import { randomUUID } from "node:crypto"
import { access, appendFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  decodeCertificateInput,
  decodeRawBase64Secret,
  type ProcessEnvironment,
  readMacosSigningInputs,
} from "./macos-signing-inputs.js"
import {
  appendSessionResource,
  emptySessionManifest,
  githubActionOutputKeys,
  isNodeErrorCode,
  type MacosSigningOutputs,
  readMacosSigningSessionManifest,
  updateSessionManifest,
  writeSessionManifest,
} from "./macos-signing-manifest.js"
import {
  defaultProcessRunner,
  type ProcessRunner,
  runCommand,
} from "./macos-signing-process.js"

export type MacosSigningPrepareOptions = {
  readonly manifestPath: string
  readonly env?: ProcessEnvironment
  readonly runner?: ProcessRunner
  readonly idFactory?: () => string
  readonly tmpRoot?: string
}

export type MacosSigningCleanupOptions = {
  readonly manifestPath: string
  readonly runner?: ProcessRunner
}

type DeveloperIdIdentity = {
  readonly hash: string
  readonly name: string
}

export function parseManifestArg(argv: readonly string[]): string {
  if (argv.length !== 2 || argv[0] !== "--manifest" || !argv[1]) {
    throw new Error("Usage: --manifest <path>")
  }
  return argv[1]
}

export async function prepareMacosSigning(
  options: MacosSigningPrepareOptions,
): Promise<MacosSigningOutputs> {
  const env = options.env ?? process.env
  const runner = options.runner ?? defaultProcessRunner
  const idFactory = options.idFactory ?? randomUUID
  const inputs = readMacosSigningInputs(env)
  const certificate = decodeCertificateInput(inputs.cscLink)
  const appleApiKey = decodeRawBase64Secret(
    "APPLE_API_KEY_BASE64",
    inputs.appleApiKeyBase64,
  )

  await writeSessionManifest(options.manifestPath, emptySessionManifest())

  const initialUserKeychains = parseSecurityListKeychains(
    (
      await runCommand(runner, "Read user keychain search list", "security", [
        "list-keychains",
        "-d",
        "user",
      ])
    ).stdout,
  )
  await updateSessionManifest(options.manifestPath, (manifest) => ({
    ...manifest,
    initialUserKeychains,
  }))

  const tempDir = await mkdtemp(
    join(options.tmpRoot ?? tmpdir(), "repo-edu-macos-signing-"),
  )
  await appendSessionResource(options.manifestPath, {
    type: "temporary-directory",
    path: tempDir,
  })

  const certificatePath = join(tempDir, "certificate.p12")
  await writeFile(certificatePath, certificate, { mode: 0o600 })
  await appendSessionResource(options.manifestPath, {
    type: "certificate",
    path: certificatePath,
  })

  const appleApiKeyPath = join(tempDir, "AuthKey.p8")
  await writeFile(appleApiKeyPath, appleApiKey, { mode: 0o600 })
  await appendSessionResource(options.manifestPath, {
    type: "apple-api-key",
    path: appleApiKeyPath,
  })

  const keychainPath = join(tempDir, "repo-edu-signing.keychain-db")
  const keychainPassword = idFactory()
  await runCommand(runner, "Create temporary signing keychain", "security", [
    "create-keychain",
    "-p",
    keychainPassword,
    keychainPath,
  ])
  await appendSessionResource(options.manifestPath, {
    type: "keychain",
    path: keychainPath,
  })

  await runCommand(runner, "Unlock temporary signing keychain", "security", [
    "unlock-keychain",
    "-p",
    keychainPassword,
    keychainPath,
  ])
  await runCommand(runner, "Disable signing keychain auto-lock", "security", [
    "set-keychain-settings",
    keychainPath,
  ])
  await runCommand(
    runner,
    "Expose signing keychain to user tools",
    "security",
    [
      "list-keychains",
      "-d",
      "user",
      "-s",
      keychainPath,
      ...initialUserKeychains,
    ],
  )
  await runCommand(runner, "Import Developer ID certificate", "security", [
    "import",
    certificatePath,
    "-k",
    keychainPath,
    "-P",
    inputs.cscKeyPassword,
    "-T",
    "/usr/bin/codesign",
    "-T",
    "/usr/bin/productbuild",
  ])
  await runCommand(runner, "Grant signing tool key access", "security", [
    "set-key-partition-list",
    "-S",
    "apple-tool:,apple:,codesign:",
    "-s",
    "-k",
    keychainPassword,
    keychainPath,
  ])

  const identity = await discoverDeveloperIdIdentity(runner, keychainPath)
  const notarytoolProfile = `repo-edu-${idFactory()}`
  await runCommand(runner, "Validate App Store Connect credentials", "xcrun", [
    "notarytool",
    "store-credentials",
    notarytoolProfile,
    "--key",
    appleApiKeyPath,
    "--key-id",
    inputs.appleApiKeyId,
    "--issuer",
    inputs.appleApiIssuer,
    "--keychain",
    keychainPath,
    "--validate",
  ])
  await appendSessionResource(options.manifestPath, {
    type: "notarytool-profile",
    keychainPath,
    name: notarytoolProfile,
  })

  const outputs: MacosSigningOutputs = {
    CSC_KEYCHAIN: keychainPath,
    CSC_NAME: identity.hash,
    MACOS_SIGNING_IDENTITY: identity.hash,
    APPLE_API_KEY: appleApiKeyPath,
    APPLE_API_KEY_ID: inputs.appleApiKeyId,
    APPLE_API_ISSUER: inputs.appleApiIssuer,
  }

  await writeGithubActionsValues(env, outputs)
  await updateSessionManifest(options.manifestPath, (manifest) => ({
    ...manifest,
    outputs,
  }))

  return outputs
}

export async function cleanupMacosSigning(
  options: MacosSigningCleanupOptions,
): Promise<void> {
  const runner = options.runner ?? defaultProcessRunner
  const manifest = await readMacosSigningSessionManifest(options.manifestPath)
  if (!manifest) {
    return
  }

  const cleanupErrors: unknown[] = []
  const initialUserKeychains = manifest.initialUserKeychains
  if (initialUserKeychains && initialUserKeychains.length > 0) {
    await attemptCleanup(cleanupErrors, () =>
      runCommand(runner, "Restore user keychain search list", "security", [
        "list-keychains",
        "-d",
        "user",
        "-s",
        ...initialUserKeychains,
      ]),
    )
  }

  for (const resource of manifest.resources.toReversed()) {
    if (resource.type === "keychain") {
      await attemptCleanup(cleanupErrors, async () => {
        if (await pathExists(resource.path)) {
          await runCommand(
            runner,
            "Delete temporary signing keychain",
            "security",
            ["delete-keychain", resource.path],
          )
        }
      })
    }
  }

  for (const resource of manifest.resources.toReversed()) {
    if (resource.type === "certificate" || resource.type === "apple-api-key") {
      await attemptCleanup(cleanupErrors, () =>
        rm(resource.path, { force: true }),
      )
    }
  }

  for (const resource of manifest.resources.toReversed()) {
    if (resource.type === "temporary-directory") {
      await attemptCleanup(cleanupErrors, () =>
        rm(resource.path, { force: true, recursive: true }),
      )
    }
  }

  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      cleanupErrors,
      `macOS signing cleanup failed with ${cleanupErrors.length} failure(s)`,
    )
  }
}

export function parseSecurityListKeychains(stdout: string): readonly string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) =>
      line.startsWith('"') && line.endsWith('"')
        ? line.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\")
        : line,
    )
}

async function discoverDeveloperIdIdentity(
  runner: ProcessRunner,
  keychainPath: string,
): Promise<DeveloperIdIdentity> {
  const result = await runCommand(
    runner,
    "Discover Developer ID Application identity",
    "security",
    ["find-identity", "-v", "-p", "codesigning", keychainPath],
  )
  const identities = parseDeveloperIdIdentities(result.stdout)

  if (identities.length === 0) {
    throw new Error(
      "Imported certificate did not expose a valid Developer ID Application identity",
    )
  }
  if (identities.length > 1) {
    throw new Error(
      `Imported certificate exposed multiple Developer ID Application identities: ${identities.map((identity) => identity.name).join(", ")}`,
    )
  }

  return identities[0]
}

function parseDeveloperIdIdentities(
  stdout: string,
): readonly DeveloperIdIdentity[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => /^\s*\d+\)\s+([0-9a-fA-F]{40})\s+"([^"]+)"/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({
      hash: match[1],
      name: match[2],
    }))
    .filter((identity) => identity.name.startsWith("Developer ID Application:"))
}

async function attemptCleanup(
  cleanupErrors: unknown[],
  cleanup: () => Promise<unknown>,
): Promise<void> {
  try {
    await cleanup()
  } catch (error) {
    cleanupErrors.push(error)
  }
}

async function writeGithubActionsValues(
  env: ProcessEnvironment,
  outputs: MacosSigningOutputs,
): Promise<void> {
  const serialized = githubActionOutputKeys
    .map((key) => formatGithubActionScalar(key, outputs[key]))
    .join("")

  if (env.GITHUB_ENV) {
    await appendFile(env.GITHUB_ENV, serialized, "utf8")
  }
  if (env.GITHUB_OUTPUT) {
    await appendFile(env.GITHUB_OUTPUT, serialized, "utf8")
  }
}

function formatGithubActionScalar(key: string, value: string): string {
  if (/[\r\n]/u.test(value)) {
    throw new Error(`${key} cannot be written to GitHub Actions files`)
  }
  return `${key}=${value}\n`
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if (isNodeErrorCode(error, "ENOENT")) {
      return false
    }
    throw error
  }
}
