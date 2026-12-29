import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { addStarterTooling, SHARED_TOOLING_FILES } from "./starter"

const repoRoot = resolve(import.meta.dirname, "..", "..", "..", "..")

let destDir: string

beforeEach(() => {
  destDir = mkdtempSync(join(tmpdir(), "create-plainworks-starter-"))
  addStarterTooling({ repoRoot, destDir, kitPackages: ["@plainworks/ui", "@plainworks/app"] })
})

afterEach(() => {
  rmSync(destDir, { recursive: true, force: true })
})

const read = (path: string): string => readFileSync(join(destDir, path), "utf8")

describe("addStarterTooling", () => {
  it("adds CI, Dependabot, agent instructions, and the repository's own guard", () => {
    for (const file of [
      ".github/workflows/ci.yml",
      ".github/workflows/copilot-setup-steps.yml",
      ".github/dependabot.yml",
      ".github/copilot-instructions.md",
      "AGENTS.md",
      "CLAUDE.md",
    ]) {
      expect(existsSync(join(destDir, file)), file).toBe(true)
    }
    for (const file of SHARED_TOOLING_FILES) {
      expect(read(file)).toBe(readFileSync(join(repoRoot, file), "utf8"))
    }
  })

  it("delays new releases except the kit packages the project pins", () => {
    expect(read("_bunfig.toml")).toContain("minimumReleaseAge = 604800\n")
    expect(read("_bunfig.toml")).toContain(
      'minimumReleaseAgeExcludes = [\n  "@plainworks/app",\n  "@plainworks/ui",\n]\n',
    )
  })

  // The starter's secret scan and the kit's gates must run the same verified gitleaks release.
  it("pins the same gitleaks release as the kit", () => {
    const pins = readFileSync(join(repoRoot, "internal/binaries/src/pins.ts"), "utf8")
    const workflow = read(".github/workflows/ci.yml")
    const version = workflow.match(/GITLEAKS_VERSION: "([^"]+)"/)?.[1]
    const digest = workflow.match(/GITLEAKS_SHA256: "([0-9a-f]{64})"/)?.[1]
    expect(pins).toContain(`const GITLEAKS = "${version}"`)
    expect(pins).toContain(`sha256: "${digest}"`)
  })
})
