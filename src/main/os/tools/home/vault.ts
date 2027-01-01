/**
 * SelfImpulse OS — tools/home/vault
 *
 * The document vault: vault_doc_put (seed row: notify), vault_doc_search
 * (supplement: free) and vault_expiry_scan (free). The vault keeps metadata
 * rows here and sealed bytes in the shared `files` table (a `fileRef` points
 * at them); titles and tags stay plain because they are what the user typed
 * as labels — the document CONTENT itself only ever lives inside the sealed
 * file bytes.
 */

import { z } from "zod";
import { newId } from "@/main/os/kernel/ids";
import { zVaultDocKind, type VaultDoc } from "@/main/os/schemas/home";
import { zId, zIso } from "@/main/os/schemas/zod";
import type { ToolDef } from "@/main/os/tools/types";
import { guarded, nowIso, previewOf, plusDays, vaultOf, writeAudit } from "./support";

/* ---------------------------------------------------------------- */
/* vault_doc_put                                                     */
/* ---------------------------------------------------------------- */

/** Input accepted by vault_doc_put. */
const vaultPutInput = z
  .object({
    kind: zVaultDocKind.optional(),
    title: z.string().min(1).max(300),
    expiresAt: zIso.nullish(),
    tags: z.array(z.string().min(1)).optional(),
    mime: z.string().min(1).max(200).optional(),
    sizeBytes: z.number().int().min(0).nullish(),
    /** FileRecord id of the already-stored sealed bytes, when uploaded. */
    fileRef: zId.optional(),
  })
  .passthrough();

/** Args type for vault_doc_put. */
export type VaultPutArgs = z.infer<typeof vaultPutInput>;

/**
 * vault_doc_put — file a document into the vault: metadata row here, sealed
 * bytes in `files` via `fileRef`. Expiry dates feed vault_expiry_scan so a
 * passport can never quietly lapse.
 */
export const vaultDocPut: ToolDef<VaultPutArgs> = {
  name: "vault_doc_put",
  title: "File a document in the vault",
  description:
    "Store a document (ID, insurance, receipt, warranty…) in the private vault with optional expiry " +
    "and tags, so renewal alerts have something to watch.",
  space: "home",
  level: "notify",
  reversible: true,
  input: vaultPutInput,
  preview(args) {
    return previewOf(`File "${args.title}" in your vault`, {
      amountOrCount: args.expiresAt ? `expires ${args.expiresAt.slice(0, 10)}` : null,
      dataDestination: "vault (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const doc: VaultDoc = {
        id: newId.vaultDocId(),
        userId: tctx.ctx.userId,
        space: "home",
        kind: args.kind ?? "other",
        title: args.title,
        expiresAt: args.expiresAt ?? null,
        fileRef: args.fileRef ?? null,
        mime: args.mime ?? null,
        sizeBytes: args.sizeBytes ?? null,
        tags: args.tags ?? [],
        createdAt: nowIso(),
      };
      await vaultOf(tctx.store).put(doc);
      await writeAudit(tctx, "vault.doc_put", doc.id);
      return {
        ok: true,
        summary: `"${doc.title}" filed in the vault${doc.expiresAt ? ` — expires ${doc.expiresAt.slice(0, 10)}` : ""}`,
        data: { docId: doc.id, title: doc.title, kind: doc.kind, expiresAt: doc.expiresAt, tags: doc.tags },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* vault_doc_search                                                   */
/* ---------------------------------------------------------------- */

/** Input accepted by vault_doc_search. */
const vaultSearchInput = z
  .object({
    query: z.string().min(1).max(200).optional(),
    kind: zVaultDocKind.optional(),
    tag: z.string().min(1).max(60).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .passthrough();

/** Args type for vault_doc_search. */
export type VaultSearchArgs = z.infer<typeof vaultSearchInput>;

/** vault_doc_search — find vault documents by title/tag/kind match. */
export const vaultDocSearch: ToolDef<VaultSearchArgs> = {
  name: "vault_doc_search",
  title: "Search the vault",
  description: "Find documents in the vault by title, tag or kind — search never leaves this space.",
  space: "home",
  level: "free",
  reversible: true,
  input: vaultSearchInput,
  preview(args) {
    return previewOf(`Search your vault${args.query ? ` for "${args.query}"` : ""}`, {
      dataDestination: "vault (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const all = await vaultOf(tctx.store).find({ orderBy: { field: "createdAt", order: "desc" }, limit: 500 });
      const queryLower = args.query?.toLowerCase();
      const hits = all
        .filter((doc) => (args.kind ? doc.kind === args.kind : true))
        .filter((doc) => (args.tag ? doc.tags.includes(args.tag) : true))
        .filter((doc) =>
          queryLower
            ? doc.title.toLowerCase().includes(queryLower) ||
              doc.tags.some((tag) => tag.toLowerCase().includes(queryLower as string))
            : true,
        )
        .slice(0, args.limit ?? 20);
      return {
        ok: true,
        summary: `${hits.length} vault document${hits.length === 1 ? "" : "s"} match`,
        data: {
          docs: hits.map((doc) => ({
            id: doc.id,
            title: doc.title,
            kind: doc.kind,
            expiresAt: doc.expiresAt,
            tags: doc.tags,
            fileRef: doc.fileRef,
          })),
          count: hits.length,
        },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* vault_expiry_scan                                                 */
/* ---------------------------------------------------------------- */

/** Input accepted by vault_expiry_scan. */
const vaultExpiryInput = z
  .object({
    /** Expiry horizon in days (default 60). */
    withinDays: z.number().int().min(1).max(365).optional(),
  })
  .passthrough();

/** Args type for vault_expiry_scan. */
export type VaultExpiryArgs = z.infer<typeof vaultExpiryInput>;

/**
 * vault_expiry_scan — the renewal watch: every vault doc whose expiresAt
 * falls inside the horizon (already-expired ones included and flagged
 * louder). What the daily brief and the proactivity rules feed on.
 */
export const vaultExpiryScan: ToolDef<VaultExpiryArgs> = {
  name: "vault_expiry_scan",
  title: "Scan the vault for expiries",
  description:
    "Scan vault documents for ones expiring soon (default 60 days) — passports, insurance, warranties " +
    "— including any that already lapsed.",
  space: "home",
  level: "free",
  reversible: true,
  input: vaultExpiryInput,
  preview(args) {
    return previewOf(`Scan the vault for documents expiring within ${args.withinDays ?? 60} days`, {
      dataDestination: "vault (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const withinDays = args.withinDays ?? 60;
      const horizon = plusDays(nowIso(), withinDays);
      const all = await vaultOf(tctx.store).find({ orderBy: { field: "createdAt", order: "desc" }, limit: 500 });
      const expiring = all
        .filter((doc) => doc.expiresAt !== null)
        .filter((doc) => (doc.expiresAt as string) <= horizon)
        .map((doc) => {
          const expiresAt = doc.expiresAt as string;
          const daysLeft = Math.floor((Date.parse(expiresAt) - Date.now()) / 86_400_000);
          return {
            id: doc.id,
            title: doc.title,
            kind: doc.kind,
            expiresAt,
            daysLeft,
            lapsed: daysLeft < 0,
          };
        })
        .sort((a, b) => a.daysLeft - b.daysLeft);
      const soonest = expiring[0];
      return {
        ok: true,
        summary:
          expiring.length === 0
            ? `Nothing in the vault expires within ${withinDays} days.`
            : `${expiring.length} document${expiring.length === 1 ? "" : "s"} expire within ${withinDays} days — soonest: ` +
              `"${soonest.title}" in ${Math.max(soonest.daysLeft, 0)} day${soonest.daysLeft === 1 ? "" : "s"}`,
        data: { expiring, count: expiring.length, withinDays, scanned: all.length },
      };
    });
  },
};

/** All vault-domain tools (see tools/home/index.ts for the barrel). */
export const VAULT_TOOLS: readonly ToolDef[] = [vaultDocPut, vaultDocSearch, vaultExpiryScan];
