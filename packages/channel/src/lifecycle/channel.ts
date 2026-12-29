import { getErrorMessage, isNonNegativeInteger } from "@plainworks/std"
import { createEmitter, type Emitter } from "@plainworks/std/emitter"
import { RemoteFailure } from "@plainworks/std/failure"
import { type RandomSource, systemRandom } from "@plainworks/std/random"
import {
  AbortError,
  assertBackoffPolicy,
  type BackoffPolicy,
  combineSignals,
  type Delay,
  defaultBackoff,
  isRetryable,
  RetryError,
  retryDelay,
  StatusError,
  systemDelay,
  TimeoutError,
  withTimeout,
} from "@plainworks/std/resilience"
import type {
  AuthHeaderProvider,
  AuthHeaders,
  Listener,
  ProtectedSession,
  ProtectedSessionLease,
  StreamFrame,
  StreamTransportFactory,
  Subscription,
} from "@plainworks/std/seam"
import { type Clock, systemClock } from "@plainworks/std/time"
import type { WebAbortController, WebAbortSignal } from "@plainworks/std/web"
import { assertDurationMs } from "../duration"
import { ChannelError } from "../errors"
import { validateControl } from "../events/control"
import { parseEventCursor } from "../events/cursor"
import { decodeFailureFrame, type FailureFrameDecoder } from "../events/failure"
import type { ChannelStatus } from "./status"

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000
const DEFAULT_MIN_UPTIME_MS = 1_000
const DEFAULT_MAX_RETRIES = 10
// A protected stream's session check before reopening; see `ProtectedSession.revalidate`.
const SESSION_CHECK_MS = 1_000

/** Construction options for {@link createChannel}. */
export interface ChannelOptions {
  /** The wire adapter (sse / ws / …). A factory so each connection attempt gets an isolated transport. */
  readonly transport: StreamTransportFactory
  /** Header-only credential seam; its headers are attached to every (re)connection attempt. */
  readonly authProvider?: AuthHeaderProvider
  /**
   * An injected protected lifetime. After a drop it is revalidated within one second, before
   * backoff, and again before reopening until a check answers. Only a rejected session ends the
   * channel and invalidates it; a check with no answer is retried like a failed attempt.
   */
  readonly protectedSession?: ProtectedSession
  /** Static non-secret headers merged into every attempt (auth headers win on conflict). */
  readonly headers?: AuthHeaders
  /** Seed the `Last-Event-ID` for header-only resume of a known stream; explicit `undefined` starts (or restarts) with no cursor. */
  readonly lastEventId?: string | undefined
  /** Reconnect after a dropped stream. Default `true`. */
  readonly reconnect?: boolean
  /** Reconnection backoff schedule (from `std`). Default `defaultBackoff`. */
  readonly backoff?: BackoffPolicy
  /**
   * Ceiling on **consecutive** retries after a failed attempt before the channel gives up and
   * closes terminally. A stable connection resets the count, so this bounds a run of failures, not
   * the channel's lifetime. `0` disables retries (a single attempt per session). Default `10`.
   */
  readonly maxRetries?: number
  /** Total failed-attempt and backoff budget in one failure burst. Healthy uptime is excluded. */
  readonly retryBudgetMs?: number
  /** Time budget (ms) to establish each connection before aborting the attempt. Default 10s. */
  readonly connectTimeoutMs?: number
  /**
   * Optional idle-read timeout (ms): if no frame arrives within this window of an open stream,
   * abort and reconnect — catches a half-dead socket that never errors. Default disabled.
   */
  readonly idleTimeoutMs?: number
  /**
   * How long a connection must stay open to count as **stable**. Backoff resets only after a stable
   * open, so a connection that flaps (opens then drops immediately) escalates backoff instead of
   * hammering the server. Default 1s.
   */
  readonly minUptimeMs?: number
  /** Notified on every lifecycle transition. */
  readonly onStatusChange?: (status: ChannelStatus) => void
  /**
   * Notified in two cases: the channel closes terminally with a failure (a fatal error, or retry
   * exhaustion reported as `channel/closed` with the last failure as `cause`), and a non-terminal
   * channel listener throw (`channel/protocol`). Check `status`/the error `kind` to distinguish.
   */
  readonly onError?: (error: ChannelError) => void
  /** Injected clock for uptime measurement; defaults to the wall clock. */
  readonly clock?: Clock
  /** Injected RNG for deterministic backoff jitter; defaults to the system RNG. */
  readonly random?: RandomSource
  /** Injected delay for deterministic backoff/timeout timing; defaults to the host timer. */
  readonly delay?: Delay
  /** Reads an in-stream `failure` frame. Defaults to {@link decodeFailureFrame} (RFC 9457). */
  readonly failures?: FailureFrameDecoder
}

/**
 * A transport-agnostic streaming connection: one logical stream whose lifetime is bounded by
 * {@link Channel.connect} and {@link Channel.close}. Reconnection, backoff, timeouts, and frame
 * dispatch live here; the wire differences live in the injected transport.
 *
 * The channel is **re-connectable**: `connect()` starts a session, `close()` ends it, and a later
 * `connect()` starts a fresh session that resumes from the last event id. Subscriptions and the
 * resume cursor outlive any single session, so a caller holds one channel across reconnects.
 */
export interface Channel {
  /** Open the stream. Idempotent while a session is already active; after `close()` it starts a fresh session. */
  connect(): void
  /** Abort the active session and stop reconnecting (idempotent; a later `connect()` reconnects). */
  close(): void
  /** Acknowledge a successfully applied frame. Old generations and controls cannot move resume. */
  acknowledge(frame: StreamFrame): void
  /** Forget resume after a gap and invalidate outstanding acknowledgements. */
  resetCursor(): void
  /** Subscribe to frames of one `type`. */
  on(type: string, listener: Listener<StreamFrame>): Subscription
  /** Subscribe to every frame regardless of type. */
  onAny(listener: Listener<StreamFrame>): Subscription
  /**
   * Subscribe to lifecycle errors. The channel can die without a wire `failure` frame — a
   * pre-stream HTTP failure or reconnect exhaustion ends the session with `status === "closed"` and
   * the terminal error (its `cause` is the last failure). A non-terminal listener throw is reported
   * here too; check `status` to tell them apart. An owner such as the event router uses this to
   * tear down a dead stream instead of waiting for an in-stream frame that never arrives.
   */
  onError(listener: Listener<ChannelError>): Subscription
  /** Current lifecycle status. */
  readonly status: ChannelStatus
  /** Terminal session failure, retained until an explicit `connect()` starts a new session. */
  readonly error: ChannelError | undefined
  /** Last successfully applied event id — sent as `Last-Event-ID` on reconnect. */
  readonly lastEventId: string | undefined
  /** Attached frame listeners, for lifecycle diagnostics. */
  readonly listenerCount: number
  /** A validated subscription boundary has arrived on the current open connection. */
  readonly ready: boolean
}

/**
 * Create a {@link Channel} over a transport. The reconnect loop is driven by `std`'s retry engine —
 * classification (a `401`/`403` is fatal and stops the loop), bounded jittered backoff, and the
 * retry ceiling all come from `std`, so this package owns only the lifecycle and the stable-open
 * gating, never a private backoff copy. Never a module singleton — build one per stream. The
 * returned channel is re-connectable: each `connect()` owns a fresh `AbortController`, so a session
 * can be closed and connected again.
 */
export function createChannel(options: ChannelOptions): Channel {
  const {
    transport: transportFactory,
    authProvider,
    protectedSession,
    headers: staticHeaders,
    reconnect = true,
    backoff = defaultBackoff,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryBudgetMs = 30_000,
    connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
    idleTimeoutMs,
    minUptimeMs = DEFAULT_MIN_UPTIME_MS,
    onStatusChange,
    onError,
    clock = systemClock,
    random = systemRandom,
    delay = systemDelay,
    failures = decodeFailureFrame,
  } = options

  if (!isNonNegativeInteger(maxRetries)) {
    throw ChannelError.config("maxRetries must be an integer >= 0")
  }
  assertBackoffPolicy(backoff)
  assertDurationMs("connectTimeoutMs", connectTimeoutMs)
  assertDurationMs("retryBudgetMs", retryBudgetMs)
  assertDurationMs("minUptimeMs", minUptimeMs)
  if (idleTimeoutMs !== undefined) {
    assertDurationMs("idleTimeoutMs", idleTimeoutMs)
  }

  // One connect()/close() cycle. Its `AbortController` is the session's cancellation root; `closed`
  // records a caller close so the reconnect loop can tell it apart from a failure. A fresh session
  // per connect() makes the channel re-connectable; identity guards a superseded loop from
  // clobbering a newer session's state.
  interface Session {
    readonly controller: WebAbortController
    closed: boolean
    openedAt?: number | undefined
  }

  let status: ChannelStatus = "idle"
  let terminalFailure: ChannelError | undefined
  let attemptsStarted = 0
  let lastEventId = options.lastEventId
  let serverRetryMs: number | undefined
  let activeSession: Session | undefined
  let generation = 0
  let order = 0
  let acknowledgedOrder = 0
  let hasBoundary = false
  const deliveries = new WeakMap<StreamFrame, { generation: number; order: number }>()
  const resetCursor = (): void => {
    generation++
    lastEventId = undefined
  }

  // Lifecycle error subscribers (an owner such as the event router) hear the same errors as the
  // `onError` option: a terminal close (check `status === "closed"`) or a listener throw. A throw
  // here is reported to the option only, never re-emitted, so an error listener cannot loop.
  const errorListeners = createEmitter<ChannelError>({
    onListenerError: (cause) => {
      try {
        onError?.(ChannelError.protocol("a channel error listener threw", { cause }))
      } catch {
        // No one left to report an observer's own failure to — the lifecycle must continue.
      }
    },
  })

  /** Observers are untrusted callbacks: a throw must never interrupt lifecycle teardown. */
  const notifyError = (error: ChannelError): void => {
    try {
      onError?.(error)
    } catch {
      // No one left to report an observer's own failure to — the lifecycle must continue.
    }
    errorListeners.emit(error)
  }

  // Frame listeners are untrusted too: a throwing one is reported and the others still hear it.
  const createFrameEmitter = (): Emitter<StreamFrame> =>
    createEmitter({
      onListenerError: (cause) =>
        notifyError(ChannelError.protocol("a channel listener threw", { cause })),
    })
  const anyFrames = createFrameEmitter()
  const framesByType = new Map<string, Emitter<StreamFrame>>()

  const setStatus = (next: ChannelStatus): void => {
    if (status === next) {
      return
    }
    status = next
    try {
      onStatusChange?.(next)
    } catch (cause) {
      notifyError(ChannelError.protocol("a status listener threw", { cause }))
    }
  }

  const setServerRetry = (minimumMs: number): void => {
    if (!isNonNegativeInteger(minimumMs)) throw ChannelError.protocol("Invalid retry directive.")
    serverRetryMs = minimumMs
  }
  const emitFrame = (frame: StreamFrame): void => {
    anyFrames.emit(frame)
    framesByType.get(frame.type)?.emit(frame)
  }
  const dispatch = (frame: StreamFrame): void => {
    const control = frame.type === "connected" || frame.type === "reset" || frame.type === "failure"
    if (control) {
      validateControl(frame, failures)
      hasBoundary = true
      if (frame.type === "reset") resetCursor()
    } else {
      if (frame.id !== undefined && lastEventId !== undefined) {
        if (frame.id === lastEventId) return
        if (/^[0-9a-f]{32}:/.test(frame.id) && /^[0-9a-f]{32}:/.test(lastEventId)) {
          const incoming = parseEventCursor(frame.id)
          const applied = parseEventCursor(lastEventId)
          if (incoming.epoch === applied.epoch && incoming.sequence <= applied.sequence) return
        }
      }
      deliveries.set(frame, { generation, order: ++order })
    }
    if (frame.retry !== undefined) {
      setServerRetry(frame.retry)
    }
    emitFrame(frame)
  }

  const buildHeaders = async (signal: WebAbortSignal): Promise<AuthHeaders> => {
    const headers: Record<string, string> = { ...staticHeaders }
    if (authProvider !== undefined) {
      const auth = await authProvider({ signal })
      if (auth) {
        Object.assign(headers, auth)
      }
    }
    return headers
  }

  /**
   * Arm a timeout via the injected delay; returns a canceller that stops it firing. The expected
   * cancellation is silent, but any other delay rejection fails the attempt via `onFailure` —
   * otherwise the attempt would keep running with its timeout disabled (matching `std`'s
   * `withTimeout`, where a broken timer fails the call).
   */
  const armTimeout = (
    ms: number,
    onElapse: () => void,
    onFailure: (error: unknown) => void,
  ): (() => void) => {
    const canceller = new AbortController()
    delay(ms, canceller.signal).then(onElapse, (error: unknown) => {
      if (!canceller.signal.aborted) {
        onFailure(error)
      }
    })
    return () => canceller.abort()
  }

  /**
   * Run one connection attempt. Resolves when a **stable** connection ends cleanly (so the caller
   * resets backoff); rejects with a retryable {@link ChannelError} on a pre-stable flap, a
   * retryable {@link TimeoutError} on a connect/idle timeout, the transport's typed failure, or a
   * fatal {@link AbortError} when the caller closes.
   */
  const runOneConnection = (
    session: Session,
    attemptSignal: WebAbortSignal,
    admissionBudgetMs: number,
  ): Promise<void> => {
    hasBoundary = false
    session.openedAt = undefined
    setStatus(attemptsStarted === 0 ? "connecting" : "reconnecting")
    attemptsStarted++
    // A fresh transport per attempt: no attempt-local state leaks across a reconnect.
    const transport = transportFactory()

    const timeoutController = new AbortController()
    const opSignal = combineSignals(attemptSignal, timeoutController.signal)

    return new Promise<void>((resolve, reject) => {
      let settled = false
      let opened = false
      let openedAt = 0
      let cancelConnect = (): void => {}
      let cancelIdle = (): void => {}
      let lease: ProtectedSessionLease | undefined
      const onSessionAbort = (): void => {
        const cause = lease?.signal.reason
        finish(() => reject(cause instanceof RemoteFailure ? cause : new AbortError({ cause })))
      }

      const cleanup = (): void => {
        cancelConnect()
        cancelIdle()
        attemptSignal.removeEventListener("abort", onCallerAbort)
        lease?.signal.removeEventListener("abort", onSessionAbort)
        lease?.release()
        // Release the transport on every settle; a normal end also aborts an inert, already-settled
        // op.
        timeoutController.abort()
      }
      const finish = (run: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        run()
      }
      const isStable = (): boolean => opened && clock.now() - openedAt >= minUptimeMs
      // End the session so the reconnect loop resets backoff (a stable connection ended, S3).
      const endWithReset = (): void => finish(resolve)
      // A retryable failure: after a stable open reset backoff and reconnect promptly; otherwise (a
      // flap, or a failure before stabilizing) escalate backoff within the retry session.
      // A fatal failure always propagates to stop the loop.
      const endWithFailure = (error: unknown): void => {
        if (error instanceof RemoteFailure && error.authentication !== undefined) {
          // Fence invalidation behind this attempt settling: a late auth rejection from an
          // already-closed or superseded attempt must not tear down a newer session.
          finish(() => {
            reject(error)
            protectedSession?.invalidate(error)
          })
          return
        }
        if (isRetryableFailure(error)) {
          if (isStable() && !(error instanceof RemoteFailure)) {
            // A stable connection dropped: end the session so a fresh one resets backoff (S3).
            finish(resolve)
            return
          }
          // A pre-stable flap that will be retried within this session: surface `reconnecting` now,
          // so the observable status reflects the dropped stream through the backoff wait instead
          // of lingering on a stale `open` until the next attempt starts.
          if (reconnect && !session.closed) {
            setStatus("reconnecting")
          }
        }
        finish(() => reject(error))
      }
      const onTimerFailure = (error: unknown): void => {
        endWithFailure(ChannelError.config("channel timer failed", { cause: error }))
      }
      const armIdle = (): void => {
        if (idleTimeoutMs === undefined) {
          return
        }
        cancelIdle()
        cancelIdle = armTimeout(
          idleTimeoutMs,
          () => endWithFailure(new TimeoutError(idleTimeoutMs)),
          onTimerFailure,
        )
      }
      function onCallerAbort(): void {
        finish(() => reject(new AbortError({ cause: attemptSignal.reason })))
      }

      cancelConnect = armTimeout(
        admissionBudgetMs,
        () => endWithFailure(new TimeoutError(admissionBudgetMs)),
        onTimerFailure,
      )

      const context = {
        headers: {} as AuthHeaders,
        signal: opSignal,
        lastEventId,
        onOpen: (): void => {
          if (settled) {
            return
          }
          cancelConnect()
          opened = true
          openedAt = clock.now()
          session.openedAt = openedAt
          setStatus("open")
          // An observer may close() during the `open` notification, settling the attempt; arming
          // the idle timer after cleanup would leak a pending timer, so bail if we were settled.
          if (settled) {
            return
          }
          armIdle()
        },
        onFrame: (frame: StreamFrame): void => {
          if (settled) {
            return
          }
          try {
            dispatch(frame)
          } catch (error) {
            if (frame.type === "failure") emitFrame(frame)
            endWithFailure(error)
            return
          }
          // A frame listener may close() during dispatch, settling the attempt; skip the idle
          // rearm in that case so cleanup's cancellation is not undone by a leaked timer.
          if (settled) {
            return
          }
          armIdle()
        },
        // Parser receipt IDs never acknowledge application delivery.
        onId: (): void => {},
        onRetry: (minimumMs: number): void => {
          if (settled) return
          try {
            setServerRetry(minimumMs)
          } catch (error) {
            endWithFailure(error)
          }
        },
      }

      if (attemptSignal.aborted) {
        onCallerAbort()
        return
      }
      attemptSignal.addEventListener("abort", onCallerAbort, { once: true })

      const admit = async (): Promise<AuthHeaders> => {
        if (protectedSession === undefined) return buildHeaders(opSignal)
        const borrowed = await protectedSession.acquire({ signal: opSignal })
        if (settled) {
          borrowed.release()
          throw new AbortError()
        }
        lease = borrowed
        if (lease.signal.aborted) {
          onSessionAbort()
          throw new AbortError()
        }
        lease.signal.addEventListener("abort", onSessionAbort, { once: true })
        return { ...(await buildHeaders(opSignal)), ...lease.headers }
      }
      const admission = protectedSession === undefined ? buildHeaders(opSignal) : admit()
      admission
        .then((headers) => {
          if (settled) {
            return
          }
          context.headers = headers
          return transport.open(context).then(
            () => {
              // Clean EOF: a stable stream resets backoff (S3); a pre-stable end is a flap that
              // escalates backoff within the retry session.
              if (isStable()) {
                endWithReset()
              } else {
                endWithFailure(ChannelError.connect("stream ended before stabilizing"))
              }
            },
            (error: unknown) => endWithFailure(error),
          )
        })
        .catch((error: unknown) => finish(() => reject(error)))
    })
  }

  // Only a rejected session invalidates it. A slow or unreachable check is not a verdict, and the
  // session owner settles its own state when a check fails.
  const checkSession = async (
    session: ProtectedSession,
    budgetMs: number,
    signal: WebAbortSignal,
  ): Promise<void> => {
    try {
      await withTimeout(
        (bounded) => session.revalidate({ signal: bounded }),
        Math.min(SESSION_CHECK_MS, budgetMs),
        { signal, delay },
      )
    } catch (error) {
      if (error instanceof RemoteFailure && error.authentication === "unauthenticated") {
        session.invalidate(error)
      }
      throw error
    }
  }

  const runReconnectLoop = async (session: Session): Promise<void> => {
    const channelSignal = session.controller.signal
    let terminalError: ChannelError | undefined
    let failures = 0
    let failureStartedAt: number | undefined
    let previousMs = backoff.baseMs
    // Set while the last session check got no answer: nothing reopens until one succeeds.
    let unconfirmed = false
    const budgetLeft = (): number =>
      retryBudgetMs - (failureStartedAt === undefined ? 0 : clock.now() - failureStartedAt)
    while (!session.closed) {
      failureStartedAt ??= clock.now()
      const admissionBudgetMs = Math.min(connectTimeoutMs, budgetLeft())
      if (admissionBudgetMs <= 0) {
        terminalError = toTerminalError(new RetryError(Math.max(1, failures)))
        break
      }
      let failure: unknown
      session.openedAt = undefined
      try {
        if (unconfirmed && protectedSession !== undefined) {
          await checkSession(protectedSession, admissionBudgetMs, channelSignal)
          unconfirmed = false
        }
        await runOneConnection(session, channelSignal, admissionBudgetMs)
        failures = 0
        failureStartedAt = undefined
        previousMs = backoff.baseMs
      } catch (error) {
        if (session.closed) break
        failure = error
        if (!reconnect || !isRetryableFailure(error)) {
          terminalError = toTerminalError(error)
          break
        }
        // A connection that was stable ends the previous burst, whatever ended it.
        if (session.openedAt !== undefined && clock.now() - session.openedAt >= minUptimeMs) {
          failures = 0
          failureStartedAt = clock.now()
          previousMs = backoff.baseMs
        }
        failures++
        if (failures > maxRetries) {
          terminalError = toTerminalError(new RetryError(failures, { cause: error }))
          break
        }
      }
      // A session resolved: a stable connection ended cleanly. Reconnect with a fresh session
      // (backoff reset) unless reconnection is disabled or the caller has closed.
      if (!reconnect || session.closed) {
        break
      }
      setStatus("reconnecting")
      if (protectedSession !== undefined && !unconfirmed) {
        try {
          await checkSession(protectedSession, budgetLeft(), channelSignal)
        } catch (error) {
          if (session.closed) break
          if (!isRetryableFailure(error)) {
            terminalError = toTerminalError(error)
            break
          }
          unconfirmed = true
        }
      }
      const minimum = Math.max(
        serverRetryMs ?? 0,
        failure instanceof RemoteFailure ? (failure.retryAfterMs ?? 0) : 0,
      )
      const waitMs = retryDelay(backoff, Math.max(0, failures - 1), random, previousMs, minimum)
      if (waitMs >= budgetLeft()) {
        terminalError = toTerminalError(new RetryError(Math.max(1, failures), { cause: failure }))
        break
      }
      previousMs = waitMs
      serverRetryMs = undefined
      try {
        await delay(waitMs, channelSignal)
      } catch (error) {
        if (!session.closed)
          terminalError = ChannelError.config("channel timer failed", { cause: error })
        break
      }
    }
    // Only the still-active session settles the observable state. A caller close() already emitted
    // closed and cleared the session; a superseded loop must not overwrite a newer session.
    if (activeSession !== session) {
      return
    }
    // Mark the session finished and keep it installed while emitting the terminal status and error,
    // so a reentrant connect()/close() from an observer is a no-op: settlement stays atomic and a
    // callback can never cross into a fresh session (e.g. an onError that closes on a fatal error
    // must not abort a connection the same callback just opened).
    session.closed = true
    generation++
    terminalFailure = terminalError
    setStatus("closed")
    if (terminalError !== undefined) {
      notifyError(terminalError)
    }
    activeSession = undefined
  }

  return {
    connect(): void {
      if (activeSession !== undefined) {
        return
      }
      terminalFailure = undefined
      attemptsStarted = 0
      serverRetryMs = undefined
      const session: Session = { controller: new AbortController(), closed: false }
      activeSession = session
      void runReconnectLoop(session)
    },
    close(): void {
      const session = activeSession
      if (session === undefined || session.closed) {
        return
      }
      session.closed = true
      // Keep the session installed across the closing notification and abort: a reentrant
      // connect() from the `closing` callback then finds an active session and is a no-op, so a
      // caller callback can never resurrect a live session that this close() would report `closed`.
      setStatus("closing")
      generation++
      session.controller.abort(
        new AbortError({ cause: ChannelError.closed("channel closed by caller") }),
      )
      activeSession = undefined
      setStatus("closed")
    },
    on(type: string, listener: Listener<StreamFrame>): Subscription {
      let frames = framesByType.get(type)
      if (frames === undefined) {
        frames = createFrameEmitter()
        framesByType.set(type, frames)
      }
      const typeFrames = frames
      const subscription = typeFrames.subscribe(listener)
      return {
        unsubscribe: () => {
          subscription.unsubscribe()
          // Drop an emptied type so a churn of one-off types never grows the map.
          if (typeFrames.listenerCount === 0 && framesByType.get(type) === typeFrames) {
            framesByType.delete(type)
          }
        },
      }
    },
    onAny(listener: Listener<StreamFrame>): Subscription {
      return anyFrames.subscribe(listener)
    },
    onError(listener: Listener<ChannelError>): Subscription {
      return errorListeners.subscribe(listener)
    },
    resetCursor,
    acknowledge(frame: StreamFrame): void {
      const delivery = deliveries.get(frame)
      if (
        delivery === undefined ||
        delivery.generation !== generation ||
        delivery.order <= acknowledgedOrder
      )
        return
      deliveries.delete(frame)
      acknowledgedOrder = delivery.order
      if (frame.id !== undefined) lastEventId = frame.id === "" ? undefined : frame.id
    },
    get status(): ChannelStatus {
      return status
    },
    get error(): ChannelError | undefined {
      return terminalFailure
    },
    get lastEventId(): string | undefined {
      return lastEventId
    },
    get listenerCount(): number {
      let count = anyFrames.listenerCount
      for (const emitter of framesByType.values()) count += emitter.listenerCount
      return count
    },
    get ready(): boolean {
      return status === "open" && hasBoundary
    },
  }
}

/**
 * Whether a connection failure is worth retrying, deferring status classification to `std` (a
 * `401`/`403` is fatal and stops reconnection — S1). A channel `connect` failure (transport/flap)
 * is transient and retryable; a `protocol` failure (bad content-type, missing body) fails
 * identically on retry and is fatal.
 */
function isRetryableFailure(error: unknown): boolean {
  return isRetryable(error)
}

/** Normalize the loop's terminal failure into a {@link ChannelError} for `onError`. */
function toTerminalError(error: unknown): ChannelError {
  // Retry exhaustion surfaces as the terminal `closed` kind, preserving the last failure as cause.
  if (error instanceof RetryError) {
    return ChannelError.closed(`reconnection exhausted after ${error.attempts} attempt(s)`, {
      cause: toLastFailure(error.cause),
    })
  }
  return toLastFailure(error)
}

/** Normalize the failure that ended the loop (or a RetryError's last attempt) into a ChannelError. */
function toLastFailure(cause: unknown): ChannelError {
  if (cause instanceof ChannelError) {
    return cause
  }
  if (cause instanceof StatusError) {
    return ChannelError.protocol(`server responded with status ${cause.status}`, {
      cause,
      status: cause.status,
    })
  }
  if (cause instanceof RemoteFailure) return ChannelError.failure(cause, { cause })
  return ChannelError.connect(getErrorMessage(cause), { cause })
}
