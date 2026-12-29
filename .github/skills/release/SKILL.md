---
name: release
description: "plainworks: Prepare or publish a release through the repository's version, validation, and supply-chain gates."
---

# Release

Releases are Changesets-driven and publish to npm only through [`release.yml`](../../workflows/release.yml); a local publish cannot carry provenance. Policy: [Dependencies and supply chain](../../engineering.md#dependencies-and-supply-chain) and [Public API and stability](../../engineering.md#public-api-and-stability).

## Release line

- Pre mode is on (`.changeset/pre.json`, tag `alpha`), so versions are `0.1.0-alpha.N`. Never hand-edit `pre.json` or versions; `check-versions` guards the line.
- Publish under the `alpha` dist-tag, never `latest`.
- Stable `0.1.0` needs the written stability policy first; without it, refuse. Then `bun run changeset pre exit`, commit, version, and publish under `latest`.

## Prepare

1. **Confirm there is something to release:** `bun run changeset status`. With no pending changesets, stop. Fix a missing or stale [package note](../../../.changeset/README.md) first.
2. **Run full acceptance:** `bun run verify`, then `bun run --filter create-plainworks smoke` (packs every package, scaffolds a starter against the tarballs, and runs its gates).
3. **Audit:** run the [review](../review/SKILL.md) project audit and walk the [security checklist](../../security-checklist.md). `bun run plainworks-release pack packages/<name>` shows a package as npm will receive it. After a shadcn CLI bump, `shadcn.lock.json` must record the catalog version ([update-atoms](../update-atoms/SKILL.md)).
4. **Version:** `bun run version:packages`, then review the bumps, consumed changesets, and changelog entries. Pre-1.0, a breaking change bumps minor.
5. **Land through a PR:** branch `kbukum/release-<date>` from `main`, commit `chore(release): version packages`, and open a draft PR. Never push the bump to `main`.

## Publish

After the maintainer merges:

1. Run the `Release` workflow on `main` with `dist-tag` `alpha` and approve the `release` environment. Re-runs skip published versions.
2. Tag merged `main`: `git switch main && git pull --ff-only && bun run changeset git-tag && git push --follow-tags`.

Trusted publishing needs one-time [maintainer setup](../../../SECURITY.md#maintainer-setup), including for every new package.

## Acceptance

- [ ] `verify` and the smoke are green; the security checklist holds
- [ ] Versions, changelogs, and lockfile come from `version:packages`
- [ ] The workflow published with provenance and tags are pushed

The agent prepares the version bump; the maintainer merges, publishes, and tags unless they ask otherwise. Never publish from a dirty tree, and never publish private workspaces.
