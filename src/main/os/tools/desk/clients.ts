/**
 * SelfImpulse OS — tools/desk/clients
 *
 * The client cluster — `clients` table. Each client OWNS a memory
 * compartment (`compartment` = its own `cli_…` id) and notes are sealed
 * (`notesEnc`). `client_notes_read` opens the relationship notes in-space;
 * `client_notes_update` appends/replaces them (seed row, level `notify`);
 * `client_terms_update` edits the commercial terms; `client_compartment_new`
 * opens a new client with its own sealed compartment.
 */

import { newId } from "@/main/os/kernel/ids";
import type { Client, ClientStatus } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zCurrency, zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk, openDesk, pickStr, sealDesk } from "./support";

const CLIENT_STATUSES = ["active", "paused", "archived"] as const satisfies readonly ClientStatus[];

/** Resolve a client by id, then by exact/substring match on name or contact. */
async function resolveClient(
  tctx: ToolContext,
  opts: { clientId?: string; client?: string | null }
): Promise<Client | null> {
  const clients = tctx.store.table<Client>("clients");
  if (opts.clientId !== undefined) {
    const row = await clients.get(opts.clientId);
    return row !== null && row.space === "desk" ? row : null;
  }
  const query = opts.client;
  if (query === null || query === undefined || query.trim() === "") return null;
  const q = query.trim().toLowerCase();
  const rows = await clients.find({ where: { space: "desk" } });
  const exact = rows.find(
    (row) =>
      row.name.toLowerCase() === q ||
      row.contact.email?.toLowerCase() === q ||
      row.contact.name?.toLowerCase() === q
  );
  if (exact !== undefined) return exact;
  const partial = rows.find(
    (row) =>
      row.name.toLowerCase().includes(q) ||
      row.contact.name?.toLowerCase().includes(q) === true ||
      row.contact.email?.toLowerCase().includes(q) === true
  );
  return partial ?? null;
}

/* ---------------------------------------------------------------- */
/* client_notes_read                                                  */
/* ---------------------------------------------------------------- */

const ClientNotesReadInput = z
  .object({
    /** Client name (planner spelling: a person or account name). */
    client: z.string().nullable().optional(),
    clientId: zId.optional(),
  })
  .passthrough();
type ClientNotesReadArgs = z.infer<typeof ClientNotesReadInput>;

/**
 * `client_notes_read` — open one client's sealed relationship notes plus
 * preferences and commercial terms, so the agent works the account with its
 * context. Level `free` (read-only, in-space).
 */
const clientNotesRead: ToolDef<ClientNotesReadArgs> = {
  name: "client_notes_read",
  title: "Client notes read",
  description: "Read a client's sealed notes, preferences and terms by name or id.",
  space: "desk",
  level: "free",
  reversible: true,
  input: ClientNotesReadInput,
  preview: (args) => ({
    headline: `Read the account notes for ${args.client ?? args.clientId ?? "the client"}`,
    recipient: null,
    amountOrCount: "1 client",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("client_notes_read", async () => {
      const client = await resolveClient(tctx, { clientId: args.clientId, client: args.client ?? null });
      if (client === null) {
        return errDesk("not_found", "no client matched — open one with client_compartment_new first", {
          tool: "client_notes_read",
        });
      }
      const notes = openDesk(client.notesEnc);
      return okDesk(`client notes for '${client.name}' (compartment ${client.compartment})`, {
        clientId: client.id,
        name: client.name,
        compartment: client.compartment,
        status: client.status,
        notes,
        preferences: client.preferences,
        terms: client.terms,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* client_notes_update (seed name)                                    */
/* ---------------------------------------------------------------- */

const ClientNotesUpdateInput = z
  .object({
    clientId: zId.optional(),
    client: z.string().min(1).optional(),
    notes: z.string().min(1),
    /** Append to the existing notes (default) or replace them. */
    append: z.boolean().optional(),
  })
  .passthrough();
type ClientNotesUpdateArgs = z.infer<typeof ClientNotesUpdateInput>;

/**
 * `client_notes_update` — append (or replace) a client's sealed notes. The
 * merged body is re-sealed; the old envelope is gone but the audit trail of
 * the write carries only ids. Level `notify` (seed).
 */
const clientNotesUpdate: ToolDef<ClientNotesUpdateArgs> = {
  name: "client_notes_update",
  title: "Client notes update",
  description: "Append (default) or replace a client's sealed relationship notes.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: ClientNotesUpdateInput,
  preview: (args) => ({
    headline: `Update account notes for ${args.client ?? args.clientId ?? "the client"}`,
    recipient: null,
    amountOrCount: "1 note",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("client_notes_update", async () => {
      const clients = tctx.store.table<Client>("clients");
      const client = await resolveClient(tctx, { clientId: args.clientId, client: args.client ?? null });
      if (client === null) {
        return errDesk("not_found", "no client matched — open one with client_compartment_new first", {
          tool: "client_notes_update",
        });
      }
      const previous = openDesk(client.notesEnc);
      const merged = (args.append ?? true) ? `${previous}\n${args.notes}`.trim() : args.notes;
      const updated: Client = {
        ...client,
        notesEnc: sealDesk(merged),
        updatedAt: deskNow(),
      };
      await clients.put(updated);
      return okDesk(`notes updated for client '${updated.name}' (${merged.length} chars sealed)`, {
        clientId: updated.id,
        compartment: updated.compartment,
        appended: args.append ?? true,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* client_terms_update                                                */
/* ---------------------------------------------------------------- */

const ClientTermsUpdateInput = z
  .object({
    clientId: zId.optional(),
    client: z.string().min(1).optional(),
    paymentDays: z.number().int().min(0).max(365).nullable().optional(),
    rateCurrency: zCurrency.nullable().optional(),
    rateValue: z.number().min(0).nullable().optional(),
    termsNote: z.string().min(1).nullable().optional(),
  })
  .passthrough();
type ClientTermsUpdateArgs = z.infer<typeof ClientTermsUpdateInput>;

/**
 * `client_terms_update` — edit the commercial terms (payment days, rate) of a
 * client; only the provided fields move. Level `notify`.
 */
const clientTermsUpdate: ToolDef<ClientTermsUpdateArgs> = {
  name: "client_terms_update",
  title: "Client terms update",
  description: "Update a client's commercial terms: payment days, rate currency/value, terms note.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: ClientTermsUpdateInput,
  preview: (args) => ({
    headline: `Update terms for ${args.client ?? args.clientId ?? "the client"} (${args.rateValue ?? "?"} ${args.rateCurrency ?? ""})`,
    recipient: null,
    amountOrCount: "1 terms record",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("client_terms_update", async () => {
      const clients = tctx.store.table<Client>("clients");
      const client = await resolveClient(tctx, { clientId: args.clientId, client: args.client ?? null });
      if (client === null) {
        return errDesk("not_found", "no client matched — open one with client_compartment_new first", {
          tool: "client_terms_update",
        });
      }
      const updated: Client = {
        ...client,
        terms: {
          paymentDays: args.paymentDays !== undefined ? args.paymentDays : client.terms.paymentDays,
          rateCurrency: args.rateCurrency !== undefined ? args.rateCurrency : client.terms.rateCurrency,
          rateValue: args.rateValue !== undefined ? args.rateValue : client.terms.rateValue,
          notes: args.termsNote !== undefined ? args.termsNote : client.terms.notes,
        },
        updatedAt: deskNow(),
      };
      await clients.put(updated);
      const rate = `${updated.terms.rateValue ?? "?"} ${updated.terms.rateCurrency ?? ""}`.trim();
      return okDesk(`terms updated for '${updated.name}': rate ${rate}, net ${updated.terms.paymentDays ?? "?"} days`, {
        clientId: updated.id,
        terms: updated.terms,
      });
    }),
};

/* ---------------------------------------------------------------- */
/* client_compartment_new                                             */
/* ---------------------------------------------------------------- */

const ClientCompartmentNewInput = z
  .object({
    name: z.string().min(1),
    contactName: z.string().min(1).nullable().optional(),
    contactEmail: z.email().nullable().optional(),
    contactPhone: z.string().min(1).nullable().optional(),
    timezone: z.string().min(1).nullable().optional(),
    status: z.enum(CLIENT_STATUSES).optional(),
    paymentDays: z.number().int().min(0).max(365).nullable().optional(),
    rateCurrency: zCurrency.nullable().optional(),
    rateValue: z.number().min(0).nullable().optional(),
    notes: z.string().min(1).optional(),
    preferences: z.array(z.string().min(1)).optional(),
  })
  .passthrough();
type ClientCompartmentNewArgs = z.infer<typeof ClientCompartmentNewInput>;

/**
 * `client_compartment_new` — open a new client, which by construction gets
 * its own memory compartment (the client id) and sealed notes. Cross-client
 * bleed is structurally impossible: compartments never overlap. Level `notify`.
 */
const clientCompartmentNew: ToolDef<ClientCompartmentNewArgs> = {
  name: "client_compartment_new",
  title: "Client compartment new",
  description: "Open a new client with its own memory compartment, contact and sealed notes.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: ClientCompartmentNewInput,
  preview: (args) => ({
    headline: `Open client '${args.name}' with its own sealed compartment`,
    recipient: args.contactEmail ?? null,
    amountOrCount: "1 compartment",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("client_compartment_new", async () => {
      const clients = tctx.store.table<Client>("clients");
      const id = newId.clientId();
      const now = deskNow();
      const client: Client = {
        id,
        userId: tctx.ctx.userId,
        space: "desk",
        name: args.name,
        contact: {
          name: args.contactName ?? null,
          email: args.contactEmail ?? null,
          phone: args.contactPhone ?? null,
        },
        timezone: args.timezone ?? null,
        status: args.status ?? "active",
        terms: {
          paymentDays: args.paymentDays ?? null,
          rateCurrency: args.rateCurrency ?? null,
          rateValue: args.rateValue ?? null,
          notes: null,
        },
        preferences: args.preferences ?? [],
        compartment: id,
        notesEnc: sealDesk(args.notes ?? `Compartment opened for ${args.name}.`),
        createdAt: now,
        updatedAt: now,
      };
      await clients.put(client);
      return okDesk(`client '${client.name}' opened with compartment ${client.compartment}`, {
        clientId: client.id,
        compartment: client.compartment,
        status: client.status,
      });
    }),
};

/** The clients cluster. */
export const CLIENTS_TOOLS: readonly ToolDef[] = [
  clientNotesRead,
  clientNotesUpdate,
  clientTermsUpdate,
  clientCompartmentNew,
];
