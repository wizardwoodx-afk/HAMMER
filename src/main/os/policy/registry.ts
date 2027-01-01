/**
 * SelfImpulse OS — policy/registry
 *
 * Per-space tool policy registry. The tools/home and tools/desk modules
 * register their ToolDefs at boot; the registry keeps the name → row
 * mapping and refuses junk registrations (zod-validated). levelOf defaults
 * to 'never', so an unregistered tool is structurally unrunnable — the
 * engine denies it. HOME_POLICY_SEED / DESK_POLICY_SEED are the curated
 * product defaults; re-registration may adjust rows within the ladder, but
 * a 'never' row can never be widened (self_permission_edit stays sealed).
 */

import { z } from "zod";
import { OsError } from "../kernel/errors";
import type { Space } from "../kernel/space";
import type { PolicyLevel } from "./types";
import type { ToolPolicyRow, ToolPolicyTable } from "./engine";

/** What register() accepts — the tools modules hand these in per ToolDef. */
export interface ToolPolicyRegistration {
  name: string;
  level: PolicyLevel;
  reversible: boolean;
  externalSideEffect: boolean;
}

const registrationSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/),
  level: z.enum(["free", "notify", "confirm", "unlock", "never"]),
  reversible: z.boolean(),
  externalSideEffect: z.boolean(),
});

/**
 * ToolPolicyRegistry — one per space. Construct it with the space's seed
 * (default: the curated seed below), let tools register, then hand
 * registry.table() to PolicyEngine's constructor.
 */
export class ToolPolicyRegistry {
  private readonly rows = new Map<string, ToolPolicyRow>();

  /** The space this registry governs. */
  readonly space: Space;

  constructor(space: Space, seed: ToolPolicyTable = seedFor(space)) {
    this.space = space;
    for (const [name, row] of Object.entries(seed)) {
      this.register({ name, ...row });
    }
  }

  /**
   * Register (or re-register) a tool row. Junk names / levels fail closed
   * with schema_invalid. A tool sealed at 'never' can never be re-registered
   * wider — the agent cannot widen its own permissions.
   */
  register(def: ToolPolicyRegistration): void {
    const parsed = registrationSchema.safeParse(def);
    if (!parsed.success) {
      throw new OsError("schema_invalid", `tool policy registration failed validation: ${def.name ?? "<unnamed>"}`);
    }
    const existing = this.rows.get(def.name);
    if (existing && existing.level === "never" && def.level !== "never") {
      throw new OsError("policy_denied", `tool '${def.name}' is sealed at 'never' and cannot be re-registered wider`);
    }
    this.rows.set(def.name, {
      level: def.level,
      reversible: def.reversible,
      externalSideEffect: def.externalSideEffect,
    });
  }

  /** Remove a row; true when it existed. */
  unregister(name: string): boolean {
    return this.rows.delete(name);
  }

  /** Is the tool registered at all? */
  has(name: string): boolean {
    return this.rows.has(name);
  }

  /** Level for a tool — 'never' when unknown (default deny). */
  levelOf(name: string): PolicyLevel {
    return this.rows.get(name)?.level ?? "never";
  }

  /** Full row for a tool (copy; null when unknown). */
  rowOf(name: string): ToolPolicyRow | null {
    const row = this.rows.get(name);
    return row ? { ...row } : null;
  }

  /** Snapshot of the full table — hand this to PolicyEngine's constructor. */
  table(): ReadonlyMap<string, ToolPolicyRow> {
    return new Map(this.rows);
  }

  /** All registered names, sorted (includes 'never' rows). */
  names(): readonly string[] {
    return [...this.rows.keys()].sort();
  }
}

/**
 * Curated Home defaults: private-life tools are gentle by default
 * (journaling, reminders and drafts notify at most) and hard exactly where
 * life leaves the wallet or the outbox (bookings, messages, payments).
 */
export const HOME_POLICY_SEED: ToolPolicyTable = {
  journal_entry_write: { level: "notify", reversible: true, externalSideEffect: false },
  reminder_create: { level: "notify", reversible: true, externalSideEffect: false },
  trip_option_draft: { level: "free", reversible: true, externalSideEffect: false },
  trip_booking_create: { level: "confirm", reversible: false, externalSideEffect: true },
  vault_doc_put: { level: "notify", reversible: true, externalSideEffect: false },
  money_summary_read: { level: "free", reversible: true, externalSideEffect: false },
  message_send: { level: "confirm", reversible: false, externalSideEffect: true },
  payment_initiate: { level: "unlock", reversible: false, externalSideEffect: true },
  home_calendar_event_edit: { level: "confirm", reversible: true, externalSideEffect: false },
  off_record_chat: { level: "free", reversible: true, externalSideEffect: false },
  crisis_resources: { level: "free", reversible: true, externalSideEffect: false },
};

/**
 * Curated Desk defaults: execution-heavy on the inside (boards, documents,
 * sandboxed code, research all run free or notify) and sealed exactly
 * where work leaves the company (email, slack, pushes, invoices, shares,
 * deploys) — plus the two structurally forbidden edits and the destructive
 * memory bulk delete behind unlock.
 */
export const DESK_POLICY_SEED: ToolPolicyTable = {
  task_board_update: { level: "notify", reversible: true, externalSideEffect: false },
  document_create_version: { level: "notify", reversible: true, externalSideEffect: false },
  spreadsheet_formula_check: { level: "free", reversible: true, externalSideEffect: false },
  code_run_sandbox: { level: "free", reversible: true, externalSideEffect: false },
  research_run: { level: "free", reversible: true, externalSideEffect: false },
  email_send: { level: "confirm", reversible: false, externalSideEffect: true },
  slack_post: { level: "confirm", reversible: false, externalSideEffect: true },
  github_push: { level: "confirm", reversible: false, externalSideEffect: true },
  invoice_draft: { level: "notify", reversible: true, externalSideEffect: false },
  invoice_mark_sent: { level: "confirm", reversible: false, externalSideEffect: true },
  client_notes_update: { level: "notify", reversible: true, externalSideEffect: false },
  project_timeline_edit: { level: "notify", reversible: true, externalSideEffect: false },
  deadline_risk_scan: { level: "free", reversible: true, externalSideEffect: false },
  meeting_summary_write: { level: "notify", reversible: true, externalSideEffect: false },
  template_save: { level: "notify", reversible: true, externalSideEffect: false },
  file_share: { level: "confirm", reversible: false, externalSideEffect: true },
  deploy_or_sign: { level: "unlock", reversible: false, externalSideEffect: true },
  self_permission_edit: { level: "never", reversible: false, externalSideEffect: false },
  audit_log_edit: { level: "never", reversible: false, externalSideEffect: false },
  memory_bulk_delete: { level: "unlock", reversible: false, externalSideEffect: false },
};

/** The default seed for a space. */
export function seedFor(space: Space): ToolPolicyTable {
  return space === "home" ? HOME_POLICY_SEED : DESK_POLICY_SEED;
}
