import { TOOL_NAMES, type ToolName } from "./pins"

/** The effects the command needs. */
export interface CommandEffects {
  install(tool: ToolName): Promise<string>
  /** Run `binary` with `args`, inheriting stdio, and return its exit code. */
  exec(binary: string, args: readonly string[]): number
  stderr(text: string): void
}

const USAGE = `Usage: plainworks-binaries <${TOOL_NAMES.join("|")}> [args...]
       plainworks-binaries --fetch
`

function isToolName(value: string): value is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(value)
}

/**
 * Run a pinned tool with `args` and return its exit code, or with `--fetch` download every pinned
 * tool. Returns `2` on a usage error.
 */
export async function runCommand(
  args: readonly string[],
  effects: CommandEffects,
): Promise<number> {
  const [first, ...rest] = args
  if (first === "--fetch" && rest.length === 0) {
    for (const tool of TOOL_NAMES) await effects.install(tool)
    return 0
  }
  if (first === undefined || !isToolName(first)) {
    effects.stderr(USAGE)
    return 2
  }
  return effects.exec(await effects.install(first), rest)
}
