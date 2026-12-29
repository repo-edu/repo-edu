---
title: Troubleshooting
description: Common setup, runtime, and workflow failures
---

## Installation and build

### `pnpm install` fails

Run `pnpm --version` from the workspace root and compare it with `packageManager`
in the root `package.json`. If the Node.js download fails, check access to
`nodejs.org` and retry `pnpm install` with the committed lockfile.

After installation, `pnpm exec node --version` should match `devEngines.runtime.version`
in the same file. Plain `node --version` may show a different system version.

### Docs build fails on unresolved imports

Run the type-build check and then build the docs site:

```bash
pnpm build:types
pnpm docs:build
```

### Type errors after pulling changes

Rebuild type declarations to pick up new or changed package exports:

```bash
pnpm build:types
pnpm typecheck
```

## Desktop app

### Electron window does not open

- Check the dev output for preload or renderer errors: `pnpm dev`
- Verify that `apps/desktop/src/preload.ts` is exposing `repoEduDesktopHost`. If this bridge is
  missing, the renderer cannot communicate with the main process.

### Desktop exits after a storage failure

Course and settings storage failures end the session. This includes a course
revision mismatch, invalid saved data or an unwritable application-data
directory. The app does not retry the write or restore the failed session.
Read the reported error and correct its cause while the app is closed before
launching again. Production menus do not expose renderer reload or developer tools.

### Shutdown could not be confirmed

The app warns when its child-process controller cannot confirm that outside
work ended. During shutdown it then exits; update installation does not start.
During a command the outcome is unknown and the session continues. The app
never retries that unknown action. Some outside work may still run when the
session continues or the app is launched again.

### Undo doesn't revert a change

Only roster mutations (member edits, group moves, assignment changes) are tracked in undo history.
Course metadata changes (display name, connections, organization) and settings changes save
immediately and cannot be undone.

## CLI

### `redu` requires a course ID

Pass the course ID on each command that operates on a course:

```bash
redu course list
redu course show --course <course-id>
```

### CLI data directory location

The CLI and desktop app share the platform app-data root on supported CLI platforms: macOS
`~/Library/Application Support/repo-edu` and Linux `${XDG_CONFIG_HOME:-~/.config}/repo-edu`. The
Windows desktop app stores data under `%APPDATA%\repo-edu`.

### Command not found after build

The CLI must be built before running:

```bash
pnpm build:cli
./apps/cli/dist/redu --help
```

## LMS and Git connections

### Connection verification fails

- **Authentication error** — check that your API token is valid and has the required permissions.
- **Network error** — verify the base URL is correct and reachable. Canvas URLs typically end in
  `/api/v1`, Moodle URLs in `/webservice/rest/server.php`.
- **Provider error** — the LMS or Git provider returned an unexpected response. Check if the service
  is experiencing downtime.

### LMS import finds no students

- Verify the `lmsCourseId` matches an active course on your LMS.
- Check that students are enrolled (not just invited) in the LMS course.
- Some LMS configurations require specific API scopes to access enrollment data.

### Git username verification marks usernames as invalid

The verification workflow checks whether the username exists on the Git provider. Common causes of
`invalid` status:

- The username is misspelled or uses the wrong case.
- The student's account is on a different Git provider instance than your configured connection.

## Repository operations

### Validation fails before repository creation

Run validation separately to see the full issue list:

```bash
redu validate --assignment "Project 1" --course <course-id>
```

Common issues:

- **Missing Git usernames** — members need Git usernames before repositories can be created. Import
  them from CSV or have students register them.
- **Duplicate repository names** — two groups resolve to the same repository name. Rename one of the
  groups.
- **Empty groups** — groups with no active members cannot derive repository names from member-based
  templates. Check that members are assigned to groups or that repository names were already
  recorded.

### Repositories created but template not pushed

- Verify the template repository exists and is accessible with your Git token.
- Check that the template path is correct (for local templates, the directory must exist and contain
  at least one commit).

### Clone fails for some repositories

- The Git token may lack read access to the organization's repositories.
- Some repositories may have been deleted or renamed after creation.
- Network timeouts on large repositories — retry the clone for the failed groups.

## Tests

### Architecture check fails

Read the violation for the owning repository rule. Runtime-closure failures mean the desktop
renderer or an independent browser-safe root imported a Node built-in through a production
dependency. Move the Node-dependent behavior to `@repo-edu/host-node` or the desktop main process.
Export-source and test-runner failures name the manifest or test file that needs correction.
