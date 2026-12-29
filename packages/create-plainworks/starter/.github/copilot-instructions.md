# Project instructions

A Next.js App Router app assembled from the [plainworks](https://github.com/kbukum/plainworks) kit, with a mock backend and demo sign-in.

## Commands

- `bun run dev` starts the app with the mock backend (`npm run dev` works too).
- `bun run typecheck` and `bun run build` must pass before a change is done.
- `bun run e2e` runs the Playwright flows (install the browser with `bunx playwright install chromium`).

## Rules

- Keep tokens on the server: the browser holds only the opaque `__Host-session` cookie, and state-changing requests carry CSRF proof. Server-only code stays out of the client graph.
- Validate untrusted input at each boundary. Never put credentials in URLs, source, or logs.
- Never force-push or bypass Git hooks. `.github/hooks/guard.py` enforces this for agents and asks before publishing.
