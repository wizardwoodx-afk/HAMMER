/**
 * SelfImpulse OS — policy/types
 *
 * The permission engine contract. Levels are the product's vocabulary:
 *
 *   free      — read/plan/draft inside the space; no user interaction needed
 *   notify    — writes that only affect the user themselves (reminders, notes)
 *   confirm   — actions that touch the outside world; ask EACH time
 *   unlock    — destructive or financial; ask + require unlock (PIN/bio)
 *   never     — structurally refused, unknown tools do not exist at all
 *
 * Default is deny. Approvals bind to a hash of the exact arguments, work
 * once, and expire. Untrusted provenance ESCALATES: a tool call whose
 * arguments contain untrusted-source content is promoted one level when the
 * action sends or shares data (OWASP ASI06/LLM01 defence).
 */

import type { z } from "zod";
import type { Space } from "../kernel/space";

export type PolicyLevel = "free" | "notify" | "confirm" | "unlock" | "never";

export const POLICY_LEVELS: readonly PolicyLevel[] = ["free", "notify", "confirm", "unlock", "never"];

/** How strong an approval interaction must be. */
export type ApprovalStrength = "single" | "with_unlock";

export interface ApprovalPreviewData {
  headline: string;
  recipient?: string | null;
  amountOrCount?: string | null;
  reversible: boolean;
  dataDestination?: string | null;
}

export interface ToolDefinitionBase {
  name: string;
  title: string;
  description: string;
  space: Space;
  level: PolicyLevel;
  reversible: boolean;
  /** Zod input schema — the ONLY validator; unknown args fail closed. */
  input: z.ZodType<unknown>;
  /** What the user sees when approving. */
  preview(args: unknown): ApprovalPreviewData;
}

export interface ProvenanceTag {
  /** Origin of every content fragment that reached these args. */
  origin: "user" | "agent" | "file" | "email" | "web" | "connector";
  /** Where it came from, content-blind. */
  ref: string;
  at: string;
}

/** A tool call's provenance ledger — built by the loop, consumed by policy. */
export type ProvenanceLedger = readonly ProvenanceTag[];

export type PolicyDecision =
  | { verdict: "allow"; level: "free" | "notify" }
  | { verdict: "approve"; strength: ApprovalStrength; reason: string; escalated: boolean }
  | { verdict: "deny"; reason: string; level: "never" };

export interface PolicyCheckInput {
  tool: string;
  space: Space;
  args: unknown;
  provenance: ProvenanceLedger;
  /** True when the tool sends/shares/publishes/deploys data externally. */
  externalSideEffect: boolean;
}

/** Context around an approval request (what the loop is doing). */
export interface ApprovalRequestDraft {
  tool: string;
  argsHash: string;
  preview: ApprovalPreviewData;
  taskId: string | null;
  reason: string;
  strength: ApprovalStrength;
}
