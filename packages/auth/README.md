# @plainworks/auth

Opaque browser sessions, server-only OIDC credentials, and default-deny authorization.

## Connect a browser to a session host

```sh
bun add @plainworks/auth @plainworks/http
```

```ts
import { createAuthStore } from "@plainworks/auth/session"
import { createHttpClient } from "@plainworks/http"

const session = createAuthStore()
const protectedHttp = createHttpClient({
  baseUrl: "https://app.example.test/api", // Use the host's actual same-origin API.
  protectedSession: session.protectedSession,
})

await session.login({ username: "ada", password: "example-password" })
const snapshot = session.getSnapshot()
await session.logout()
session.close()
```

The browser never receives access tokens, refresh tokens, or the session credential. It retains only the published identity, expiry and CSRF proof. The HttpOnly cookie is sent by the browser itself; there is no token store, refresh endpoint or signed identity-cookie API.

### Session protocol

The browser speaks the plainworks session contract directly, without application role conversion. Any server that implements it can back the store:

| Operation | Contract | Budget |
|---|---|---|
| Login | `POST /auth/login`, JSON `{ username, password }`; successful session response | 5 seconds |
| Status | `GET /auth/session`; successful session response, no cookie renewal | 1 second |
| Logout | `POST /auth/logout`, `X-CSRF-Token`; `204` on confirmed revocation | 2 seconds, including CSRF preparation |

The response is `{ status: "authenticated", identity, expiresAt, csrfToken }`. `expiresAt` is RFC3339 with at most one hour remaining. Identity carries `subject`, `kind: "user" | "service"`, and either `{ mode: "unrestricted" }` or `{ mode: "restricted", resources, scopes }`; empty restriction arrays remain restrictive. Optional claims are application data, not a replacement authorization model.

The credential is exactly `__Host-session`: 32 cryptographically random bytes encoded as 43 canonical base64url characters, with `HttpOnly; Secure; SameSite=Strict; Path=/` and no Domain. JavaScript cannot read it. CSRF travels in a header, not a cookie reader, form logout or query parameter.

### Lifecycle and cancellation

`createAuthStore({ fetch?, baseUrl?, clock?, delay?, random?, initialSnapshot? })` exposes `getSnapshot`, `subscribe`, `login`, `confirm`, `revalidate`, `logout`, `getAuthHeader`, `protectedSession` and `close`. `confirm` checks a signed-in seed without requesting status for a signed-out seed. `close` stops owned work without ending the store, so a root owner can call it on every teardown. `getAuthHeader` supplies CSRF only.

Status checks are generation-fenced and single-flight. Each attempt has one second; a timeout, network fault or retryable server error is tried up to three times with jittered backoff, while a store outage (`AUTH_STORE_UNAVAILABLE`) is not retried. Login and logout serialize in a queue capped at 16 mutations. Cancelling a caller stops its wait, not proof that the server mutation did not commit; a queued logout cannot overtake login. Each active mutation owns its request deadline. `close` cancels owned work and expiry timers.

Expiry, a rejected session (`SESSION_INVALID`) and an untrustworthy answer immediately cancel protected lifetimes and settle `unauthenticated`. A status check that gets no answer (retries used up, or a store outage) also cancels protected lifetimes, but settles `unconfirmed`: the last known identity stays for display (`null` when no check has answered yet, such as on first load), so a slow network never shows a signed-in user as a guest, and the next status check, including the one a protected request makes, can confirm the session again. A transport that reports a store outage through `protectedSession.invalidate` settles the same way. `guardSession` lets an unconfirmed user stay on the route, so offer a way to check again rather than a sign-in form; `useIsAuthenticated` stays `true` only when confirmed. Reconnect checks status before opening another protected stream; it does not refresh credentials. After local teardown, automatic status cannot silently reacquire the session: explicit successful login starts a new generation.

Logout clears local identity and stops protected work immediately. `revocation: "unconfirmed"` means the server has not confirmed revocation; only successful `204` changes it to `"confirmed"`. Show this distinction rather than claiming the cookie was revoked or automatically navigating into another login.

## Protect HTTP, RPC and channels

Inject the same `session.protectedSession` into `createHttpClient`, `createRpcTransport`, and `createChannel`. The seam lives in `@plainworks/std`; transports never import auth. It owns cancellation through HTTP body decoding, RPC stream iteration and channel attempts. Existing finite channel retry/burst budgets remain authoritative, with one bounded status check before reconnect.

Keep genuinely public clients separate. Both reference hosts protect their browser data requests with the shared session runtime, and the Next host also enforces the session on the server, in its pages and its API route.

## Compose an opaque BFF

`@plainworks/auth/server` provides session composition, bounded memory storage and the `OpaqueSessionStore<Value>` persistence contract. Inject the store, an adapter, a session schema, `toSessionValue` and `toIdentity` into `createServerSession`. Separate request-local handles must share the same authoritative records.

The required signer protects CSRF proofs and OIDC transactions, not identity cookies. `hmacSessionSigner` supplies the server-side HMAC implementation. Identity and provider credentials remain in server custody.

The memory default bounds physical generations/tombstones to 1024 and pending login transactions to 256, with no live-session eviction. Retained expired generations support logout only: reads and replacement reject them. Replacement preserves the family's absolute expiry. Production multi-instance hosts inject transactional persistence implementing these same rules, family revocation and one-time login transaction consumption. Store failure must reject, never masquerade as a missing session.

Custom stores reuse the same rules instead of copying them. `admitSession`, `admitLogin` and `sessionStoreCapacity` define session rotation, login lifetime and capacity. `refreshStoreLimits` and `decideRefreshRotation` define provider refresh custody. The `@plainworks/auth/testing` conformance suites prove that a store follows them. Hosts read the current session with `ServerSession.snapshot(jar)`, which returns the anonymous snapshot for a missing or invalid session and rejects on store failure.

Only domain-separated credential digests are persisted. OIDC PKCE/provider transaction material stays server-side behind a separate opaque login cookie. Re-login uses compare-and-swap; an older generation can revoke its successor. Provider access/refresh tokens remain in server-only adapter custody, and `refreshProvider` preserves legitimate provider refresh without a browser refresh protocol. The standalone Next starter needs no Go service.

```mermaid
sequenceDiagram
    Browser->>BFF: OIDC login navigation
    BFF->>Store: Persist one-time provider transaction
    BFF->>Provider: Authorization Code + PKCE
    Provider->>BFF: Verified callback
    BFF->>Store: Create opaque session family
    BFF-->>Browser: HttpOnly opaque cookie
    Browser->>BFF: GET /auth/session
    BFF->>Store: Authoritative digest lookup
    BFF-->>Browser: Identity + expiry + CSRF, never credentials
```

OIDC is server credential verification, not a second browser session model. The reference hosts retain their explicit OIDC sign-in navigation; `login({ username, password })` is for hosts exposing the published JSON login endpoint.

### Server boundary helpers

`createRequestJar` collects outbound cookies and rejects duplicate session cookies or unsupported browser credential headers. `isSameOriginRequest` protects unsafe methods. Use `verifyCsrf` for active-session writes: it rejects missing, expired or revoked sessions, and returns `false` only for a bad proof on a live session. Pass rejected session checks to `authFailureResponse`: it returns an RFC 9457 problem whose `reason` extension member is `SESSION_INVALID` (401), `CSRF_INVALID` (403) or `AUTH_STORE_UNAVAILABLE` (503), without exposing causes or credentials. `sessionFailures` reads those problems on the client and is the store's default decoder; a host with a different failure contract passes its own `failures` decoder to `createAuthStore`. Other clients of routes that answer with `authFailureResponse` pass `sessionFailures` as their `failures` decoder too (`createHttpClient`, `createSseTransport`), so a store outage fails closed instead of being retried as a transient error. Use `verifyLogoutCsrf` for family revocation through a retained generation.

`redirectToPath` sanitizes same-origin return paths, `redirectToUrl` accepts trusted provider URLs, and `readFormBody` bounds OIDC navigation forms to 16 KiB.

## React and authorization

`@plainworks/auth/client` exposes `createSessionContext`, `SessionProvider`, `useSession`, `useIdentity`, `useIsAuthenticated`, `useSessionRuntime`, `useSessionOwner`, auth gates and injected login navigation. The browser root creates one runtime and calls `useSessionOwner(runtime)`, which confirms a signed-in seed against authoritative status after hydration (a signed-out seed is already the server's answer) and closes on teardown. Session expiry is measured on the server's clock, so browser clock skew never ends or extends a session. `SessionProvider` and protected transports only borrow that runtime; unmounting them never ends it. SSR identity seeds rendering, never certifies protected work. A check that confirms the same identity keeps the same object, so gated subtrees stay mounted.

`createAllowListPolicy`, `requireClaim` and `guardDecision` remain default-deny authorization helpers. Client gates are presentation only; enforce policy and credential restrictions server-side.

All neutral entries use injected structural Web primitives. `./client` is React but DOM-free; `./form-post` supplies browser sign-in navigation only; `./server` must never enter a client graph. Stateless JWT and API-key verifiers remain explicit registry adapters in `./adapter`, and they are the only bearer authenticators (`BearerAuthAdapter`). The OIDC login adapter never accepts request credentials, and a JWT verifier's `audience` must be the API's own, never the OIDC client id, so an ID token cannot call an API. See [architecture](../../docs/architecture.md) for runtime and dependency boundaries.
