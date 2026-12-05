import { createHash } from "node:crypto"
import { mkdir, readdir, rm } from "node:fs/promises"
import {
  createServer,
  type IncomingMessage,
  request,
  type ServerResponse,
} from "node:http"
import { join } from "node:path"
import { errorMessage } from "./feedback.js"
import {
  admitAnswer,
  type RulingInput,
  type WaitingRuling,
  waitingRulingSchema,
} from "./ruling-wait.js"

/** Every waiting run's socket sits in this one folder under the cache root. */
function socketFolder(cacheRoot: string): string {
  return join(cacheRoot, "rulings")
}

/**
 * A short name derived from the target, because a socket path is limited to
 * 103 bytes on macOS and 107 on Linux whatever the target's length.
 */
export function rulingSocketPath(cacheRoot: string, target: string): string {
  const name = createHash("sha256").update(target).digest("hex").slice(0, 16)
  return join(socketFolder(cacheRoot), `${name}.sock`)
}

function readBody(message: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    message.on("data", (chunk: Buffer) => chunks.push(chunk))
    message.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    message.once("error", reject)
  })
}

function reply(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" })
  response.end(text)
}

/**
 * Listen for one ruling's answer. The returned promise settles once the socket
 * listens; its `answer` settles with the admitted answer, or null when the
 * signal ends the wait. Any file left at the socket path is removed first,
 * because a run that was killed never closes its server and its file would
 * block every later wait on the target.
 */
export async function listenForRuling(input: {
  readonly cacheRoot: string
  readonly ruling: WaitingRuling
  readonly signal?: AbortSignal
}): Promise<{ readonly answer: Promise<RulingInput | null> }> {
  input.signal?.throwIfAborted()
  const path = rulingSocketPath(input.cacheRoot, input.ruling.target)
  await mkdir(socketFolder(input.cacheRoot), { recursive: true })
  await rm(path, { force: true })
  let settle: (answer: RulingInput | null) => void = () => {}
  const answer = new Promise<RulingInput | null>((resolve) => {
    settle = resolve
  })
  // Set once an answer is accepted or the wait ends, so no second answer lands.
  let answered = false
  const server = createServer((message, response) => {
    void (async () => {
      if (message.method === "GET" && message.url === "/ruling") {
        reply(response, 200, JSON.stringify(input.ruling))
        return
      }
      if (message.method === "POST" && message.url === "/answer") {
        const text = await readBody(message)
        if (answered) {
          reply(response, 409, "Refused: this ruling already has its answer.")
          return
        }
        const admitted = admitAnswer(input.ruling, text)
        if ("refusal" in admitted) {
          reply(response, 422, `Refused: ${admitted.refusal}`)
          return
        }
        reply(
          response,
          200,
          `Accepted: the run resumes ${input.ruling.title} with this answer.`,
        )
        answered = true
        response.once("close", () => finish(admitted.answer))
        return
      }
      reply(
        response,
        404,
        "The waiting run serves GET /ruling and POST /answer.",
      )
    })().catch((error: unknown) => {
      reply(
        response,
        500,
        `The waiting run could not read the request: ${errorMessage(error)}`,
      )
    })
  })
  const abort = () => {
    if (answered) return
    answered = true
    finish(null)
  }
  const finish = (value: RulingInput | null) => {
    input.signal?.removeEventListener("abort", abort)
    // Closing removes the socket file, so the commands no longer find the run.
    server.close(() => settle(value))
    server.closeAllConnections()
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(path, () => {
      server.off("error", reject)
      resolve()
    })
  })
  input.signal?.addEventListener("abort", abort, { once: true })
  if (input.signal?.aborted === true) abort()
  return { answer }
}

type Exchange = { readonly status: number; readonly text: string }

/** One request to a waiting run; null when no run listens on the socket. */
function exchange(
  socketPath: string,
  method: "GET" | "POST",
  path: string,
  body?: string,
): Promise<Exchange | null> {
  return new Promise((resolve, reject) => {
    // One connection per request, so no kept-alive socket outlives the wait.
    const sent = request(
      { socketPath, method, path, agent: false },
      (response) => {
        readBody(response).then(
          (text) => resolve({ status: response.statusCode ?? 0, text }),
          reject,
        )
      },
    )
    sent.once("error", (error: NodeJS.ErrnoException) => {
      // A dead run's file refuses the connection, so it counts as no run.
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT")
        resolve(null)
      else reject(error)
    })
    sent.end(body)
  })
}

/** Every run that waits for a ruling now, found through the socket folder. */
async function waitingRulings(
  cacheRoot: string,
): Promise<
  readonly { readonly socket: string; readonly ruling: WaitingRuling }[]
> {
  let names: string[]
  try {
    names = await readdir(socketFolder(cacheRoot))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
  const found = await Promise.all(
    names
      .filter((name) => name.endsWith(".sock"))
      .sort()
      .map(async (name) => {
        const socket = join(socketFolder(cacheRoot), name)
        const response = await exchange(socket, "GET", "/ruling")
        if (response === null) return []
        return [
          {
            socket,
            ruling: waitingRulingSchema.parse(JSON.parse(response.text)),
          },
        ]
      }),
  )
  return found.flat()
}

/**
 * The one waiting run a command addresses: the named target's, or the only
 * run that waits when none is named.
 */
export async function waitingRun(
  cacheRoot: string,
  target: string | undefined,
): Promise<{ readonly socket: string; readonly ruling: WaitingRuling }> {
  if (target !== undefined) {
    const socket = rulingSocketPath(cacheRoot, target)
    const response = await exchange(socket, "GET", "/ruling")
    if (response === null)
      throw new Error(`No run waits for a ruling on ${target}.`)
    return {
      socket,
      ruling: waitingRulingSchema.parse(JSON.parse(response.text)),
    }
  }
  const runs = await waitingRulings(cacheRoot)
  const only = runs[0]
  if (only === undefined) throw new Error("No run waits for a ruling.")
  if (runs.length > 1)
    throw new Error(
      `Several runs wait for a ruling; name one of: ${runs.map(({ ruling }) => ruling.target).join(", ")}.`,
    )
  return only
}

/** Carry one answer document to the waiting run and return its reply. */
export async function sendRulingAnswer(
  socket: string,
  target: string,
  document: string,
): Promise<{ readonly accepted: boolean; readonly text: string }> {
  const response = await exchange(socket, "POST", "/answer", document)
  if (response === null)
    throw new Error(`No run waits for a ruling on ${target}.`)
  return { accepted: response.status === 200, text: response.text }
}
