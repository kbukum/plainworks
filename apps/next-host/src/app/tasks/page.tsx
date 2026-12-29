// The gated Tasks route (RSC). It enforces the session gate, prefetches the task list into a
// request-scoped query client through `@plainworks/query` over `@plainworks/http`, and hands the
// dehydrated cache to the client `HydrationBoundary` — so the browser mounts the list under the
// identical key with no refetch flash. The app frame supplies the page title. Dynamic: the prefetch
// reads the live mock backend per request, forwarding the request's cookies and mock data scope so
// it reads as the signed-in user and a scoped browser-gate test prefetches its own fixtures.

import { createHttpClient } from "@plainworks/http"
import { MOCK_SCOPE_HEADER } from "@plainworks/mocks/scope"
import { createQueryClient } from "@plainworks/query"
import { HydrationBoundary } from "@plainworks/query/client"
import { dehydrateClient, prefetchQuery } from "@plainworks/query/hydration"
import { headers } from "next/headers"
import type { ReactElement } from "react"
import { TaskList } from "../../client/tasks"
import { TASK_LIST_PARAMS, TASKS_PATH } from "../../neutral/constants"
import { taskList } from "../../neutral/tasks"
import { requestCookieHeader, requestOrigin, requireSession } from "../../server/session"

export const dynamic = "force-dynamic"

export default async function TasksPage(): Promise<ReactElement> {
  await requireSession(TASKS_PATH)
  const scope = (await headers()).get(MOCK_SCOPE_HEADER)
  // The API reads the session, so the prefetch forwards the request's cookies to the host's own
  // configured origin.
  const httpClient = createHttpClient({
    baseUrl: requestOrigin(),
    headers: {
      cookie: await requestCookieHeader(),
      ...(scope === null ? {} : { [MOCK_SCOPE_HEADER]: scope }),
    },
  })
  const queryClient = createQueryClient()
  await prefetchQuery(queryClient, taskList.options(httpClient, TASK_LIST_PARAMS))
  // Ship only successful queries across the RSC boundary: a failed prefetch caches an `HttpError`
  // instance Next cannot serialize, so dehydrating it would break the page. Skipping it lets
  // `TaskList` mount cold and refetch on the client instead.
  const dehydratedState = dehydrateClient(queryClient, {
    shouldDehydrateQuery: (query) => query.state.status === "success",
  })

  return (
    <HydrationBoundary state={dehydratedState}>
      <TaskList />
    </HydrationBoundary>
  )
}
