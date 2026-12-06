import type {
  FileSystemPort,
  LlmPort,
  LlmRunRequest,
  LlmRunResult,
  LlmStreamEvent,
} from "@repo-edu/host-runtime-contract"
import { createExaminationWorkflowHandlers } from "../../examination-workflows/examination-workflows.js"
import { createInMemoryExaminationArchive } from "./in-memory-examination-archive.js"
import { createTokenizerPortForTests } from "./tokenizer.js"

const tokenizer = createTokenizerPortForTests()

const llm: LlmPort = {
  async run(_request: LlmRunRequest): Promise<LlmRunResult> {
    throw new Error("LLM is not used in this test.")
  },
  stream(_request: LlmRunRequest): AsyncIterable<LlmStreamEvent> {
    throw new Error("LLM is not used in this test.")
  },
}

function fileSystem(files: Record<string, Uint8Array>): FileSystemPort {
  return {
    userHomeSystemDirectories: [],
    inspect: async () => [],
    stat: async () => ({ kind: "directory", size: null }),
    applyBatch: async () => ({ completed: [] }),
    createTempDirectory: async () => "/tmp/repo-edu-test",
    listDirectory: async () => [],
    listFiles: async (request) =>
      Object.entries(files)
        .filter(([relativePath]) => {
          const extension = relativePath.split(".").pop() ?? ""
          return request.extensions.includes(extension)
        })
        .map(([relativePath, bytes]) => ({
          relativePath,
          size: bytes.byteLength,
        })),
    readFileInsideRoot: async (request) => {
      const bytes = files[request.relativePath]
      if (bytes === undefined) throw new Error("Missing test file.")
      return { relativePath: request.relativePath, bytes }
    },
  }
}

export function handlers(files: Record<string, Uint8Array>) {
  const archive = createInMemoryExaminationArchive()
  return {
    archive,
    handlers: createExaminationWorkflowHandlers({
      llm,
      archive,
      tokenizer,
      fileSystem: fileSystem(files),
    }),
  }
}

export function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}
