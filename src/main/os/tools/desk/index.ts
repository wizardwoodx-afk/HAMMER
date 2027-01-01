/**
 * SelfImpulse OS — tools/desk (barrel)
 *
 * The Desk tool registry surface. `DESK_TOOLS` is the complete, deduplicated
 * set of Desk ToolDefs; `registerDeskTools(registry)` pushes their policy
 * rows into a `ToolPolicyRegistry` (the seed already covers the 20 curated
 * rows; `DESK_POLICY_SUPPLEMENT` carries the rows beyond the seed).
 *
 * TABLE MAP (the tables Desk tools read/write — all rows stamped space:'desk'):
 *
 *   Desk domain tables   Row type          Written by
 *   ------------------   ----------------  ---------------------------------
 *   clients              Client            clients cluster, seeds/desk
 *   projects             Project           projects cluster, seeds/desk
 *   documents            Document          documents cluster, seeds/desk
 *   sheets               Spreadsheet       sheets cluster, seeds/desk
 *   code_runs            CodeRun           code cluster, seeds/desk
 *   research             ResearchReport    research cluster, seeds/desk
 *   invoices             Invoice            invoices cluster, seeds/desk
 *   emails               EmailThread       email cluster, seeds/desk
 *   meetings             Meeting            meetings cluster, seeds/desk
 *   deadlines            Deadline           deadlines cluster, seeds/desk
 *   templates            Template           templates cluster, seeds/desk
 *
 *   Shared tables (from schemas/shared.ts TABLES):
 *   tasks                TaskRecord         board cluster, seeds/desk
 *   checkpoints          CheckpointRecord   board cluster (task_checkpoint_note)
 *   audit                AuditEntry         seeds/desk (idempotency marker)
 *   memories             MemoryRecord       memory service only (memoryFor)
 *
 * Content-bearing fields inside these rows are sealed `…Enc` envelopes
 * (notesEnc, currentEnc, textEnc, prepNotesEnc, summaryEnc, draftReplyEnc,
 * previewEnc, stateEnc, detailEnc, bytesEnc) via keyringFor('desk', …).
 */

import type { ToolPolicyTable } from "@/main/os/policy/engine";
import type { ToolPolicyRegistry } from "@/main/os/policy/registry";
import type { ToolDef } from "../types";
import { BOARD_TOOLS } from "./board";
import { CLIENTS_TOOLS } from "./clients";
import { CODE_TOOLS } from "./code";
import { DEADLINES_TOOLS } from "./deadlines";
import { DOCUMENT_TOOLS } from "./documents";
import { EMAIL_TOOLS } from "./email";
import { EXTERNAL_TOOLS } from "./external";
import { INVOICES_TOOLS } from "./invoices";
import { MEETINGS_TOOLS } from "./meetings";
import { PROJECTS_TOOLS } from "./projects";
import { RESEARCH_TOOLS } from "./research";
import { SEALED_TOOLS } from "./sealed";
import { SHEETS_TOOLS } from "./sheets";
import { TEMPLATES_TOOLS } from "./templates";

/** Every Desk tool, one entry per canonical name (see DESK_TOOLS_BY_NAME). */
export const DESK_TOOLS: readonly ToolDef[] = [
  ...BOARD_TOOLS,
  ...DOCUMENT_TOOLS,
  ...SHEETS_TOOLS,
  ...RESEARCH_TOOLS,
  ...CODE_TOOLS,
  ...CLIENTS_TOOLS,
  ...PROJECTS_TOOLS,
  ...DEADLINES_TOOLS,
  ...EMAIL_TOOLS,
  ...MEETINGS_TOOLS,
  ...INVOICES_TOOLS,
  ...TEMPLATES_TOOLS,
  ...EXTERNAL_TOOLS,
  ...SEALED_TOOLS,
];

/** Map of canonical tool name → ToolDef (unknown names do not exist). */
export const DESK_TOOLS_BY_NAME: ReadonlyMap<string, ToolDef> = new Map(
  DESK_TOOLS.map((tool) => [tool.name, tool])
);

/** The table-name → row-type map documented in the header above. */
export const DESK_TABLES: Readonly<Record<string, string>> = {
  clients: "Client",
  projects: "Project",
  documents: "Document",
  sheets: "Spreadsheet",
  code_runs: "CodeRun",
  research: "ResearchReport",
  invoices: "Invoice",
  emails: "EmailThread",
  meetings: "Meeting",
  deadlines: "Deadline",
  templates: "Template",
  tasks: "TaskRecord (shared)",
  checkpoints: "CheckpointRecord (shared)",
  audit: "AuditEntry (shared)",
  memories: "MemoryRecord (shared, via memoryFor)",
};

/**
 * Policy rows for tools BEYOND DESK_POLICY_SEED — the curated levels for the
 * board/document/sheet/research/client/project/deadline/email/meeting/
 * invoice/template companions. Read tools are `free`; user-affecting writes
 * are `notify`; nothing here is external (the external trio lives in the
 * seed at confirm/unlock).
 */
export const DESK_POLICY_SUPPLEMENT: ToolPolicyTable = {
  task_board_read: { level: "free", reversible: true, externalSideEffect: false },
  task_checkpoint_note: { level: "notify", reversible: true, externalSideEffect: false },
  document_read_current: { level: "free", reversible: true, externalSideEffect: false },
  document_list: { level: "free", reversible: true, externalSideEffect: false },
  document_status_set: { level: "notify", reversible: true, externalSideEffect: false },
  spreadsheet_create: { level: "notify", reversible: true, externalSideEffect: false },
  spreadsheet_totals_check: { level: "free", reversible: true, externalSideEffect: false },
  research_source_add: { level: "notify", reversible: true, externalSideEffect: false },
  research_claim_verify_flag: { level: "notify", reversible: true, externalSideEffect: false },
  code_review_notes: { level: "free", reversible: true, externalSideEffect: false },
  client_notes_read: { level: "free", reversible: true, externalSideEffect: false },
  client_terms_update: { level: "notify", reversible: true, externalSideEffect: false },
  client_compartment_new: { level: "notify", reversible: true, externalSideEffect: false },
  project_create: { level: "notify", reversible: true, externalSideEffect: false },
  project_milestone_complete: { level: "notify", reversible: true, externalSideEffect: false },
  deadline_create: { level: "notify", reversible: true, externalSideEffect: false },
  email_draft: { level: "notify", reversible: true, externalSideEffect: false },
  email_triage_scan: { level: "free", reversible: true, externalSideEffect: false },
  email_followup_track: { level: "notify", reversible: true, externalSideEffect: false },
  meeting_agenda_draft: { level: "notify", reversible: true, externalSideEffect: false },
  meeting_action_items: { level: "notify", reversible: true, externalSideEffect: false },
  invoice_unpaid_list: { level: "free", reversible: true, externalSideEffect: false },
  template_use: { level: "notify", reversible: true, externalSideEffect: false },
};

/**
 * Register every Desk tool's policy row into a registry (levels match
 * DESK_POLICY_SEED verbatim for seed names; supplement names get the rows
 * above). Seeding the registry with DESK_POLICY_SEED first and calling this
 * afterwards leaves both seed and supplement rows coherent.
 */
export function registerDeskTools(registry: ToolPolicyRegistry): void {
  for (const tool of DESK_TOOLS) {
    registry.register({
      name: tool.name,
      level: tool.level,
      reversible: tool.reversible,
      externalSideEffect: tool.externalSideEffect ?? false,
    });
  }
}

export {
  setDeskConnectorHook,
  type DeskConnectorHook,
} from "./external";
