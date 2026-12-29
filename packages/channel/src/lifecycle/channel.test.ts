import { RemoteFailure } from "@plainworks/std/failure"
import type { BackoffPolicy } from "@plainworks/std/resilience"
import type { AuthHeaderProvider } from "@plainworks/std/seam"
import { type ManualClock, manualClock } from "@plainworks/std/time"
import { flushMicrotasks, type ManualDelay, manualDelay, seededRandom } from "@plainworks/testkit"
import {
  type FakeStreamTransport,
  fakeAuthHeaderProvider,
  fakeStreamTransport,
} from "@plainworks/testkit/fakes"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { ChannelError } from "../errors"
import { type Channel, type ChannelOptions, createChannel } from "./channel"
import type { ChannelStatus } from "./status"

const NO_JITTER: BackoffPolicy = { baseMs: 100, maxMs: 500, factor: 2, jitter: "none" }

interface Harness {
  readonly channel: Channel
  readonly transport: FakeStreamTransport
  readonly delay: ManualDelay
  readonly clock: ManualClock
  readonly statuses: ChannelStatus[]
  readonly errors: ChannelError[]
  /** Fire pending backoff waits (small) but never the large connect/idle timeouts. */
  fireBackoff(): number
}

function setup(overrides: Partial<ChannelOptions> = {}): Harness {
  const transport = fakeStreamTransport()
  const delay = manualDelay()
  const clock = manualClock()
  const statuses: ChannelStatus[] = []
  const errors: ChannelError[] = []
  const channel = createChannel({
    transport: transport.factory,
    backoff: NO_JITTER,
    connectTimeoutMs: 30_000,
    minUptimeMs: 1_000,
    clock,
    delay: delay.delay,
    random: seededRandom(1),
    onStatusChange: (status) => statuses.push(status),
    onError: (error) => errors.push(error),
    ...overrides,
  })
  return {
    channel,
    transport,
    delay,
    clock,
    statuses,
    errors,
    fireBackoff: () => delay.fireWhere((ms) => ms < 1_000),
  }
}

/** Drive the channel until the transport has produced its next attempt (after async header build). */
async function nextAttempt(_h: Harness): Promise<void> {
  await flushMicrotasks()
}

describe("createChannel lifecycle", () => {
  test("connects, opens, and dispatches frames to typed and any listeners", async () => {
    const h = setup()
    const any: string[] = []
    const typed: string[] = []
    h.channel.onAny((frame) => any.push(frame.data))
    h.channel.on("tick", (frame) => {
      typed.push(frame.data)
      h.channel.acknowledge(frame)
    })

    h.channel.connect()
    expect(h.channel.status).toBe("connecting")
    await nextAttempt(h)

    expect(h.transport.current).toBeDefined()
    h.transport.current?.open()
    expect(h.channel.status).toBe("open")

    h.transport.current?.frame({ type: "tick", data: "1", id: "e1" })
    h.transport.current?.frame({ type: "other", data: "2" })
    expect(any).toEqual(["1", "2"])
    expect(typed).toEqual(["1"])
    expect(h.channel.lastEventId).toBe("e1")
  })

  test("close aborts the live attempt and moves to closed", async () => {
    const h = setup()
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()

    h.channel.close()
    expect(h.channel.status).toBe("closed")
    expect(h.transport.current?.aborted).toBe(true)
    // A caller close is observable to a status subscriber as a `closing` → `closed` transition,
    // distinguishing a clean teardown from an error-driven close that goes straight to `closed`.
    expect(h.statuses.slice(-2)).toEqual(["closing", "closed"])
    await flushMicrotasks()
    expect(h.errors).toHaveLength(0)

    // Re-connectable: a fresh connect() after close starts a new session, not an inert no-op.
    h.channel.connect()
    expect(h.channel.status).toBe("connecting")
    h.channel.close()
  })

  test("reconnects after a close and resumes from the last event id", async () => {
    const h = setup()
    h.channel.onAny((frame) => h.channel.acknowledge(frame))
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.frame({ type: "tick", data: "1", id: "e1" })

    // Close ends the session and aborts the live attempt; nothing is left open.
    h.channel.close()
    expect(h.channel.status).toBe("closed")
    h.transport.assertClosed()

    // A fresh connect() opens a new session that resumes from the retained cursor.
    h.channel.connect()
    expect(h.channel.status).toBe("connecting")
    await nextAttempt(h)
    expect(h.transport.attempts).toHaveLength(2)
    expect(h.transport.current?.context.lastEventId).toBe("e1")
    h.transport.current?.open()
    expect(h.channel.status).toBe("open")
    h.channel.close()
    h.transport.assertClosed()
  })

  test("a connect() while a session is already active is an idempotent no-op", async () => {
    const h = setup()
    h.channel.connect()
    await nextAttempt(h)
    h.channel.connect()
    // No second transport attempt was started by the redundant connect().
    expect(h.transport.attempts).toHaveLength(1)
    h.channel.close()
  })

  test("a listener that throws is isolated and reported, later listeners still run", async () => {
    const h = setup()
    const seen: string[] = []
    h.channel.onAny(() => {
      throw new Error("boom")
    })
    h.channel.onAny((frame) => seen.push(frame.data))

    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.frame({ type: "message", data: "ok" })

    expect(seen).toEqual(["ok"])
    expect(h.errors).toHaveLength(1)
    expect(h.errors[0]?.kind).toBe("channel/protocol")
  })

  test("a throwing onStatusChange never interrupts close teardown", async () => {
    const h = setup({
      onStatusChange: () => {
        throw new Error("observer boom")
      },
    })
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()

    expect(() => h.channel.close()).not.toThrow()
    expect(h.transport.current?.aborted).toBe(true)
    expect(h.channel.status).toBe("closed")
    // The observer fault is reported through onError, not propagated into the lifecycle.
    expect(h.errors.some((e) => e.kind === "channel/protocol")).toBe(true)
  })

  test("a reentrant connect() from the closing callback cannot resurrect a live session", async () => {
    const transport = fakeStreamTransport()
    const statuses: ChannelStatus[] = []
    let reentered = false
    const channel = createChannel({
      transport: transport.factory,
      onStatusChange: (status) => {
        statuses.push(status)
        // A caller callback that reconnects mid-teardown must not leave a live session that this
        // close() then overwrites with `closed`.
        if (status === "closing" && !reentered) {
          reentered = true
          channel.connect()
        }
      },
    })
    channel.connect()
    await flushMicrotasks()
    transport.current?.open()

    channel.close()
    await flushMicrotasks()

    expect(reentered).toBe(true)
    // The reentrant connect() was a no-op, so close() lands on a real terminal state.
    expect(channel.status).toBe("closed")
    expect(statuses.slice(-2)).toEqual(["closing", "closed"])
    // A reentrant close() from within teardown is idempotent — no throw, still closed.
    expect(() => channel.close()).not.toThrow()
    expect(channel.status).toBe("closed")
  })

  test("a subscription registered before the first connect survives a close and reconnect", async () => {
    const h = setup()
    const seen: string[] = []
    // Register before any connection; the listener must outlive every session.
    h.channel.onAny((frame) => seen.push(frame.data))

    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.frame({ type: "tick", data: "first" })
    h.channel.close()

    // A fresh session must still deliver to the same listener.
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.frame({ type: "tick", data: "second" })

    expect(seen).toEqual(["first", "second"])
    h.channel.close()
  })

  test("closing from the open notification does not leak an idle timer", async () => {
    const h = setup({ idleTimeoutMs: 10_000 })
    let closeOnOpen = true
    // A caller that tears down synchronously from the `open` transition.
    const channel = createChannel({
      transport: h.transport.factory,
      idleTimeoutMs: 10_000,
      delay: h.delay.delay,
      clock: h.clock,
      onStatusChange: (status) => {
        if (status === "open" && closeOnOpen) {
          closeOnOpen = false
          channel.close()
        }
      },
    })
    channel.connect()
    await flushMicrotasks()
    h.transport.current?.open()
    await flushMicrotasks()

    expect(channel.status).toBe("closed")
    // The attempt settled during the `open` notification, so no idle timer may remain armed.
    expect(h.delay.pending.some((p) => p.ms === 10_000)).toBe(false)
  })

  test("a terminal onError that reconnects cannot abort the fresh session it opens", async () => {
    const h = setup()
    let reconnectOnError = true
    const errorStatuses: ChannelStatus[] = []
    // onError closes-then-reconnects on a fatal error, the classic cross-session hazard.
    const channel = createChannel({
      transport: h.transport.factory,
      delay: h.delay.delay,
      clock: h.clock,
      random: seededRandom(1),
      onStatusChange: (status) => errorStatuses.push(status),
      onError: () => {
        if (reconnectOnError) {
          reconnectOnError = false
          channel.connect()
        }
      },
    })
    channel.connect()
    await flushMicrotasks()
    h.transport.current?.open()
    h.transport.current?.endError(ChannelError.protocol("unauthorized", { status: 401 }))
    await flushMicrotasks()

    // The reentrant connect() during terminal settlement is a no-op: the terminal `closed` stands
    // and no new attempt was started from inside the callback.
    expect(channel.status).toBe("closed")
    expect(h.transport.attempts).toHaveLength(1)
    // A fresh connect() after settlement still works, proving the channel is not wedged.
    channel.connect()
    expect(channel.status).toBe("connecting")
    channel.close()
  })
})

describe("reconnect classification (S1) — fatal vs retryable from std", () => {
  test("a 401 stops the loop terminally without reconnecting", async () => {
    const h = setup()
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.endError(ChannelError.protocol("unauthorized", { status: 401 }))
    await flushMicrotasks()

    expect(h.channel.status).toBe("closed")
    expect(h.transport.attempts).toHaveLength(1)
    expect(h.errors).toHaveLength(1)
    expect(h.errors[0]?.status).toBe(401)
  })

  test("a 503 is retryable and reconnects after a backoff wait", async () => {
    const h = setup()
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.endError(ChannelError.protocol("unavailable", { status: 503 }))
    await flushMicrotasks()

    // A backoff wait is now pending; firing it drives the next attempt.
    expect(h.delay.pending.some((p) => p.ms < 1_000)).toBe(true)
    h.fireBackoff()
    await flushMicrotasks()
    expect(h.transport.attempts.length).toBeGreaterThanOrEqual(2)
    expect(h.channel.status).toBe("reconnecting")
  })
})

describe("backoff comes from std, not a local copy", () => {
  test("consecutive flaps request exactly std's nextBackoff schedule", async () => {
    const h = setup({ backoff: NO_JITTER, maxRetries: 5 })
    h.channel.connect()
    await nextAttempt(h)
    // Flap: open then immediate EOF before minUptime → retryable, escalating backoff each time.
    for (let i = 0; i < 3; i++) {
      h.transport.current?.open()
      h.transport.current?.endOk()
      await flushMicrotasks()
      h.fireBackoff()
      await flushMicrotasks()
    }
    // std nextBackoff with jitter "none": baseMs*factor^attempt clamped to maxMs → 100, 200, 400.
    const backoffWaits = h.delay.waits.filter((ms) => ms < 1_000)
    expect(backoffWaits).toEqual([100, 200, 400])
  })
})

describe("stable-open resets backoff (S3)", () => {
  test("a stable connection resets backoff but still waits before reconnecting", async () => {
    const h = setup()
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.clock.advance(2_000) // exceed minUptime → stable
    h.transport.current?.endOk()
    await flushMicrotasks()

    expect(h.delay.waits.filter((ms) => ms < 1_000)).toEqual([100])
    h.fireBackoff()
    await flushMicrotasks()
    expect(h.transport.attempts.length).toBe(2)
  })

  test("a stable end still honors the server retry: hint before reconnecting", async () => {
    // A maxMs above the 2500ms hint, so the hint survives the std-style cap at the backoff ceiling.
    const h = setup({ backoff: { baseMs: 100, maxMs: 10_000, factor: 2, jitter: "none" } })
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.frame({ type: "message", data: "x", retry: 2_500 })
    h.clock.advance(2_000) // exceed minUptime → stable
    h.transport.current?.endOk()
    await flushMicrotasks()

    // The session resolved, but the server's hint gates the next attempt — no immediate reconnect.
    expect(h.transport.attempts.length).toBe(1)
    expect(h.delay.pending.some((p) => p.ms === 2_500)).toBe(true)
    h.delay.fireWhere((ms) => ms === 2_500)
    await flushMicrotasks()
    expect(h.transport.attempts.length).toBe(2)
    h.channel.close()
  })

  test("a flap (open then immediate drop) escalates backoff instead of resetting", async () => {
    const h = setup()
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.endOk() // ended before minUptime → flap
    await flushMicrotasks()

    expect(h.delay.waits.filter((ms) => ms < 1_000)).toEqual([100])
  })
})

describe("idle-read timeout (S4)", () => {
  test("a silent open stream past the idle window aborts and reconnects", async () => {
    const h = setup({ idleTimeoutMs: 10_000 })
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.clock.advance(2_000) // stable, so the idle drop resets backoff
    // No frames arrive; fire the idle timeout.
    h.delay.fireWhere((ms) => ms === 10_000)
    await flushMicrotasks()

    expect(h.transport.attempts[0]?.aborted).toBe(true)
    h.fireBackoff()
    await flushMicrotasks()
    expect(h.transport.attempts.length).toBe(2)
  })

  test("each frame resets the idle timer", async () => {
    const h = setup({ idleTimeoutMs: 10_000 })
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.frame({ type: "message", data: "a" })
    // The first idle timer was cancelled and re-armed; only the latest is pending.
    const idlePending = h.delay.pending.filter((p) => p.ms === 10_000)
    expect(idlePending).toHaveLength(1)
    expect(h.transport.attempts.length).toBe(1)
  })
})

describe("connect timeout", () => {
  test("a stream that never opens times out and retries", async () => {
    const h = setup()
    h.channel.connect()
    await nextAttempt(h)
    expect(h.transport.current?.aborted).toBe(false)
    // onOpen never fires; fire the connect timeout.
    h.delay.fireWhere((ms) => ms === 30_000)
    await flushMicrotasks()
    expect(h.transport.attempts[0]?.aborted).toBe(true)

    // A retryable timeout schedules a backoff wait before the next attempt.
    h.fireBackoff()
    await flushMicrotasks()
    expect(h.transport.attempts.length).toBe(2)
  })
})

describe("retry ceiling", () => {
  test("exhausting maxRetries consecutive retries closes terminally with an error", async () => {
    const h = setup({ maxRetries: 2 })
    h.channel.connect()
    await nextAttempt(h)
    // The initial attempt plus two retries (maxRetries counts retries, not attempts).
    for (let i = 0; i < 2; i++) {
      h.transport.current?.endError(ChannelError.connect("down"))
      await flushMicrotasks()
      h.fireBackoff()
      await flushMicrotasks()
    }
    h.transport.current?.endError(ChannelError.connect("down"))
    await flushMicrotasks()

    expect(h.channel.status).toBe("closed")
    expect(h.errors).toHaveLength(1)
    // Exhaustion surfaces as the terminal `closed` kind, preserving the last failure as cause.
    const terminal = h.errors[0]
    expect(terminal?.kind).toBe("channel/closed")
    expect(terminal?.cause).toBeInstanceOf(ChannelError)
    if (terminal?.cause instanceof ChannelError) {
      expect(terminal.cause.kind).toBe("channel/connect")
    }
    expect(h.transport.attempts.length).toBe(3)
  })

  test("maxRetries 0 performs a single attempt with no retries", async () => {
    const h = setup({ maxRetries: 0 })
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.endError(ChannelError.connect("down"))
    await flushMicrotasks()

    expect(h.channel.status).toBe("closed")
    expect(h.transport.attempts).toHaveLength(1)
    expect(h.delay.waits.filter((ms) => ms < 1_000)).toEqual([])
  })

  test("reconnects after a terminal failure closed the previous session", async () => {
    const h = setup({ maxRetries: 0 })
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.endError(ChannelError.connect("down"))
    await flushMicrotasks()
    expect(h.channel.status).toBe("closed")

    // The loop (not a caller close) ended the session; the channel still reconnects on demand.
    h.channel.connect()
    expect(h.channel.status).toBe("connecting")
    await nextAttempt(h)
    expect(h.transport.attempts).toHaveLength(2)
    h.channel.close()
  })

  test("an injected delay that rejects (not a cancellation) fails the attempt terminally", async () => {
    const h = setup({ delay: () => Promise.reject(new RangeError("no timers")) })
    h.channel.connect()
    await flushMicrotasks()

    // The connect-timeout arm failed → the attempt fails instead of running unbounded.
    expect(h.channel.status).toBe("closed")
    expect(h.errors[0]?.kind).toBe("channel/config")
  })
})

describe("auth + resume are header-only", () => {
  test("resolved auth headers and lastEventId reach the transport context, never a URL", async () => {
    const auth = fakeAuthHeaderProvider({ headers: { authorization: "Bearer t" }, async: true })
    const h = setup({ authProvider: auth.provider, lastEventId: "resume-7" })
    h.channel.connect()
    await nextAttempt(h)

    expect(auth.calls).toBe(1)
    expect(h.transport.current?.context.headers).toEqual({ authorization: "Bearer t" })
    expect(h.transport.current?.context.lastEventId).toBe("resume-7")
    // The provider received the attempt signal so it can bind a refresh to the attempt deadline.
    expect(auth.signals[0]).toBeDefined()
  })

  test("a new event id updates the resume header on the next reconnect", async () => {
    const h = setup()
    h.channel.onAny((frame) => h.channel.acknowledge(frame))
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.frame({ type: "message", data: "x", id: "e9" })
    h.transport.current?.endError(ChannelError.connect("drop"))
    await flushMicrotasks()
    h.fireBackoff()
    await flushMicrotasks()

    expect(h.transport.attempts[1]?.context.lastEventId).toBe("e9")
  })

  test("parser receipt IDs never acknowledge delivery; explicit reset clears resume", async () => {
    const h = setup()
    h.channel.onAny((frame) => h.channel.acknowledge(frame))
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.frame({ type: "message", data: "x", id: "e1" })
    // Receipt is not application acknowledgement.
    h.transport.current?.context.onId?.("e2")
    h.transport.current?.endError(ChannelError.connect("drop"))
    await flushMicrotasks()
    h.fireBackoff()
    await flushMicrotasks()

    expect(h.transport.attempts[1]?.context.lastEventId).toBe("e1")

    // An empty id resets the cursor — the next attempt sends no Last-Event-ID.
    h.transport.current?.context.onId?.("")
    expect(h.channel.lastEventId).toBe("e1")
    h.channel.resetCursor()
    h.transport.current?.endError(ChannelError.connect("drop"))
    await flushMicrotasks()
    h.fireBackoff()
    await flushMicrotasks()

    expect(h.transport.attempts[2]?.context.lastEventId).toBeUndefined()
    h.channel.close()
  })
})

describe("status reflects the dropped stream during backoff", () => {
  test("a flap surfaces reconnecting before the backoff wait, not a stale open", async () => {
    const h = setup()
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    expect(h.channel.status).toBe("open")
    // Drop before minUptime → a retryable flap that backs off before the next attempt.
    h.transport.current?.endError(ChannelError.connect("drop"))
    await flushMicrotasks()

    // Backoff is pending; status must already read reconnecting rather than linger on open.
    expect(h.delay.pending.some((p) => p.ms < 1_000)).toBe(true)
    expect(h.channel.status).toBe("reconnecting")
  })
})

describe("transport factory seam", () => {
  test("each (re)connection attempt builds a fresh transport from the factory", async () => {
    const transport = fakeStreamTransport()
    const factory = vi.fn(transport.factory)
    const h = setup({ transport: factory })
    h.channel.connect()
    await nextAttempt(h)
    transport.current?.endError(ChannelError.connect("drop"))
    await flushMicrotasks()
    h.fireBackoff()
    await flushMicrotasks()

    expect(transport.attempts.length).toBeGreaterThanOrEqual(2)
    expect(factory).toHaveBeenCalledTimes(transport.attempts.length)
    h.channel.close()
  })
})

describe("reconnect disabled", () => {
  test("a retryable drop closes terminally instead of reconnecting", async () => {
    const h = setup({ reconnect: false })
    h.channel.connect()
    await nextAttempt(h)
    h.transport.current?.open()
    h.transport.current?.endError(ChannelError.connect("drop"))
    await flushMicrotasks()

    expect(h.channel.status).toBe("closed")
    expect(h.transport.attempts).toHaveLength(1)
    // No backoff wait was scheduled.
    expect(h.delay.waits.filter((ms) => ms < 1_000)).toEqual([])
  })
})

describe("auth provider failure", () => {
  test("a rejected auth provider closes the channel with the error", async () => {
    const failing: AuthHeaderProvider = () => Promise.reject(new Error("token fetch failed"))
    const h = setup({ authProvider: failing, reconnect: false })
    h.channel.connect()
    await flushMicrotasks()

    expect(h.channel.status).toBe("closed")
    expect(h.errors).toHaveLength(1)
  })
})

describe("retry bounds", () => {
  test("a hung connect is retried within the default budget", async () => {
    const transport = fakeStreamTransport()
    const delay = manualDelay()
    const clock = manualClock()
    const channel = createChannel({
      transport: transport.factory,
      backoff: NO_JITTER,
      clock,
      delay: delay.delay,
    })
    channel.connect()
    await flushMicrotasks()
    // The server never answers: let the connect deadline and then the backoff elapse.
    for (let i = 0; i < 2; i++) {
      const wait = delay.pending[0]
      expect(wait).toBeDefined()
      clock.advance(wait?.ms ?? 0)
      delay.fireNext()
      await flushMicrotasks()
    }
    expect(transport.attempts).toHaveLength(2)
    expect(channel.status).toBe("reconnecting")
    channel.close()
  })

  test("a stable connection resets the failure count, whatever ends it", async () => {
    const h = setup({ maxRetries: 1 })
    h.channel.connect()
    await nextAttempt(h)
    for (let i = 0; i < 3; i++) {
      h.transport.current?.open()
      h.clock.advance(5_000)
      h.transport.current?.endError(
        new RemoteFailure("channel/failure", {
          code: "unavailable",
          message: "restarting",
          retryable: true,
          violations: [],
        }),
      )
      await flushMicrotasks()
      h.fireBackoff()
      await flushMicrotasks()
    }
    expect(h.transport.attempts).toHaveLength(4)
    expect(h.channel.status).toBe("reconnecting")
    h.channel.close()
  })
})

describe("configuration guards", () => {
  test("rejects a non-integer or negative maxRetries", () => {
    expect(() => setup({ maxRetries: 0.5 })).toThrow(ChannelError)
    expect(() => setup({ maxRetries: -1 })).toThrow(ChannelError)
  })

  test("rejects a non-finite connectTimeoutMs", () => {
    expect(() => setup({ connectTimeoutMs: Number.NaN })).toThrow(ChannelError)
  })

  test("rejects a negative idleTimeoutMs", () => {
    expect(() => setup({ idleTimeoutMs: -1 })).toThrow(ChannelError)
  })
})

beforeEach(() => {
  vi.restoreAllMocks()
})
