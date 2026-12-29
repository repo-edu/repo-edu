# repo-edu

[![CI](https://github.com/repo-edu/repo-edu/actions/workflows/ci.yml/badge.svg)](https://github.com/repo-edu/repo-edu/actions/workflows/ci.yml)
[![Docs](https://github.com/repo-edu/repo-edu/actions/workflows/docs.yml/badge.svg)](https://github.com/repo-edu/repo-edu/actions/workflows/docs.yml)

> Active development — contracts and command output may change.

Import rosters from your LMS, manage student repositories, and validate assignments — from a desktop
app or the command line.

**[Documentation](https://repo-edu.github.io/repo-edu/)** |
**[Getting Started](https://repo-edu.github.io/repo-edu/getting-started/installation/)**

## Features

- **LMS integration** (Canvas, Moodle) — verify connections, import rosters, sync group sets.
- **Git provider integration** (GitHub, GitLab, Gitea) — verify connections,
  plan/create/clone/delete repositories.
- **Desktop app** — interactive workflows for roster importing and repository management.
- **CLI (`redu`)** — scripted operations for validation and CI pipelines.
- **Shared business logic** across all targets via typed workflows and a
  [ports-and-adapters architecture](https://repo-edu.github.io/repo-edu/development/architecture/).

## Install

repo-edu ships as a desktop app and a CLI (`redu`), both pre-built. Per-platform notes are in the
[installation guide](https://repo-edu.github.io/repo-edu/getting-started/installation/).

### Desktop app

| Platform | Download |
|----------|----------|
| macOS (Apple Silicon) | [RepoEdu-mac-arm64.dmg](https://github.com/repo-edu/repo-edu/releases/latest/download/RepoEdu-mac-arm64.dmg) |
| Windows (x64) | [RepoEdu-win-x64.exe](https://github.com/repo-edu/repo-edu/releases/latest/download/RepoEdu-win-x64.exe) |
| Windows (ARM64) | [RepoEdu-win-arm64.exe](https://github.com/repo-edu/repo-edu/releases/latest/download/RepoEdu-win-arm64.exe) |
| Linux, Debian/Ubuntu (x64) | [RepoEdu-linux-amd64.deb](https://github.com/repo-edu/repo-edu/releases/latest/download/RepoEdu-linux-amd64.deb) |
| Linux, Debian/Ubuntu (ARM64) | [RepoEdu-linux-arm64.deb](https://github.com/repo-edu/repo-edu/releases/latest/download/RepoEdu-linux-arm64.deb) |

macOS builds are Apple Silicon only and notarized. Windows installers are unsigned, so the first
launch shows a SmartScreen prompt (More info, then Run anyway). Install the Linux package with
`sudo apt install ./RepoEdu-linux-amd64.deb`; the desktop app supports the Debian family only.

### CLI (`redu`)

macOS / Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/repo-edu/repo-edu/main/scripts/install-cli.sh | sh
```

Or download a binary directly:
[macOS (Apple Silicon)](https://github.com/repo-edu/repo-edu/releases/latest/download/redu-darwin-arm64),
[Linux x64](https://github.com/repo-edu/repo-edu/releases/latest/download/redu-linux-x64),
[Linux ARM64](https://github.com/repo-edu/repo-edu/releases/latest/download/redu-linux-arm64). The
CLI is not distributed for Windows.

CLI and desktop data share the platform app-data root on supported CLI platforms: macOS
`~/Library/Application Support/repo-edu` and Linux `${XDG_CONFIG_HOME:-~/.config}/repo-edu`. The
Windows desktop app stores data under `%APPDATA%\repo-edu`.

## Development

Install [pnpm](https://pnpm.io/installation) to build from source. The root
[`package.json`](package.json) pins pnpm and Node.js for local development and CI.
`pnpm install` downloads the pinned Node.js runtime for workspace scripts.

```bash
git clone https://github.com/repo-edu/repo-edu.git
cd repo-edu
pnpm install         # also installs the pre-commit leak scan hook
pnpm check           # fix + typecheck + build:types + check:fixtures + architecture checks
# Optional full validation (includes tests):
pnpm validate
```

Every commit runs `pnpm leak-scan` through a git hook. Install the scanner once with
`brew install betterleaks`; [leak-scan.md](leak-scan.md) has the rules and the rest of the setup.

Run the desktop app:

```bash
pnpm dev
```

Build and run the CLI from source:

```bash
pnpm build:cli
./apps/cli/dist/redu --help
```

Run the docs site locally:

```bash
pnpm docs:dev
```

## Workspace Scripts

| Command          | Description                                                  |
| ---------------- | ------------------------------------------------------------ |
| `pnpm fmt`       | Biome format + markdown format                               |
| `pnpm fix`       | Biome auto-fix                                               |
| `pnpm check`     | fix + typecheck + build:types + check:fixtures + architecture |
| `pnpm test`      | Run all package tests workspace-wide                         |
| `pnpm test tools/audit-round` | Run tests for one workspace package              |
| `pnpm test <test file>...` | Run named test files of one workspace package       |
| `pnpm validate`  | `check` + `test` (full validation)                           |
| `pnpm dev`       | Run desktop Electron app                                     |
| `pnpm docs:dev`  | Run docs dev server                                          |
| `pnpm file-sizes`| Tree-style line/file counts per subfolder                    |
| `pnpm leak-scan` | Leak scan of the whole staged tree (the pre-commit hook)     |
| `pnpm leak-scan:git` | Leak report over every commit                            |

## Workspace Structure

```text
repo-edu/
├── apps/
│   ├── desktop/                    # Electron shell (main/preload/renderer bridge)
│   ├── cli/                        # TypeScript CLI (redu)
│   └── docs/                       # Static Astro/Starlight documentation site
└── packages/
    ├── domain/                     # Pure domain logic + invariants
    ├── application/                # Workflow orchestration / use-cases
    ├── application-contract/       # Typed workflow catalog + client contract
    ├── renderer-app/               # Shared React application
    ├── ui/                         # Shared UI component library
    ├── renderer-host-contract/     # Renderer-safe host capability contract
    ├── host-runtime-contract/      # Runtime port contracts (http/process/fs)
    ├── host-node/                  # Node host adapters
    ├── integrations-lms-contract/  # LMS integration contract
    ├── integrations-lms/           # LMS integration implementations
    ├── integrations-git-contract/  # Git provider integration contract
    ├── integrations-git/           # Git provider integration implementations
    ├── integrations-llm-contract/  # Provider-neutral prompt/reply LLM contract
    ├── integrations-llm/           # Shipped Claude/Codex prompt/reply adapters
    ├── claude-coder/               # Private dev-only Claude Code fixture coder
    ├── test-fixtures/              # Shared domain fixture generation (faker-based)
    └── integration-tests/          # E2E workflow tests against live Git providers
```

## Acknowledgments

- Repository operation concepts are inspired by [RepoBee](https://github.com/repobee/repobee).
- Early Python GUI work was developed by Jingjing Wang.
- The current TypeScript monorepo redesign and Electron desktop app are by Bert van Beek.

## License

MIT. See [LICENSE](LICENSE).

## Proprietary dev dependency

The private `@repo-edu/claude-coder` workspace package depends on
`@anthropic-ai/claude-agent-sdk` for dev-only fixture generation. That SDK is
proprietary and includes non-redistributable Claude Code runtime assets. It is
not part of the released desktop prompt/reply LLM integration, which uses the
redistributable `@anthropic-ai/sdk` package for Claude API-key mode and the
user-installed Claude CLI for subscription mode.
