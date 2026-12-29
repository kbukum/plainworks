// Vitest setup for every test process. A git hook exports variables (`GIT_DIR`, `GIT_INDEX_FILE`,
// ...) that pin git to its repository, so a test's `git init` or `git config` would rewrite it.

import { execFileSync } from "node:child_process"

const local = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" })
for (const name of local.split("\n").filter(Boolean)) delete process.env[name]
