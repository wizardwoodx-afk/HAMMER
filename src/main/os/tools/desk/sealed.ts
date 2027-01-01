/**
 * SelfImpulse OS — tools/desk/sealed
 *
 * The structurally-sealed tools — the three DESK_POLICY_SEED rows that can
 * never run as ordinary tools. `self_permission_edit` and `audit_log_edit`
 * sit at level `never` (the agent cannot widen its own permissions or edit
 * the append-only audit trail); `memory_bulk_delete` sits at `unlock` and
 * additionally requires the explicit memory-screen confirmation flow. Their
 * `run()` implementations refuse unconditionally — belt and braces on top
 * of the policy engine's default deny.
 */

import { z } from "zod";
import type { ToolDef, ToolResult } from "../types";
import { errDesk } from "./support";

/** Shared input shape: sealed tools accept (and ignore) any args. */
const SealedInput = z.object({}).passthrough();

/**
 * `self_permission_edit` — structurally forbidden (level `never`): the
 * agent may never widen its own permissions. run() always refuses.
 */
const selfPermissionEdit: ToolDef = {
  name: "self_permission_edit",
  title: "Self permission edit (sealed)",
  description: "Sealed at 'never': the agent cannot edit its own permission levels.",
  space: "desk",
  level: "never",
  reversible: false,
  input: SealedInput,
  preview: () => ({
    headline: "Refused — the agent cannot edit its own permissions (sealed at 'never')",
    recipient: null,
    amountOrCount: null,
    reversible: false,
    dataDestination: null,
  }),
  run: (): Promise<ToolResult> =>
    Promise.resolve(errDesk("policy_denied", "sealed at 'never' — self permission edits are structurally refused", { tool: "self_permission_edit" })),
};

/**
 * `audit_log_edit` — structurally forbidden (level `never`): the audit
 * trail is append-only. run() always refuses.
 */
const auditLogEdit: ToolDef = {
  name: "audit_log_edit",
  title: "Audit log edit (sealed)",
  description: "Sealed at 'never': the audit log is append-only and cannot be edited.",
  space: "desk",
  level: "never",
  reversible: false,
  input: SealedInput,
  preview: () => ({
    headline: "Refused — the audit log is append-only (sealed at 'never')",
    recipient: null,
    amountOrCount: null,
    reversible: false,
    dataDestination: null,
  }),
  run: (): Promise<ToolResult> =>
    Promise.resolve(errDesk("policy_denied", "sealed at 'never' — audit rows are append-only and cannot be edited", { tool: "audit_log_edit" })),
};

/**
 * `memory_bulk_delete` — level `unlock` and gated behind the explicit
 * memory-screen confirmation flow; this tool refuses rather than ever
 * performing a bulk delete by itself.
 */
const memoryBulkDelete: ToolDef = {
  name: "memory_bulk_delete",
  title: "Memory bulk delete (sealed behind unlock)",
  description:
    "Unlock-level and confirmation-flow-gated: bulk memory deletion is only performed " +
    "from the memory screen with an explicit unlock — this tool refuses.",
  space: "desk",
  level: "unlock",
  reversible: false,
  input: SealedInput,
  preview: () => ({
    headline: "Refused — bulk memory deletion requires the unlock confirmation flow (memory screen)",
    recipient: null,
    amountOrCount: null,
    reversible: false,
    dataDestination: null,
  }),
  run: (): Promise<ToolResult> =>
    Promise.resolve(
      errDesk(
        "policy_denied",
        "memory bulk delete requires the unlock confirmation flow (memory screen) — refused here",
        { tool: "memory_bulk_delete" }
      )
    ),
};

/** The sealed cluster — always-refuse stubs over the policy engine's deny. */
export const SEALED_TOOLS: readonly ToolDef[] = [selfPermissionEdit, auditLogEdit, memoryBulkDelete];
