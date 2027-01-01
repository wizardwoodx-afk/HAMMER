/**
 * SelfImpulse OS — tools/desk/invoices
 *
 * The invoice cluster — `invoices` table. The product law: the agent
 * DRAFTS, the user sends. `invoice_draft` builds 2–3 billable lines from the
 * client's stored terms (rate from the client record), computes the total
 * with real money math and parks it at status `awaiting_user`;
 * `invoice_mark_sent` flips the record to `sent` and says in its summary
 * that the USER still sends it from their own mail client when no connector
 * session is live; `invoice_unpaid_list` chases what is outstanding.
 */

import { isoPlusDays } from "@/main/os/kernel/clock";
import { newId } from "@/main/os/kernel/ids";
import type { Client, Invoice, InvoiceLine } from "@/main/os/schemas/desk";
import { z } from "zod";
import { zCurrency, zId } from "@/main/os/schemas/zod";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { deskNow, errDesk, guardedRun, okDesk, round2 } from "./support";
import { callDeskConnector } from "./external";

/** Find a client by id or by name/contact substring (see clients cluster). */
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
    (row) => row.name.toLowerCase() === q || row.contact.email?.toLowerCase() === q || row.contact.name?.toLowerCase() === q
  );
  if (exact !== undefined) return exact;
  return (
    rows.find(
      (row) =>
        row.name.toLowerCase().includes(q) ||
        row.contact.name?.toLowerCase().includes(q) === true ||
        row.contact.email?.toLowerCase().includes(q) === true
    ) ?? null
  );
}

/* ---------------------------------------------------------------- */
/* invoice_draft                                                      */
/* ---------------------------------------------------------------- */

const InvoiceDraftInput = z
  .object({
    clientId: zId.optional(),
    /** Client name (planner spelling). */
    client: z.string().nullable().optional(),
    amount: z.number().min(0).nullable().optional(),
    currency: zCurrency.optional(),
    period: z.string().min(1).optional(),
    note: z.string().min(1).optional(),
  })
  .passthrough();
type InvoiceDraftArgs = z.infer<typeof InvoiceDraftInput>;

/**
 * `invoice_draft` — draft an invoice from the client's stored terms: 2–3
 * lines, rate from the client record, totals computed with round-2 money
 * math, status `awaiting_user` (the user sends it). When an explicit amount
 * is given the lines split 70/30 to sum EXACTLY that amount. Level `notify`
 * (seed).
 */
const invoiceDraft: ToolDef<InvoiceDraftArgs> = {
  name: "invoice_draft",
  title: "Invoice draft",
  description:
    "Draft an invoice with 2–3 lines from the client's terms; totals genuinely computed; " +
    "status awaiting_user — the user sends it.",
  space: "desk",
  level: "notify",
  reversible: true,
  input: InvoiceDraftInput,
  preview: (args) => ({
    headline: `Draft an invoice for ${args.client ?? args.clientId ?? "the client"}${args.amount != null ? ` — ${args.amount} ${args.currency ?? ""}` : ""}`,
    recipient: args.client ?? null,
    amountOrCount: args.amount != null ? `${args.amount} ${args.currency ?? ""}` : "2–3 lines",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("invoice_draft", async () => {
      const invoices = tctx.store.table<Invoice>("invoices");
      const client = await resolveClient(tctx, { clientId: args.clientId, client: args.client ?? null });
      if (client === null) {
        return errDesk("not_found", "no client matched for the invoice — open one with client_compartment_new first", {
          tool: "invoice_draft",
        });
      }

      const rate = client.terms.rateValue ?? 95;
      const currency = client.terms.rateCurrency ?? args.currency ?? "EUR";
      const periodLabel = (args.period ?? "last month").replace(/_/g, " ");
      const paymentDays = client.terms.paymentDays ?? 14;
      const now = deskNow();
      const year = now.slice(0, 4);
      const existing = await invoices.count({ space: "desk" });
      const number = `INV-${year}-${String(existing + 1).padStart(3, "0")}`;

      let lines: InvoiceLine[];
      let assumption: string;
      if (args.amount != null && args.amount > 0) {
        // Split the stated amount 70/30 so the lines sum EXACTLY to it.
        const primary = round2(args.amount * 0.7);
        const balance = round2(args.amount - primary);
        lines = [
          { label: `Professional services — ${periodLabel}`, qty: 1, unit: "engagement", unitPrice: { currency, value: primary } },
          { label: "Balance line — scope adjustment", qty: 1, unit: "lot", unitPrice: { currency, value: balance } },
        ];
        assumption = "assumed the stated amount is correct — verify before sending";
      } else {
        lines = [
          { label: `Advisory retainer — ${periodLabel}`, qty: 1, unit: "month", unitPrice: { currency, value: rate } },
          { label: "Project support hours", qty: 8, unit: "hour", unitPrice: { currency, value: round2(rate * 0.75) } },
        ];
        assumption = `assumed the client rate (${rate} ${currency}) and 8 support hours`;
      }
      const total = round2(lines.reduce((sum, line) => sum + line.qty * line.unitPrice.value, 0));

      const invoice: Invoice = {
        id: newId.invoiceId(),
        userId: tctx.ctx.userId,
        space: "desk",
        clientId: client.id,
        number,
        lines,
        total: { currency, value: total },
        issuedAt: now,
        dueAt: isoPlusDays(now, paymentDays),
        status: "awaiting_user",
        paidAt: null,
        remindersSent: 0,
        createdAt: now,
      };
      await invoices.put(invoice);
      return okDesk(
        `invoice ${number} drafted for ${client.name} — ${currency} ${total} (awaiting user send; ${assumption})`,
        {
          invoiceId: invoice.id,
          invoiceNumber: number,
          amount: total,
          currency,
          clientId: client.id,
          lines: lines.length,
          status: invoice.status,
        },
        ["invoice drafted at awaiting_user — sending is invoice_mark_sent (confirm level)"]
      );
    }),
};

/* ---------------------------------------------------------------- */
/* invoice_mark_sent (seed: confirm, external)                        */
/* ---------------------------------------------------------------- */

const InvoiceMarkSentInput = z
  .object({
    invoiceId: zId.optional(),
    invoiceNumber: z.string().min(1).nullable().optional(),
    sentAt: z.string().min(1).nullable().optional(),
  })
  .passthrough();
type InvoiceMarkSentArgs = z.infer<typeof InvoiceMarkSentInput>;

/**
 * `invoice_mark_sent` — flip an invoice to `sent`. Level `confirm` (seed),
 * external, irreversible. When a connector session is installed the hook
 * handles the actual send; without one the LOCAL record is marked sent and
 * the summary says the user still sends it from their own mail client.
 */
const invoiceMarkSent: ToolDef<InvoiceMarkSentArgs> = {
  name: "invoice_mark_sent",
  title: "Invoice mark sent",
  description:
    "Mark an invoice sent (by id or number). With no mail connector session this only " +
    "updates the local record — the user still sends it from their own mail client.",
  space: "desk",
  level: "confirm",
  reversible: false,
  externalSideEffect: true,
  input: InvoiceMarkSentInput,
  preview: (args) => ({
    headline: `Mark invoice ${args.invoiceNumber ?? args.invoiceId ?? ""} as sent`,
    recipient: null,
    amountOrCount: "1 invoice",
    reversible: false,
    dataDestination: "mail connector (when connected)",
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("invoice_mark_sent", async () => {
      const invoices = tctx.store.table<Invoice>("invoices");
      let invoice: Invoice | null = null;
      if (args.invoiceId !== undefined) {
        const row = await invoices.get(args.invoiceId);
        invoice = row !== null && row.space === "desk" ? row : null;
      } else if (args.invoiceNumber != null && args.invoiceNumber.trim() !== "") {
        const rows = await invoices.find({ where: { number: args.invoiceNumber, space: "desk" } });
        invoice = rows[0] ?? null;
      }
      if (invoice === null) {
        return errDesk("not_found", "invoice not found (no id/number match)", { tool: "invoice_mark_sent" });
      }
      if (invoice.status === "paid") {
        return errDesk("conflict", `invoice ${invoice.number} is already paid`, { tool: "invoice_mark_sent" });
      }

      // The connector seam: a live session may deliver it for real.
      const viaConnector = callDeskConnector("invoice_mark_sent", invoice);
      if (viaConnector !== null && viaConnector.ok === false) return viaConnector;

      const updated: Invoice = { ...invoice, status: "sent" };
      await invoices.put(updated);
      const total = `${updated.total.currency} ${updated.total.value}`;
      return okDesk(
        `invoice ${updated.number} (${total}) marked sent${viaConnector !== null ? " via the connector" : " — you still send it from your own mail client (no connector session)"}`,
        {
          invoiceId: updated.id,
          invoiceNumber: updated.number,
          status: "sent",
          total: updated.total,
          deliveredByConnector: viaConnector !== null,
        }
      );
    }),
};

/* ---------------------------------------------------------------- */
/* invoice_unpaid_list                                                */
/* ---------------------------------------------------------------- */

const InvoiceUnpaidListInput = z
  .object({
    limit: z.number().int().min(1).max(200).optional(),
    includeDrafts: z.boolean().optional(),
  })
  .passthrough();
type InvoiceUnpaidListArgs = z.infer<typeof InvoiceUnpaidListInput>;

/**
 * `invoice_unpaid_list` — the outstanding ledger: awaiting_user, sent and
 * overdue invoices with the outstanding money total (real sum). Level `free`.
 */
const invoiceUnpaidList: ToolDef<InvoiceUnpaidListArgs> = {
  name: "invoice_unpaid_list",
  title: "Invoice unpaid list",
  description: "List unpaid invoices (awaiting_user / sent / overdue) with the outstanding total.",
  space: "desk",
  level: "free",
  reversible: true,
  input: InvoiceUnpaidListInput,
  preview: (args) => ({
    headline: `List unpaid invoices${args.includeDrafts ? " (drafts included)" : ""}`,
    recipient: null,
    amountOrCount: "unpaid invoices",
    reversible: true,
    dataDestination: null,
  }),
  run: (args, tctx: ToolContext): Promise<ToolResult> =>
    guardedRun("invoice_unpaid_list", async () => {
      const invoices = tctx.store.table<Invoice>("invoices");
      const rows = await invoices.find({
        where: { space: "desk" },
        orderBy: { field: "issuedAt", order: "desc" },
        limit: args.limit ?? 100,
      });
      const unpaid = rows.filter((row) =>
        row.status === "sent" || row.status === "overdue" || (row.status === "awaiting_user" && (args.includeDrafts ?? true))
      );
      const outstanding = round2(unpaid.reduce((sum, row) => sum + row.total.value, 0));
      const overdue = unpaid.filter((row) => row.status === "overdue").length;
      const currencies = [...new Set(unpaid.map((row) => row.total.currency))];
      return okDesk(
        `${unpaid.length} invoices unpaid (${overdue} overdue, ~${currencies.join("/")} ${outstanding} outstanding)`,
        {
          count: unpaid.length,
          overdue,
          outstanding,
          currencies,
          invoices: unpaid.map((row) => ({
            id: row.id,
            number: row.number,
            clientId: row.clientId,
            status: row.status,
            dueAt: row.dueAt,
            total: row.total,
          })),
        }
      );
    }),
};

/** The invoices cluster. */
export const INVOICES_TOOLS: readonly ToolDef[] = [invoiceDraft, invoiceMarkSent, invoiceUnpaidList];
