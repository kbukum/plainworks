# Security checklist

plainworks is a library that hosts authentication, transport, and UI code, plus reference apps and a project starter. Each item names the check or test that proves it. Review against it for security-relevant changes and before a release; a change that adds a security property adds its row and proof here.

## Sessions and authentication

| Item | Proof |
|---|---|
| The browser holds only a random opaque `__Host-` cookie with hardened attributes | [`server-session.test.ts`](../packages/auth/src/server/server-session.test.ts) |
| Provider tokens stay server-side; logout revokes before deleting and survives refresh races | [`server-session.test.ts`](../packages/auth/src/server/server-session.test.ts), [OIDC `adapter.test.ts`](../packages/auth/src/adapter/oidc/adapter.test.ts) |
| Session stores, including custom ones, meet the custody contract | [`conformance.test.ts`](../packages/auth/src/testing/conformance.test.ts), [Next host custody](../apps/next-host/src/server/custody/conformance.test.ts) |
| OIDC uses PKCE `S256` with state and nonce, and rejects replayed codes and refresh tokens | [OIDC `adapter.test.ts`](../packages/auth/src/adapter/oidc/adapter.test.ts) against the [mock IdP](../packages/mocks/src/idp/provider.test.ts) |
| Login transactions are signed, expire, and reject tampering | [`transaction.test.ts`](../packages/auth/src/adapter/oidc/transaction.test.ts), [`signed-payload.test.ts`](../packages/auth/src/signer/signed-payload.test.ts) |
| Bearer JWTs reject `alg: none`, unlisted algorithms, wrong `iss` or `aud`, and missing `exp` | [`verify.test.ts`](../packages/auth/src/adapter/jwt/verify.test.ts) |
| The OIDC login adapter never accepts an ID token as an API credential | [OIDC `adapter.test.ts`](../packages/auth/src/adapter/oidc/adapter.test.ts) |
| Signing keys are at least 32 bytes and rotate without breaking live sessions | [`hmac-signer.test.ts`](../packages/auth/src/server/hmac-signer.test.ts) |
| State-changing requests need a session-bound CSRF token and same-origin provenance | [`token.test.ts`](../packages/auth/src/csrf/token.test.ts), [`origin.test.ts`](../packages/auth/src/server/bff/origin.test.ts) |
| Hosts read the session from the request's own `Cookie` header, so no other cookie can forge one | [Next host `session.test.ts`](../apps/next-host/src/server/session.test.ts) |
| API reads and writes of user data need an active session | [Next host `route.test.ts`](<../apps/next-host/src/app/api/[...path]/route.test.ts>) |
| Secrets are compared in constant time | [`constant-time.test.ts`](../packages/auth/src/crypto/constant-time.test.ts) |

## Untrusted input

| Item | Proof |
|---|---|
| Post-login redirects stay on the app origin | [`sanitize.test.ts`](../packages/auth/src/redirect/sanitize.test.ts) (property), [`redirect.test.ts`](../packages/auth/src/server/bff/redirect.test.ts) |
| Request and response bodies are bounded and cancellable | [`body.test.ts`](../packages/std/src/web/body.test.ts), [`form.test.ts`](../packages/auth/src/server/bff/form.test.ts) |
| Cookie headers, list filters, dates, and `Retry-After` parse safely for any input | Property tests beside [`cookie.ts`](../packages/std/src/web/cookie.test.ts), [the list codec](../packages/http/src/list/codec.test.ts), [`rfc3339.ts`](../packages/std/src/time/rfc3339.test.ts), and [retry](../packages/http/src/exchange/retry.test.ts) |
| Untrusted Markdown renders no raw HTML, images, or script URLs | [`markdown.test.tsx`](../packages/markdown/src/client/markdown.test.tsx), [`url.test.ts`](../packages/markdown/src/url.test.ts) |

## Secrets and diagnostics

| Item | Proof |
|---|---|
| Logs and telemetry mask credentials without running untrusted getters | [`redact.test.ts`](../packages/std/src/privacy/redact.test.ts) |
| The inspector strips credentials and queries from URLs | [`sanitize-url.test.ts`](../packages/devtools/src/adapters/http/sanitize-url.test.ts) |
| Production bundles contain no inspector code | `bun run check-production` |
| No secrets in the Git history | `bun run check-secrets`, and the pre-commit hook |

## Boundaries and supply chain

| Item | Proof |
|---|---|
| Server custody never enters a client graph, and cores stay host-free | `bun run check-boundaries`, [boundary tests](../internal/boundaries/src/gate/rules.test.ts) |
| No known advisories and only allowed licenses | `bun run check-audit`, `bun run check-licenses` |
| New releases wait 7 days before install; CI installs from the lockfile | [`bunfig.toml`](../bunfig.toml), [setup action](actions/setup/action.yml) |
| Workflows are pinned, least-privilege, and keep no credentials | `bun run check-workflows` |
| The publish job runs no dependency code and uses OIDC with provenance | [`release.yml`](workflows/release.yml); owner setup in [Security policy](../SECURITY.md#maintainer-setup) |
| Agents cannot force-push, bypass hooks, or publish without approval | `bun run check-guard` |
| Generated projects start with CI, audit, secret scan, and the guard | [`starter.test.ts`](../packages/create-plainworks/src/eject/starter.test.ts), the `create-plainworks` smoke |
| Weak tests in security modules are surfaced | Nightly mutation testing (`bun run test:mutation`) |
