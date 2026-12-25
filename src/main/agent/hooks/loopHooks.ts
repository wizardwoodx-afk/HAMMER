/**
 * Extensible agent-loop lifecycle hooks for SelfImpulse.
 *
 * Allows internal subsystems (learning, audit, budget, telemetry) to
 * observe or intercept turns and tool calls cleanly without modifying
 * the core loop.
 */

export interface TurnHookContext {
  runId: string
  threadId: string
  turnIndex: number
  prompt: string
}

export interface ToolHookContext {
  runId: string
  threadId: string
  toolName: string
  args: Record<string, unknown>
}

export interface LoopHooks {
  beforeTurn?: (ctx: TurnHookContext) => Promise<void> | void
  afterTurn?: (ctx: TurnHookContext & { ok: boolean; durationMs: number }) => Promise<void> | void
  beforeTool?: (ctx: ToolHookContext) => Promise<{ allow: boolean; reason?: string } | void> | { allow: boolean; reason?: string } | void
  afterTool?: (ctx: ToolHookContext & { ok: boolean; durationMs: number }) => Promise<void> | void
}

export class LoopHookRegistry {
  private readonly hooks = new Map<string, LoopHooks>()

  register(id: string, hook: LoopHooks): () => void {
    this.hooks.set(id, hook)
    return () => {
      this.hooks.delete(id)
    }
  }

  async runBeforeTurn(ctx: TurnHookContext): Promise<void> {
    for (const hook of this.hooks.values()) {
      if (hook.beforeTurn) await hook.beforeTurn(ctx)
    }
  }

  async runAfterTurn(ctx: TurnHookContext & { ok: boolean; durationMs: number }): Promise<void> {
    for (const hook of this.hooks.values()) {
      if (hook.afterTurn) await hook.afterTurn(ctx)
    }
  }

  async runBeforeTool(ctx: ToolHookContext): Promise<{ allow: boolean; reason?: string }> {
    for (const hook of this.hooks.values()) {
      if (hook.beforeTool) {
        const res = await hook.beforeTool(ctx)
        if (res && !res.allow) return res
      }
    }
    return { allow: true }
  }

  async runAfterTool(ctx: ToolHookContext & { ok: boolean; durationMs: number }): Promise<void> {
    for (const hook of this.hooks.values()) {
      if (hook.afterTool) await hook.afterTool(ctx)
    }
  }
}

export const loopHookRegistry = new LoopHookRegistry()
