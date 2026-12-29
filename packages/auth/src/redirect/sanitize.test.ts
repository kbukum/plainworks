import * as fc from "fast-check"
import { describe, expect, test } from "vitest"
import { sanitizeReturnTo } from "./sanitize"

describe("sanitizeReturnTo", () => {
  test("never yields a target a browser resolves off-origin", () => {
    const part = fc.constantFrom("/", "\\", "@", ":", ".", "%2F", "evil.test", "\t", "\n", " ", "?")
    const candidate = fc.oneof(
      fc.string({ unit: "binary" }),
      fc.array(part, { maxLength: 8 }).map((parts) => parts.join("")),
    )
    fc.assert(
      fc.property(candidate, (value) => {
        const target = sanitizeReturnTo(value)
        expect(target.startsWith("/")).toBe(true)
        expect(new URL(target, "https://app.example").origin).toBe("https://app.example")
      }),
      { seed: 1, numRuns: 2000 },
    )
  })
  test("accepts a path-absolute same-origin reference verbatim", () => {
    expect(sanitizeReturnTo("/dashboard")).toBe("/dashboard")
    expect(sanitizeReturnTo("/tasks?page=2#top")).toBe("/tasks?page=2#top")
  })

  test("falls back for an empty or absent target", () => {
    expect(sanitizeReturnTo(undefined)).toBe("/")
    expect(sanitizeReturnTo("")).toBe("/")
    expect(sanitizeReturnTo(undefined, "/home")).toBe("/home")
  })

  test("rejects an absolute URL → fallback (open-redirect guard)", () => {
    expect(sanitizeReturnTo("https://evil.test/steal")).toBe("/")
    expect(sanitizeReturnTo("http://evil.test")).toBe("/")
  })

  test("rejects a scheme-relative URL → fallback", () => {
    expect(sanitizeReturnTo("//evil.test")).toBe("/")
  })

  test("rejects a backslash-obscured host reference → fallback", () => {
    expect(sanitizeReturnTo("/\\evil.test")).toBe("/")
    expect(sanitizeReturnTo("\\\\evil.test")).toBe("/")
  })

  test("rejects a target with control characters or whitespace → fallback", () => {
    expect(sanitizeReturnTo("/\tfoo")).toBe("/")
    expect(sanitizeReturnTo("/foo bar")).toBe("/")
    expect(sanitizeReturnTo("\n//evil.test")).toBe("/")
  })

  test("rejects a relative (non-slash) target → fallback", () => {
    expect(sanitizeReturnTo("dashboard")).toBe("/")
  })
})
