/**
 * Whether an SPDX license expression can be met with the allowed identifiers: `OR` needs one side,
 * `AND` needs both, and parentheses group. Anything it cannot parse is not allowed.
 */
export function isAllowedExpression(expression: string, allowed: ReadonlySet<string>): boolean {
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? []
  let index = 0

  // Both sides of every operator are parsed before combining, so no token is skipped.
  function choice(): boolean {
    let met = conjunction()
    while (tokens[index] === "OR") {
      index += 1
      const next = conjunction()
      met ||= next
    }
    return met
  }

  function conjunction(): boolean {
    let met = operand()
    while (tokens[index] === "AND") {
      index += 1
      const next = operand()
      met &&= next
    }
    return met
  }

  function operand(): boolean {
    const token = tokens[index++]
    if (token === "(") {
      const met = choice()
      return tokens[index++] === ")" && met
    }
    return token !== undefined && allowed.has(token)
  }

  const met = choice()
  return index === tokens.length && met
}
