// A real login round trip against the host's own session flow, for tests that need a signed-in
// request. Uses the environment the test configures (`PLAINWORKS_DATA_DIR`, `APP_ORIGIN`).

import { createRequestJar } from "@plainworks/auth/server"
import { withHostAuth } from "../src/server/identity-provider"

const pairs = (cookies: readonly string[]): string =>
  cookies.map((cookie) => cookie.split(";")[0]).join("; ")

/** Sign in and return the `Cookie` header a browser would send afterwards. */
export async function signInCookie(): Promise<string> {
  const begin = await withHostAuth(async ({ auth, idp }) => {
    const request = createRequestJar({ headers: new Headers() })
    const login = await auth.session.beginLogin(request.jar)
    return { cookies: request.cookies, callback: idp.authorize(login.authorizationUrl).callbackUrl }
  })
  const login = await withHostAuth(async ({ auth }) => {
    const request = createRequestJar({ headers: new Headers({ cookie: pairs(begin.cookies) }) })
    await auth.session.completeLogin(request.jar, {
      params: Object.fromEntries(new URL(begin.callback).searchParams),
    })
    return request.cookies
  })
  const session = login.find((cookie) => cookie.startsWith("__Host-session="))
  if (session === undefined) throw new Error("login issued no session cookie")
  return pairs([session])
}
