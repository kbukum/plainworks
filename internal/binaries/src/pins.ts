/**
 * The external binaries the gates run, each pinned to one release and the SHA-256 of every archive
 * the gates may download. Update a version and its digests together, from the release's published
 * checksums.
 */

/** A host the gates run on, as `<process.platform>-<process.arch>`. */
export type Platform = "darwin-arm64" | "darwin-x64" | "linux-arm64" | "linux-x64"

/** One release archive of a tool for one platform. */
export interface Archive {
  readonly file: string
  readonly sha256: string
  /** Where the binary sits inside the archive, when not at its root under the tool's name. */
  readonly binary?: string
}

/** A pinned tool: where its release archives live and what each one must hash to. */
export interface Pin {
  readonly version: string
  /** Base URL of the release the archives belong to. */
  readonly release: string
  readonly archives: Readonly<Record<Platform, Archive>>
}

const ACTIONLINT = "1.7.12"
const GITLEAKS = "8.30.1"
const ZIZMOR = "1.33.1"
const LYCHEE = "0.24.2"

/** The tools the gates may run. */
export type ToolName = "actionlint" | "gitleaks" | "lychee" | "zizmor"

export const TOOL_NAMES: readonly ToolName[] = ["actionlint", "gitleaks", "lychee", "zizmor"]

function lycheeArchive(target: string, sha256: string): Archive {
  return { file: `lychee-${target}.tar.gz`, sha256, binary: `lychee-${target}/lychee` }
}

export const PINS: Readonly<Record<ToolName, Pin>> = {
  actionlint: {
    version: ACTIONLINT,
    release: `https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT}`,
    archives: {
      "darwin-arm64": {
        file: `actionlint_${ACTIONLINT}_darwin_arm64.tar.gz`,
        sha256: "aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f",
      },
      "darwin-x64": {
        file: `actionlint_${ACTIONLINT}_darwin_amd64.tar.gz`,
        sha256: "5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644",
      },
      "linux-arm64": {
        file: `actionlint_${ACTIONLINT}_linux_arm64.tar.gz`,
        sha256: "325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6",
      },
      "linux-x64": {
        file: `actionlint_${ACTIONLINT}_linux_amd64.tar.gz`,
        sha256: "8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8",
      },
    },
  },
  gitleaks: {
    version: GITLEAKS,
    release: `https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS}`,
    archives: {
      "darwin-arm64": {
        file: `gitleaks_${GITLEAKS}_darwin_arm64.tar.gz`,
        sha256: "b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5",
      },
      "darwin-x64": {
        file: `gitleaks_${GITLEAKS}_darwin_x64.tar.gz`,
        sha256: "dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709",
      },
      "linux-arm64": {
        file: `gitleaks_${GITLEAKS}_linux_arm64.tar.gz`,
        sha256: "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080",
      },
      "linux-x64": {
        file: `gitleaks_${GITLEAKS}_linux_x64.tar.gz`,
        sha256: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
      },
    },
  },
  lychee: {
    version: LYCHEE,
    release: `https://github.com/lycheeverse/lychee/releases/download/lychee-v${LYCHEE}`,
    archives: {
      "darwin-arm64": lycheeArchive(
        "aarch64-apple-darwin",
        "c9d3740ea2d891854d37116c9fba840f37b6e7c89d330e7db84ac333631c4977",
      ),
      "darwin-x64": lycheeArchive(
        "x86_64-apple-darwin",
        "887503a9cff667d322b8d0892b40bf49976eb9507af8483220a3706cdad55978",
      ),
      "linux-arm64": lycheeArchive(
        "aarch64-unknown-linux-gnu",
        "91a7bd65685da41b90ccb9bc867a3d649a7818042dae04ff405e55a25bddee4c",
      ),
      "linux-x64": lycheeArchive(
        "x86_64-unknown-linux-gnu",
        "1f4e0ef7f6554a6ed33dd7ac144fb2e1bbed98598e7af973042fc5cd43951c9a",
      ),
    },
  },
  zizmor: {
    version: ZIZMOR,
    release: `https://github.com/zizmorcore/zizmor/releases/download/v${ZIZMOR}`,
    archives: {
      "darwin-arm64": {
        file: "zizmor-aarch64-apple-darwin.tar.gz",
        sha256: "68516d45723aac36e9c87c47d56e8418009fcb919c6ceb44514d85b9d0c1c011",
      },
      "darwin-x64": {
        file: "zizmor-x86_64-apple-darwin.tar.gz",
        sha256: "8b609d38243c6dd6ddd29bf93d02d886eb507383fe4735b1cde73e66e4de4f29",
      },
      "linux-arm64": {
        file: "zizmor-aarch64-unknown-linux-gnu.tar.gz",
        sha256: "aa487c792a7cbbe86e4f8dccd3b66de33b3b51813c090aaa0842d7ea08a3fc35",
      },
      "linux-x64": {
        file: "zizmor-x86_64-unknown-linux-gnu.tar.gz",
        sha256: "3e6a301c7a820a2501915f5a9de8c0486da82bdec7965f068477538a98743d43",
      },
    },
  },
}
