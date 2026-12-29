#!/usr/bin/env -S bun --conditions=@plainworks/source
import { execFileSync, spawnSync } from "node:child_process"
import { join, resolve } from "node:path"
import { runCommand } from "./command"
import { hostPlatform, installBinary } from "./install"

const repoRoot = resolve(import.meta.dirname, "..", "..", "..")
const DOWNLOAD_TIMEOUT_MS = 120_000

process.exitCode = await runCommand(process.argv.slice(2), {
  install: (tool) =>
    installBinary(tool, {
      platform: hostPlatform(process.platform, process.arch),
      cacheDir: join(repoRoot, "node_modules", ".cache", "plainworks-binaries"),
      runtime: {
        download: async (url) => {
          const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
          if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`)
          return new Uint8Array(await response.arrayBuffer())
        },
        extract: (archive, into) => {
          execFileSync("tar", ["-xzf", archive, "-C", into], { stdio: "inherit" })
        },
      },
    }),
  exec: (binary, args) => {
    const result = spawnSync(binary, args, { stdio: "inherit" })
    if (result.error !== undefined) throw result.error
    return result.status ?? 1
  },
  stderr: (text) => process.stderr.write(text),
})
