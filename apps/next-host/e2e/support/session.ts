import { waitForHydration } from "@plainworks/testkit/playwright"
import { expect, type Page } from "@playwright/test"

/**
 * Sign in through the real BFF chain (login, mock IdP, callback) and land on Tasks, where the
 * header's Sign in button returns a guest.
 */
export async function signIn(page: Page): Promise<void> {
  await page.goto("/")
  // The button signs in from a click handler, so a click before hydration is silently lost.
  expect(await waitForHydration(page, 30_000), "the page hydrated").toBe(true)
  await page.getByRole("button", { name: "Sign in" }).click()
  // The redirect chain compiles routes on a cold dev server, which can outlast an expect timeout.
  await page.waitForURL("**/tasks")
  await expect(page.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible()
}
