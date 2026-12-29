# Security Policy

## Report a vulnerability

Report vulnerabilities **privately** through [GitHub Security Advisories](https://github.com/kbukum/plainworks/security/advisories/new). Do not open a public issue.

Include:

- The issue and its potential impact.
- Reproduction steps and a minimal proof of concept when possible.
- Affected packages and versions.
- Your Node, Bun, and TypeScript versions.
- The runtime where the issue occurs.
- A suggested mitigation when you have one.

## Response targets

| Step | Target |
|---|---|
| Acknowledgment | 48 hours |
| Triage and severity | 5 business days |
| Fix available | 30 days for critical issues; 90 days for high or medium issues |
| Public disclosure | 90 days after the report, coordinated with the reporter |

A confirmed vulnerability in a released version receives a CVE through GitHub Security Advisories. The advisory and release notes credit the reporter unless they prefer anonymity.

plainworks follows [coordinated vulnerability disclosure](https://en.wikipedia.org/wiki/Coordinated_vulnerability_disclosure).

## Supported versions

plainworks is alpha and pre-1.0. Only the latest published `0.x` line receives security fixes.

| Version | Supported |
|---|---|
| Latest `0.x` | ✅ |
| Older `0.x` | ❌ |

## Use plainworks securely

- **Authentication:** Use Authorization Code with PKCE `S256`. Never use the implicit flow.
- **Sessions:** Keep tokens on the server. The browser holds only an opaque `__Host-` session cookie (`Secure`, `HttpOnly`, `SameSite`) and sends CSRF protection on unsafe requests. Never put tokens in browser memory, `localStorage`, `sessionStorage`, or URLs.
- **Transport:** Use TLS for HTTP and streaming transports. Never disable certificate verification in production.
- **Secrets:** Use environment variables or a secret manager. Never commit secrets or embed a client secret in a browser bundle.
- **Untrusted input:** Validate network responses, redirect targets, messages, and other values at each trust boundary.
- **Dependencies:** Check maintenance, license, and advisories before adding a dependency, and pin it through the Bun catalog.
- **Public types:** Keep public APIs free from `any` and expose typed errors so callers can handle failures safely.

## Supply-chain controls

| Control | Repository behavior |
|---|---|
| Workflows | Every `uses:` reference is pinned to a full commit SHA, checkouts keep no credentials, and permissions are read-only unless a job needs more. `actionlint` and `zizmor` check them. |
| Dependency updates | Dependabot updates Actions and the Bun catalog after a 7-day cooldown, and Bun refuses versions younger than 7 days (`bunfig.toml`). |
| Dependency audit | `bun audit` and a license allowlist run in every gate run. |
| Reproducible installs | CI runs `bun install --frozen-lockfile` against the committed `bun.lock`. |
| Secrets | `gitleaks` scans staged changes on commit and the full history in CI. |
| Agents | A pre-tool hook (`.github/hooks/guard.py`) blocks force pushes and hook bypasses and asks before publishing. |
| Versioning | Changesets controls package versions and release notes. |
| Publishing | A job without publish rights verifies and packs with Bun; a separate job publishes those tarballs with npm trusted publishing and provenance. |

Publishing runs only from `main`, and only the publish job holds `id-token: write`, inside the protected `release` environment.

## Maintainer setup

Trusted publishing needs one-time registry and repository settings:

1. Publish each new package once by hand (npm adds a trusted publisher only to an existing package).
2. On npmjs.com, add a [trusted publisher](https://docs.npmjs.com/trusted-publishers) to every package: repository `kbukum/plainworks`, workflow `release.yml`, environment `release`, with direct `npm publish` allowed. Run a release within 2 days, or npm expires the new configuration.
3. Under each package's publishing access, require two-factor authentication and disallow tokens.
4. In the repository settings, protect the `release` environment with required reviewers and limit it to `main`.
