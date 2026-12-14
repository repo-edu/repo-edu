# Dependency currency

Keep every resolved package current, including transitive dependencies. Renovate
uses `renovate.json` for routine updates.

## Renovate

Private workspace manifests pin direct dependencies to exact versions through
`saveExact: true` in `pnpm-workspace.yaml` and `:pinAllExceptPeerDependencies`
in `renovate.json`. Renovate rules alone move direct dependencies, while Sunday
lockfile maintenance advances transitive packages within range only.

Renovate opens ordinary update pull requests on Saturday between 12:00 and 22:00
Amsterdam time. At most three branches can be open, enough for the non-major
batch and two other updates. Pull requests have no separate concurrency or
hourly limit. Automerge is disabled, `rebaseWhen` is `never` and
`updateNotScheduled` is `false` (including for lockfile maintenance), so
Renovate never rebases open branches when `main` advances, triggers no automatic
CI runs and never merges on its own.

One branch batches all minor, patch, pin and digest updates, including those for
new dependencies, so the batch needs one manual CI run and one landing, though
one failing update holds the batch. Each major update gets its own branch
because it can break separately. Major updates of the peer-coupled Anthropic and
MCP SDKs share a branch so they move in lockstep.

Routine non-major updates wait 7 days in `renovate.json` (`minimumReleaseAge`)
before adoption so others encounter early bugs first. `pnpm-workspace.yaml`
enforces a strict 5-day floor (`minimumReleaseAge: 7200`) during resolution,
lockfile refreshes and CI installs, leaving a 2-day buffer so lagging optional
platform subpackages do not abort Renovate's lockfile refresh. Security fixes
bypass Renovate's wait and open at any time. Enabling
`toolSettings.pnpmMinimumReleaseAgeExcludeSecurityUpdates` lets Renovate add
each patched version to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`
so pnpm installs it immediately, and pnpm prunes stale exact entries once
superseded. To land an open Renovate branch, tick its rebase checkbox if `main`
moved, run `CI` manually against that branch in GitHub Actions and merge or
fast-forward once green.

Electron carries the runtime and stays outside the batch. Its patch and minor
updates open weekly with a 2-day maturity window on Mondays. A bare `electron`
entry in `minimumReleaseAgeExclude` lets pnpm accept that shorter window, which
remains isolated because `apps/desktop/package.json` pins `electron` exact.
Major Electron updates open monthly after 7 days. Run `CI` so it packages and
smoke-runs the desktop app before merging these branches.

## Changing dependencies

- For local or out-of-band catch-up, use `pnpm deps:latest`
  (`pnpm up -r --latest && pnpm dedupe`). It updates direct dependencies to the
  latest exact versions allowed by `minimumReleaseAge` and re-resolves
  transitives within range. Accept upstream lag when a current parent constrains
  a package to an older version. Never use `pnpm.overrides` to force it past
  that range.
- When adding, promoting or replacing a dependency, check the published version
  with `pnpm view <pkg> version`. Adopt current at its exact version unless a
  concrete repo constraint requires holding an older version. Record the reason
  in the plan or commit body.
- The default pnpm catalog owns the version of a desktop runtime external shared
  by multiple workspace manifests. A new consumer uses the catalog version.
  Promote a package across the desktop runtime boundary separately from upgrading it.
- Apply the [release license policy](../../tools/release/CLAUDE.md) to the installed
  evidence. A new version alone must never require clarification or an approval-list
  edit. Tests cover that behaviour independently of any package's notice layout.
