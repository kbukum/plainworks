// End-to-end smoke for the initializer: pack the workspace `@plainworks/*` packages exactly as they
// would publish (through `plainworks-release pack`, the release workflow's packer), scaffold a
// project with the built `create-plainworks`, redirect the generated pinned deps to those local
// tarballs, then install it and run the starter's own gates — typecheck, build, a boot probed over
// HTTP, and its Playwright browser suite. It proves the generated project works on its own, outside
// the monorepo, against the real published surfaces, without needing anything on npm. The CI
// `create-smoke` job runs this; it also runs locally. Chromium is installed through the generated
// app's Playwright. Project output stays in ignored package-local build output; no source or index
// is mutated.
//
// Third-party versions are pinned to the ones the workspace gated, so a failure means this change
// broke the starter, not that an upstream released since. `--latest` resolves them the way a user's
// first install does; the nightly run uses it to catch upstream drift.

import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { EXAMPLE_SOURCE_APPS } from "../src/eject/config"

const scriptDir = dirname(fileURLToPath(import.meta.url))
const packageDir = resolve(scriptDir, "..")
const repoRoot = resolve(packageDir, "..", "..")
const packagesDir = join(repoRoot, "packages")

/** Run a command, inheriting stdio so failures surface in the CI log, and throw on a non-zero exit. */
function run(command: string, args: readonly string[], cwd: string): void {
  process.stdout.write(`$ ${command} ${args.join(" ")}  (cwd: ${cwd})\n`)
  execFileSync(command, args, { cwd, stdio: "inherit", timeout: 600_000 })
}

/**
 * Pack a workspace exactly as the release workflow publishes it and return the tarball path. The
 * release tool resolves `workspace:`/`catalog:` ranges and applies `publishConfig`.
 */
function pack(dir: string, destination: string): string {
  const releaseTool = join(repoRoot, "node_modules", ".bin", "plainworks-release")
  process.stdout.write(`$ plainworks-release pack ${dir} --destination ${destination}\n`)
  const printed = execFileSync(releaseTool, ["pack", dir, "--destination", destination], {
    encoding: "utf8",
  })
  const tarball = printed.trim().split("\n").at(-1)
  if (tarball === undefined || !tarball.endsWith(".tgz")) {
    throw new Error(`plainworks-release pack printed no tarball for ${dir}`)
  }
  return tarball
}

/** Every published `@plainworks/*` package a generated app can depend on (excludes this initializer). */
interface PackageEntry {
  readonly name: string
  readonly dir: string
}

/** The manifest fields the smoke reads. */
interface Manifest {
  readonly name?: unknown
  readonly private?: unknown
  readonly version?: unknown
  readonly dependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
}

function readManifest(path: string): Manifest {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (typeof parsed !== "object" || parsed === null) throw new Error(`${path} is not a JSON object`)
  return parsed
}

/**
 * The third-party versions installed for each dependency `owner` declares in `sections`, read from
 * its `node_modules`. An optional peer the workspace does not install is left to resolve.
 */
function testedVersions(
  owner: string,
  sections: readonly ("dependencies" | "devDependencies" | "peerDependencies")[],
): Record<string, string> {
  const manifest = readManifest(join(owner, "package.json"))
  const versions: Record<string, string> = {}
  for (const name of sections.flatMap((section) => Object.keys(manifest[section] ?? {}))) {
    const installed = join(owner, "node_modules", name, "package.json")
    if (name.startsWith("@plainworks/") || !existsSync(installed)) continue
    const { version } = readManifest(installed)
    if (typeof version !== "string") throw new Error(`${installed} has no version`)
    versions[name] = version
  }
  return versions
}

function publishablePackages(): PackageEntry[] {
  const entries: PackageEntry[] = []
  for (const name of readdirSync(packagesDir)) {
    const manifestPath = join(packagesDir, name, "package.json")
    if (!existsSync(manifestPath)) continue
    const manifest = readManifest(manifestPath)
    if (manifest.private === true) continue
    if (typeof manifest.name !== "string" || !manifest.name.startsWith("@plainworks/")) continue
    entries.push({ name: manifest.name, dir: join(packagesDir, name) })
  }
  return entries
}

/** Assert a `GET url` succeeds and its body contains `expected`. */
async function expectBody(
  url: string,
  expected: string,
  cookie?: string,
  timeoutMs = 10000,
): Promise<void> {
  const response = await fetch(url, {
    headers: cookie === undefined ? {} : { cookie },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`)
  const body = await response.text()
  if (!body.includes(expected))
    throw new Error(`GET ${url} body missing ${JSON.stringify(expected)}`)
}

/**
 * Walk a redirect chain by hand, carrying cookies like a browser so the server-side BFF handoff
 * (state/PKCE cookies out on `/login`, the session cookie back on the callback) actually
 * round-trips — `fetch`'s automatic redirects drop cookies, which would let a broken flow pass
 * unnoticed. Returns the final response and the `Cookie` header the walk ended with.
 */
async function fetchWithCookies(
  startUrl: string,
  maxRedirects = 10,
  timeoutMs = 10000,
): Promise<{ readonly response: Response; readonly cookie: string }> {
  const jar = new Map<string, string>()
  const header = (): string => [...jar].map(([name, value]) => `${name}=${value}`).join("; ")
  let url = startUrl
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const cookie = header()
    const response = await fetch(url, {
      redirect: "manual",
      headers: cookie ? { cookie } : {},
      signal: AbortSignal.timeout(timeoutMs),
    })
    for (const setCookie of response.headers.getSetCookie()) {
      const pair = setCookie.split(";", 1)[0] ?? ""
      const eq = pair.indexOf("=")
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
    }
    const location = response.headers.get("location")
    if (response.status >= 300 && response.status < 400 && location) {
      url = new URL(location, url).toString()
      continue
    }
    return { response, cookie: header() }
  }
  throw new Error(`too many redirects from ${startUrl}`)
}

/**
 * Boot the built generated app with `next start` and probe it over HTTP: the public overview
 * renders, the gated route and the mock backend turn an unauthenticated request away, and the full
 * BFF login chain lands an authenticated browser on the gated page, whose session reads the seeded
 * task data. Proves the scaffolded app runs end to end — including its auth seam — not just builds.
 */
async function bootAndProbe(appDir: string): Promise<void> {
  // The smoke builds the workspace before loading its shared host supervisor.
  const { HostStartupError, startGateHost } = await import("@plainworks/testkit/playwright")
  const port = 3111
  const origin = `http://127.0.0.1:${port}`
  const server = await startGateHost(
    {
      command: ["bunx", "next", "start", "-p", String(port)],
      basePort: port,
      readyPath: "/",
      cwd: appDir,
      env: () => ({
        APP_ORIGIN: origin,
        AUTH_REDIRECT_ORIGIN: origin,
        // Production-mode smoke explicitly selects the bundled demo and configures stable custody.
        PLAINWORKS_DEMO_AUTH: "1",
        PLAINWORKS_DATA_DIR: join(appDir, ".private", "smoke"),
        SESSION_ROOT_KEY: randomBytes(32).toString("base64url"),
        NEXT_TELEMETRY_DISABLED: "1",
      }),
    },
    port,
  ).catch(async (cause: unknown) => {
    if (cause instanceof HostStartupError && cause.retained) {
      try {
        await cause.host.stop()
      } catch (cleanup) {
        throw new AggregateError([cause, cleanup], "Generated host startup cleanup failed.")
      }
    }
    throw cause
  })
  const failures: unknown[] = []
  try {
    await expectBody(`${origin}/`, "Overview")
    const anonymous = await fetch(`${origin}/api/tasks?limit=1`, {
      signal: AbortSignal.timeout(10_000),
    })
    if (anonymous.status !== 401) {
      throw new Error(`expected /api/tasks to refuse an anonymous read, got ${anonymous.status}`)
    }

    const gated = await fetch(`${origin}/tasks`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    })
    if (gated.status !== 302 && gated.status !== 307) {
      throw new Error(`expected /tasks to redirect an unauthenticated request, got ${gated.status}`)
    }

    const { response: authed, cookie } = await fetchWithCookies(`${origin}/login?returnTo=/tasks`)
    if (!authed.ok) throw new Error(`authenticated /tasks returned ${authed.status}`)
    const body = await authed.text()
    if (!body.includes("Tasks, highest priority first")) {
      throw new Error("authenticated Tasks page did not render the gated content")
    }
    await expectBody(`${origin}/api/tasks?limit=1`, '"data"', cookie)
  } catch (cause) {
    failures.push(cause)
  }
  try {
    await server.stop()
  } catch (cleanup) {
    failures.push(cleanup)
  }
  if (failures.length > 0) throw new AggregateError(failures, "Generated host smoke failed.")
}

const output = join(packageDir, ".turbo")
mkdirSync(output, { recursive: true })
const workspace = mkdtempSync(join(output, "create-smoke-"))
try {
  const packs = join(workspace, "packs")
  const projects = join(workspace, "projects")
  mkdirSync(packs, { recursive: true })
  mkdirSync(projects, { recursive: true })

  const packages = publishablePackages()

  // Build the initializer and every packable package, then pack each as a real publish would.
  const buildFilters = ["--filter=create-plainworks", ...packages.map((p) => `--filter=${p.name}`)]
  run("bunx", ["turbo", "run", "build", ...buildFilters], repoRoot)

  const overrides: Record<string, string> = {}
  if (!process.argv.includes("--latest")) {
    for (const pkg of packages) {
      Object.assign(overrides, testedVersions(pkg.dir, ["dependencies", "peerDependencies"]))
    }
    const sourceApp = join(repoRoot, "apps", EXAMPLE_SOURCE_APPS.next)
    Object.assign(overrides, testedVersions(sourceApp, ["dependencies", "devDependencies"]))
  }
  for (const pkg of packages) overrides[pkg.name] = `file:${pack(pkg.dir, packs)}`

  // Pack the initializer itself into a tarball to prove its packaging includes examples/ and
  // exposes the bin properly when installed.
  const cliTarballPath = pack(packageDir, packs)

  // Install the packed initializer tarball in an isolated runner directory and execute its bin.
  const runnerDir = join(workspace, "cli-runner")
  mkdirSync(runnerDir, { recursive: true })
  writeFileSync(join(runnerDir, "package.json"), '{"name":"cli-runner","private":true}\n')
  run("bun", ["add", cliTarballPath], runnerDir)
  const cli = join(runnerDir, "node_modules", ".bin", "create-plainworks")
  run(cli, ["my-app", "--host", "next", "--no-install", "--no-git"], projects)

  const appDir = join(projects, "my-app")
  const manifestPath = join(appDir, "package.json")
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"))
  if (typeof manifest !== "object" || manifest === null) {
    throw new Error("generated package.json is not a JSON object")
  }
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, overrides }, null, 2)}\n`)

  run("bun", ["install"], appDir)
  // A fresh install can resolve a newer Playwright than the workspace lockfile's browser revision.
  run(
    join(appDir, "node_modules", ".bin", "playwright"),
    ["install", "--with-deps", "chromium"],
    appDir,
  )
  run("bun", ["run", "typecheck"], appDir)
  run("bun", ["run", "build"], appDir)
  await bootAndProbe(appDir)
  run("bun", ["run", "e2e"], appDir)
  run("python3", [".github/hooks/test_guard.py"], appDir)

  process.stdout.write(
    "\ncreate-plainworks smoke: generated app typechecked, built, booted, and passed its e2e ✓\n",
  )
} finally {
  rmSync(workspace, { recursive: true, force: true })
}
