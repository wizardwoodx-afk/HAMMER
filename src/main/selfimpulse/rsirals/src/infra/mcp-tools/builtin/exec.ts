/**
 * Built-in code-execution tool via the core Sandbox port (worker sandbox
 * in src/safety): command strings are validated against the sandbox allow
 * list, timeouts/output caps come from the sandbox contract.
 */
import { z } from 'zod';
import { defineTool, type Tool } from '../tool.js';
import type { Sandbox } from '../../../core/agent/ports.js';

export interface ExecToolOptions {
  sandbox: Sandbox;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Deny patterns (substring match) evaluated before sandboxing. */
  denySubstrings?: string[];
}

/** Command execution tool: exec.run. */
export function execTool(opts: ExecToolOptions): Tool {
  return defineTool({
    name: 'exec.run',
    description: 'Run a shell command inside the safety sandbox.',
    input: z.object({
      command: z.string().min(1).max(8000),
      timeoutMs: z.number().int().positive().max(600_000).optional(),
    }),
    risk: 'critical',
    mutating: true,
    run: async (args, ctx, signal) => {
      const a = args as { command: string; timeoutMs?: number };
      for (const deny of opts.denySubstrings ?? []) {
        if (a.command.includes(deny)) {
          return { text: `command denied by policy pattern '${deny}'`, isError: true, errorKind: 'denied' };
        }
      }
      const result = await opts.sandbox.run(a.command, {
        timeoutMs: a.timeoutMs ?? opts.timeoutMs ?? 30_000,
        maxOutputBytes: opts.maxOutputBytes ?? 1_048_576,
        signal,
      });
      const text = [
        `exit=${result.exitCode}${result.timedOut ? ' (timed out)' : ''}${result.killedByPolicy ? ' (killed by policy)' : ''}`,
        result.stdout,
        result.stderr ? `\n[stderr]\n${result.stderr}` : '',
      ].join('\n');
      return {
        text,
        isError: result.exitCode !== 0,
        errorKind: result.killedByPolicy ? 'sandbox' : result.exitCode !== 0 ? 'execution' : undefined,
        data: {
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          killedByPolicy: result.killedByPolicy,
          durationMs: result.durationMs,
          traceId: ctx.traceId,
        },
      };
    },
  });
}
