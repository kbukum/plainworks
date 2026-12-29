// Runs only from `repository-env.test.ts`, with `GIT_DIR` naming a sentinel repository, as a git
// hook leaves it. It writes to a repository the way a test helper does.

import { execFileSync } from "node:child_process"
import { test } from "vitest"

test("git writes stay in the directory a test names", () => {
  const cwd = process.env.FIXTURE_REPOSITORY
  execFileSync("git", ["init", "--quiet"], { cwd })
  execFileSync("git", ["config", "user.name", "Test User"], { cwd })
})
