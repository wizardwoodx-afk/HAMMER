import { join } from 'node:path'
import { z } from 'zod'
import { defineTool, toolResultError, type ToolResult } from './types'
import { getProceederService } from '../../services/proceeder'
import type { ProceedRunResult } from '@shared/proceeder/core'

/**
 * Proceeder agent tools (exact SelfImpulse `defineTool` shape). Every tool
 * resolves the service through the singleton getter and surfaces a missing
 * wiring as a tool error — never a crash:
 * `getProceederService()` throws a typed ProceedError, caught here and
 * returned via `toolResultError`.
 */

const proceedModeSchema = z.enum(['dry-run', 'background', 'drive', 'guide'])

function formatRun(result: ProceedRunResult): string {
  const lines: string[] = [
    result.ok
      ? `Proceeder run finished (${result.mode}): ${result.summary}`
      : `Proceeder run did not finish (${result.mode}): ${result.error ?? result.summary}`,
    `Frames: ${result.framesSent} sent, ${result.framesSkipped} skipped. Steps: ${result.steps.length}.`
  ]
  if (result.steps.length) {
    lines.push('Steps:')
    for (const step of result.steps) {
      lines.push(`- [${step.outcome}] ${step.label}${step.detail ? ` — ${step.detail}` : ''}`)
    }
  }
  return lines.join('\n')
}

export const proceederRunTool = defineTool({
  name: 'proceeder_run',
  title: 'Run Proceeder (voice/screen computer-use loop)',
  description:
    'Run the Proceeder loop: a planner model streams line commands (CLICK/TYPE/PRESS/SCROLL/DRAG/MOVE/FOCUS/SCREENSHOT/ASK/DONE) that Proceeder executes on the real desktop with blocker, safety-classification and confirmation gates, verifying with screenshots. Confirmation is required for every call (approval: always) — the user confirms each run before anything happens. DEFAULT MODE IS DRY-RUN: unless you explicitly set mode, nothing on the desktop is actuated; the run logs the would-be commands only. Set mode to "drive" only when the user explicitly wants real pointer/keyboard actuation, "background" for UIA-first activation with pointer fallback, or "guide" to highlight targets without clicking. Payments are blocked in every mode; credential/send/delete typing is confirmation-gated, and with no UI confirmer wired those steps are denied.',
  schema: z.object({
    task: z.string().trim().min(1).max(4000).describe('What Proceeder should do on screen, in one instruction.'),
    mode: proceedModeSchema
      .optional()
      .describe('Execution mode. Omit for the safe default: dry-run (no actuation).'),
    planner: z
      .string()
      .trim()
      .min(3)
      .max(200)
      .optional()
      .describe('Planner model reference "<vendor>:<model>". Omit to use the Proceeder settings default.'),
    maxSteps: z.number().int().min(1).max(200).optional().describe('Step ceiling for this run (engine default 50).')
  }),
  sideEffect: 'execute',
  risk: 'high',
  approval: 'always',
  execute: async (args, ctx) => {
    try {
      const service = getProceederService()
      const modeLabel = args.mode ?? 'settings default (dry-run unless configured otherwise)'
      try {
        ctx.setPlan([`Proceeder run (${modeLabel}): ${args.task}`])
      } catch {
        /* Plan display is cosmetic; never fail a run over it. */
      }
      const result = await service.run({
        task: args.task,
        ...(args.mode !== undefined ? { mode: args.mode } : {}),
        ...(args.planner !== undefined ? { planner: args.planner } : {}),
        ...(args.maxSteps !== undefined ? { maxSteps: args.maxSteps } : {})
      })
      const content = formatRun(result)
      return result.ok ? { content } : { content, isError: true }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => `Proceeder run (${args.mode ?? 'dry-run'}): ${args.task}`.slice(0, 160)
})

export const proceederObserveTool = defineTool({
  name: 'proceeder_observe',
  title: 'Observe the desktop (Proceeder)',
  description:
    'Capture the real desktop via Proceeder and list visible windows. Read-only: it works during a human takeover and never actuates. The screenshot is saved into this task workspace under computer/ and attached as an artifact/image for vision on the next step; the returned text lists windows (title, pid, position) and the frame identity. Use it to see what is on screen before deciding on a proceeder_run.',
  schema: z.object({
    question: z
      .string()
      .max(500)
      .optional()
      .describe('What to look for in the capture; echoed back with the window list so the next vision step can answer it.')
  }),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async (args, ctx) => {
    try {
      const service = getProceederService()
      const observed = await service.observe({ saveDir: join(ctx.workspace, 'computer') })
      let screenshotLine = `Frame ${observed.frame.id} (${observed.frame.width}x${observed.frame.height}, hash ${observed.frame.hash.slice(0, 12)}…)`
      if (observed.framePath) {
        const artifact = await ctx.addArtifact(observed.framePath)
        screenshotLine += ` — screenshot: ${artifact?.relPath ?? observed.framePath}`
      }
      const windowLines = observed.windows.length
        ? observed.windows.map((win) => `- ${win.title} · pid ${win.pid} · ${win.x},${win.y} ${win.w}x${win.h}`)
        : ['- (no visible windows with a title were found)']
      const lines = [
        'Desktop observation via Proceeder.',
        screenshotLine,
        ...(args.question ? [`Question: ${args.question}`] : []),
        `Visible windows — ${observed.windows.length}`,
        ...windowLines,
        'Coordinates are real screen pixels with 0,0 at the top-left of the virtual desktop. The screenshot image is attached for vision.'
      ]
      const result: ToolResult = {
        content: lines.join('\n'),
        ...(observed.framePath ? { imagePath: observed.framePath } : {})
      }
      return result
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => (args.question ? `Observe desktop: ${args.question}` : 'Observe desktop')
})

export const proceederStopTool = defineTool({
  name: 'proceeder_stop',
  title: 'Stop the Proceeder run',
  description:
    'Stop the in-flight Proceeder run, if any: aborts the run and its provider calls. Idempotent — calling it when nothing is running is a harmless no-op. Use it to halt a run immediately (for example when the person takes over the desktop).',
  schema: z.object({}),
  sideEffect: 'execute',
  risk: 'low',
  approval: 'never',
  execute: async () => {
    try {
      const service = getProceederService()
      const stopped = service.stop()
      return {
        content: stopped
          ? 'Proceeder stop requested: the in-flight run was aborted.'
          : 'Proceeder stop: no run was in progress (already idle).'
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: () => 'Stop Proceeder run'
})

export const proceederStatusTool = defineTool({
  name: 'proceeder_status',
  title: 'Proceeder status (secret-free)',
  description:
    'Report Proceeder status: run state, active mode, planner reference, and counters (frames sent/skipped, steps run, journal entries, last error). Metadata and counts only — it never returns secret values or key material.',
  schema: z.object({}),
  sideEffect: 'read',
  risk: 'low',
  approval: 'never',
  execute: async () => {
    try {
      const service = getProceederService()
      return { content: JSON.stringify(service.status(), null, 2) }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: () => 'Proceeder status'
})

export const proceederTools = [proceederRunTool, proceederObserveTool, proceederStopTool, proceederStatusTool]
