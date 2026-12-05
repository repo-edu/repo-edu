export type ProcessEnvironment = Record<string, string | undefined>

type MacosSigningInputs = {
  readonly cscLink: string
  readonly cscKeyPassword: string
  readonly appleApiKeyBase64: string
  readonly appleApiKeyId: string
  readonly appleApiIssuer: string
}

export function decodeCertificateInput(value: string): Buffer {
  const trimmed = value.trim()
  if (/^(file:\/\/|https?:\/\/|~\/|\.{1,2}\/)/i.test(trimmed)) {
    throw new Error(
      "CSC_LINK must be raw base64 .p12 bytes or a data:*;base64, payload; paths and URLs are not supported",
    )
  }
  if (/^\/.*\.(p12|pfx|cer|crt)$/i.test(trimmed)) {
    throw new Error(
      "CSC_LINK must be raw base64 .p12 bytes or a data:*;base64, payload; paths and URLs are not supported",
    )
  }

  if (trimmed.startsWith("data:")) {
    const match = /^data:[^,]*;base64,([\s\S]*)$/i.exec(trimmed)
    if (!match) {
      throw new Error("CSC_LINK data URL must use a data:*;base64, payload")
    }
    return decodeBase64Payload("CSC_LINK", match[1])
  }

  return decodeBase64Payload("CSC_LINK", trimmed)
}

export function decodeRawBase64Secret(name: string, value: string): Buffer {
  const trimmed = value.trim()
  if (/^(data:|file:\/\/|https?:\/\/|~\/|\/|\.{1,2}\/)/i.test(trimmed)) {
    throw new Error(
      `${name} must be raw base64 file contents; paths, URLs and data URLs are not supported`,
    )
  }
  return decodeBase64Payload(name, trimmed)
}

export function readMacosSigningInputs(
  env: ProcessEnvironment,
): MacosSigningInputs {
  return {
    cscLink: readRequiredEnv(env, "CSC_LINK"),
    cscKeyPassword: readRequiredEnv(env, "CSC_KEY_PASSWORD"),
    appleApiKeyBase64: readRequiredEnv(env, "APPLE_API_KEY_BASE64"),
    appleApiKeyId: readRequiredEnv(env, "APPLE_API_KEY_ID"),
    appleApiIssuer: readRequiredEnv(env, "APPLE_API_ISSUER"),
  }
}

function readRequiredEnv(env: ProcessEnvironment, name: string): string {
  const value = env[name]
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required environment input: ${name}`)
  }
  return value
}

function decodeBase64Payload(name: string, value: string): Buffer {
  const normalized = value.replace(/\s+/g, "")
  if (normalized.length === 0) {
    throw new Error(`${name} is empty`)
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    throw new Error(`${name} is not valid base64`)
  }
  if (normalized.length % 4 === 1) {
    throw new Error(`${name} is not valid base64`)
  }

  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    "=",
  )
  const decoded = Buffer.from(padded, "base64")
  if (decoded.length === 0) {
    throw new Error(`${name} did not decode to any bytes`)
  }

  const canonical = decoded.toString("base64").replace(/=+$/u, "")
  const provided = normalized.replace(/=+$/u, "")
  if (canonical !== provided) {
    throw new Error(`${name} is not valid base64`)
  }

  return decoded
}
