import { cpSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

// The security and agent tooling every generated project starts with: the starter templates under
// `starter/` (CI, Dependabot, agent instructions), the agent guard copied from this repository so
// both stay one file, and a Bun minimum release age.

/** Files copied from the repository root, so the starter's guard never drifts from the kit's. */
export const SHARED_TOOLING_FILES: readonly string[] = [
  ".github/hooks/guard.json",
  ".github/hooks/guard.py",
  ".github/hooks/test_guard.py",
  ".claude/settings.json",
]

/** Inputs for {@link addStarterTooling}. */
export interface AddStarterToolingOptions {
  readonly repoRoot: string
  readonly destDir: string
  /** The kit packages a generated project pins, exempt from the release-age delay. */
  readonly kitPackages: readonly string[]
}

/** Render the generated project's `bunfig.toml`. */
export function renderBunfig(kitPackages: readonly string[]): string {
  const excludes = [...kitPackages].sort().map((name) => `  "${name}",`)
  return `[install]
# Refuse versions published less than 7 days ago, so a hijacked release is caught before it lands.
# The plainworks packages this project pins are exempt, so a fresh kit release installs.
minimumReleaseAge = 604800
minimumReleaseAgeExcludes = [
${excludes.join("\n")}
]
`
}

/** Write the starter's security and agent tooling into the ejected example at `destDir`. */
export function addStarterTooling(options: AddStarterToolingOptions): void {
  const templates = join(options.repoRoot, "packages", "create-plainworks", "starter")
  cpSync(templates, options.destDir, { recursive: true })
  for (const file of SHARED_TOOLING_FILES) {
    const target = join(options.destDir, file)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(join(options.repoRoot, file), target)
  }
  // `bun pm pack` drops any `bunfig.toml`, so it ships under a marker the scaffold restores.
  writeFileSync(join(options.destDir, "_bunfig.toml"), renderBunfig(options.kitPackages))
}
