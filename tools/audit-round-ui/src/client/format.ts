import type {
  ViewerContext,
  ViewerTokenUsage,
} from "@repo-edu/audit-round/viewer-protocol"

/** Format elapsed milliseconds as `mm:ss`, with minutes counting past 60. */
export function formatElapsedMs(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
}

/** Format longer wall-clock spans as `42 s`, `8:30 min` or `1:12 h`. */
export function formatDurationMs(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(seconds / 60)
  const pad = (value: number) => String(value).padStart(2, "0")
  if (minutes >= 60) {
    return `${Math.floor(minutes / 60)}:${pad(minutes % 60)} h`
  }
  if (minutes >= 1) {
    return `${minutes}:${pad(seconds % 60)} min`
  }
  return `${seconds} s`
}

/** Format a token count in compact `k` units matching CLI readings. */
export function formatTokens(tokens: number, decimals = 0): string {
  const magnitude = Math.round(Math.abs(tokens) / (decimals === 0 ? 1000 : 100))
  const number = (magnitude / 10 ** decimals).toFixed(decimals)
  return `${tokens < 0 && magnitude > 0 ? "-" : ""}${number}k`
}

/** Format context usage (`42k (21%)` or `42k`). */
export function formatContext(context: ViewerContext | null): string | null {
  if (context === null) return null
  const total = formatTokens(context.tokens)
  if (context.window === null) return total
  const percent = Math.round((context.tokens / context.window) * 100)
  return `${total} (${percent}%)`
}

/** Format a signed context delta (`+4.2k`, `-1.0k`), omitting zero deltas. */
export function formatContextDelta(delta: number | null): string | null {
  if (delta === null) return null
  const formatted = formatTokens(delta, 1)
  if (formatted === "0.0k") return null
  return delta > 0 ? `+${formatted}` : formatted
}

/** Aggregate per-model token totals into one compact summary line. */
export function formatTokenTotals(
  tokens: readonly ViewerTokenUsage[],
): string | null {
  if (tokens.length === 0) return null
  let input = 0
  let cached = 0
  let output = 0
  for (const usage of tokens) {
    input += usage.input
    cached += usage.cached
    output += usage.output
  }
  return `in ${formatTokens(input, 1)} · cached ${formatTokens(cached, 1)} · out ${formatTokens(output, 1)}`
}

/** Build the chat command copied from a waiting ruling alert. */
export function rulingCommand(prefix: "/" | "$", target: string): string {
  return `${prefix}ruling ${target}`
}

/** Extract the final path segment for compact display while preserving full paths in tooltips. */
export function pathBasename(filePath: string): string {
  const normalized = filePath.replace(/\\+/g, "/").replace(/\/+$/, "")
  const index = normalized.lastIndexOf("/")
  return index === -1 ? normalized : normalized.slice(index + 1)
}

/** Parse `/runs/<runId>` browser pathnames, returning null for `/` or invalid encodings. */
export function parseRunRoute(pathname: string): string | null {
  const match = /^\/runs\/([^/]+)\/?$/.exec(pathname)
  if (match === null) return null
  try {
    const decoded = decodeURIComponent(match[1])
    return decoded.length > 0 ? decoded : null
  } catch {
    return null
  }
}

/** Build the browser route path for a single run. */
export function runRoutePath(runId: string): string {
  return `/runs/${encodeURIComponent(runId)}`
}
