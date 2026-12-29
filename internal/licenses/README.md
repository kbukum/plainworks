# @plainworks/licenses

> Fails when an installed dependency's license is outside the allowlist.

Dev-only, never published. `bun run check-licenses` (a `verify` gate) follows every workspace's dependencies and checks each declared SPDX expression against the allowlist and named exceptions in [`src/policy.ts`](src/policy.ts). A missing or unreadable license fails.
