import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { hostPlatform, type InstallRuntime, installBinary } from "./install"
import type { Pin, ToolName } from "./pins"

const ARCHIVE = new TextEncoder().encode("pinned release archive")
const DIGEST = createHash("sha256").update(ARCHIVE).digest("hex")

function pins(sha256: string, binary?: string): Readonly<Record<ToolName, Pin>> {
  const archive = { file: "tool.tar.gz", sha256, ...(binary === undefined ? {} : { binary }) }
  const pin: Pin = {
    version: "1.0.0",
    release: "https://example.test/v1.0.0",
    archives: {
      "darwin-arm64": archive,
      "darwin-x64": archive,
      "linux-arm64": archive,
      "linux-x64": archive,
    },
  }
  return { actionlint: pin, gitleaks: pin, lychee: pin, zizmor: pin }
}

function runtime(binaryName = "gitleaks"): InstallRuntime {
  return {
    download: vi.fn(async () => ARCHIVE),
    extract: vi.fn((archive: string, into: string) => {
      writeFileSync(join(into, binaryName), readFileSync(archive))
    }),
  }
}

let cacheDir: string

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), "plainworks-binaries-"))
})

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
})

describe("installBinary", () => {
  it("downloads once, verifies, and reuses the cached binary", async () => {
    const io = runtime()
    const options = { platform: "linux-x64", cacheDir, runtime: io, pins: pins(DIGEST) } as const
    const first = await installBinary("gitleaks", options)
    const second = await installBinary("gitleaks", options)

    expect(second).toBe(first)
    expect(existsSync(first)).toBe(true)
    expect(io.download).toHaveBeenCalledTimes(1)
    expect(io.download).toHaveBeenCalledWith("https://example.test/v1.0.0/tool.tar.gz")
  })

  it("finds a binary the archive keeps in a folder", async () => {
    const io: InstallRuntime = {
      download: async () => ARCHIVE,
      extract: (_archive, into) => {
        mkdirSync(join(into, "lychee-x"))
        writeFileSync(join(into, "lychee-x", "lychee"), "")
      },
    }
    const binary = await installBinary("lychee", {
      platform: "linux-x64",
      cacheDir,
      runtime: io,
      pins: pins(DIGEST, "lychee-x/lychee"),
    })

    expect(binary).toContain(join("lychee-x", "lychee"))
    expect(existsSync(binary)).toBe(true)
  })

  it("rejects an archive whose checksum differs and leaves nothing runnable", async () => {
    const io = runtime()
    await expect(
      installBinary("gitleaks", {
        platform: "linux-x64",
        cacheDir,
        runtime: io,
        pins: pins("0".repeat(64)),
      }),
    ).rejects.toThrow(/checksum/)
    expect(io.extract).not.toHaveBeenCalled()
    expect(await readdir(cacheDir)).toEqual([])
  })

  it("rejects an archive without the named binary and cleans up", async () => {
    await expect(
      installBinary("gitleaks", {
        platform: "linux-x64",
        cacheDir,
        runtime: runtime("something-else"),
        pins: pins(DIGEST),
      }),
    ).rejects.toThrow(/no gitleaks binary/)
    expect(await readdir(cacheDir)).toEqual([])
  })
})

describe("hostPlatform", () => {
  it("rejects a host no binary is pinned for", () => {
    expect(hostPlatform("darwin", "arm64")).toBe("darwin-arm64")
    expect(() => hostPlatform("win32", "x64")).toThrow(/win32-x64/)
  })
})
