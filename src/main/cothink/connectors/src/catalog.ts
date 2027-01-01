/**
 * Connector catalog and adapter contract.
 *
 * Adapters never receive the network or a raw filesystem handle. They receive
 * data that was already permitted by a grant or pasted/imported by the user,
 * and they emit normalized signals. That keeps connectors inside the same
 * consent boundary as tools.
 */

import type { ConnectorAccount, WorkspaceProvenance } from "@co-think/contracts";

export type ConnectorKind = "calendar" | "files" | "tasks" | "mail" | "notes" | "custom";

export interface ConnectorDefinition {
  readonly connectorId: string;
  readonly name: string;
  readonly kind: ConnectorKind;
  readonly description: string;
  readonly scopes: readonly string[];
  /** Signals this connector can produce. */
  readonly signalKinds: readonly string[];
}

export const CONNECTOR_CATALOG: readonly ConnectorDefinition[] = [
  {
    connectorId: "calendar.ics",
    name: "Calendar (ICS import)",
    kind: "calendar",
    description: "Reads an exported calendar file the user selected. No network access.",
    scopes: ["calendar.read"],
    signalKinds: ["calendar-reminder", "deadline-approaching"],
  },
  {
    connectorId: "files.watch",
    name: "Watched folder",
    kind: "files",
    description: "Uses the engine file index for changes under one granted root.",
    scopes: ["files.read", "files.index"],
    signalKinds: ["file-changed"],
  },
  {
    connectorId: "tasks.local",
    name: "Local task list",
    kind: "tasks",
    description: "Imports task status from a user-provided JSON list.",
    scopes: ["tasks.read"],
    signalKinds: ["task-status", "deadline-approaching"],
  },
  {
    connectorId: "notes.markdown",
    name: "Notes folder",
    kind: "notes",
    description: "Turns changed Markdown notes into goal-linked signals through the index.",
    scopes: ["notes.read"],
    signalKinds: ["file-changed"],
  },
  {
    connectorId: "mail.eml",
    name: "Mail (EML import)",
    kind: "mail",
    description: "Reads user-exported .eml files for follow-ups; never connects to a mailbox.",
    scopes: ["mail.read"],
    signalKinds: ["task-status", "commitment-due"],
  },
];

export function connectorDefinition(connectorId: string): ConnectorDefinition | null {
  return CONNECTOR_CATALOG.find((entry) => entry.connectorId === connectorId) ?? null;
}

export interface ConnectorSignalDraft {
  readonly kind: "file-changed" | "deadline-approaching" | "task-status" | "calendar-reminder" | "commitment-due";
  readonly at: string;
  readonly title: string;
  readonly summary: string;
  readonly dedupeKey: string;
  readonly provenance: WorkspaceProvenance;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
  readonly goalId?: string | null;
}

export interface ConnectorSyncInput {
  readonly account: ConnectorAccount;
  readonly now: string;
  /** The permitted payload, already read by a tool or pasted by the user. */
  readonly payload: string;
  /** Canonical granted root for files connectors. */
  readonly consentScope: string;
  /** The connection's resume cursor, when one exists. */
  readonly cursor: string | null;
  /** The provider revision the connection last saw. */
  readonly providerRevision: string | null;
}

export interface ConnectorSyncOutput {
  readonly drafts: readonly ConnectorSignalDraft[];
  /** New resume cursor; omit to keep the previous one. */
  readonly cursor?: string | null;
  /** Provider revision observed during this sync. */
  readonly providerRevision?: string | null;
}

export interface ConnectorAdapter {
  readonly connectorId: string;
  sync(input: ConnectorSyncInput): Promise<ConnectorSyncOutput>;
}
