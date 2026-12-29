# @plainworks/binaries

> The external binaries the gates run (actionlint, gitleaks, lychee, zizmor), pinned by version and SHA-256.

Dev-only, never published. `plainworks-binaries <tool> [args...]` downloads the pinned release on first use into `node_modules/.cache/`, verifies its checksum, and runs it. `plainworks-binaries --fetch` downloads all of them up front. To update a tool, change its version and digests together in [`src/pins.ts`](src/pins.ts), from the release's published checksums.
