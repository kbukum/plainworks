# @plainworks/next-host

The **second reference host**: a Next.js App Router / RSC application that assembles the same published `@plainworks/*` surfaces as the Vite `@plainworks/showcase`, over a local mock backend built on `@plainworks/mocks`. Two genuinely different hosts on one kit are the proof of host-independence.

## Run it

```bash
bun install
bun run --filter @plainworks/next-host dev        # next dev (App Router) + in-process mock backend
bun run --filter @plainworks/next-host build      # next build (Turbopack)
bun run --filter @plainworks/next-host start      # next start (serves the production build)
bun run --filter @plainworks/next-host test       # vitest (auth flow + dispatch + client/axe)
bun run --filter @plainworks/next-host e2e        # the browser gate over next dev
bun run --filter @plainworks/next-host ui:capture --flow sign-in # desktop/mobile light/dark frames
```

Open `http://localhost:3000`. The app starts anonymous on the public overview (`/`). **Demo sign-in** routes through the bundled in-process mock identity provider, which approves immediately without requiring an external IdP or third-party login page, then lands you back authenticated on the gated pages (`/tasks`, `/account`). First development use initializes private local SQLite custody automatically. That custody is host code in `src/server/custody`, not part of the kit; it passes the `@plainworks/auth/testing` conformance cases. No custom server, provider service, or Go runtime is involved.

| Variable | Purpose |
|---|---|
| `APP_ORIGIN` (or `AUTH_REDIRECT_ORIGIN`) | The absolute origin the app is served on. Backs the `/api/*` base URL and the OIDC redirect URI. Defaults to `http://localhost:3000`. |
| `SESSION_ROOT_KEY` | Canonical base64url encoding of exactly 32 random bytes. Required for production; development initializes `.private/auth/root.key` once if omitted. Encryption and transaction/CSRF subkeys are separated. |
| `PLAINWORKS_DATA_DIR` | Private local custody directory; defaults to `.private/auth`. Directories use 0700; keys, databases and journals use 0600. |
| `PLAINWORKS_DEMO_AUTH` | Set to `1` to explicitly enable the bundled demo under `next start`. Never use the mock identity provider for production identities. |

Ordinary restart preserves unexpired sessions, one-time login codes, provider signing identity and refresh custody. Records are encrypted with AES-256-GCM, and a missing or mismatched key fails closed. Keep the private directory on a writable local volume and out of source, logs, captures and tarballs. Install explicitly trusts the `better-sqlite3` native dependency for Bun. It supports the declared Node 22.12 floor.

The mock backend is a catch-all Route Handler (`/api/[...path]`) that dispatches each request through the published `@plainworks/mocks` handlers — the same seeded fixtures the browser's `/api/*` reads and the RSC prefetch reads, over real HTTP. Task reads need an active session and writes also need its CSRF token, so the prefetch forwards the request's `Cookie` header as sent.

## What it demonstrates

- **The same kit under a different host.** The neutral composition kernel resolves an `AppSnapshot` in the RSC layout, and a client `Providers` tree rebuilds the exact provider stack. The *same* surfaces — theme, query, channel, state, ui, auth — render under React Server Components and hydrate in the browser, with no kit code forked for Next.
- **The three-bucket architecture, by path.** `src/neutral` names no host global (constants, theme/task narrowing); `src/client` is `"use client"` (providers, chrome, list); `src/server` is server-only (session, identity provider, backend). The layout threads a serializable snapshot from server to client as a plain prop.
- **One opaque browser session.** Auth runs through injected server storage and `createServerSession`: OIDC Authorization Code + PKCE verifies credentials server-side; `__Host-session` contains only random HttpOnly opaque material. `/login` and `/auth/callback` retain explicit OIDC navigation. `/auth/session` returns identity, expiry and CSRF without renewing cookies; `/auth/logout` accepts header-only CSRF and confirms revocation with `204`. Provider credentials and one-time login transactions never enter the browser. A failed logout stops local protected work and shows unconfirmed server revocation without automatically signing in again.
- **Query prefetch survives RSC.** The gated Tasks page prefetches the list into a request-scoped query client and hands the dehydrated cache to a client `HydrationBoundary`, so the browser mounts the list under the identical key with no refetch flash.
- **The same app frame on a different router.** The host builds its frame from the kit's `AppShell`, `NavList`, `PageHeader`, `ThemeModeMenu`, and `DataTable`, with no showcase code. Every nav and breadcrumb link runs through `router.push` from `next/navigation`, the same link seam the showcase drives with a history router.
- **Development-only inspection under RSC.** The Plainworks inspector observes the browser's HTTP client, query cache, and live channel. `launchDevtools` builds its HTTP and channel seams behind a `process.env.NODE_ENV` gate; the DOM shell and CSS load dynamically after mount and dispose on unmount. Run `bun run check-production --filter=@plainworks/next-host` to build and inspect client/server artifacts. There is no operational logging pipeline or standalone store to inspect; server/RSC requests and auth custody are deliberately not exposed.

## Rough edges to know

The live feed has one authoritative demo snapshot and one Query-backed remote state source. Generated `TaskChanged` events invalidate that snapshot; reset and overflow use the kit's bounded recovery rather than separate state/cache overlays. The feed reports stale recovery and offers an explicit refresh.

The host owns its event schema in `proto/events.proto`; `bun run proto:generate` regenerates the TypeScript descriptor. Keeping the schema local lets `create-plainworks` eject this app without depending on private workspace fixtures.

- **`server-only` throws under plain Node.** The `server-only` package's non-`react-server` export throws at import, so it would break a Vitest run. Rather than omit the marker from the pure modules, every `src/server` module carries it uniformly (the token-custody boundary is enforced, not conventional) and `vitest.config.ts` aliases `server-only` to an empty stub for the test run — the build-time tripwire stays real while the modules remain unit-testable.
- **Local persistence is not distributed storage.** Every auth operation uses `withHostAuth`, opens its own SQLite handles and closes them on success or failure; only data is shared. Independent Node processes on one supported local volume can use that data. Multi-machine, ephemeral serverless and Edge deployments need shared session/provider persistence and an external OIDC issuer. The task backend remains a single-process demo. Every page and route that touches it is `dynamic = "force-dynamic"`.
- **The browser query needs an absolute origin.** `@plainworks/http` resolves against an absolute base, so the server reads the origin from deployment configuration — `APP_ORIGIN` (or `AUTH_REDIRECT_ORIGIN`), defaulting to `http://localhost:3000` — and threads it to the client `HttpClientProvider`. A forwarded request header is never trusted for this, because it would let a caller aim the server-side fetch at an arbitrary host. Set the variable to the origin the app is actually served on; the OIDC redirect URI is built from the same value.
- **The kit ships Tailwind v4 *source* stylesheets.** `globals.css` composes `@plainworks/theme` and `@plainworks/ui` sources through `@tailwindcss/postcss`; the host owns the Tailwind build, the same way the showcase owns it through the Vite plugin.
- **Next needs `jsx: preserve`; Vitest does not.** The app's `tsconfig` sets `preserve` for Next's compiler, so `vitest.config.ts` overrides Vite's oxc transform to the automatic JSX runtime to compile the TSX under test. `typecheck` runs `next typegen` first so the generated route types exist in a clean checkout.

## Layout

| Path | Responsibility |
|---|---|
| `src/neutral` | Host-agnostic constants, the page table (titles and summaries), and the theme validation and the task list shared by every bucket. |
| `src/server` | Server-only request resolution, the auth composition, the mock-backend dispatch, and the BFF cookie plumbing. |
| `src/client` | The `"use client"` tree, one folder per concern: `bootstrap` (providers), `auth` (session gates), `shell` (the app frame), `live` (the demo stream), and one folder per page. |
| `src/app` | The App Router tree: RSC layout and pages, the BFF route handlers, and the mock-backend catch-all. |
| `e2e` | The browser gate: flows over every page and overlay, plus sign-in, prefetch hydration, the live feed, and the account menu. |

The app consumes only published package exports. Nothing in `packages/` imports it, and its route tree stays local.

## CI

The [browser gate](../../docs/browser-gate.md) runs this app in Chromium over `next dev`, so the development inspector is covered too. It checks sign-in through the BFF, tasks hydrating without a refetch, and the live feed, and its flows (`e2e/flows/`) check every page, overlay, and inspector tab for axe, reflow, focus, and layout problems. `next.config.ts` hides Next's development badge so it never covers the page.

The standard gates (`bun run verify`) run over this app as a workspace member in the `verify` job. A dedicated `hosts-smoke` job then **boots** both reference hosts and probes them over HTTP — the Vite showcase's SSR and the Next host's overview, mock backend, and session gate — proving they run, not just compile. Being `"private": true`, the app is excluded from `check-packaging` and the release publish set.
