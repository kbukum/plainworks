import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"

/** An installed third-party package and the license its manifest declares. */
export interface InstalledPackage {
  readonly name: string
  readonly version: string
  /** The SPDX expression, or `undefined` when the manifest declares none. */
  readonly license: string | undefined
}

interface Manifest {
  readonly name?: unknown
  readonly version?: unknown
  readonly license?: unknown
  readonly licenses?: unknown
  readonly dependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
}

function readManifest(dir: string): Manifest {
  const parsed: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`${dir}/package.json is not a JSON object`)
  }
  return parsed
}

function hasType(value: unknown): value is { readonly type: string } {
  return typeof value === "object" && value !== null && "type" in value
}

/** Read the SPDX expression from the modern `license` field or the legacy object and array forms. */
export function declaredLicense(
  manifest: Pick<Manifest, "license" | "licenses">,
): string | undefined {
  const { license, licenses } = manifest
  if (typeof license === "string") return license
  if (hasType(license)) return license.type
  if (!Array.isArray(licenses)) return undefined
  const types = licenses.filter(hasType).map((entry) => entry.type)
  return types.length === 0 ? undefined : types.join(" OR ")
}

/** Resolve `name` from `from` the way Node does: the nearest `node_modules` up the tree. */
function resolvePackage(name: string, from: string): string | undefined {
  let dir = from
  for (;;) {
    const candidate = join(dir, "node_modules", name)
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate)
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/** The workspace folders the root manifest declares, such as `packages/*`, plus the root itself. */
function workspaceDirs(root: string): string[] {
  const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const patterns =
    typeof manifest === "object" && manifest !== null && "workspaces" in manifest
      ? manifest.workspaces
      : []
  const dirs = [root]
  if (!Array.isArray(patterns)) return dirs
  for (const pattern of patterns) {
    if (typeof pattern !== "string" || !pattern.endsWith("/*")) {
      throw new Error(`Unsupported workspace pattern ${String(pattern)}`)
    }
    const parent = join(root, pattern.slice(0, -2))
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const dir = join(parent, entry.name)
      if (entry.isDirectory() && existsSync(join(dir, "package.json"))) dirs.push(dir)
    }
  }
  return dirs
}

/**
 * Every third-party package the workspace under `root` has installed, found by following each
 * manifest's dependencies, so stale copies left in the store are ignored. An optional or peer
 * dependency that is not installed is skipped; a missing required one throws.
 */
export function collectInstalled(root: string): InstalledPackage[] {
  const workspaces = new Set(workspaceDirs(realpathSync(root)))
  const queue = [...workspaces]
  const seen = new Set(queue)
  const installed = new Map<string, InstalledPackage>()

  for (let dir = queue.pop(); dir !== undefined; dir = queue.pop()) {
    const manifest = readManifest(dir)
    if (!workspaces.has(dir)) {
      const name = String(manifest.name)
      const version = String(manifest.version)
      installed.set(`${name}@${version}`, { name, version, license: declaredLicense(manifest) })
    }
    const required = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...(workspaces.has(dir) ? Object.keys(manifest.devDependencies ?? {}) : []),
    ]
    const optional = [
      ...Object.keys(manifest.optionalDependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
    ]
    for (const name of [...required, ...optional]) {
      const found = resolvePackage(name, dir)
      if (found === undefined) {
        if (optional.includes(name)) continue
        throw new Error(`${name}, required by ${dir}, is not installed. Run \`bun install\`.`)
      }
      if (seen.has(found)) continue
      seen.add(found)
      queue.push(found)
    }
  }
  return [...installed.values()]
}
