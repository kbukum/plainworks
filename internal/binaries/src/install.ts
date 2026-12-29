import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { PINS, type Pin, type Platform, type ToolName } from "./pins"

/** The effects installing needs, injected so tests run without the network or `tar`. */
export interface InstallRuntime {
  download(url: string): Promise<Uint8Array>
  /** Unpack the gzip'd tar `archive` into the existing directory `into`. */
  extract(archive: string, into: string): void
}

export interface InstallOptions {
  readonly platform: Platform
  readonly cacheDir: string
  readonly runtime: InstallRuntime
  readonly pins?: Readonly<Record<ToolName, Pin>>
}

/** Narrow Node's platform and architecture to a supported {@link Platform}. */
export function hostPlatform(platform: string, arch: string): Platform {
  const host = `${platform}-${arch}`
  if (
    host === "darwin-arm64" ||
    host === "darwin-x64" ||
    host === "linux-arm64" ||
    host === "linux-x64"
  ) {
    return host
  }
  throw new Error(`No pinned binary for ${host}. Supported: macOS and Linux, arm64 or x64.`)
}

/**
 * Return the path of `tool`'s pinned binary, downloading it first if the cache lacks it. The
 * archive is verified before it is unpacked, and the unpacked folder is moved into place in one
 * step, so an interrupted or tampered download never leaves a runnable binary.
 */
export async function installBinary(tool: ToolName, options: InstallOptions): Promise<string> {
  const pin = (options.pins ?? PINS)[tool]
  const archive = pin.archives[options.platform]
  const home = join(options.cacheDir, `${tool}-${pin.version}-${options.platform}`)
  const member = archive.binary ?? tool
  const binary = join(home, member)
  if (existsSync(binary)) return binary

  const bytes = await options.runtime.download(`${pin.release}/${archive.file}`)
  const digest = createHash("sha256").update(bytes).digest("hex")
  if (digest !== archive.sha256) {
    throw new Error(
      `${archive.file}: checksum ${digest} does not match the pinned ${archive.sha256}`,
    )
  }

  const staging = `${home}.${randomUUID()}`
  try {
    await mkdir(staging, { recursive: true })
    const packed = join(staging, archive.file)
    await writeFile(packed, bytes)
    options.runtime.extract(packed, staging)
    if (!existsSync(join(staging, member))) {
      throw new Error(`${archive.file} holds no ${tool} binary`)
    }
    await chmod(join(staging, member), 0o755)
    await rm(packed)
    // A concurrent install may have won the race; its verified copy is the same release.
    await rename(staging, home).catch((cause: unknown) => {
      if (!existsSync(binary)) throw cause
    })
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  return binary
}
