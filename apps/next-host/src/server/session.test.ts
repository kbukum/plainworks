import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { RequestCookies } from "next/dist/server/web/spec-extension/cookies"
import { afterAll, beforeAll, expect, test, vi } from "vitest"
import { signInCookie } from "../../test/sign-in"
import { readAuth } from "./session"

const inbound = vi.hoisted(() => ({ headers: new Headers() }))

// The App Router APIs over one request, including the cookie store's percent-decoding.
vi.mock("next/headers", () => ({
  headers: async () => inbound.headers,
  cookies: async () => new RequestCookies(inbound.headers),
}))

let root: string

beforeAll(() => {
  mkdirSync(".turbo", { recursive: true })
  root = mkdtempSync(".turbo/host-session-")
  vi.stubEnv("PLAINWORKS_DATA_DIR", root)
  vi.stubEnv("APP_ORIGIN", "http://127.0.0.1:5299")
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

test("reads the session from the request's own cookie header", async () => {
  inbound.headers = new Headers({ cookie: await signInCookie() })
  expect(await readAuth()).toMatchObject({ authenticated: true })
})

test("an encoded separator in another cookie cannot forge a session cookie", async () => {
  // Another site under the same parent domain can set `tracker`, but never a `__Host-` cookie.
  const attacker = await signInCookie()
  inbound.headers = new Headers({ cookie: `tracker=x${encodeURIComponent(`; ${attacker}`)}` })
  expect(await readAuth()).toMatchObject({ authenticated: false })
})
