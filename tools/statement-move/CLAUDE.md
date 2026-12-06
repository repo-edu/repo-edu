# CLAUDE.md

This is the statement move tool (`@repo-edu/statement-move`). It moves complete
top-level TypeScript statements from one file to another with the TypeScript 6
language service's **Move to file** refactor, the engine behind the VS Code
action of that name. It runs from the workspace root in two forms:

```text
pnpm move-statements <source> <start-line> <end-line> <target>
pnpm move-statements list
```

The first form moves one line range and writes the files. The `list` form
tries a whole move list in memory and writes nothing; **The list command**
below describes it. The source and target are workspace-relative TypeScript
paths. A line range is one-based and inclusive. A target may be new or
existing.

## Vocabulary

These terms belong to the statement move tool alone.

- **candidate**: the complete set of file texts a request would write: for
  each of its moves, the engine's edits for the source, the target and every
  importer in the loaded project, plus the command's own corrections. It
  exists only in memory until the diagnostic comparison accepts it.
- **overlay**: the in-memory file texts the language service reads in place of
  the saved files while it builds and checks the candidate.

## What the command does

1. It finds the source file's nearest workspace package and loads the
   configuration that the `tsc -p` argument of its `typecheck` script names.
   That configuration holds the package's own tests, so the engine repoints
   them too. A package whose script names no configuration, such as
   `apps/docs`, stops the command with an error; there is no fallback to the
   nearest `tsconfig.json`, which excludes the tests.
2. It admits the line range only when it covers complete top-level statements:
   no statement may start or end outside it, it may hold no import and it must
   hold every declaration of an overloaded function. The command makes no
   judgement about which statements belong together.
3. It records the project's TypeScript 6 diagnostics, asks the engine for its
   edits and applies them to the overlay. The import ending follows the source
   file's first relative import that ends in `.js` or has no extension: `.js`
   gives `js` and no extension gives `minimal`. Imports with any other ending,
   such as `.json`, `.css` or a dotted name, are skipped. A file without such
   an import gives `js`. The engine can decline the move, or stop with an
   error while it works the move out. Either way it cannot carry the move
   out, so the command refuses it: it prints the engine's message, writes
   nothing and exits with status 1.
4. It gives each moved statement the blank lines the saved source held at it:
   before its first line and after each of its leading comments. The engine
   prints a statement that carries `export` or another modifier with the line
   that stood before it, but after its leading comments. It prints every other
   statement without that line. A statement that starts the target gets no
   line before it. The command finds the moved statements in the target after
   the engine's edits: the whole statements, imports aside, inside the text
   those edits wrote. A name the engine adds to an import the target already
   held is no whole statement. When it finds another number of statements
   than the range holds, it refuses the move.
5. It removes each `export` that the request's own moves added, once no other
   file refers to the name. The engine adds `export` to a declaration that the
   other file of a move uses and never takes one away. In a list, a later
   range can move the last such user, and the `export` then serves no file. A
   name that the saved target already declares is left as the engine wrote it,
   so a declaration the target held keeps its `export`.
6. When `exports` in the package manifest lists the source under `source`
   (matching exact paths and `*` wildcards), it snapshots the entry's exported
   names and type-only status before the first move and preserves them after
   each move. Every moved public name, including `default`, gets a named
   re-export from its target at the end of the entry, keeping type-only
   exports and using each exported public name. Because the entry keeps its
   public names, step 7 leaves files that re-export from the entry untouched.
   In `list` mode, the command refuses the request after the moves if any
   private helper remains exported from the entry or if any re-exported target
   can reach the entry through imports or re-exports. In single-move mode,
   move private helpers before or with their callers or use `list`.
7. It repoints each re-export of a name the move took out of the source's
   exports. The engine repoints imports and leaves the re-exports of other
   files as they are. A file that passes the name on with
   `export { name } from` loses it from that list and gets the same re-export
   from the target, with its alias and `type`. A file that passes it on with
   `export * from` gets a named re-export from the target, marked `type` for a
   type, unless the file exports that name itself. The new specifier is a
   relative path with the import ending of step 3. `export * as name from` is
   left as it is.
8. It applies the language service's own fix for each type the move imports
   as a value (code 1484), until the service offers none. The name gains
   `type`. Beyond steps 4 to 8 the command makes no correction.
9. It compares the project diagnostics again. When the candidate adds any, the
   command writes nothing, prints them and exits with status 1. Otherwise it
   writes every file of the candidate.

The command preserves the statement text the engine returns. Formatting is left
to the ordinary `pnpm fix` run. The engine reprints moved statements and drops
layout such as trailing commas and wrapped conditions. The fix run restores it,
so Biome-formatted bodies end byte-equivalent to the source apart from import
and export edits. The fix run adds no blank line between statements, so step 4
restores those.

## The list command

`pnpm move-statements list` reads a move list as JSON from standard input and
prints one JSON reply on standard output. It writes no file in any outcome.
The list names the source, the Git blob hash of the content it was written
for and its entries in order. Each entry names one target and the ranges that
go there:

```json
{
  "source": "packages/domain/src/roster.ts",
  "hash": "3b18e512dba79e4c8300dd08aeb37f8e728b8dad",
  "entries": [
    {
      "target": "packages/domain/src/roster-names.ts",
      "ranges": [{ "start": 10, "end": 40 }, { "start": 52, "end": 60 }]
    }
  ]
}
```

1. It compares the hash with what `git hash-object` prints for the source at
   the workspace root. Git hashes the file after the line-ending
   normalisation of the repository's attributes, so a hash of the raw bytes
   can differ. A source that holds other content or no longer exists ends the
   command with `changed`, and nothing is tried.
2. Every range names lines of that content, before any move. The command
   resolves all ranges first, under the admission of step 2 above. A
   statement that two ranges select is refused.
3. It carries out the ranges in list order, an entry's ranges in their given
   order, one move each. All moves share one overlay, so a later move reads
   the text the earlier moves left. The command follows each range's
   statements through the earlier moves' edits, such as the `export` the
   engine adds to a declaration that moved code uses. A range whose statements
   an earlier move changed or separated is refused.
4. It checks each move as a single move is checked, against the diagnostics
   the moves before it left. The first refused move ends the attempt, because
   every later range is followed through it.

The reply has one of three outcomes:

1. `clean`: `files` holds every file the list would write, each with its
   workspace-relative `path`, its new `text` and `isNew`.
2. `changed`: `message` says how the source differs from the list.
3. `refused`: `entry` is the one-based number of the first entry the command
   cannot carry out, `message` says why and `diagnostics` holds the
   diagnostics its move adds, if any. A move the engine declines or stops on
   is refused this way too, with the engine's message, so a caller reads
   every move the tool cannot make as `refused`. A source the command cannot move
   statements from at all, such as one whose package names no typecheck
   configuration, is refused with `entry` set to `null`.

Input that is not a move list in this form prints a message on standard error
and no reply, and the command exits with status 1.

## Compiler layout

The workspace runs TypeScript 7 for `tsc`, while the `typescript` import
resolves to the official TypeScript 6 compatibility package, because TypeScript
7 does not yet ship **Move to file** or a stable program interface. That
package loads the TypeScript 6 compiler, which pnpm patches, as
**The patched engine** below says. The command's own
check therefore proves the move against TypeScript 6 only; `pnpm check` after
the move batch proves it against TypeScript 7.

The root `package.json` declares that package under the alias `typescript`.
When moved code uses it, the engine can write an import of a path inside pnpm's
package store, such as
`.pnpm/typescript@6.0.3_patch_hash=<hash>/node_modules/typescript`, instead of
`typescript`. The folder of a patched package carries the `_patch_hash=` part
in its name. The TypeScript 6 check accepts that path, so the
command's own check and the list command's `clean` reply let it through.

1. A value import of the path fails when Node runs the code: Node rejects it
   with `ERR_INVALID_MODULE_SPECIFIER`.
2. An `import type` of the path never reaches Node. The base configuration
   sets `verbatimModuleSyntax`, so the import is erased.
3. After a move run by hand, replace the path with `typescript`.
4. A [split](../audit-round/references/commands.md#split) call of the audit-round runner
   edits no import. A value import of the path fails its checks or tests, and
   the call then puts the files back and reports that the checks failed.

## The patched engine

pnpm applies `patches/typescript-6.0.3.patch` to the installed
`typescript@6.0.3` at every install, because `pnpm-workspace.yaml` lists it
under `patchedDependencies`. The patch changes ten functions in
`lib/typescript.js`. Seven belong to **Move to file**: `forEachReference`,
`getExistingLocals`, `getUsageInfo`, `isTopLevelDeclaration`,
`addTargetFileImports`, `updateImportsInOtherFiles` and its caller
`getNewStatementsAndRemoveFromOldFile`. Three belong to the engine's import
writer:
`addImportFromExportedSymbol` builds an import from an export,
`addImportForModuleSymbol` builds an import of a whole module and
`doAddExistingFix` adds names to an import a file already holds. The patch
also adds the helper `getWholeImport`. The published engine refuses or
crashes on each shape they repair:

1. A name that the source still uses only as a short-form property, as in
   `{ cacheRoot }`, counts as a use. The source then gets an import of the
   moved declaration. Without the repair the move adds diagnostic 18004.
2. The moved code's default import or `import * as name` import counts as
   present when the target holds the same import: the same form, the same
   module and the same local name. Each name counts on its own. Without the
   repair the engine writes the import a second time and the move adds
   diagnostic 2300. When the target holds the name in the other form of
   import, the engine writes the moved code's own import. The move then adds
   diagnostic 2300 and is refused. JSX in a moved statement still brings its
   own import of the name that JSX needs, such as `React`. A target that
   already imports that name then gets diagnostic 2300, and the move is
   refused.
3. A loop's `let` or `const` and a `catch` name belong to their statement, not
   to the file. Without the repair the engine imports such a name into the
   target and exports it from the source. The move then adds diagnostics 2305
   and 1030, or the engine stops with
   `Debug Failure. False expression: Changes overlap`. A `var` in a loop's
   head stays a name of the file, as in the published engine.
4. A type or an interface that the target declares at its top level counts as
   present there, as a function or a constant does. A move list meets this
   shape when one range moves a type and a later range moves code that uses
   it. Without the repair the engine writes an import of the name into the
   file that declares it, and the move adds diagnostic 2440.
5. A moved statement's import is built from the export that the source's
   import names. The published engine builds it from what that export finally
   names, and five kinds of export then fail. A declaration that its module
   exports through a list, as in `export { Tooltip }`, has no `export` of its
   own. Without the repair the engine stops with
   `Debug Failure. False expression: Expected symbol to be a module`. A
   default export that a package exports again by name, such as the `Window`
   of `happy-dom`, gets `import { default as Window }`. Without the repair the
   move adds diagnostic 2305. A whole module that a package exports by name
   or as its default, such as the `z` of `zod`, gets an import of the inner
   file behind that name. Without the repair the move adds diagnostic 2305. A
   function that is also a namespace, such as the `assert` of
   `node:assert/strict` and the `test` of `node:test`, gets `import type`.
   Without the repair the move adds diagnostic 1361. A value that its module
   exports twice, as `zod` exports `z` by name and as its default, gets the
   export the engine prefers. Without the repair a named import becomes a
   default import, and a later move into that target adds diagnostic 2300.
   Only an import of a whole module, as in `import * as name`, is still built
   from that module. An import that names no export of a module is copied as
   the source writes it, such as the default import of a constant that its
   module exports through `export =`. Without the repair the engine stops
   with the same `Debug Failure`.
6. A move changes one type-only import of the target in two ways. It takes
   the last user of a name, so the name goes. It also leaves a caller of a
   moved value, so the import gains that value and loses its `type`. The
   source's `import type { Dropped, Kept }` then becomes
   `import { build, type Kept }`. A move list meets this shape when an
   earlier range moved types into the target and a later range moves code
   that the source still calls. Without the repair the engine replaces the
   list of names and also writes `type` before each old name inside it. It
   then stops with `Debug Failure. False expression: Changes overlap`.
7. A default import that names a whole module stays a value import when the
   moved code uses it as a value. `node:os` has no default export, so
   `import os from "node:os"` names the module itself. Without the repair the
   engine drops the fact that a use needs the value. Under
   `verbatimModuleSyntax` it then writes `import type os`, and the move adds
   diagnostic 1361. The repair sits in the engine because one expression
   there loses that fact. A correction in the command would have to take
   `type` back out of text the engine wrote.
8. A move changes one import of the target in two ways. The target already
   imports a name from the source, and the move brings that name's
   declaration to the target, so the name goes. The moved code also needs
   another name of the source, so the import gains that name. The target's
   `import { isCode, normalize }` then becomes `import { isCode, isRecord }`.
   A move list meets this shape when an earlier range moved a caller into the
   target and a later range moves the function it calls. Without the repair
   one part of the engine deletes the name and the import writer adds the new
   one, and neither knows of the other's edit. When the deleted name stood
   last in the import, the engine joins two names, as in `isCodeisRecord`,
   and the move adds diagnostics 2305 and 2304. When it was the import's only
   name, the engine stops with
   `Debug Failure. False expression: Changes overlap`. The repair hands the
   deletion to the target's import writer, which then writes the import once,
   as it does for the source's imports.
9. `getUsageInfo` keeps an earlier runtime use when a later reference in the
   same scope is valid in a type-only position, such as `z.object()` followed
   by `z.infer` or a value call followed by `typeof`. In the published
   engine, `oldImportsNeededByTargetFile` reads the tuple `prevIsTypeOnly`
   instead of `prevIsTypeOnly[0]`, and `targetFileImportsFromOldFile` and
   `oldFileImportsFromTargetFile` overwrite earlier entries without checking
   their previous boolean. Under `verbatimModuleSyntax` the engine then writes
   a type-only import and the move adds diagnostic 1361.

The tool's promise is the one of **What the command does**: it makes only the
corrections of steps 4 to 8 and writes nothing when a move adds a TypeScript 6
diagnostic. A move can pass that check and still read a different value, on
the published engine and on the patched one. The patch leaves every fault
outside the nine shapes to TypeScript. When the engine stops on one, step 3
refuses the move with the engine's message. One such fault is known: a moved
statement that uses the default import of a JSON file stops the engine with
`Debug Failure. False expression.` Two moves end differently on the patched
engine, and it accepts both without a diagnostic:

1. A loop declares a `let` or `const` in its head and a `var` in its body,
   and it moves away from a reader of that `var`. The published engine
   refuses the move only because it takes the head's name for a name of the
   file. When a global of the same name is in scope, the reader then reads
   that global.
2. Two files import different assets under one name through one wildcard
   declaration, such as `declare module "*.wasm?url"`, and a reader moves
   from one to the other. The published engine stops with a `Debug Failure`.
   The patched engine counts the target's import as present, so the reader
   then reads the target's asset.

The fixtures in `src/__tests__/engine-repairs.test.ts` prove each repaired
shape and fail when the patch is missing. Two more prove the limits of the
repairs: the other form of import under one name, and the `var` in a loop's
head. Every user of TypeScript 6 in the workspace loads the patched file. The
seven functions of **Move to file** serve only **Move to file**, **Move to a
new file** and paste with imports. `addImportFromExportedSymbol` also serves
the code fixes that import a name. The patch changes only what it does when
its caller asks for the export it passes, and only `addTargetFileImports`
asks. Only `addTargetFileImports` calls `addImportForModuleSymbol`.
`doAddExistingFix` serves every fix that adds a name to an import. The
patch changes only what it does for an import that also loses a name, and
only **Move to file** and **Move to a new file** take a name from an import.

The entry names the exact version, so the patch never reaches the TypeScript 7
package that the alias `@typescript/native` resolves under the same package
name. Repo Edu does not set `allowUnusedPatches`, so once the lockfile resolves
a newer TypeScript 6, `pnpm install` stops with `ERR_PNPM_UNUSED_PATCH`. A
session then moves the patch to the new version:

1. Remove the entry from `patchedDependencies`, keeping its comment, and
   delete the old patch file. Git keeps the old patch's text. Then finish the
   update that stopped, so that the lockfile holds the new version: run its
   command again, such as `pnpm deps:latest`, or run `pnpm install` on a
   branch whose lockfile already holds the new version.
2. Run `pnpm patch typescript@<new version>`. In the folder it prints, make
   the old patch's changes in `lib/typescript.js`, in the ten functions and
   the helper named above. Their line numbers differ between versions. An
   edit folder that an earlier patch left under `node_modules/.pnpm_patches`
   stops the command with `ERR_PNPM_EDIT_DIR_NOT_EMPTY`. Pass
   `--edit-dir <empty folder>` then.
3. Run `pnpm patch-commit <folder>`. pnpm writes the patch file, the entry and
   the lockfile, and installs. This command and `pnpm patch` need pnpm's
   package store, which a chat sandbox cannot reach, so each runs outside the
   sandbox.
4. Rename the patch file from `typescript@<version>.patch` to
   `typescript-<version>.patch` and change its entry to match. The commit's
   leak scan reads the `@` form as an email address.
5. Run `pnpm test tools/statement-move`. The repair fixtures prove the moved
   patch.

## Conventions

- `src/move-service.ts` is the only module that calls the TypeScript language
  service. A future engine change stays inside it.
- The service host passes `ts.sys.realpath`. pnpm links one package into
  several `node_modules` folders, and without real paths the service loads it
  twice and reports false errors between the copies.
- Diagnostics are compared by file, code and message, counted per occurrence,
  because positions shift when code moves. A diagnostic that moves with its
  statement into the target therefore counts as new.
