# Dependency currency

Keep every resolved package current, including transitive dependencies. Renovate
uses `renovate.json` for routine updates.

## Renovate

Private workspace manifests pin direct dependencies to exact versions through
`saveExact: true` in `pnpm-workspace.yaml` and `:pinAllExceptPeerDependencies`
in `renovate.json`. Renovate rules alone move direct dependencies, while Sunday
lockfile maintenance advances transitive packages within range only.

Renovate opens ordinary update branches on Saturday between 12:00 and 22:00
Amsterdam time. A longer window let releases that matured during it open a second
batch after the first had landed. An open branch still rebases and lands outside
the window. At most three branches can be open, enough for the non-major batch
and two other updates. Each branch reruns CI whenever `main` advances. Pull
requests have no separate concurrency or hourly limit, so every failed branch
becomes visible.

One branch batches all minor, patch, pin and digest updates, including those for
new dependencies. Renovate lands one branch per run. On a still `main` the batch
needs only one CI run and one landing, though one failing update holds the batch.
Each major update gets its own branch because it can break separately. Major
updates of the peer-coupled Anthropic and MCP SDKs share a branch so they move
in lockstep.

Routine non-major updates wait 7 days before adoption so others encounter early
bugs first. Both `renovate.json` (`minimumReleaseAge`) and `pnpm-workspace.yaml`
(`minimumReleaseAge: 10080`) enforce that 7-day cutoff strictly during
resolution, lockfile refreshes and CI installs. Security fixes bypass
Renovate's wait and run at any time. Enabling
`toolSettings.pnpmMinimumReleaseAgeExcludeSecurityUpdates` lets Renovate add
each patched version to `minimumReleaseAgeExclude` in `pnpm-workspace.yaml`
so pnpm installs it immediately, and pnpm prunes stale exact entries once
superseded. After CI passes on a `renovate/**` branch, the update fast-forwards
onto `main`. CI failure opens a pull request.

Electron carries the runtime and stays outside the batch. Its patch and minor
updates run weekly with a 2-day maturity window on Mondays. A bare `electron`
entry in `minimumReleaseAgeExclude` lets pnpm accept that shorter window, which
remains isolated because `apps/desktop/package.json` pins `electron` exact.
Major Electron updates run monthly after 7 days. CI must package and smoke-run
the desktop app before these branches fast-forward.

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
