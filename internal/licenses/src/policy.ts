/** The licenses any dependency may use, and the named exceptions with their reasons. */
export const ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC-BY-4.0",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MIT-0",
  // File-level copyleft; used unmodified (axe-core in tests).
  "MPL-2.0",
  "PSF-2.0",
  "Python-2.0",
])

/** A package allowed despite its license. `prefix` matches the start of the package name. */
export interface LicenseException {
  readonly prefix: string
  readonly license: string
  readonly reason: string
}

export const LICENSE_EXCEPTIONS: readonly LicenseException[] = [
  {
    prefix: "@img/sharp-libvips-",
    license: "LGPL-3.0-or-later",
    reason: "Prebuilt libvips that sharp loads dynamically; an optional Next.js image dependency.",
  },
]
