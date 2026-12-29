import { describe, expect, it, vi } from "vitest"
import { type CommandEffects, runCommand } from "./command"
import { TOOL_NAMES } from "./pins"

function effects() {
  const calls: CommandEffects = {
    install: vi.fn(async (tool) => `/cache/${tool}`),
    exec: vi.fn(() => 3),
    stderr: vi.fn(),
  }
  return calls
}

describe("runCommand", () => {
  it("runs the pinned tool with its arguments and returns its exit code", async () => {
    const io = effects()
    expect(await runCommand(["zizmor", "--offline", "."], io)).toBe(3)
    expect(io.exec).toHaveBeenCalledWith("/cache/zizmor", ["--offline", "."])
  })

  it("fetches every tool without running one", async () => {
    const io = effects()
    expect(await runCommand(["--fetch"], io)).toBe(0)
    expect(io.install).toHaveBeenCalledTimes(TOOL_NAMES.length)
    expect(io.exec).not.toHaveBeenCalled()
  })

  it("rejects an unknown tool with a usage error", async () => {
    const io = effects()
    expect(await runCommand(["curl"], io)).toBe(2)
    expect(io.install).not.toHaveBeenCalled()
    expect(io.stderr).toHaveBeenCalledWith(expect.stringContaining("Usage:"))
  })
})
