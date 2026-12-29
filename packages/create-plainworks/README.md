# create-plainworks

> The plainworks project initializer. One command scaffolds a wired, runnable app that assembles the published `@plainworks/*` surfaces over a local mock backend — so you start from a working spine, not a bare React app.

Part of the [plainworks](../../README.md) kit.

## Quickstart

> **Not on npm yet.** These commands work once `create-plainworks` is published.

```sh
npm create plainworks my-app
# or
bunx create-plainworks my-app
```

Then:

```sh
cd my-app
npm run dev
```

The generated app boots **with data** on first run — a seeded mock backend serves its domain over real HTTP, so the client, RSC prefetch, and live stream all read one set of fixtures with no external service to stand up.

Bundled **demo sign-in** also works without another service. Ordinary `next dev`, `next build`, and `next start` use request-local auth over opt-in SQLite persistence, with the native `better-sqlite3` dependency explicitly trusted for Bun installation. Development safely initializes a private local key once; production-mode demo use requires `PLAINWORKS_DEMO_AUTH=1` and a configured `SESSION_ROOT_KEY`. Sessions survive ordinary restart. No Go runtime or custom Next server is required.

## What you get

A minimal but fully wired host: the composition kernel, `theme`, `query`, `channel`, `state`, `ui`, and `auth` (BFF `__Host-` cookie by default) over the generic `mocks` primitives, with a small starter domain. It follows the kit's rules by construction — explicit factories whose lifetime the host owns (no module-level singletons), the neutral/client/server three-bucket split, and server-only token custody kept out of the client graph. The config is plain and fully yours to edit; there is no black-box runtime.

## Options

| Flag | Default | Effect |
| --- | --- | --- |
| `--host <name>` | `next` | Host template to generate. `next` ships today; the flag is the seam for more. |
| `--no-install` | install | Skip installing dependencies. |
| `--no-git` | git init | Skip initializing a git repository. |
| `-y`, `--yes` | prompt | Accept defaults without prompting (for CI). |
| `-h`, `--help` | — | Show help. |

## Security and agent tooling

Every generated project starts with:

- A CI workflow with SHA-pinned actions and read-only permissions: locked install, typecheck, build, dependency audit (high and above), and a `gitleaks` history scan.
- Dependabot with a 7-day cooldown (the `npm` ecosystem unless you scaffold with Bun) and a `bunfig.toml` minimum release age. The kit's own packages are exempt.
- The agent guard hook for Copilot and Claude Code, plus `AGENTS.md`, `CLAUDE.md`, and project instructions.

The workflow installs from `bun.lock` or `package-lock.json`; with another package manager, add its locked install.

## Versions

The generated `package.json` resolves workspace protocol ranges so the scaffolded project stands alone: every `@plainworks/*` dependency is pinned to the exact published version this initializer ships with, and shared third-party dependencies are resolved from the catalog semver ranges (no `workspace:` or `catalog:` protocols leak). A drift check keeps that version map in sync with the monorepo catalog.

## Ejectable app shape

The starter is built from the app profile used in this repo. Inside the monorepo its `tsconfig` extends `../../tsconfig.app.json`; eject writes a standalone equivalent so the app can live outside the workspace. Eject also drops repo-only gates and private tooling (`test`, `check-production`, the unit-test toolchain, `@plainworks/bundle-exclusion`, and `@plainworks/vitest-config`). `@plainworks/testkit` stays because the starter ships Playwright flows.

Eject excludes `.private/` at any depth, including SQLite databases, journals and root keys. Generated projects keep that directory gitignored. Local SQLite needs a writable local volume; multi-machine, ephemeral serverless and Edge deployments must supply shared persistence and an external identity provider.
