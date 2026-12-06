import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { CommandOutcomeError } from "@repo-edu/application-contract"
import type {
  FileSystemBatchOperation,
  FileSystemBatchRequest,
  FileSystemBatchResult,
  FileSystemDirectoryEntry,
  FileSystemEntryStatus,
  FileSystemInspectRequest,
  FileSystemListDirectoryRequest,
  FileSystemListedFile,
  FileSystemPort,
  FileSystemReadFileInsideRootRequest,
  FileSystemReadFileInsideRootResult,
  FileSystemStatResult,
} from "@repo-edu/host-runtime-contract"
import { knownEffectFailure } from "./known-effect.js"

/** Each check runs between whole file-system steps, so a stop here is proven. */
function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new CommandOutcomeError({ disposition: "stopped", result: null })
  }
}

async function knownFileSystemEffect<T>(effect: () => Promise<T>): Promise<T> {
  try {
    return await effect()
  } catch (error) {
    throw knownEffectFailure(error)
  }
}

async function inspectPath(path: string): Promise<FileSystemEntryStatus> {
  try {
    const entry = await stat(path)

    if (entry.isDirectory()) {
      return { path, kind: "directory" }
    }

    return { path, kind: "file" }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { path, kind: "missing" }
    }

    throw error
  }
}

async function statPath(path: string): Promise<FileSystemStatResult> {
  try {
    const entry = await stat(path)
    if (entry.isDirectory()) {
      return { kind: "directory", size: null }
    }
    if (entry.isFile()) {
      return { kind: "file", size: entry.size }
    }
    return { kind: "missing", size: null }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "missing", size: null }
    }
    throw error
  }
}

async function applyFileSystemOperation(operation: FileSystemBatchOperation) {
  if (operation.kind === "ensure-directory") {
    await mkdir(operation.path, { recursive: true })
    return
  }

  if (operation.kind === "move-directory") {
    try {
      await lstat(operation.destinationPath)
      throw new Error(
        `Destination path '${operation.destinationPath}' already exists.`,
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    await rename(operation.sourcePath, operation.destinationPath)
    return
  }

  await rm(operation.path, { force: true, recursive: true })
}

// ---------------------------------------------------------------------------
// NodeFileSystemPort — explicit filesystem primitives for repo workflows (§3)
// ---------------------------------------------------------------------------

function resolveUserHomeSystemDirectories(): readonly string[] {
  const home = homedir()
  switch (process.platform) {
    case "darwin":
      return [join(home, "Library"), join(home, "Applications")]
    case "win32":
      return [join(home, "AppData")]
    default:
      return []
  }
}

function normalizedExtensionSet(extensions: readonly string[]): Set<string> {
  return new Set(
    extensions
      .map((extension) => extension.trim().toLowerCase().replace(/^\./, ""))
      .filter((extension) => extension.length > 0),
  )
}

function matchesExtension(
  relativePath: string,
  extensions: Set<string>,
): boolean {
  if (extensions.has("*")) return true
  const basename = relativePath.split("/").pop() ?? relativePath
  const index = basename.lastIndexOf(".")
  if (index < 0) return false
  return extensions.has(basename.slice(index + 1).toLowerCase())
}

function toPosixRelativePath(rootPath: string, absolutePath: string): string {
  return relative(rootPath, absolutePath).replaceAll("\\", "/")
}

async function listFilesInsideRoot(request: {
  rootPath: string
  extensions: readonly string[]
  signal?: AbortSignal
}): Promise<FileSystemListedFile[]> {
  throwIfAborted(request.signal)
  const extensions = normalizedExtensionSet(request.extensions)
  const entries = await readdir(request.rootPath, {
    recursive: true,
    withFileTypes: true,
  })
  throwIfAborted(request.signal)

  const files: FileSystemListedFile[] = []
  for (const entry of entries) {
    throwIfAborted(request.signal)
    if (!entry.isFile()) continue
    const parentPath =
      "parentPath" in entry ? entry.parentPath : request.rootPath
    const absolutePath = join(parentPath, entry.name)
    const relativePath = toPosixRelativePath(request.rootPath, absolutePath)
    if (!matchesExtension(relativePath, extensions)) continue
    const fileStat = await stat(absolutePath)
    if (!fileStat.isFile()) continue
    files.push({ relativePath, size: fileStat.size })
  }

  files.sort((left, right) =>
    left.relativePath.localeCompare(right.relativePath),
  )
  return files
}

async function readFileInsideRootPath(
  request: FileSystemReadFileInsideRootRequest,
): Promise<FileSystemReadFileInsideRootResult> {
  throwIfAborted(request.signal)
  const rootReal = await realpath(request.rootPath)
  const candidate = resolve(request.rootPath, request.relativePath)
  const candidateReal = await realpath(candidate)
  const containment = relative(rootReal, candidateReal)
  if (
    containment.length === 0 ||
    containment === ".." ||
    containment.startsWith(`..${sep}`) ||
    isAbsolute(containment)
  ) {
    throw new Error("Selected file is outside the submission folder.")
  }
  throwIfAborted(request.signal)
  const candidateStat = await stat(candidateReal)
  if (!candidateStat.isFile()) {
    throw new Error("Selected path is not a regular file.")
  }
  if (candidateStat.size > request.maxBytes) {
    throw new Error("Selected file is too large.")
  }
  throwIfAborted(request.signal)
  const bytes = await readFile(candidateReal)
  throwIfAborted(request.signal)
  return {
    relativePath: request.relativePath.replaceAll("\\", "/"),
    bytes,
  }
}

export function createNodeFileSystemPort(): FileSystemPort {
  return {
    userHomeSystemDirectories: resolveUserHomeSystemDirectories(),

    inspect(
      request: FileSystemInspectRequest,
    ): Promise<FileSystemEntryStatus[]> {
      return knownFileSystemEffect(async () => {
        throwIfAborted(request.signal)

        const statuses: FileSystemEntryStatus[] = []

        for (const path of request.paths) {
          throwIfAborted(request.signal)
          statuses.push(await inspectPath(path))
        }

        return statuses
      })
    },

    async stat(request): Promise<FileSystemStatResult> {
      throwIfAborted(request.signal)
      return statPath(request.path)
    },

    applyBatch(
      request: FileSystemBatchRequest,
    ): Promise<FileSystemBatchResult> {
      return knownFileSystemEffect(async () => {
        throwIfAborted(request.signal)

        const completed: FileSystemBatchOperation[] = []

        for (const operation of request.operations) {
          throwIfAborted(request.signal)
          await applyFileSystemOperation(operation)
          completed.push(operation)
        }

        return { completed }
      })
    },

    createTempDirectory(prefix: string): Promise<string> {
      return knownFileSystemEffect(() => mkdtemp(join(tmpdir(), prefix)))
    },

    async listDirectory(
      request: FileSystemListDirectoryRequest,
    ): Promise<FileSystemDirectoryEntry[]> {
      throwIfAborted(request.signal)
      const entries = await readdir(request.path, { withFileTypes: true })
      return entries
        .filter((entry) => entry.isFile() || entry.isDirectory())
        .map((entry) => ({
          name: entry.name,
          kind: entry.isDirectory()
            ? ("directory" as const)
            : ("file" as const),
        }))
    },

    async listFiles(request): Promise<FileSystemListedFile[]> {
      return listFilesInsideRoot(request)
    },

    async readFileInsideRoot(
      request,
    ): Promise<FileSystemReadFileInsideRootResult> {
      return readFileInsideRootPath(request)
    },
  }
}
