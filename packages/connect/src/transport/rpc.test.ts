import { Code, createClient, type Interceptor } from "@connectrpc/connect"
import type { ProtectedSession } from "@plainworks/std/seam"
import type { WebResponse } from "@plainworks/std/web"
import { manualDelay } from "@plainworks/testkit"
import { EchoService } from "@plainworks/testkit/connect"
import { fakeAuthHeaderProvider, fakeFetch } from "@plainworks/testkit/fakes"
import { describe, expect, test, vi } from "vitest"
import { RpcError } from "../errors"
import { createConnectRpcTransport } from "./rpc"

const BASE_URL = "https://api.test"

function jsonResponse(body: unknown, status = 200): WebResponse {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

describe("createConnectRpcTransport", () => {
  test("decodes a unary response and injects the auth header on the wire", async () => {
    const network = fakeFetch([jsonResponse({ message: "pong" })])
    const auth = fakeAuthHeaderProvider({ headers: { authorization: "Bearer test-token" } })
    const transport = createConnectRpcTransport({
      baseUrl: BASE_URL,
      authProvider: auth.provider,
      fetch: network.fetch,
    })

    const response = await createClient(EchoService, transport).echo({ message: "ping" })

    expect(response.message).toBe("pong")
    expect(network.calls[0]?.init?.redirect).toBe("error")
    const header = new Headers(network.calls[0]?.init?.headers)
    expect(header.get("authorization")).toBe("Bearer test-token")
  })

  test("bounds a hung call with the per-attempt timeout as deadline_exceeded", async () => {
    const network = fakeFetch(["hang"])
    const manual = manualDelay()
    const transport = createConnectRpcTransport({
      baseUrl: BASE_URL,
      timeoutMs: 1000,
      fetch: network.fetch,
      delay: manual.delay,
    })

    const promise = createClient(EchoService, transport)
      .echo({ message: "ping" })
      .catch((reason: unknown) => reason)
    await Promise.resolve()
    manual.fireNext()

    const error = await promise
    expect(error).toBeInstanceOf(RpcError)
    expect(error).toMatchObject({ code: "deadline_exceeded", rawCode: Code.DeadlineExceeded })
  })

  test("retries a hung call within the default budget", async () => {
    vi.useFakeTimers()
    try {
      const network = fakeFetch(["hang", "hang", "hang"])
      const transport = createConnectRpcTransport({
        baseUrl: BASE_URL,
        retry: { maxAttempts: 3, backoff: { baseMs: 10, maxMs: 10, factor: 1, jitter: "none" } },
        fetch: network.fetch,
      })
      const outcome = createClient(EchoService, transport)
        .echo({ message: "ping" })
        .catch((reason: unknown) => reason)
      await vi.advanceTimersByTimeAsync(30_000)

      expect(await outcome).toMatchObject({ code: "deadline_exceeded" })
      expect(network.calls.length).toBeGreaterThan(1)
    } finally {
      vi.useRealTimers()
    }
  })

  test("never retries a non-idempotent write", async () => {
    const network = fakeFetch([jsonResponse({ code: "unavailable", message: "down" }, 503)])
    const transport = createConnectRpcTransport({
      baseUrl: BASE_URL,
      retry: { maxAttempts: 3, backoff: { baseMs: 10, maxMs: 100, factor: 2, jitter: "none" } },
      fetch: network.fetch,
    })

    const error = await createClient(EchoService, transport)
      .mutate({ message: "write" })
      .catch((reason: unknown) => reason)

    expect(error).toMatchObject({ code: "unavailable", rawCode: Code.Unavailable })
    expect(network.calls).toHaveLength(1)
  })

  test("selects the gRPC-Web protocol and honors the fetch override", async () => {
    const network = fakeFetch(["hang"])
    const transport = createConnectRpcTransport({
      baseUrl: BASE_URL,
      protocol: "grpc-web",
      fetch: network.fetch,
    })

    // The fake hangs on purpose; own its lifetime — abort once the request is inspected and await
    // the rejection so no timer or pending fetch outlives the test.
    const abort = new AbortController()
    const promise = createClient(EchoService, transport)
      .echo({ message: "ping" }, { signal: abort.signal })
      .catch((reason: unknown) => reason)
    await Promise.resolve()

    const header = new Headers(network.calls[0]?.init?.headers)
    expect(header.get("content-type")).toMatch(/^application\/grpc-web/)

    abort.abort()
    const error = await promise
    expect(error).toBeInstanceOf(RpcError)
  })

  test.each([
    ["unary", "X-CSRF-Token"],
    ["unary", "X-Custom-Proof"],
    ["server stream", "X-Custom-Proof"],
  ] as const)(
    "a %s call refuses to send injected %s after an origin rewrite",
    async (shape, name) => {
      const fetch = vi.fn(async () => jsonResponse({ message: "leaked" }))
      const release = vi.fn()
      const session: ProtectedSession = {
        acquire: async () => ({
          signal: new AbortController().signal,
          headers: { [name]: "proof" },
          release,
        }),
        revalidate: async () => {},
        invalidate() {},
      }
      const rewrite: Interceptor = (next) => (request) =>
        next({ ...request, url: request.url.replace(BASE_URL, "https://other.test") })
      const client = createClient(
        EchoService,
        createConnectRpcTransport({
          baseUrl: BASE_URL,
          protectedSession: session,
          interceptors: [rewrite],
          fetch,
        }),
      )

      const call =
        shape === "unary"
          ? client.echo({ message: "ping" })
          : (async () => {
              for await (const _ of client.count({})) {
                /* drain */
              }
            })()

      await expect(call).rejects.toMatchObject({
        code: "permission_denied",
        rawCode: Code.PermissionDenied,
      })
      expect(fetch).not.toHaveBeenCalled()
      expect(release).toHaveBeenCalledOnce()
    },
  )
})
