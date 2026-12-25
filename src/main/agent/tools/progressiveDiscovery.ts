/**
 * Progressive tool discovery and execution mode manager for SelfImpulse.
 *
 * Indexes registered tools by capability/keywords and surfaces only the
 * relevant subset per turn to keep prompt context lean.
 */

export type AgentExecutionMode = 'standard' | 'goal' | 'review'

export interface ToolDescriptor {
  name: string
  category: string
  description: string
  keywords: readonly string[]
}

export class ProgressiveToolDiscovery {
  private readonly tools = new Map<string, ToolDescriptor>()
  private mode: AgentExecutionMode = 'standard'

  register(tool: ToolDescriptor): void {
    this.tools.set(tool.name, tool)
  }

  setMode(mode: AgentExecutionMode): void {
    this.mode = mode
  }

  getMode(): AgentExecutionMode {
    return this.mode
  }

  discover(query: string, limit = 8): ToolDescriptor[] {
    const terms = query
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 1)
    if (terms.length === 0) {
      return Array.from(this.tools.values()).slice(0, limit)
    }

    const scored = Array.from(this.tools.values()).map((tool) => {
      const hay = `${tool.name} ${tool.category} ${tool.description} ${tool.keywords.join(' ')}`.toLowerCase()
      let score = 0
      for (const term of terms) {
        if (hay.includes(term)) score += 1
      }
      return { tool, score }
    })

    return scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((s) => s.tool)
  }
}

export const progressiveToolDiscovery = new ProgressiveToolDiscovery()

/** The only two fields the turn selector needs from a tool. */
export interface TurnTool {
  name: string
  description: string
}

export interface SelectToolsOptions {
  /** Names that must survive the cut whatever the query says. */
  always: readonly string[]
  /** Most query-matched tools to add on top of `always` and the mode set. Defaults to 8. */
  limit?: number
  /** Execution mode; `goal` and `review` keep their workflow tools. Defaults to `standard`. */
  mode?: AgentExecutionMode
}

/**
 * Tools each mode keeps even when the query never mentions them.
 *
 * `goal` keeps the planning/ask/update loop a hands-off run needs to keep
 * steering itself; `review` keeps the review, verify, diff and ask surfaces a
 * review pass works from. Matching is on the tool name, so a new
 * `run_checks`-style tool joins the set by naming, not by an edit here.
 */
const MODE_NAME_PATTERN: Record<AgentExecutionMode, RegExp | null> = {
  standard: null,
  goal: /(plan|ask|update|todo|goal|progress)/,
  review: /(review|verify|check|diff|audit|test|inspect|ask)/
}

/**
 * Conversational filler that would otherwise match almost every tool
 * description ("the", "in", "a") and turn discovery into noise.
 */
const QUERY_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'could', 'do', 'does',
  'for', 'from', 'has', 'have', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its',
  'just', 'me', 'my', 'no', 'not', 'of', 'on', 'or', 'our', 'please', 'so', 'that',
  'the', 'their', 'then', 'there', 'these', 'they', 'this', 'to', 'was', 'we',
  'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would',
  'you', 'your'
])

function meaningfulQuery(query: string): string {
  return query
    .split(/\s+/)
    .filter((term) => term.length > 1 && !QUERY_STOPWORDS.has(term.toLowerCase()))
    .join(' ')
}

/**
 * Pick the tools one turn should expose.
 *
 * The helper is pure: it indexes `tools` in the given order, keeps every
 * `always` name, adds the workflow tools of the mode, adds up to `limit`
 * query matches, and returns names in the caller's original order. A name in
 * `always` (or a mode set) that the caller does not actually have is ignored.
 * An empty query discovers nothing - with no ask there is nothing to match,
 * so only `always` and the mode set survive.
 *
 * `description` is the only capability signal a tool carries here; the name's
 * own words (`read_file` -> `read`, `file`) are indexed as keywords so a user
 * asking to "read the file" finds it without the description repeating itself.
 */
export function selectToolsForTurn(
  tools: readonly TurnTool[],
  query: string,
  options: SelectToolsOptions
): string[] {
  const registry = new ProgressiveToolDiscovery()
  for (const tool of tools) {
    registry.register({
      name: tool.name,
      category: 'turn',
      description: tool.description,
      keywords: tool.name.toLowerCase().split(/[_-]+/).filter(Boolean)
    })
  }
  const mode = options.mode ?? 'standard'
  registry.setMode(mode)

  const selected = new Set<string>(options.always)
  const modePattern = MODE_NAME_PATTERN[mode]
  if (modePattern) {
    for (const tool of tools) {
      if (modePattern.test(tool.name)) selected.add(tool.name)
    }
  }

  const search = meaningfulQuery(query)
  if (search) {
    for (const match of registry.discover(search, options.limit ?? 8)) {
      selected.add(match.name)
    }
  }

  return tools.map((tool) => tool.name).filter((name) => selected.has(name))
}

const TOOL_NAME_CHAR = /[a-z0-9_]/

/**
 * Tool names the message asks for verbatim.
 *
 * A user who writes `read_file` is naming a tool, not describing a wish, so
 * the turn must never hide it. Matching is case-insensitive and respects the
 * snake_case boundary: `read files` and `read_file_extra` do not name
 * `read_file`. Only tools actually in `tools` are returned.
 */
export function toolsNamedInMessage(
  tools: readonly { name: string }[],
  message: string
): string[] {
  const text = message.toLowerCase()
  return tools
    .filter((tool) => {
      const name = tool.name.toLowerCase()
      if (!name) return false
      let at = text.indexOf(name)
      while (at >= 0) {
        const before = at === 0 ? undefined : text[at - 1]
        const after = text[at + name.length]
        const bounded =
          (before === undefined || !TOOL_NAME_CHAR.test(before)) &&
          (after === undefined || !TOOL_NAME_CHAR.test(after))
        if (bounded) return true
        at = text.indexOf(name, at + 1)
      }
      return false
    })
    .map((tool) => tool.name)
}
