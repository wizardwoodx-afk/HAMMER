/**
 * SelfImpulse OS — tools/desk/documents
 *
 * The document cluster: versioned work documents in the `documents` table.
 * Version history is APPEND-ONLY — a new version is pushed, never rewritten,
 * and the previous snapshots stay sealed in `versions[].textEnc`. The current
 * body lives in `currentEnc` (sealed); `document_read_current`/`document_list`
 * are read-only; `document_status_set` moves draft → in_review → delivered.
 */

import { newId } from "@/main/os/kernel/ids";
import type { Document, DocumentKind, DocumentStatus, DocumentVersion } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk, openDesk, pickStr, sealDesk } from "./support";

const DOCUMENT_KINDS = ["proposal", "report", "contract_draft", "memo", "sow"] as const satisfies readonly DocumentKind[];
const DOCUMENT_STATUSES = ["draft", "in_review", "delivered"] as const satisfies readonly DocumentStatus[];

/** Resolve a document by docId first, then by exact title match. */
async function findDocument(
  tctx: ToolContext,
  opts: { docId?: string; title?: string | null }
): Promise<Document | null> {
  const documents = tctx.store.table<Document>("documents");
  if (opts.docId !== undefined) {
    const row = await documents.get(opts.docId);
    return row !== null && row.space === "desk" ? row : null;
  }
  if (opts.title !== null && opts.title !== undefined && opts.title !== "") {
    const rows = await documents.find({ where: { title: opts.title, space: "desk" } });
    return rows[0] ?? null;
  }
  return null;
}

/* ---------------------------------------------------------------- */
/* document_create_version                                           */
/* ---------------------------------------------------------------- */

const DocumentCreateVersionInput = z
  .object({
    title: z.string().min(1),
    kind: z.enum(DOCUMENT_KINDS).optional(),
    projectId: zId.optional(),
    clientId: zId.optional(),
    /** Draft body text (canonical spelling). */
    draft: z.string().optional(),
    /** Planner spelling for the draft body. */
    body: z.string().optional(),
    /** Planner spelling for the change note. */
    changeSummary: z.string().optional(),
    changeNote: z.string().optional(),
    /** Existing document id — when set, a version is appended. */
    docId: zId.optional(),
  })
  .passthrough();
type DocumentCreateVersionArgs = z.infer<typeof DocumentCreateVersionInput>;

/**
 * `document_create_version` — create a document with its first sealed version,
 * or append the next version to an existing one (title match or docId). Old
 * versions are preserved verbatim; only `currentEnc` moves to the new body.
 * Level `notify` (seed).
 */
const documentCreateVersion: ToolDef<DocumentCreateVersionArgs> = {
  name: "document_create_version",
  title: "Document create version",
  description:
    "Create a document (first version) or append the next version to an existing one. " +
    "Version history is append-only; the current body is sealed in currentEnc.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: DocumentCreateVersionInput,
  preview: (args) => ({
    headline: `Draft a new version of '${args.title}'`,
    recipient: null,
    amountOrCount: "1 document version",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("document_create_version", async () => {
      const documents = tctx.store.table<Document>("documents");
      const now = deskNow();
      const body = args.draft ?? args.body ?? "";
      const changeNote = pickStr(args, "changeNote", "changeSummary");
      const existing = await findDocument(tctx, { docId: args.docId, title: args.title });

      if (existing !== null) {
        const previousCount = existing.versions.length;
        const version: DocumentVersion = {
          label: `v${previousCount + 1}`,
          at: now,
          textEnc: sealDesk(body),
          changeNote,
        };
        const updated: Document = {
          ...existing,
          projectId: args.projectId ?? existing.projectId,
          clientId: args.clientId ?? existing.clientId,
          currentEnc: sealDesk(body),
          versions: [...existing.versions, version],
          updatedAt: now,
        };
        await documents.put(updated);
        return okDesk(`document '${existing.title}' now at v${previousCount + 1} (${existing.id})`, {
          docId: existing.id,
          title: existing.title,
          versions: updated.versions.length,
          appended: true,
        });
      }

      const id = newId.documentId();
      const document: Document = {
        id,
        userId: tctx.ctx.userId,
        space: "desk",
        projectId: args.projectId ?? null,
        clientId: args.clientId ?? null,
        kind: args.kind ?? "memo",
        title: args.title,
        currentEnc: sealDesk(body),
        versions: [{ label: "v1", at: now, textEnc: sealDesk(body), changeNote: changeNote ?? "initial draft" }],
        status: "draft",
        createdAt: now,
        updatedAt: now,
      };
      await documents.put(document);
      return okDesk(`document '${document.title}' created at v1 (${id})`, {
        docId: id,
        title: document.title,
        versions: 1,
        appended: false,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* document_read_current                                              */
/* ---------------------------------------------------------------- */

const DocumentReadCurrentInput = z
  .object({
    docId: zId.optional(),
    title: z.string().min(1).optional(),
  })
  .passthrough();
type DocumentReadCurrentArgs = z.infer<typeof DocumentReadCurrentInput>;

/**
 * `document_read_current` — open the current sealed body of one document
 * (in-space read: the agent works on its own deliverable). Level `free`.
 */
const documentReadCurrent: ToolDef<DocumentReadCurrentArgs> = {
  name: "document_read_current",
  title: "Document read current",
  description: "Read the current sealed body of a document by docId or title; returns text, status and version count.",
  space: "desk",
  level: "free",
  reversible: true,
  input: DocumentReadCurrentInput,
  preview: (args) => ({
    headline: `Read the current version of ${args.title ?? args.docId ?? "a document"}`,
    recipient: null,
    amountOrCount: "1 document",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("document_read_current", async () => {
      const document = await findDocument(tctx, { docId: args.docId, title: args.title ?? null });
      if (document === null) {
        return errDesk("not_found", "document not found on the desk (no docId/title match)", {
          tool: "document_read_current",
        });
      }
      const text = openDesk(document.currentEnc);
      return okDesk(`read '${document.title}' (v${document.versions.length}, ${document.status})`, {
        docId: document.id,
        title: document.title,
        kind: document.kind,
        status: document.status,
        versions: document.versions.length,
        text,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* document_list                                                      */
/* ---------------------------------------------------------------- */

const DocumentListInput = z
  .object({
    projectId: zId.optional(),
    clientId: zId.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .passthrough();
type DocumentListArgs = z.infer<typeof DocumentListInput>;

/** `document_list` — the workspace's document index (metadata only). Level `free`. */
const documentList: ToolDef<DocumentListArgs> = {
  name: "document_list",
  title: "Document list",
  description: "List documents (optionally scoped to a project or client) — ids, titles, kinds, statuses, versions.",
  space: "desk",
  level: "free",
  reversible: true,
  input: DocumentListInput,
  preview: (args) => ({
    headline: `List documents${args.projectId !== undefined ? ` for project ${args.projectId}` : ""}`,
    recipient: null,
    amountOrCount: "documents",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("document_list", async () => {
      const documents = tctx.store.table<Document>("documents");
      const where: Record<string, unknown> = { space: "desk" };
      if (args.projectId !== undefined) where.projectId = args.projectId;
      if (args.clientId !== undefined) where.clientId = args.clientId;
      const rows = await documents.find({
        where,
        orderBy: { field: "updatedAt", order: "desc" },
        limit: args.limit ?? 50,
      });
      return okDesk(`${rows.length} documents on the desk`, {
        count: rows.length,
        documents: rows.map((row) => ({
          id: row.id,
          title: row.title,
          kind: row.kind,
          status: row.status,
          versions: row.versions.length,
          updatedAt: row.updatedAt,
        })),
      });
    }),
};

/* ---------------------------------------------------------------- */
/* document_status_set                                                */
/* ---------------------------------------------------------------- */

const DocumentStatusSetInput = z
  .object({
    docId: zId,
    status: z.enum(DOCUMENT_STATUSES),
  })
  .passthrough();
type DocumentStatusSetArgs = z.infer<typeof DocumentStatusSetInput>;

/** `document_status_set` — move a document through draft → in_review → delivered. Level `notify`. */
const documentStatusSet: ToolDef<DocumentStatusSetArgs> = {
  name: "document_status_set",
  title: "Document status set",
  description: "Set a document's review status: draft, in_review or delivered.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: DocumentStatusSetInput,
  preview: (args) => ({
    headline: `Move document ${args.docId} to '${args.status}'`,
    recipient: null,
    amountOrCount: "1 document",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("document_status_set", async () => {
      const documents = tctx.store.table<Document>("documents");
      const document = await documents.get(args.docId);
      if (document === null || document.space !== "desk") {
        return errDesk("not_found", `document '${args.docId}' not found`, { tool: "document_status_set" });
      }
      const updated: Document = { ...document, status: args.status, updatedAt: deskNow() };
      await documents.put(updated);
      return okDesk(`document ${updated.id} (${updated.title}) → ${updated.status}`, {
        docId: updated.id,
        status: updated.status,
      });
    }),
};

/** The documents cluster. */
export const DOCUMENT_TOOLS: readonly ToolDef[] = [
  documentCreateVersion,
  documentReadCurrent,
  documentList,
  documentStatusSet,
];
