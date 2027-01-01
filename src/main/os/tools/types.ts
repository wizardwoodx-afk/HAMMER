/**
 * SelfImpulse OS — tools/types
 *
 * Tool implementations live in tools/home/* and tools/desk/*; each module
 * exports ToolDefinition objects satisfying ToolDef. The registry per space
 * collects them; unknown tools DO NOT EXIST to the model (default-deny),
 * and every tool routes through the policy engine before running.
 */

import type { z } from "zod";
import type { SpaceContext } from "../kernel/space";
import type { ApprovalPreviewData, PolicyLevel, ProvenanceLedger } from "../policy/types";
import type { OsError } from "../kernel/errors";

/** What a tool's run() receives. Deliberately space-bound; tools never see
 *  another space's stores, memories, connections or tokens. */
export interface ToolContext {
  ctx: SpaceContext;
  /** Read/write access to THIS space's store tables (typed helpers). */
  store: ToolStoreAccess;
  /** Short-lived, single-use capability token (revoked after the call). */
  capability: ToolCapability;
}

export interface ToolStoreAccess {
  /** Table handle from this space's store; the pool enforces space stamps. */
  table<R extends { id: string }>(name: string): import("../storage/types").SpaceTable<R>;
}

export interface ToolCapability {
  readonly token: string;
  readonly issuedFor: string; // tool name
  readonly expiresAt: string;
  /** One-shot: consumed exactly once by the executor. */
  consume(): void;
  revoked: boolean;
}

export interface ToolOkResult {
  ok: true;
  /** Human-readable summary (shown in the run timeline). */
  summary: string;
  data?: Record<string, unknown>;
  /** Proposed follow-up memories (model still has to propose via memory service). */
  notes?: readonly string[];
}

export interface ToolErrResult {
  ok: false;
  error: OsError;
}

export type ToolResult = ToolOkResult | ToolErrResult;

export interface ToolDef<T = unknown> {
  name: string;
  title: string;
  description: string;
  space: "home" | "desk";
  level: PolicyLevel;
  reversible: boolean;
  input: z.ZodType<T>;
  preview(args: T): ApprovalPreviewData;
  run(args: T, tctx: ToolContext): Promise<ToolResult>;
  /** True when the tool sends/shares/publishes/deploys data externally. */
  externalSideEffect?: boolean;
}

/** Helper for consistent content-blind arg previews. */
export function argsBlindJson(args: unknown): string {
  const json = JSON.stringify(args ?? {});
  return json.length > 240 ? `${json.slice(0, 237)}…` : json;
}

/** Cheap safe summary trimming (for tool records / traces). */
export function trimSummary(text: string, max = 140): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}
