import { z } from 'zod'
import { isAbsolute, resolve } from 'node:path'
import { guard as captureOriginal } from '../../services/snapshots'
import { RISK_TIERS, riskTierFor, snapshotPathsFor } from '../../nomos/riskTiers'
import type { ApprovalReview, Artifact, BrowserState, Task } from '@shared/types'
import type { ModeCapabilities } from '@shared/modes'

/**
 * Which MODE_CAPABILITIES entry a tool needs to exist and to run. Only the
 * boolean gates qualify — posture fields (wake budgets, quiet windows) are
 * capabilities in the loose sense but can never gate a tool.
 */
export type ModeCapability = {
  [K in keyof ModeCapabilities]: ModeCapabilities[K] extends boolean ? K : never
}[keyof ModeCapabilities]

export interface ToolContext {
  task: Task
  workspace: string
  /** Write/execute roots. Sub-agent runs receive only their private workspace and granted folders. */
  roots: string[]
  /** Optional broader read-only roots, including the shared task workspace. */
  readRoots?: string[]
  /** Distinct Chromium storage/session key for the main run or one sub-agent run. */
  browserScope?: string
  browserLabel?: string
  actor?: 'primary' | 'subagent'
  allowShell: boolean
  /** Stable identities supplied by the agent runtime for durable delegation. */
  durableRunId?: string
  /**
   * The exact tool names this run actually holds, when the caller computed a
   * narrowing grant (sub-agent runs). A tool that delegates may hand out no
   * more than this list; absent means the caller's engine belt is the reach.
   */
  grantedTools?: string[]
  /**
   * The switchboard run this worker belongs to, when the switchboard hired it.
   * A spawn from here is recorded as a child of that run (depth fence), never
   * as a new root.
   */
  delegationParentRunId?: string
  /** Lifetime for an approval this tool raises itself, so an unwatched run
   *  waits as long as its other approvals do instead of the default. */
  approvalTtlMs?: number
  callId?: string
  /** Assistant turn the current call belongs to; files it writes are shown there. */
  messageId?: string
  addArtifact: (absPath: string, previewAbsPath?: string) => Promise<Artifact | null>
  setBrowser: (state: BrowserState) => void
  setPlan: (steps: string[]) => void
  toast: (level: 'info' | 'success' | 'error', message: string) => void
}

export function readRootsFor(ctx: ToolContext): string[] {
  return ctx.readRoots ?? ctx.roots
}

export type ToolRisk = 'low' | 'medium' | 'high'
export type ToolSideEffect = 'none' | 'read' | 'write' | 'execute' | 'network'

export interface ToolResult {
  content: string
  isError?: boolean
  /** An absolute image path the model should see as vision context on its next step. */
  imagePath?: string
  /** Set by exit_plan_mode once the user approved leaving Plan mode. The
   *  runtime, never the tool, changes the task's permission mode from this. */
  planExit?: { approved: boolean }
}

export interface AgentTool {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  schema?: z.ZodTypeAny
  sideEffect: ToolSideEffect
  risk: ToolRisk
  approval: 'never' | 'policy' | 'always'
  /** The mode capability this tool needs; see modeGate for the name-keyed default. */
  requiresCapability?: ModeCapability
  /** Show the always-allow option only for tools whose approval is repeatable. */
  allowAlways?: boolean
  /** What the user should read before approving. Told the parsed arguments and
   *  the tool context, so a file write can be shown as its real diff. */
  /* Deliberate erasure point: AgentTool is the heterogeneous registry
   * element type (tools with unrelated arg schemas in one list), so its
   * callbacks are typed over `any` — the precise per-tool arg types live
   * in DefineToolInput (z.infer<S>) at definition time, and the runtime
   * only ever passes schema-parsed args. Tightening this to `unknown`
   * was measured: ~660 downstream errors. Revisit only with a generic
   * AgentTool<A> refactor of the registry + runtime together. */
  approvalReview?: (args: any, ctx: ToolContext) => ApprovalReview | undefined | Promise<ApprovalReview | undefined>
  execute: (args: any, ctx: ToolContext) => Promise<ToolResult>
  summarize?: (args: any) => string
}

interface DefineToolInput<S extends z.ZodTypeAny> {
  name: string
  title: string
  description: string
  schema: S
  sideEffect?: ToolSideEffect
  risk?: ToolRisk
  approval?: 'never' | 'policy' | 'always'
  requiresCapability?: ModeCapability
  approvalReview?: (
    args: z.infer<S>,
    ctx: ToolContext
  ) => ApprovalReview | undefined | Promise<ApprovalReview | undefined>
  allowAlways?: boolean
  execute: (args: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>
  summarize?: (args: z.infer<S>) => string
}

function defaultRisk(sideEffect: ToolSideEffect): ToolRisk {
  if (sideEffect === 'none' || sideEffect === 'read') return 'low'
  if (sideEffect === 'write' || sideEffect === 'network') return 'medium'
  return 'high'
}

export function defineTool<S extends z.ZodTypeAny>(input: DefineToolInput<S>): AgentTool {
  const sideEffect = input.sideEffect ?? 'read'
  const risk = input.risk ?? defaultRisk(sideEffect)
  const approval = input.approval ?? (sideEffect === 'read' || sideEffect === 'none' ? 'never' : 'policy')
  const schema = z.toJSONSchema(input.schema, { unrepresentable: 'any' }) as Record<string, unknown>
  return {
    name: input.name,
    title: input.title,
    description: input.description,
    inputSchema: schema,
    schema: input.schema,
    sideEffect,
    risk,
    approval,
    requiresCapability: input.requiresCapability,
    approvalReview: input.approvalReview as AgentTool['approvalReview'],
    allowAlways: input.allowAlways,
    /* T1 of the risk table: a change the app can put back is only a promise if
     * the original was captured first. The gate asked for approval and the
     * runtime offered undo of the conversation; this is the step that makes
     * undoing an agent turn restore the files it wrote, for every tool that
     * declares a reversible write — including the ones that never thought to
     * capture anything themselves. */
    execute: withUndoSnapshot(input, input.name, sideEffect, risk, approval) as AgentTool['execute'],
    summarize: input.summarize as AgentTool['summarize']
  }
}

/** Resolve a tool's path argument the way the tool itself would: an absolute
 *  path stays, a relative one lands in the task's workspace. */
function absoluteTarget(ctx: ToolContext, candidate: string): string {
  return isAbsolute(candidate) ? candidate : resolve(ctx.workspace, candidate)
}

function withUndoSnapshot<S extends z.ZodTypeAny>(
  input: DefineToolInput<S>,
  name: string,
  sideEffect: ToolSideEffect,
  risk: ToolRisk,
  approval: 'never' | 'policy' | 'always'
): (args: z.infer<S>, ctx: ToolContext) => Promise<ToolResult> {
  return async (args, ctx) => {
    const tier = riskTierFor({ tool: name, sideEffect, risk, approval })
    if (RISK_TIERS[tier].undoSnapshot && ctx?.task?.id) {
      const paths = snapshotPathsFor((args ?? {}) as Record<string, unknown>)
      for (const candidate of paths) {
        try {
          const captured = await captureOriginal(ctx.task.id, absoluteTarget(ctx, candidate), {
            stepId: ctx.callId ?? ctx.messageId ?? ctx.task.id
          })
          if (!captured.guarded) {
            console.warn(
              `[undo] "${name}" changes ${candidate} with no undo snapshot: ${captured.reason ?? 'the undo trail could not be written'}`
            )
          }
        } catch (error) {
          /* A failed capture is reported, never fatal: the person still gets the
           * change they asked for, and the log says it cannot be put back. */
          console.warn(
            `[undo] "${name}" could not snapshot ${candidate}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
    }
    return input.execute(args, ctx)
  }
}

/** Plan mode keeps the agent on the read side of the machine. Research,
 *  browsing and its own plan tool stay; anything that changes a file, runs a
 *  command, or carries a standing-approval contract does not reach the model. */
export function isAllowedInPlanMode(tool: AgentTool): boolean {
  /* Must agree with the plan-mode rule in nomos/policy.ts: this decides what
   * the model is even shown, and a network action that changes a live page or
   * an outside system is not a read. */
  const readOnly =
    tool.sideEffect === 'none' ||
    tool.sideEffect === 'read' ||
    (tool.sideEffect === 'network' && tool.risk === 'low')
  return readOnly && tool.approval !== 'always'
}

export function toolResultError(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error)
  return { content: `Error: ${message}`, isError: true }
}