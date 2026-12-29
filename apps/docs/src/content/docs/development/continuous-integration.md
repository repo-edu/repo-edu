---
title: Continuous Integration
description: How CI validation is structured, the cross-platform matrix, and the Electron-on-CI failure that took many commits to resolve
---

CI checks all five supported platforms by default. To avoid waiting for a macOS
runner, open **Actions → CI → Run workflow** and tick **Skip macOS arm64 (CI-min)**.
The run appears as **CI-min** and keeps both Linux jobs, both Windows jobs and
the usual Git integration checks. Releases always run full CI.

## Workflow layout

All CI logic lives in `.github/workflows/`. The validation steps are defined
once and reused across platforms:

- `ci-platform.yml` — the reusable workflow (`workflow_call`) that owns every
  validation step: setup, runner assertions, format/lint/typecheck, build,
  test, and runtime validation. This is the single source of truth for what CI
  does.
- `ci-<platform>.yml` — thin dispatchable wrappers (one per platform) that pass
  a runner label and per-platform policy into `ci-platform.yml`. Each is also
  runnable on its own via `workflow_dispatch` for isolating a single platform.
- `ci.yml` calls the platform workflows and the live Git integration workflow.
  Only manual runs (`workflow_dispatch`) offer `skip_macos`. Releases use
  `workflow_call`.
- `ci-git-integration.yml` runs Gitea and GitLab in pinned Docker containers
  on each run's own Linux runner. These jobs can run concurrently across
  branches. When GitHub is selected, a second job tests the same commit after
  Gitea and GitLab pass. Only this job queues for the shared GitHub test
  organisation. The workflow also runs directly on `main` when Git integration
  code, its contracts, the live harness or the Node HTTP port changes.

The GitHub part is deliberately rate-bound. The job tests GitHub on every
`main` and release run. On a `renovate/**` ref it tests GitHub only when the
branch changes the declared version of `@octokit/rest` or `@gitbeaker/rest` in
`packages/integrations-git/package.json`, because a run that leaves the Git
client libraries alone would create content in the test organisation with
nothing to prove. One suite run seeds one fixture that the Clone, Discover and
Update tests share, spaces every mutation, treats GitHub's 403 or 429
rate-limit reply as terminal, does not retry it and prints its write count when
it ends. Local runs also permit one GitHub content-creation suite per hour,
counted from the run's first mutation, so a run that creates nothing does not
fill the hour. This keeps a small fix from multiplying repository creation
while GitHub's secondary limit is active.

A shared composite action, `.github/actions/setup`, installs pnpm and Node and
runs `pnpm install --frozen-lockfile`. It is the only place that performs the
install, so dependency setup never drifts between platforms.

## Platform matrix

Full CI validates five platform and architecture combinations. Each wrapper
sets the runner, how the desktop runtime check runs (`runtime_validation`) and
whether the runner checks Markdown formatting (`format_check`).

| Platform | Runner | Runtime validation | Format check |
|----------|--------|--------------------|--------------|
| linux-x64 | `ubuntu-latest` | `linux-xvfb` | yes |
| linux-arm64 | `ubuntu-24.04-arm` | `linux-xvfb` | yes |
| macos-arm64 | `macos-15` | `plain` | yes |
| windows-x64 | `windows-latest` | `plain` | yes |
| windows-arm64 | `windows-11-arm` | `plain` | no |

`format_check` is disabled on windows-arm64 because `rumdl` has no prebuilt
binary for that target. The other runners check Markdown formatting in both
CI modes.

`ci-platform.yml` asserts the running architecture before doing any work (for
example `uname -m` must be `aarch64` on linux-arm64) and rejects any unsupported
`platform` or `runtime_validation` value up front, so a typo fails loudly
instead of silently skipping a conditional step.

## Shared setup invariants

A few small fixes removed recurring noise and drift from every run:

- **pnpm version ownership.** The verified pnpm version lives in the root
  `package.json` `packageManager` field. `pnpm/action-setup` reads it from
  there, so CI and local installs use the same pnpm and the version is owned in
  exactly one place.
- **Node 24 for actions.** `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: "true"` is set
  workspace-wide to run JavaScript actions on Node 24 and suppress the Node 20
  deprecation warnings the runners emit.
- **Build-script gating.** Native packages that need a postinstall build step
  (Electron, esbuild, sharp, koffi, bun, electron-winstaller) are
  listed under `allowBuilds` in `pnpm-workspace.yaml`. This is pnpm's canonical
  mechanism for letting trusted packages run their install scripts.

## The Electron-on-CI problem

The hard part was the desktop runtime validation step, which builds the Electron
app and then launches it to exercise the tRPC wiring against a fixture. It
failed for a long run of commits, and most of the obvious fixes either did
nothing or moved the symptom around.

### Symptom

Under pnpm 11 on a **cold** CI store, the npm `electron` package's postinstall
reports success (exit 0, prints "Done") but leaves its `dist/` directory grossly
incomplete: only `locales/`, with no binary, no `path.txt` and no
`LICENSES.chromium.html`. pnpm swallows the postinstall output, so the install
looks clean. Anything that then resolves Electron from the npm package fails:
`require("electron")` throws "Electron failed to install correctly", and the
release license gate cannot find the Chromium notices.

Local development never hit this, because a warm pnpm store already holds a
complete Electron.

### Diagnosis and fix

The failure first surfaced on the macOS runner, which made it look
macOS-specific. Mirroring the exact same runtime validation onto a Linux arm64
runner, with the architecture held constant so the operating system was the only
changed variable, reproduced it identically. That ruled the OS out and proved a
platform-general pnpm 11 cold-store install bug, so the fix could target the real
cause.

The reliable Electron on a CI runner is the one `electron-builder` downloads when
it packages the app, not the half-installed npm package. `pnpm build` runs before
runtime validation, so a complete packaged app already exists under
`apps/desktop/release/` by the time the check runs. Under CI, runtime validation
requires that packaged executable for the host platform
(`RepoEdu.app/Contents/MacOS/RepoEdu` on macOS, `release/linux-*-unpacked/repo-edu`
on Linux, `release/win-*-unpacked/RepoEdu.exe` on Windows). The validator fails
if that packaged executable is missing instead of falling back to the npm
package. Outside CI, the same script still tries `require("electron")` first for
source-tree runtime checks and falls back to a packaged executable only when the
npm package is unusable. The release license gate applies the same fallback to
source the Chromium notices from the packaged app.

Already investigated and ruled out as neither cause nor fix: code signing and
notarization, the runner OS version, and disabling the pnpm side-effects cache.

## Runtime validation modes

The `runtime_validation` input controls how the desktop launch check runs:

- `plain` — launch the validator directly (macOS and Windows runners).
- `linux-xvfb` — install `xvfb` and run under `xvfb-run`, since Linux runners
  have no display server. Electron is also launched with `--no-sandbox` on Linux
  CI.
- `none` — skip the runtime check entirely.

## Relationship to Renovate

Renovate opens update pull requests on `renovate/**` branches without automatic
rebasing, CI runs or merging (`automerge: false`, `rebaseWhen: "never"` and
`updateNotScheduled: false`). When ready to land an update, tick the branch's
rebase checkbox if `main` moved, dispatch `ci.yml` manually against that
`renovate/**` branch and merge or fast-forward once green. Both CI and CI-min
run the live Gitea and GitLab tests, adding GitHub only when the branch changes
a Git client library.

Only the live GitHub test step receives the token and test organisation. A
release runs both provider jobs through `ci.yml` and requires them to pass.
