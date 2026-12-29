import { resolve } from "node:path"
import { collectInstalled, type InstalledPackage } from "./collect"
import { ALLOWED_LICENSES, LICENSE_EXCEPTIONS, type LicenseException } from "./policy"
import { isAllowedExpression } from "./spdx"

/** The effects the command needs. */
export interface CommandEffects {
  stdout(text: string): void
  stderr(text: string): void
}

const USAGE = "Usage: plainworks-licenses [workspace-root]\n"

/** The packages whose license neither the allowlist nor a named exception covers. */
export function findViolations(
  packages: readonly InstalledPackage[],
  allowed: ReadonlySet<string> = ALLOWED_LICENSES,
  exceptions: readonly LicenseException[] = LICENSE_EXCEPTIONS,
): InstalledPackage[] {
  return packages.filter(({ name, license }) => {
    if (license === undefined) return true
    if (isAllowedExpression(license, allowed)) return false
    return !exceptions.some((entry) => name.startsWith(entry.prefix) && license === entry.license)
  })
}

/**
 * Audit every installed dependency of the workspace at `args[0]` (default: the current directory).
 * Returns `0` when every license is allowed, `1` when one is not, and `2` on a usage error.
 */
export function runCommand(args: readonly string[], effects: CommandEffects): number {
  if (args.length > 1 || args[0]?.startsWith("-") === true) {
    effects.stderr(USAGE)
    return 2
  }
  const packages = collectInstalled(resolve(args[0] ?? "."))
  const violations = findViolations(packages)
  if (violations.length === 0) {
    effects.stdout(`${packages.length} dependencies, every license allowed.\n`)
    return 0
  }
  const lines = violations
    .map(({ name, version, license }) => `  ${name}@${version}: ${license ?? "no license"}`)
    .sort()
  effects.stderr(
    `Disallowed dependency licenses:\n${lines.join("\n")}\nReplace the dependency, or record a reviewed exception in internal/licenses/src/policy.ts.\n`,
  )
  return 1
}
