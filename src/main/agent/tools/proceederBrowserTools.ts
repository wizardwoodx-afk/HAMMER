import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import { getProceederService } from '../../services/proceeder'
import {
  BROWSER_MAX_BATCH_ACTIONS,
  type BrowserActAction,
  type BrowserActRequest,
  type BrowserSearchResultPage,
  type BrowserSnapshot
} from '@shared/proceeder/browser'

/**
 * Proceeder browser agent tools (Part 6) — the two tiers as tools.
 *
 *  - `proceeder_browser_search` (read/never): headless keyless search.
 *    Agent-only, never logs in, never submits, never touches the headed
 *    window.
 *  - `proceeder_browser_open` (read/never): read a page. Non-interactive
 *    opens go headless; `interactive: true` opens the real visible window
 *    for login/interactive work the human takes over from there.
 *  - `proceeder_browser_act` (execute/high/always): one gated act — or a batch
 *    of up to 20 acts via `actions` — on the headed page. Password-field
 *    targets are blocked as a handoff (anywhere in a batch blocks the
 *    whole batch, zero execution); submit/send/pay targets additionally
 *    need confirmation in the service (once for a whole batch).
 *
 * Every tool resolves the service through `getProceederService()` and
 * returns `toolResultError` for any failure (uninitialized service,
 * unwired browser tier, blocked act) — never a crash. Fill values are
 * never echoed into result text.
 */

function formatSearchPage(page: BrowserSearchResultPage): string {
  const lines = [
    `Browser search "${page.query}" via ${page.provider ?? 'headless'} — ${page.results.length} result(s).`
  ]
  page.results.forEach((result, i) => {
    lines.push(`${i + 1}. ${result.title}`)
    lines.push(`   ${result.url}`)
    if (result.snippet) lines.push(`   ${result.snippet}`)
  })
  if (page.results.length === 0) lines.push('(no results)')
  return lines.join('\n')
}

function formatSnapshot(snapshot: BrowserSnapshot, verb: string): string {
  const lines = [
    `${verb}: ${snapshot.title || '(untitled page)'}`,
    `URL: ${snapshot.url}`,
    '',
    snapshot.text ? snapshot.text.slice(0, 4000) : '(no readable text on this page)'
  ]
  if (snapshot.elements.length > 0) {
    lines.push('', `Interactive elements — ${snapshot.elements.length} (address acts by ref):`)
    for (const element of snapshot.elements) {
      lines.push(`- [${element.ref}] ${element.role}${element.name ? `: ${element.name}` : ''}`)
    }
  }
  return lines.join('\n')
}

export const browserSearchTool = defineTool({
  name: 'proceeder_browser_search',
  title: 'Search the web (Proceeder headless browser)',
  description:
    'Search the web through Proceeder Tier 1 (headless, agent-only): a keyless provider cascade (DuckDuckGo HTML, then Bing, then Brave) returns title, URL, and snippet for each result. Read-only: it never logs in, never submits a form, and never touches the visible browser window. Use it to find pages, then proceeder_browser_open a result URL to read it.',
  schema: z.object({
    query: z.string().trim().min(1).max(1000).describe('Search query text.'),
    maxResults: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe('Maximum results to return (default 8, clamped to 20).')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const service = getProceederService()
      const page = await service.browserSearch({
        query: args.query,
        ...(args.maxResults !== undefined ? { maxResults: args.maxResults } : {})
      })
      return { content: formatSearchPage(page) }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Browser search: ${args.query}`.slice(0, 160)
})

export const browserOpenTool = defineTool({
  name: 'proceeder_browser_open',
  title: 'Open a web page (Proceeder browser)',
  description:
    'Open a URL through Proceeder and return a snapshot: page title, trimmed text, and interactive elements addressed by ref (e0, e1, …) for proceeder_browser_act. By default the page is read headlessly (Tier 1: agent-only, never logs in). Set interactive to true to open the page in the real visible browser window (Tier 2) instead — use that for pages behind a login wall, where the snapshot flags a handoff and the human signs in directly in the visible window. Http/https URLs only.',
  schema: z.object({
    url: z.string().trim().min(1).max(4000).describe('The http(s) URL to open.'),
    interactive: z
      .boolean()
      .optional()
      .describe('Open in the visible headed browser window (login/interactive). Omit/false for a headless read.')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args) => {
    try {
      const service = getProceederService()
      const snapshot = await service.browserOpen(args.url, { interactive: args.interactive === true })
      const verb = args.interactive
        ? 'Opened in the visible browser'
        : 'Opened (headless read)'
      return { content: formatSnapshot(snapshot, verb) }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) =>
    `Open ${args.interactive ? 'in visible browser: ' : ''}${args.url}`.slice(0, 160)
})

const browserActVerbSchema = z.enum(['click', 'fill', 'submit', 'press'])

/** One entry in a `proceeder_browser_act` batch (`actions`). */
const browserActEntrySchema = z.object({
  action: browserActVerbSchema.describe('The act to perform.'),
  ref: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Element ref from the current snapshot (e.g. "e3"). Required for click and fill.'),
  value: z
    .string()
    .max(4000)
    .optional()
    .describe('Text to fill into the element. Required for fill; never echoed in results.'),
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Key name to press (e.g. "Enter", "Escape"). Required for press.')
})

export const browserActTool = defineTool({
  name: 'proceeder_browser_act',
  title: 'Act on the headed browser page (Proceeder)',
  description:
    'Perform ONE gated act on the page currently open in the visible (headed) browser: click an element by ref, fill an element with value, submit, or press a key. OR pass `actions` (1–20 entries, each with its own action/ref/value/key) to run a BATCH as one gated unit: every entry is classified before anything runs — a password/passcode/OTP/2FA target anywhere BLOCKS the whole batch as a handoff with zero execution, and a submit/send/pay target anywhere needs ONE confirmation for the whole batch. Always requires approval — and inside the service, submit/send/pay targets need confirmation again, while any act on a password-ish field is BLOCKED as a handoff: the agent never types passwords; the human signs in directly in the visible window. A human-takeover blocker also refuses every act (and every batch). Returns the post-act snapshot (title, text, element refs); filled values are never echoed back.',
  schema: z
    .object({
      action: browserActVerbSchema
        .optional()
        .describe('The single act to perform. Omit when `actions` is given (top-level fields are then ignored).'),
      ref: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .optional()
        .describe('Element ref from the current snapshot (e.g. "e3"). Required for click and fill.'),
      value: z.string().max(4000).optional().describe('Text to fill into the element. Required for fill; never echoed in results.'),
      key: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .optional()
        .describe('Key name to press (e.g. "Enter", "Escape"). Required for press.'),
      actions: z
        .array(browserActEntrySchema)
        .min(1)
        .max(BROWSER_MAX_BATCH_ACTIONS)
        .optional()
        .describe(
          'Batch acts (max 20), executed in order as one gated unit. When present, the top-level action/ref/value/key are ignored.'
        )
    })
    .refine((data) => data.actions !== undefined || data.action !== undefined, {
      message: 'proceeder_browser_act requires either `action` (single act) or `actions` (batch).'
    }),
  sideEffect: 'execute',
  risk: 'high',
  approval: 'always',
  execute: async (args) => {
    try {
      const service = getProceederService()
      const req: BrowserActRequest =
        args.actions !== undefined
          ? {
              ...(args.action !== undefined ? { action: args.action } : {}),
              actions: args.actions.map(
                (entry): BrowserActAction => ({
                  action: entry.action,
                  ...(entry.ref !== undefined ? { ref: entry.ref } : {}),
                  ...(entry.value !== undefined ? { value: entry.value } : {}),
                  ...(entry.key !== undefined ? { key: entry.key } : {})
                })
              )
            }
          : {
              action: args.action as BrowserActAction['action'],
              ...(args.ref !== undefined ? { ref: args.ref } : {}),
              ...(args.value !== undefined ? { value: args.value } : {}),
              ...(args.key !== undefined ? { key: args.key } : {})
            }
      const snapshot = await service.browserAct(req)
      let actionLine: string
      if (args.actions !== undefined) {
        const kinds = args.actions.map((entry) => entry.action).join(', ')
        actionLine = `Executed batch of ${args.actions.length} actions (${kinds}).`
      } else if (args.action === 'fill') {
        actionLine = `Filled element ${args.ref ?? '(current)'} (${(args.value ?? '').length} chars).`
      } else if (args.action === 'submit') {
        actionLine = 'Submitted.'
      } else if (args.action === 'press') {
        actionLine = `Pressed key on element ${args.ref ?? '(current)'} (${(args.key ?? '').length} chars).`
      } else {
        actionLine = `Clicked element ${args.ref ?? '(current)'}.`
      }
      return { content: `${actionLine}\n\n${formatSnapshot(snapshot, 'Page after act')}` }
    } catch (error) {
      return toolResultError(error)
    }
  },
  // Never include fill values (or keys) in the summary line.
  summarize: (args) => {
    if (args.actions !== undefined) {
      const kinds = args.actions.map((entry) => entry.action).join(', ')
      return `Browser batch of ${args.actions.length} actions (${kinds})`.slice(0, 160)
    }
    return `Browser ${args.action}${args.ref ? ` on ${args.ref}` : ''}`.slice(0, 160)
  }
})

export const browserTools = [browserSearchTool, browserOpenTool, browserActTool]
