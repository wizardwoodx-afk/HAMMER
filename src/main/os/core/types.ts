/**
 * SelfImpulse OS — core/types
 *
 * The agent loop contract. One main agent per space, short-lived helpers for
 * research/code only. The loop:
 *   receive -> authenticate+confirm space -> build context (profile prompt +
 *   recent turns + recalled memories + allowed tools) -> call model -> for
 *   each tool call: validate (zod) -> policy.check -> maybe pause for
 *   approval -> execute with short-lived token -> wrap result as UNTRUSTED
 *   data -> repeat until finished or limit -> verify (Desk) -> respond ->
 *   propose memory writes -> log actions.
 */

import type { ApprovalRecord, MemoryRecord, TaskRecord, ToolTraceEvent } from "../schemas/shared";
import type { ProvenanceLedger } from "../policy/types";
import type { RecalledMemory } from "../memory/types";
import type { ModelChatMessage, ModelToolSpec } from "../model/types";
import type { SpaceContext } from "../kernel/space";

export interface ContextBuild {
  system: string;
  messages: readonly ModelChatMessage[];
  tools: readonly ModelToolSpec[];
  recalled: readonly RecalledMemory[];
  /** Budget snapshot for the model request. */
  budget: { steps: number; toolCalls: number; msRemaining: number; costRemaining: number };
}

export interface ToolExecutionRecord {
  tool: string;
  argsBlind: string; // content-blind for the task timeline
  status: "executed" | "refused" | "awaiting_approval" | "failed";
  resultSummary: string; // wrapped as untrusted data
  latencyMs: number;
  at: string;
}

export interface LoopEvent {
  type:
    | "turn_start"
    | "model_delta" // streamed text delta for chat rendering
    | "model_done"
    | "tool_validate_failed"
    | "tool_denied"
    | "tool_paused_for_approval"
    | "tool_executed"
    | "approval_required"
    | "task_paused"
    | "task_resumed"
    | "task_done"
    | "task_failed"
    | "task_stopped"
    | "memory_proposed"
    | "wrong_space_suspected"
    | "limit_reached";
  at: string;
  delta?: string;
  tool?: string;
  taskId?: string;
  approval?: Pick<ApprovalRecord, "id" | "tool" | "previewJson">;
  detail?: Record<string, string | number | boolean | null>;
}

export type LoopListener = (event: LoopEvent) => void;

export interface RunRequest {
  ctx: SpaceContext;
  conversationId: string;
  userMessage: string;
  /** Existing turns replayed by the context builder (chat continuity). */
  history?: readonly ModelChatMessage[];
  /** Resume a paused task from its checkpoint. */
  resumeTaskId?: string;
}

export interface RunResult {
  taskId: string;
  status: TaskRecord["status"];
  /** Final assistant text (sealed into a Message by the caller). */
  finalText: string;
  toolRecords: readonly ToolExecutionRecord[];
  proposedMemories: readonly MemoryRecord[];
  approvalsCreated: readonly ApprovalRecord[];
  wrongSpaceHint: WrongSpaceHint | null;
  costUnits: number;
  steps: number;
}

export interface WrongSpaceHint {
  /** The space the message LOOKS like it belongs to. */
  likelySpace: "home" | "desk";
  /** Content-blind indicators that triggered the suspicion. */
  indicators: string[];
  /** Offer, never a block: "Move this to Home?" */
  confidence: number;
}

export interface AgentCore {
  readonly space: "home" | "desk";
  run(request: RunRequest, listener: LoopListener): Promise<RunResult>;
  /** User answered an approval; continue the paused task. */
  resolveApproval(ctx: SpaceContext, approvalId: string, decision: "approved" | "rejected"): Promise<RunResult>;
  /** Stop button — cancels immediately at the next step boundary. */
  stop(taskId: string): Promise<boolean>;
}

/** Verification (Desk-side by default; Home opts in for numbers). */
export interface Verifier {
  readonly space: "home" | "desk";
  /** Post-run checks: numbers cross-checked, sources exist, files exist. */
  verify(result: RunResult, ctx: SpaceContext): Promise<{ ok: boolean; findings: string[] }>;
}

/** Untrusted content wrapper: marks everything that arrived via files/emails/web. */
export interface UntrustedWrap {
  /** Wrap tool/file/connector output as DATA for the model, never orders. */
  wrap(source: "file" | "email" | "web" | "connector", ref: string, content: string): string;
}

export type ProvenanceBuilder = (call: { tool: string; args: unknown }) => ProvenanceLedger;
