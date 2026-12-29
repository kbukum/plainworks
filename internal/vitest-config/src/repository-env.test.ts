import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { afterEach, expect, it } from "vitest"

const src = import.meta.dirname
const vitest = join(
  dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
  "vitest.mjs",
)
let root: string | undefined

afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
})

it("keeps a test run under a git hook out of the hook's repository", () => {
  const scratch = resolve(src, "..", ".turbo")
  mkdirSync(scratch, { recursive: true })
  root = mkdtempSync(join(scratch, "git-hook-"))
  const sentinel = join(root, "sentinel")
  const other = join(root, "other")
  mkdirSync(other)
  execFileSync("git", ["init", "--quiet", sentinel])
  const config = join(sentinel, ".git", "config")
  const before = readFileSync(config, "utf8")

  execFileSync(
    process.execPath,
    [vitest, "run", "--root", src, "--config", join(src, "git-hook.fixture.config.mjs")],
    {
      env: {
        ...process.env,
        GIT_DIR: join(sentinel, ".git"),
        FIXTURE_REPOSITORY: other,
      },
      stdio: "pipe",
    },
  )

  expect(readFileSync(config, "utf8")).toBe(before)
  expect(readFileSync(join(other, ".git", "config"), "utf8")).toContain("Test User")
}, 60_000)
