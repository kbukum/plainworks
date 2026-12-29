import { isErr } from "@plainworks/std"
import { type decodeProblem, type ProblemDecoder, RemoteFailure } from "@plainworks/std/failure"
import { composeInterceptors } from "@plainworks/std/pipeline"
import { type RandomSource, systemRandom } from "@plainworks/std/random"
import {
  combineSignals,
  type Delay,
  RetryBudgetError,
  type RetryDeps,
  RetryError,
  type RetryPolicy,
  raceAbort,
  runWithRetry,
  systemDelay,
  TimeoutError,
  withTimeout,
} from "@plainworks/std/resilience"
import {
  type AuthHeaderProvider,
  type InferSchemaOutput,
  type ProtectedSession,
  type StandardSchemaV1,
  type Telemetry,
  validateWithSchema,
} from "@plainworks/std/seam"
import { type Clock, systemClock } from "@plainworks/std/time"
import {
  createHeaders,
  resolveFetch,
  type WebAbortSignal,
  type WebBodyInit,
  type WebFetch,
  type WebHeadersInit,
} from "@plainworks/std/web"
import { type BodyCodec, jsonCodec } from "../codec"
import { HttpError } from "../errors"
import { decodeResponseFailure } from "../errors/response"
import { authHeaderInterceptor, type HttpHandler, type HttpInterceptor } from "../interceptor"
import { telemetryInterceptor } from "../interceptor/telemetry"
import { assertSafeRequestUrl, buildUrl, type QueryParams } from "../url"
import { type HttpRequest, toRequestInit } from "./request"
import type { RequestInput } from "./request-input"
import { createResourceMethods, type ResourceMethods } from "./resource"
import type { HttpResponse } from "./response"
import { resolveRetryPolicy } from "./retry"

const DEFAULT_TIMEOUT_MS = 30_000
// Below the 30 s default retry budget, so a hung attempt leaves room to retry.
const DEFAULT_RETRIED_TIMEOUT_MS = 10_000

/** Construction options for {@link createHttpClient}. */
export interface HttpClientOptions {
  /** Absolute base every request path resolves against. */
  readonly baseUrl?: string
  /** Default headers merged into every request (a per-request header wins on conflict). */
  readonly headers?: WebHeadersInit
  /** Override the `fetch` implementation; defaults to the global `fetch`. */
  readonly fetch?: WebFetch
  /** Header-only credential seam; when set, its headers are injected on every attempt. */
  readonly authProvider?: AuthHeaderProvider
  /** Lifetime and CSRF seam for opaque cookie-authenticated operations. */
  readonly protectedSession?: ProtectedSession
  /** Extra interceptors, ordered outermost-first, run between telemetry and auth injection. */
  readonly interceptors?: readonly HttpInterceptor[]
  /** Body encode/decode seam; defaults to {@link jsonCodec}. */
  readonly codec?: BodyCodec
  /** Per-attempt timeout in ms; defaults to 30s, or 10s when `retry` is set. */
  readonly timeoutMs?: number
  /** Retry policy; when omitted, each request makes a single attempt. */
  readonly retry?: RetryPolicy
  /**
   * Where each attempt is reported, as an `http.client.request` operation with OpenTelemetry HTTP
   * client attributes. Headers and bodies are never reported. Omit it to report nothing.
   */
  readonly telemetry?: Telemetry
  /** Injectable delay for deterministic timeout/backoff tests; defaults to the host timer. */
  readonly delay?: Delay
  /** Injectable jitter source for deterministic retry tests; defaults to the system RNG. */
  readonly random?: RandomSource
  /** Clock for `Retry-After` date parsing; defaults to `systemClock`. */
  readonly clock?: Clock
  /**
   * Reads an `application/problem+json` rejection into the shared failure. Defaults to RFC 9457
   * ({@link decodeProblem}); pass one that knows the server's extension members.
   */
  readonly failures?: ProblemDecoder
}

/**
 * A typed fetch client. Build one per request scope via {@link createHttpClient} — no module
 * singleton.
 *
 * `request` is the low-level call returning the full {@link HttpResponse} (status, headers, final
 * URL, decoded body). The {@link ResourceMethods} (`get`/`post`/`put`/`patch`/`delete`) are the
 * ergonomic surface over it: they preset the method, handle idempotency-key writes, and resolve to
 * the decoded body for the common case.
 *
 * A request with a `schema` validates the untrusted body and resolves to the schema's inferred
 * type; a request without one resolves to `unknown`, so the wire is never silently trusted as a
 * caller-chosen `T`.
 */
export interface HttpClient extends ResourceMethods {
  request<S extends StandardSchemaV1>(
    input: RequestInput & { readonly schema: S },
  ): Promise<HttpResponse<InferSchemaOutput<S>>>
  request(input: RequestInput): Promise<HttpResponse<unknown>>
}

/**
 * Build a typed fetch client. The client resolves and encodes the request, runs it through the
 * interceptor chain (telemetry → caller interceptors → auth injection → `fetch`), bounds each
 * attempt with a timeout, retries idempotent failures per the policy using the shared `std`
 * resilience primitives, maps failures to a typed {@link HttpError}, and decodes the body with the
 * codec. It holds no module-level state and performs no work until a request is made.
 */
export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const fetchImpl = resolveFetch(options.fetch, () =>
    HttpError.network({
      message: "No global fetch is available; pass options.fetch to createHttpClient.",
    }),
  )
  const codec = options.codec ?? jsonCodec
  const delay = options.delay ?? systemDelay
  const random = options.random ?? systemRandom
  const clock = options.clock ?? systemClock

  const interceptors: HttpInterceptor[] = []
  if (options.telemetry !== undefined) {
    interceptors.push(telemetryInterceptor(options.telemetry))
  }
  if (options.interceptors !== undefined) {
    interceptors.push(...options.interceptors)
  }
  if (options.authProvider !== undefined) {
    // Innermost, closest to `fetch`, so the credential is injected last on every attempt.
    interceptors.push(authHeaderInterceptor(options.authProvider))
  }

  // Compose the interceptor chain once; the terminal (which captures the final outbound URL and
  // guards the destination) is built per request so its capture stays request-scoped and safe under
  // concurrency.
  const composeChain = composeInterceptors(interceptors)

  function request<S extends StandardSchemaV1>(
    input: RequestInput & { readonly schema: S },
  ): Promise<HttpResponse<InferSchemaOutput<S>>>
  function request(input: RequestInput): Promise<HttpResponse<unknown>>
  async function request(input: RequestInput): Promise<HttpResponse<unknown>> {
    const method = input.method ?? "GET"
    const urlInput: { baseUrl?: string; path: string; query?: QueryParams } = { path: input.path }
    if (options.baseUrl !== undefined) {
      urlInput.baseUrl = options.baseUrl
    }
    if (input.query !== undefined) {
      urlInput.query = input.query
    }
    const url = buildUrl(urlInput)
    const headers = createHeaders(options.headers)
    if (input.headers !== undefined) {
      createHeaders(input.headers).forEach((value, key) => {
        headers.set(key, value)
      })
    }
    let body: WebBodyInit | undefined
    if (input.body !== undefined) {
      if (method === "GET" || method === "HEAD") {
        // The fetch standard forbids a body on GET/HEAD; refuse it here as a fatal caller-config
        // fault rather than letting the transport throw an opaque error at send time.
        throw HttpError.request(`A ${method} request must not carry a body.`)
      }
      const encoded = codec.encode(input.body)
      body = encoded.body
      if (!headers.has("content-type")) {
        headers.set("content-type", encoded.contentType)
      }
    }
    const base: HttpRequest =
      body === undefined ? { method, url, headers } : { method, url, headers, body }
    const retry = input.retry ?? options.retry
    const timeoutMs =
      input.timeoutMs ??
      options.timeoutMs ??
      (retry === undefined ? DEFAULT_TIMEOUT_MS : DEFAULT_RETRIED_TIMEOUT_MS)

    // The intended destination is the origin of the URL we built; an interceptor that rewrites the
    // URL across origins must not carry the injected credential to a different host.
    const expectedOrigin = originOf(url)
    // The terminal records the final outbound URL (after every interceptor rewrite) so the response
    // can fall back to it when the transport does not report one. It also holds the session-proof
    // header names this attempt injected, so an interceptor that rebuilds the request object cannot
    // shed the protection. Request-scoped for concurrency; attempts run one at a time.
    const outbound: Outbound = { url, injected: [] }
    const handler = composeChain(makeTerminal(fetchImpl, expectedOrigin, outbound))

    const attempt = (outerSignal?: WebAbortSignal): Promise<HttpResponse<unknown>> => {
      const timeoutOptions: { signal?: WebAbortSignal; delay?: Delay } = { delay }
      if (outerSignal !== undefined) {
        timeoutOptions.signal = outerSignal
      }
      return withTimeout(
        async (timeoutSignal) => {
          const lease = await options.protectedSession?.acquire({ signal: timeoutSignal })
          const owner = new AbortController()
          const signal = combineSignals(timeoutSignal, lease?.signal, owner.signal)
          const execute = async (): Promise<HttpResponse<unknown>> => {
            // Clone the base headers per attempt: an interceptor that mutates the request headers
            // in place must not accumulate changes into a later retry — every attempt starts from
            // the same base request.
            const requestHeaders = createHeaders(base.headers)
            for (const [name, value] of Object.entries(lease?.headers ?? {}))
              requestHeaders.set(name, value)
            outbound.injected = Object.keys(lease?.headers ?? {})
            const response = await handler({ ...base, headers: requestHeaders, signal })
            // Classify the status here, after the whole chain has run, so a non-2xx response is a
            // typed failure whether the transport produced it or an interceptor short-circuited
            // with one — a status error can never slip past by bypassing the terminal handler.
            if (!response.ok) {
              throw await decodeResponseFailure(response, signal, clock.now(), options.failures)
            }
            // Decode under the attempt's timeout/abort signal so a response that sends headers and
            // then stalls its body cannot hang forever and post-headers cancellation is still
            // honored.
            const decoded = await codec.decode(response, signal)
            // The wire is untrusted: validate the decoded body against the caller's schema at the
            // boundary (no schema → the raw `unknown` is returned, never a fabricated `T`).
            // An empty body is `undefined` and has nothing to validate.
            const data =
              input.schema === undefined || decoded === undefined
                ? decoded
                : await validateBody(input.schema, decoded)
            return {
              status: response.status,
              headers: response.headers,
              // Fall back to the final outbound URL (after any interceptor rewrite), not the
              // pre-interceptor build, when the transport reports no response URL.
              url: response.url || outbound.url,
              data,
            }
          }
          try {
            const running = execute()
            // raceAbort abandons the loser by design; guard the in-flight attempt so a late
            // rejection after the signal wins the race never surfaces as an unhandled rejection.
            running.catch(() => {})
            return await raceAbort(running, signal)
          } catch (cause) {
            if (cause instanceof RemoteFailure && cause.authentication !== undefined) {
              options.protectedSession?.invalidate(cause)
            }
            throw cause
          } finally {
            owner.abort()
            lease?.release()
          }
        },
        timeoutMs,
        timeoutOptions,
      ).catch((error: unknown) => {
        // A per-attempt deadline surfaces as a std TimeoutError; remap it to a typed, retryable
        // http/timeout so the caller keeps a single HttpError contract and the retry driver can
        // back off and try again. A caller cancellation (AbortError) is left untouched.
        if (error instanceof TimeoutError) {
          throw HttpError.timeout({ cause: error })
        }
        throw error
      })
    }

    const policy = resolveRetryPolicy(retry, method, input.idempotent)
    if (policy === undefined) {
      return attempt(input.signal)
    }
    const retryDeps: RetryDeps =
      input.signal === undefined ? { delay, random } : { delay, random, signal: input.signal }
    try {
      return await runWithRetry((_attempt, signal) => attempt(signal), policy, retryDeps)
    } catch (error) {
      throw unwrapRetryError(error)
    }
  }

  return { request, ...createResourceMethods(request) }
}

/**
 * Validate a decoded, untrusted response body against the caller's Standard Schema at the trust
 * boundary. On success the parsed, typed value is returned; a validation failure is mapped to a
 * fatal `http/validate` {@link HttpError} that preserves the issues as `cause`, so an invalid body
 * never escapes the typed error model as a fabricated value.
 */
async function validateBody(schema: StandardSchemaV1, decoded: unknown): Promise<unknown> {
  const result = await validateWithSchema(schema, decoded)
  if (isErr(result)) {
    throw HttpError.validate(result.error)
  }
  return result.value
}

/**
 * When retries are exhausted the shared driver wraps the final failure in a {@link RetryError}.
 * Surface the underlying cause so a caller sees the actual last failure — its typed
 * {@link HttpError} discriminant (`http/status` | `http/network` | `http/timeout` | …), `status`,
 * and `category` — on an exhausted request, instead of a generic `std/retry-exhausted` error it
 * would have to unwrap by hand. A spent retry budget is a request timeout.
 */
function unwrapRetryError(error: unknown): unknown {
  if (error instanceof RetryBudgetError) {
    return HttpError.timeout({ cause: error })
  }
  if (error instanceof RetryError && error.cause !== undefined) {
    return error.cause
  }
  return error
}

/**
 * Build the terminal pipeline step for a single request. It re-runs the credential guards on the
 * final URL (an interceptor may have rewritten it), refuses a rewrite that would ship the injected
 * credential to a different origin, records the final outbound URL for the response fallback, then
 * calls the transport — mapping a non-abort transport failure to a typed network error.
 */
interface Outbound {
  url: string
  injected: readonly string[]
}

function makeTerminal(
  fetchImpl: WebFetch,
  expectedOrigin: string,
  outbound: Outbound,
): HttpHandler {
  return async (request) => {
    // An interceptor may have rewritten the URL after buildUrl ran; re-run the credential guards on
    // the final URL so a reintroduced userinfo credential or credential-shaped query never reaches
    // the wire (header-only auth), regardless of what the chain did.
    assertSafeRequestUrl(request.url)
    // A rewrite that also crossed origins would deliver the injected Authorization (or a cookie) to
    // a different host than the caller targeted; refuse it rather than leak the credential.
    const credentialed =
      outbound.injected.some((name) => request.headers.has(name)) ||
      (request.credentialHeaders?.length ?? 0) > 0 ||
      CREDENTIAL_HEADERS.some((name) => request.headers.has(name))
    assertNoCrossOriginCredentialLeak(request.url, expectedOrigin, credentialed)
    outbound.url = request.url
    try {
      return await fetchImpl(request.url, {
        ...toRequestInit(request),
        ...(credentialed ? { redirect: "error" } : {}),
      })
    } catch (cause) {
      // A cancellation raised by the timeout/caller signal is already the settled outcome upstream;
      // let it through rather than masking it as a network fault.
      if (isAbort(cause)) {
        throw cause
      }
      throw HttpError.network({ cause })
    }
  }
}

/** Request headers that carry a credential and must never cross to an unintended origin. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"] as const

/**
 * Refuse to send a credential across origins. When an interceptor rewrites the URL to a different
 * origin than the request targeted and a credential header is present, the injected credential
 * would leak to that host — a fatal unsafe-url fault, not a silent send. Same-origin rewrites are
 * allowed.
 */
function assertNoCrossOriginCredentialLeak(
  finalUrl: string,
  expectedOrigin: string,
  credentialed: boolean,
): void {
  if (originOf(finalUrl) === expectedOrigin) {
    return
  }
  if (credentialed) {
    throw HttpError.unsafeUrl(
      "Refusing to send a credential to a different origin than the request targeted; an interceptor rewrote the URL across origins.",
    )
  }
}

/** The origin of an already-validated absolute URL string. */
function originOf(rawUrl: string): string {
  return new URL(rawUrl).origin
}

function isAbort(value: unknown): boolean {
  return value instanceof Error && value.name === "AbortError"
}
