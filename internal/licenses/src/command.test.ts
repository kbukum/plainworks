import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { findViolations, runCommand } from "./command"

let root: string

function manifest(path: string, content: object): void {
  mkdirSync(join(root, path), { recursive: true })
  writeFileSync(join(root, path, "package.json"), JSON.stringify(content))
}

function effects() {
  return { stdout: vi.fn(), stderr: vi.fn() }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "plainworks-licenses-"))
  manifest(".", { name: "root", workspaces: ["packages/*"] })
  manifest("packages/a", {
    name: "a",
    dependencies: { permissive: "1.0.0" },
    optionalDependencies: { "not-installed": "1.0.0" },
  })
  manifest("node_modules/permissive", {
    name: "permissive",
    version: "1.0.0",
    license: "(MIT OR GPL-3.0-only)",
    dependencies: { transitive: "1.0.0" },
  })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("runCommand", () => {
  it("passes when every transitive dependency has an allowed license", () => {
    manifest("node_modules/transitive", {
      name: "transitive",
      version: "2.0.0",
      licenses: [{ type: "BSD-2-Clause" }],
    })
    const io = effects()

    expect(runCommand([root], io)).toBe(0)
    expect(io.stdout).toHaveBeenCalledWith(expect.stringContaining("2 dependencies"))
  })

  it("fails and names a transitive dependency with a disallowed license", () => {
    manifest("node_modules/transitive", {
      name: "transitive",
      version: "2.0.0",
      license: "GPL-3.0-only",
    })
    const io = effects()

    expect(runCommand([root], io)).toBe(1)
    expect(io.stderr).toHaveBeenCalledWith(
      expect.stringContaining("transitive@2.0.0: GPL-3.0-only"),
    )
  })

  it("fails when a required dependency is missing", () => {
    expect(() => runCommand([root], effects())).toThrow(/transitive.*not installed/)
  })

  it("rejects extra arguments with a usage error", () => {
    expect(runCommand(["--all"], effects())).toBe(2)
  })
})

describe("findViolations", () => {
  const exceptions = [{ prefix: "@img/libvips-", license: "LGPL-3.0-or-later", reason: "test" }]
  const allowed = new Set(["MIT", "ISC"])

  it("rejects missing, unparseable, and partly allowed licenses", () => {
    const rejected = findViolations(
      [
        { name: "none", version: "1", license: undefined },
        { name: "file", version: "1", license: "SEE LICENSE IN LICENSE" },
        { name: "both", version: "1", license: "MIT AND GPL-3.0-only" },
        { name: "open", version: "1", license: "(MIT OR ISC" },
        { name: "fine", version: "1", license: "(MIT OR Apache-2.0) AND ISC" },
      ],
      allowed,
      exceptions,
    )

    expect(rejected.map((entry) => entry.name)).toEqual(["none", "file", "both", "open"])
  })

  it("limits an exception to its package prefix and license", () => {
    const rejected = findViolations(
      [
        { name: "@img/libvips-linux", version: "1", license: "LGPL-3.0-or-later" },
        { name: "@img/libvips-linux", version: "2", license: "GPL-3.0-only" },
        { name: "other", version: "1", license: "LGPL-3.0-or-later" },
      ],
      allowed,
      exceptions,
    )

    expect(rejected.map((entry) => `${entry.name}@${entry.version}`)).toEqual([
      "@img/libvips-linux@2",
      "other@1",
    ])
  })
})
