import * as fc from "fast-check"
import { describe, expect, it } from "vitest"
import { safeMarkdownUrl } from "./url"

describe("safeMarkdownUrl", () => {
  it.each(["https://example.com/a?b=c", "http://example.com", "mailto:someone@example.com"])(
    "keeps %s",
    (url) => {
      expect(safeMarkdownUrl(url)).toBe(url)
    },
  )

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    " javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "vbscript:msgbox",
    "file:///etc/passwd",
    "/admin",
    "../x",
    "#top",
    "",
  ])("refuses %j", (url) => {
    expect(safeMarkdownUrl(url)).toBeUndefined()
  })

  it("only ever keeps a URL a browser parses as http, https, or mailto", () => {
    const scheme = fc.constantFrom("http", "HTTPS", "mailto", "javascript", "data", "")
    const noise = fc.constantFrom(":", "/", "\t", "\n", " ", "&#x3A;", "%3A", "a.test", "alert(1)")
    const url = fc.oneof(
      fc.string({ unit: "binary" }),
      fc
        .tuple(scheme, fc.array(noise, { maxLength: 6 }))
        .map(([head, rest]) => head + rest.join("")),
    )
    fc.assert(
      fc.property(url, (value) => {
        const kept = safeMarkdownUrl(value)
        if (kept === undefined) return
        expect(kept).toBe(value)
        expect(["http:", "https:", "mailto:"]).toContain(new URL(kept).protocol)
      }),
      { seed: 1, numRuns: 2000 },
    )
  })
})
