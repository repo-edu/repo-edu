import * as fs from "node:fs"
import * as path from "node:path"
import { Command, InvalidArgumentError } from "commander"
import {
  buildDisplayRows,
  buildDisplayRowsWithFiles,
  type ColumnWidths,
  printCounts,
  printExtensionCounts,
  printHeader,
  printRow,
} from "./count-report.js"
import {
  countLinesForDir,
  type LineCount,
  type SortMode,
  type Totals,
} from "./line-counts.js"

const UNBOUNDED_SUBDIR_LEVEL = Number.MAX_SAFE_INTEGER

type CliOptions = {
  showExtensions: boolean
  includeLock: boolean
  rootLabel: string
  rootDirPath: string
  showFiles: boolean
  sortMode: SortMode
  subdirLevel: number
  topFiles: number | undefined
}

function parseDirLevel(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new InvalidArgumentError("Expected a non-negative integer.")
  }
  const parsed = Number.parseInt(value, 10)
  return parsed === 0 ? UNBOUNDED_SUBDIR_LEVEL : parsed
}

function parsePositiveInt(value: string): number {
  if (!/^\d+$/.test(value) || value === "0") {
    throw new InvalidArgumentError("Expected a positive integer.")
  }
  return Number.parseInt(value, 10)
}

function parseCliOptions(args: string[]): CliOptions {
  const program = new Command()
    .name("file-sizes")
    .description("Tree-style line/file counts per subfolder for a directory.")
    .argument("[directory]", "Root directory to scan.", ".")
    .option(
      "-d, --dir-level <n>",
      "Show subfolders up to depth N (0 = all depths).",
      parseDirLevel,
      2,
    )
    .option("-x, --extensions", "Show file extension analysis section.", false)
    .option(
      "-f, --files",
      "Show per-file line counts in addition to per-folder sums.",
      false,
    )
    .option(
      "-t, --top <n>",
      "Show the N biggest files sorted by line count.",
      parsePositiveInt,
    )
    .option(
      "-l, --include-lock",
      "Include pnpm-lock.yaml in counts and output.",
      false,
    )
    .option(
      "-n, --sort-numeric",
      "Sort folders by total number of lines.",
      false,
    )
    .helpOption("-h, --help", "Show this help message.")
    .showHelpAfterError("(See --help for usage info.)")

  program.parse(args, { from: "user" })

  const opts = program.opts<{
    dirLevel: number
    extensions: boolean
    files: boolean
    top: number | undefined
    includeLock: boolean
    sortNumeric: boolean
  }>()
  const dirArg = program.args[0] ?? "."
  const baseCwd = process.env.INIT_CWD ?? process.cwd()
  const rootDirPath = path.resolve(baseCwd, dirArg)
  if (!fs.existsSync(rootDirPath) || !fs.statSync(rootDirPath).isDirectory()) {
    throw new Error(
      `Root folder does not exist or is not a directory: ${dirArg}`,
    )
  }
  const normalizedLabel = dirArg.trim()
  const rootLabel = normalizedLabel === "" ? "." : normalizedLabel

  return {
    showExtensions: opts.extensions,
    includeLock: opts.includeLock,
    rootLabel,
    rootDirPath,
    showFiles: opts.files,
    sortMode: opts.sortNumeric ? "size" : "alphabetical",
    subdirLevel: opts.dirLevel,
    topFiles: opts.top,
  }
}

function main(): void {
  const {
    showExtensions,
    includeLock,
    rootDirPath,
    rootLabel,
    showFiles,
    subdirLevel,
    sortMode,
    topFiles,
  } = parseCliOptions(process.argv.slice(2))
  const extensionTotals = new Map<string, Totals>()
  const rootCount = countLinesForDir(
    rootDirPath,
    rootLabel,
    includeLock,
    extensionTotals,
    subdirLevel,
    sortMode,
  )
  const allCounts = [rootCount]
  if (topFiles !== undefined) {
    const sorted = [...rootCount.fileEntries]
      .sort((left, right) => right.lines - left.lines)
      .slice(0, topFiles)
    const rows: LineCount[] = sorted.map((entry) => ({
      name: entry.name,
      lines: entry.lines,
      files: 1,
    }))
    const widths: ColumnWidths = {
      name: Math.max(6, ...rows.map((entry) => entry.name.length)),
      lines: Math.max(5, ...rows.map((entry) => String(entry.lines).length)),
      files: Math.max(5, ...rows.map((entry) => String(entry.files).length)),
    }
    printHeader(widths, "File")
    for (const row of rows) {
      printRow(row, widths)
    }
  } else if (showFiles) {
    const sections = buildDisplayRowsWithFiles(allCounts, subdirLevel, sortMode)
    const displayRows = sections.flat()
    const widths: ColumnWidths = {
      name: Math.max(...displayRows.map((entry) => entry.name.length)),
      lines: Math.max(
        5,
        ...displayRows.map((entry) => String(entry.lines).length),
      ),
      files: Math.max(
        5,
        ...displayRows.map((entry) => String(entry.files).length),
      ),
    }
    printHeader(widths)
    for (let i = 0; i < sections.length; i += 1) {
      if (i > 0 && subdirLevel > 0) {
        console.log("")
      }
      for (const row of sections[i]) {
        printRow(row, widths)
      }
    }
  } else {
    const allDisplayRows = buildDisplayRows(allCounts, subdirLevel)
    const widths: ColumnWidths = {
      name: Math.max(...allDisplayRows.map((entry) => entry.name.length)),
      lines: Math.max(
        5,
        ...allDisplayRows.map((entry) => String(entry.lines).length),
      ),
      files: Math.max(
        5,
        ...allDisplayRows.map((entry) => String(entry.files).length),
      ),
    }

    printHeader(widths)
    printCounts(allCounts, widths, subdirLevel)
  }

  if (showExtensions) {
    console.log("")
    console.log(`Extensions (${rootLabel}):`)
    printExtensionCounts(extensionTotals, sortMode)
  }
}

try {
  main()
} catch (error) {
  if (error instanceof Error) {
    console.error(error.message)
    process.exit(1)
  }
  throw error
}
