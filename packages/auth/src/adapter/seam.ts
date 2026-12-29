import type { AuthHeaders, Identity } from "@plainworks/std/seam"
import type { Clock } from "@plainworks/std/time"
import type { WebAbortSignal } from "@plainworks/std/web"
import type { AuthCrypto } from "../crypto"
import type { ApiKeyAdapterConfig } from "./apikey/config"
import type { JwtAdapterConfig } from "./jwt/config"
import type { OidcAdapterConfig } from "./oidc/config"

/**
 * Shared services an adapter is handed at construction — injected, never reached for as globals, so
 * an adapter has no import-time side effects and is deterministic under test.
 */
export interface AuthAdapterDeps {
  /** CSPRNG + SHA-256 for PKCE and per-request `state`/`nonce`. */
  readonly crypto: AuthCrypto
  /** Time source for expiry/lifetime math. */
  readonly clock: Clock
}

/**
 * A request to resolve an {@link Identity} from inbound credentials (a bearer token, API key,
 * cookie).
 */
export interface AuthenticateRequest {
  /** Inbound request headers carrying the credential (header-only — never a URL/query string). */
  readonly headers?: AuthHeaders
  /** Cancellation for any remote verification the adapter performs. */
  readonly signal?: WebAbortSignal
}

/** A request to begin an interactive login (e.g. OIDC Authorization Code). */
export interface BeginLoginRequest {
  /** Where to return the user after login — sanitized to same-origin/relative by the caller. */
  readonly returnTo?: string
  readonly signal?: WebAbortSignal
}

/**
 * The instruction to start an interactive login — where to send the user agent and what to persist.
 */
export interface LoginRedirect {
  /** The provider authorization URL to redirect the user agent to. */
  readonly authorizationUrl: string
  /**
   * Opaque, integrity-protected transaction state to persist until the callback (PKCE/state/nonce).
   */
  readonly transaction: string
}

/** A request to complete an interactive login from the provider's redirect back. */
export interface CompleteLoginRequest {
  /** The raw callback parameters returned by the provider (`code`, `state`, `iss`, ...). */
  readonly params: Readonly<Record<string, string>>
  /** The transaction persisted by {@link LoginRedirect}. */
  readonly transaction: string
  readonly signal?: WebAbortSignal
}

/** A server-side operation on one provider custody slot, named by its explicit handle. */
export interface ProviderSessionRequest {
  /** The handle {@link AuthSession.sessionHandle} returned at login. Never inferred. */
  readonly sessionHandle: string
  readonly signal?: WebAbortSignal
}

/**
 * The result of a completed login — the resolved caller plus the credential material to custody.
 */
export interface AuthSession {
  readonly identity: Identity
  readonly tokens: ProviderTokens
  /** Opaque session handle identifying the server-side token custody slot. */
  readonly sessionHandle?: string
}

/** Server-only provider credentials; never a browser session response. */
export interface ProviderTokens {
  readonly accessToken: string
  readonly expiresAt: number
  readonly identity?: Identity | null
}

/**
 * An {@link AuthAdapter} that resolves a caller from inbound request credentials. Only stateless
 * verifiers (`jwt`, `apikey`, or your own) implement it; a login adapter never authenticates API
 * requests, so an ID token cannot stand in for an API credential.
 */
export interface BearerAuthAdapter extends AuthAdapter {
  authenticate(request: AuthenticateRequest): Promise<Identity | null>
}

/**
 * An {@link AuthAdapter} that implements the full interactive login flow — `beginLogin`,
 * `completeLogin`, `refresh`, and `logout` are all present, not optional. A redirect-based
 * mechanism (OIDC) returns this narrower shape so a caller (and its tests) can drive the flow
 * without re-narrowing each optional method; the wider `AuthAdapter` remains the registry contract
 * that a stateless verifier also satisfies.
 */
export interface InteractiveAuthAdapter extends AuthAdapter {
  init(deps: AuthAdapterDeps): void | Promise<void>
  beginLogin(request: BeginLoginRequest): Promise<LoginRedirect>
  completeLogin(request: CompleteLoginRequest): Promise<AuthSession>
  refresh(request: ProviderSessionRequest): Promise<ProviderTokens>
  logout(request: ProviderSessionRequest): Promise<void>
}

/**
 * The open extension point for an authentication mechanism. Built-ins (`oidc`, `jwt`, `apikey`) and
 * a bring-your-own adapter satisfy the same interface, so a consumer swaps mechanisms without
 * touching the core. `id` names the mechanism; every capability is optional, so an adapter
 * implements only what its mechanism needs: {@link BearerAuthAdapter} verifies request
 * credentials, {@link InteractiveAuthAdapter} runs a login.
 */
export interface AuthAdapter {
  /** Stable identifier for the mechanism (`"oidc"`, `"jwt"`, a custom name). */
  readonly id: string
  /** Optional one-time async setup (discovery, key warmup) — never runs at import time. */
  init?(deps: AuthAdapterDeps): void | Promise<void>
  /**
   * Resolve the caller from a request's credentials, or `null` when unauthenticated. Absent on a
   * login adapter.
   */
  authenticate?(request: AuthenticateRequest): Promise<Identity | null>
  /** Start an interactive login (redirect-based flows). */
  beginLogin?(request: BeginLoginRequest): Promise<LoginRedirect>
  /** Complete an interactive login from the provider callback. */
  completeLogin?(request: CompleteLoginRequest): Promise<AuthSession>
  /** Obtain a fresh token set (refresh-token rotation lives in the adapter). */
  refresh?(request: ProviderSessionRequest): Promise<ProviderTokens>
  /** Tear down provider/RP session state on logout, where the mechanism supports it. */
  logout?(request: ProviderSessionRequest): Promise<void>
}

/**
 * Config for the trivial pass-through adapter — a supplied {@link AuthAdapter} handed straight to
 * the runtime. It exists so a bring-your-own adapter needs no registered factory, and so the
 * registry itself is testable without a real mechanism. Built-in variants (`oidc`, `jwt`, `apikey`)
 * extend this union in their own steps.
 */
export interface CustomAdapterConfig {
  readonly kind: "custom"
  readonly adapter: AuthAdapter
}

/**
 * The discriminated-union selection of an adapter. Open by design: each built-in adds its own
 * member as it lands, and `custom` covers bring-your-own — so selecting a mechanism is
 * config-driven with no core change. `oidc` ships from the token-bearing `@plainworks/auth/server`
 * entry (its factory custodies refresh tokens); its config type lives here, in the neutral seam,
 * because it is pure types with no runtime dependency on the OAuth stack. The stateless `jwt` and
 * `apikey` verifiers custody nothing, so they ship from the neutral `.` entry.
 */
export type AuthAdapterConfig =
  | CustomAdapterConfig
  | OidcAdapterConfig
  | JwtAdapterConfig
  | ApiKeyAdapterConfig
