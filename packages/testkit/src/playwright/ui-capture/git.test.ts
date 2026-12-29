import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { UiCaptureError } from "./errors"
import { changedFilesSince, type GitRunner, mergeBaseWith, nodeGitRunner } from "./git"

function fakeGit(answers: Record<string, string | Error>): GitRunner & { calls: string[] } {
  const calls: string[] = []
  const git = async (args: readonly string[]) => {
    const key = args.join(" ")
    calls.push(key)
    const answer = answers[key]
    if (answer === undefined) throw new Error(`unexpected git ${key}`)
    if (answer instanceof Error) throw answer
    return answer
  }
  return Object.assign(git, { calls })
}

describe("nodeGitRunner", () => {
  let root: string | undefined

  afterEach(() => {
    vi.unstubAllEnvs()
    if (root !== undefined) rmSync(root, { recursive: true, force: true })
  })

  it("acts on its directory, not the repository a git hook points at", async () => {
    mkdirSync(".turbo", { recursive: true })
    root = mkdtempSync(resolve(".turbo", "git-hook-"))
    const sentinel = join(root, "sentinel")
    const other = join(root, "other")
    execFileSync("git", ["init", "--quiet", sentinel])
    execFileSync("git", ["init", "--quiet", other])
    const config = join(sentinel, ".git", "config")
    const before = readFileSync(config, "utf8")
    vi.stubEnv("GIT_DIR", join(sentinel, ".git"))

    await nodeGitRunner(["config", "user.name", "Test User"], { cwd: other })

    expect(readFileSync(config, "utf8")).toBe(before)
  })
})

describe("mergeBaseWith", () => {
  it("resolves the commit HEAD shares with the ref", async () => {
    const git = fakeGit({ "merge-base HEAD origin/main": "abc123\n" })
    expect(await mergeBaseWith(git, "origin/main")).toBe("abc123")
  })

  it("fails with a git error that names the ref", async () => {
    const git = fakeGit({
      "merge-base HEAD nope": new Error("fatal: Not a valid object name nope"),
    })
    await expect(mergeBaseWith(git, "nope")).rejects.toThrow(UiCaptureError)
    await expect(mergeBaseWith(git, "nope")).rejects.toMatchObject({
      kind: "git",
      message: expect.stringContaining('"nope"'),
    })
  })
})

describe("changedFilesSince", () => {
  it("lists committed, staged, unstaged, and untracked changes once, sorted", async () => {
    const git = fakeGit({
      "diff --name-only --no-renames -z abc123": "b.ts\0a.ts\0",
      "ls-files --others --exclude-standard --full-name -z -- :/": "c.ts\0a.ts\0",
    })
    expect(await changedFilesSince(git, "abc123")).toEqual(["a.ts", "b.ts", "c.ts"])
  })
})
