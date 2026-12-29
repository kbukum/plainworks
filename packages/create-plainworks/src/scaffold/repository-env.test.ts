import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { defaultCommandRunner } from "../cli/execute"
import { initGit } from "./finalize"

let root: string | undefined

afterEach(() => {
  vi.unstubAllEnvs()
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
})

it("initializes the new project, not the repository a git hook points at", () => {
  mkdirSync(".turbo", { recursive: true })
  root = mkdtempSync(resolve(".turbo", "git-hook-"))
  const sentinel = join(root, "sentinel")
  const project = join(root, "project")
  mkdirSync(project)
  writeFileSync(join(project, "package.json"), "{}\n")
  execFileSync("git", ["init", "--quiet", sentinel])
  const config = join(sentinel, ".git", "config")
  const before = readFileSync(config, "utf8")
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null")
  vi.stubEnv("GIT_DIR", join(sentinel, ".git"))

  initGit(project, defaultCommandRunner)

  expect(readFileSync(config, "utf8")).toBe(before)
  const commits = (dir: string): string =>
    execFileSync("git", ["--git-dir", join(dir, ".git"), "rev-list", "--all", "--count"], {
      encoding: "utf8",
    }).trim()
  expect(commits(sentinel)).toBe("0")
  expect(commits(project)).toBe("1")
})
