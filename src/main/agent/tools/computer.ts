import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { defineTool, toolResultError } from './types'
import { lookAtImage } from '../vision'
import {
  click,
  focusWindow,
  hotkey,
  screenshot,
  scroll,
  type as typeText,
  windows
} from '../../backend/computer'
import { computerHandoff } from '../../services/computerHandoff'
import type { ToolResult } from './types'

/**
 * Desktop control for the task agent.
 *
 * The backend's Computer class already drives the real OS, but it only ever
 * reached the model through the separate backend runner. These tools wrap the
 * same primitives for the task loop, and the tool set is only offered when the
 * user has switched Computer use on in Settings.
 *
 * Scope honesty: these tools act on the one real desktop — there is no
 * per-session VM or container behind them. The task workspace only scopes
 * where screenshot artifacts are saved; window focus narrows by title but
 * still matches globally, and clicks/keys land wherever the pointer and
 * focus are. Any task can therefore disturb another task's screen, which is
 * why a human handoff (services/computerHandoff) is global to the desktop
 * and why every effectful result demands a verification screenshot.
 *
 * Takeover discipline: while a handoff is requested or taken, the effectful
 * tools below refuse before touching the OS. Captures stay read-only.
 */

const VERIFY_AFTER = 'Take a computer_screenshot now to verify the result before continuing.'

function takeoverRefusal(): ToolResult | null {
  const reason = computerHandoff.blockReason()
  if (!reason) return null
  return {
    content: `${reason} Check with computer_handoff status; release a handoff only when the person has actually handed control back.`,
    isError: true
  }
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

export const computerScreenshotTool = defineTool({
  name: 'computer_screenshot',
  title: 'Capture the desktop',
  description:
    "Capture the real desktop — every monitor, in screen pixels — and look at it. This is the tool when someone asks for a screenshot of 'my screen', 'my desktop' or 'what is on screen', for verification after any click/type/scroll/hotkey, and for anything outside the app: windows, the taskbar, other programs. It answers with a description of what is actually visible. Never use browser_capture for the user's screen; that tool only sees the task's own browser page. Screenshots stay available while a person holds the desktop (human takeover) — observing is always allowed, acting is not. The image is saved into this task's workspace.",
  schema: z.object({
    question: z
      .string()
      .max(500)
      .optional()
      .describe('What to report, e.g. "where is the Save button, in pixels?"')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    try {
      const shot = await screenshot()
      const dir = join(ctx.workspace, 'computer')
      await fs.mkdir(dir, { recursive: true })
      const target = join(dir, `screen-${stamp()}.png`)
      await fs.copyFile(shot.file, target)
      await fs.rm(shot.file, { force: true })
      const artifact = await ctx.addArtifact(target)
      const seen = await lookAtImage(target, 'screen.png', { question: args.question })
      const head = `Captured the desktop at ${shot.screen}.`
      const body = seen
        ? `What is visible:\n${seen}`
        : 'No vision model could read this capture, so the image itself is the only record.'
      const blockedNote = computerHandoff.blockReason()
      return {
        content: [
          head,
          `Screenshot: ${artifact?.relPath ?? target}`,
          body,
          'Coordinates are real screen pixels with 0,0 at the top-left of the virtual desktop.',
          ...(blockedNote ? [`Note: ${blockedNote}`] : [])
        ].join('\n'),
        imagePath: target
      }
    } catch (error) {
      return toolResultError(error)
    }
  }
})

export const computerWindowsTool = defineTool({
  name: 'computer_windows',
  title: 'List desktop windows',
  description:
    'List the visible windows on the real desktop with their titles, process ids, and positions. Use it to find the window to focus before typing or clicking. Read-only: it still works while a person holds the desktop during a takeover.',
  schema: z.object({}),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async () => {
    try {
      const list = await windows()
      if (!list.length) return { content: 'No visible windows with a title were found.' }
      const lines = list.map(
        (win) => `- ${win.title} · pid ${win.pid} · ${win.x},${win.y} ${win.w}×${win.h}`
      )
      return { content: [`Visible windows — ${list.length}`, ...lines].join('\n') }
    } catch (error) {
      return toolResultError(error)
    }
  }
})

export const computerFocusWindowTool = defineTool({
  name: 'computer_focus_window',
  title: 'Focus a desktop window',
  description:
    'Bring a visible window to the front by matching part of its title, on the one real desktop (matching is global — pick a distinctive title fragment). Do this before sending keystrokes so they land in the right program. Refused while a person holds the desktop (takeover). Take a computer_screenshot afterwards to confirm focus.',
  schema: z.object({
    title: z.string().trim().min(2).max(200).describe('Part of the window title to match.')
  }),
  sideEffect: 'execute',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const refused = takeoverRefusal()
    if (refused) return refused
    try {
      await focusWindow(args.title)
      return { content: `Brought the window matching “${args.title}” to the front. ${VERIFY_AFTER}` }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Focus window “${args.title}”`
})

export const computerClickTool = defineTool({
  name: 'computer_click',
  title: 'Click on the desktop',
  description:
    'Move the pointer and click at a real screen coordinate on the one real desktop, using the pixel positions from computer_screenshot. The user’s pointer moves, so this is a genuine OS action. a screenshot follows every click for verification — take computer_screenshot right after and check what actually happened before continuing. Refused while a person holds the desktop (takeover). If the click would land on a sign-in or credential field, stop and request a handoff with computer_handoff instead — never click through a login as the person.',
  schema: z.object({
    x: z.number().int().min(0).max(20000).describe('Screen x in pixels.'),
    y: z.number().int().min(0).max(20000).describe('Screen y in pixels.'),
    button: z.enum(['left', 'right']).optional().describe('Mouse button, default left.'),
    count: z.number().int().min(1).max(3).optional().describe('Click count, default 1.')
  }),
  sideEffect: 'execute',
  risk: 'high',
  approval: 'policy',
  execute: async (args) => {
    const refused = takeoverRefusal()
    if (refused) return refused
    try {
      await click({ x: args.x, y: args.y, button: args.button ?? 'left', count: args.count ?? 1 })
      return { content: `Clicked ${args.button ?? 'left'} at ${args.x},${args.y}. ${VERIFY_AFTER}` }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Click ${args.button ?? 'left'} at ${args.x},${args.y}`
})

export const computerScrollTool = defineTool({
  name: 'computer_scroll',
  title: 'Scroll the focused window',
  description:
    'Scroll the focused window on the real desktop in a direction by a number of wheel steps. Refused while a person holds the desktop (takeover). Take a computer_screenshot afterwards to verify the scroll landed where intended.',
  schema: z.object({
    direction: z.enum(['up', 'down', 'left', 'right']).optional().describe('Default down.'),
    amount: z.number().int().min(1).max(10).optional().describe('Wheel steps, default 1.')
  }),
  sideEffect: 'execute',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const refused = takeoverRefusal()
    if (refused) return refused
    try {
      await scroll({ direction: args.direction ?? 'down', amount: args.amount ?? 1 })
      return { content: `Scrolled ${args.direction ?? 'down'} ${args.amount ?? 1} step(s). ${VERIFY_AFTER}` }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Scroll ${args.direction ?? 'down'}`
})

export const computerHotkeyTool = defineTool({
  name: 'computer_hotkey',
  title: 'Press keys on the desktop',
  description:
    'Press a key combination in the focused window on the real desktop: ctrl, alt, shift, win, enter, tab, escape, space, backspace, delete, or a single character. Refused while a person holds the desktop (takeover). Never use this to submit a sign-in — request a computer_handoff instead. Take a computer_screenshot afterwards to verify the result.',
  schema: z.object({
    keys: z.array(z.string().trim().min(1).max(20)).min(1).max(4).describe('Keys pressed together, e.g. ["ctrl","c"].')
  }),
  sideEffect: 'execute',
  risk: 'high',
  approval: 'policy',
  execute: async (args) => {
    const refused = takeoverRefusal()
    if (refused) return refused
    try {
      await hotkey({ keys: args.keys })
      return { content: `Pressed ${args.keys.join('+')}. ${VERIFY_AFTER}` }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Press ${args.keys.join('+')}`
})

export const computerTypeTool = defineTool({
  name: 'computer_type',
  title: 'Type on the desktop',
  description:
    'Type text into whatever has keyboard focus on the real desktop. Focus the right window first, and take a computer_screenshot afterwards to check the result — a screenshot follows every type for verification. Refused while a person holds the desktop (takeover). Never type passwords, PINs, passkeys or one-time codes: at a login wall, stop and request a handoff with computer_handoff so the person signs in themselves.',
  schema: z.object({
    text: z.string().min(1).max(4000).describe('Text to type.')
  }),
  sideEffect: 'execute',
  risk: 'high',
  approval: 'policy',
  execute: async (args) => {
    const refused = takeoverRefusal()
    if (refused) return refused
    try {
      await typeText({ text: args.text })
      return { content: `Typed ${args.text.length} characters into the focused window. ${VERIFY_AFTER}` }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Type ${args.text.length} characters`
})

export const computerTools = [
  computerScreenshotTool,
  computerWindowsTool,
  computerFocusWindowTool,
  computerClickTool,
  computerScrollTool,
  computerHotkeyTool,
  computerTypeTool
]
