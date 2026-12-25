/**
 * Built-in connector adapters. All are import-based: the caller supplies the
 * permitted payload. None performs network I/O.
 */

import type {
  ConnectorAdapter,
  ConnectorSignalDraft,
  ConnectorSyncInput,
  ConnectorSyncOutput,
} from "./catalog.js";

/* ------------------------------------------------------------------ *
 * Calendar (ICS)
 * ------------------------------------------------------------------ */

interface IcsEvent {
  readonly uid: string;
  readonly summary: string;
  readonly description: string;
  readonly startsAt: string | null;
}

export function parseIcs(text: string): readonly IcsEvent[] {
  const unfolded = text.replace(/\r?\n[ \t]/gu, "").split(/\r?\n/u);
  const events: IcsEvent[] = [];
  let current: { uid: string; summary: string; description: string; startsAt: string | null } | null = null;
  for (const line of unfolded) {
    if (line === "BEGIN:VEVENT") {
      current = { uid: "", summary: "", description: "", startsAt: null };
      continue;
    }
    if (line === "END:VEVENT") {
      if (current !== null) {
        events.push({ ...current });
      }
      current = null;
      continue;
    }
    if (current === null) {
      continue;
    }
    const colon = line.indexOf(":");
    if (colon < 0) {
      continue;
    }
    const key = line.slice(0, colon).toUpperCase();
    const value = line.slice(colon + 1);
    if (key.startsWith("UID")) {
      current.uid = value.trim();
    } else if (key.startsWith("SUMMARY")) {
      current.summary = value.trim();
    } else if (key.startsWith("DESCRIPTION")) {
      current.description = value.trim();
    } else if (key.startsWith("DTSTART")) {
      current.startsAt = parseIcsDate(value.trim());
    }
  }
  return events;
}

export function parseIcsDate(value: string): string | null {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/u.exec(value);
  if (match === null) {
    return null;
  }
  const [, year, month, day, hour = "00", minute = "00", second = "00", zulu] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}${zulu === "Z" ? "Z" : "Z"}`;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export class CalendarIcsAdapter implements ConnectorAdapter {
  readonly connectorId = "calendar.ics";

  async sync(input: ConnectorSyncInput): Promise<ConnectorSyncOutput> {
    const nowMs = Date.parse(input.now);
    const horizon = nowMs + 72 * 3_600_000;
    const drafts: ConnectorSignalDraft[] = [];
    for (const event of parseIcs(input.payload)) {
      if (event.startsAt === null) {
        continue;
      }
      const start = Date.parse(event.startsAt);
      if (start < nowMs || start > horizon) {
        continue;
      }
      const hours = Math.round((start - nowMs) / 3_600_000);
      drafts.push({
        kind: "calendar-reminder",
        at: input.now,
        title: event.summary.length > 0 ? event.summary : "Calendar event",
        summary: `${event.summary || "An event"} starts in about ${hours} hour${hours === 1 ? "" : "s"}.${event.description ? ` ${event.description}` : ""}`,
        dedupeKey: `calendar:${event.uid || event.startsAt}`,
        provenance: {
          kind: "connector",
          id: `${input.account.id}:${event.uid || event.startsAt}`,
          label: `${input.account.displayName}: ${event.summary || "event"}`,
          uri: null,
          observedAt: input.now,
        },
        metadata: { startsAt: event.startsAt },
      });
    }
    return { drafts };
  }
}

/* ------------------------------------------------------------------ *
 * Tasks (JSON)
 * ------------------------------------------------------------------ */

interface TaskEntry {
  id?: string;
  title?: string;
  status?: string;
  dueAt?: string;
  detail?: string;
}

export class LocalTasksAdapter implements ConnectorAdapter {
  readonly connectorId = "tasks.local";

  async sync(input: ConnectorSyncInput): Promise<ConnectorSyncOutput> {
    const parsed = JSON.parse(input.payload) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("Task import must be a JSON array.");
    }
    const drafts: ConnectorSignalDraft[] = [];
    const nowMs = Date.parse(input.now);
    for (const raw of parsed.slice(0, 500) as TaskEntry[]) {
      if (typeof raw !== "object" || raw === null) {
        continue;
      }
      const title = typeof raw.title === "string" ? raw.title.trim() : "";
      if (title.length === 0) {
        continue;
      }
      const status = typeof raw.status === "string" ? raw.status.toLowerCase() : "open";
      if (status === "done" || status === "cancelled" || status === "completed") {
        continue;
      }
      const dueMs = typeof raw.dueAt === "string" ? Date.parse(raw.dueAt) : Number.NaN;
      const overdue = Number.isFinite(dueMs) && dueMs < nowMs;
      const dueSoon = Number.isFinite(dueMs) && dueMs - nowMs <= 48 * 3_600_000;
      if (!overdue && !dueSoon && status !== "blocked") {
        continue;
      }
      const id = typeof raw.id === "string" && raw.id.length > 0 ? raw.id : title;
      drafts.push({
        kind: overdue || dueSoon ? "deadline-approaching" : "task-status",
        at: input.now,
        title: `${overdue ? "Overdue" : "Due soon"}: ${title}`,
        summary: `${title} is ${overdue ? "past its due time" : "approaching its due time"}.${raw.detail ? ` ${raw.detail}` : ""}`,
        dedupeKey: `task:${id}`,
        provenance: {
          kind: "connector",
          id: `${input.account.id}:${id}`,
          label: `${input.account.displayName}: ${title}`,
          uri: null,
          observedAt: input.now,
        },
        metadata: { status, dueAt: typeof raw.dueAt === "string" ? raw.dueAt : null },
      });
    }
    return { drafts };
  }
}

/* ------------------------------------------------------------------ *
 * File changes (JSON from the indexer)
 * ------------------------------------------------------------------ */

interface FileChangeEntry {
  path?: string;
  root?: string;
  change?: string;
  modifiedAt?: string;
}

export class FileChangesAdapter implements ConnectorAdapter {
  readonly connectorId = "files.watch";

  async sync(input: ConnectorSyncInput): Promise<ConnectorSyncOutput> {
    const parsed = JSON.parse(input.payload) as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("File-change import must be a JSON array.");
    }
    const drafts: ConnectorSignalDraft[] = [];
    for (const raw of parsed.slice(0, 500) as FileChangeEntry[]) {
      if (typeof raw !== "object" || raw === null) {
        continue;
      }
      const path = typeof raw.path === "string" ? raw.path : "";
      if (path.length === 0) {
        continue;
      }
      const change = typeof raw.change === "string" ? raw.change : "modified";
      const name = path.split(/[/\\]/u).pop() ?? path;
      drafts.push({
        kind: "file-changed",
        at: input.now,
        title: `${name} ${change}`,
        summary: `A file relevant to a permitted folder changed: ${path}.`,
        dedupeKey: `file:${path}:${change}`,
        provenance: {
          kind: "file",
          id: path,
          label: name,
          uri: path,
          observedAt: typeof raw.modifiedAt === "string" ? raw.modifiedAt : input.now,
        },
        metadata: { change, root: typeof raw.root === "string" ? raw.root : input.consentScope },
      });
    }
    return { drafts };
  }
}
