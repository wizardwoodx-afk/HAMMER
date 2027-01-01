/**
 * SelfImpulse OS — tools/home/money
 *
 * The money organiser: money_summary_read (seed row: free),
 * money_subscription_list (supplement: free), bill_upcoming_list (free),
 * bill_mark_paid (notify) and payment_initiate (seed row: unlock,
 * irreversible, external).
 *
 * Standing model: Home READS money (summaries, subscriptions, upcoming
 * bills — all free) and NEVER moves it on its own. Recording that a bill
 * was paid (bill_mark_paid, notify) is bookkeeping after the fact;
 * payment_initiate is the only path that would touch a bank, it sits behind
 * unlock, and like trip bookings the RUN IS THE PROPOSAL: the first run
 * stages a pending approval bound to sha256(exact args) and leaves the
 * bill untouched; after the user approves and the same call re-runs, the
 * payment is executed and the bill marked paid.
 */

import { z } from "zod";
import { newId } from "@/main/os/kernel/ids";
import { zCurrency } from "@/main/os/schemas/zod";
import type { Bill, BillMoney } from "@/main/os/schemas/home";
import { zId, zIso } from "@/main/os/schemas/zod";
import type { ToolDef } from "@/main/os/tools/types";
import {
  approvedFor,
  billsOf,
  dueWord,
  guarded,
  moneyText,
  nameMatches,
  nowIso,
  plusDays,
  previewOf,
  stageApproval,
  toolError,
  writeAudit,
} from "./support";

/** Unpaid bill statuses — 'auto' still counts as money on its way out. */
const OPEN_STATUSES: readonly Bill["status"][] = ["upcoming", "overdue", "auto"];

/** Is this bill row still open money? */
function isOpen(bill: Bill): boolean {
  return OPEN_STATUSES.includes(bill.status);
}

/** Half-open month window [start, end) `monthsBack` from now (UTC months). */
function monthWindow(monthsBack: number): { start: string; end: string } {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack + 1, 1));
  return { start: start.toISOString(), end: end.toISOString() };
}

/** Sum bills per currency into a plain record. */
function totalsByCurrency(bills: readonly Bill[]): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const bill of bills) {
    totals[bill.amount.currency] = (totals[bill.amount.currency] ?? 0) + bill.amount.value;
  }
  return totals;
}

/** The currency carrying the biggest total (ties → first by insertion). */
function primaryCurrency(totals: Record<string, number>, fallback: string): string {
  let best: string | null = null;
  let bestValue = -1;
  for (const [currency, value] of Object.entries(totals)) {
    if (value > bestValue) {
      best = currency;
      bestValue = value;
    }
  }
  return best ?? fallback;
}

/** Category filter: keep bills whose name contains any of the categories. */
function byCategories(bills: readonly Bill[], categories: readonly string[]): Bill[] {
  if (categories.length === 0) return [...bills];
  return bills.filter((bill) => categories.some((category) => nameMatches(bill.name, category)));
}

/* ---------------------------------------------------------------- */
/* money_summary_read                                                */
/* ---------------------------------------------------------------- */

/** Input accepted by money_summary_read (mirrors the sim planner's shape). */
const moneySummaryInput = z
  .object({
    period: z.enum(["last_month", "this_month", "upcoming", "all"]).optional(),
    /** Sim planner field: subject filters matched against bill names. */
    categories: z.array(z.string().min(1)).optional(),
  })
  .passthrough();

/** Args type for money_summary_read. */
export type MoneySummaryArgs = z.infer<typeof moneySummaryInput>;

/**
 * money_summary_read — read the money picture from the bills table: paid vs
 * upcoming totals per currency, month-over-month delta for the primary
 * currency, and the open bill list. Read-only, level free.
 */
export const moneySummaryRead: ToolDef<MoneySummaryArgs> = {
  name: "money_summary_read",
  title: "Read the money summary",
  description:
    "Summarise bills: what was paid, what is still due, per currency — with the change versus the month before.",
  space: "home",
  level: "free",
  reversible: true,
  input: moneySummaryInput,
  preview(args) {
    return previewOf(`Read your ${args.period ?? "last_month"} money summary`, {
      dataDestination: "bills (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const period = args.period ?? "last_month";
      const categories = args.categories ?? [];
      const all = await billsOf(tctx.store).all();
      const scoped = byCategories(all, categories);

      if (period === "upcoming") {
        const open = scoped.filter(isOpen);
        const totals = totalsByCurrency(open);
        const currency = primaryCurrency(totals, scoped[0]?.amount.currency ?? "INR");
        const overdue = open.filter((bill) => bill.status === "overdue");
        return {
          ok: true,
          summary:
            `${open.length} bill${open.length === 1 ? "" : "s"} still due` +
            (totals[currency] ? ` — about ${moneyText(totals[currency], currency)}` : "") +
            (overdue.length > 0 ? `, ${overdue.length} overdue` : ""),
          data: {
            period,
            total: totals[currency] ?? 0,
            currency,
            delta: null,
            paidCount: scoped.length - open.length,
            overdueCount: overdue.length,
            totalsByCurrency: totals,
            upcoming: open
              .sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1))
              .map((bill) => ({ id: bill.id, name: bill.name, amount: bill.amount, dueAt: bill.dueAt, status: bill.status })),
          },
        };
      }

      const monthsBack = period === "this_month" ? 0 : 1;
      const window = monthWindow(monthsBack);
      const paid = scoped.filter(
        (bill) => bill.status === "paid" && bill.paidAt !== null && bill.paidAt >= window.start && bill.paidAt < window.end,
      );
      const prevWindow = monthWindow(monthsBack + 1);
      const prevPaid = scoped.filter(
        (bill) =>
          bill.status === "paid" && bill.paidAt !== null && bill.paidAt >= prevWindow.start && bill.paidAt < prevWindow.end,
      );
      const totals = totalsByCurrency(paid);
      const currency = primaryCurrency(totals, scoped[0]?.amount.currency ?? "INR");
      const total = totals[currency] ?? null;
      const prevTotals = totalsByCurrency(prevPaid);
      const delta = total !== null && currency in prevTotals ? total - prevTotals[currency] : null;
      const open = scoped.filter(isOpen);
      const overdue = open.filter((bill) => bill.status === "overdue");

      return {
        ok: true,
        summary:
          total !== null
            ? `${period === "this_month" ? "This month" : "Last month"} you spent ${moneyText(total, currency)} across ${paid.length} bill${paid.length === 1 ? "" : "s"}`
            : `No paid bills recorded for ${period === "this_month" ? "this month" : "last month"} yet`,
        data: {
          period,
          total,
          currency,
          delta,
          paidCount: paid.length,
          overdueCount: overdue.length,
          totalsByCurrency: totals,
          upcoming: open
            .sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1))
            .map((bill) => ({ id: bill.id, name: bill.name, amount: bill.amount, dueAt: bill.dueAt, status: bill.status })),
        },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* money_subscription_list                                           */
/* ---------------------------------------------------------------- */

/** Input accepted by money_subscription_list. */
const subscriptionListInput = z
  .object({
    /** Exclude overdue subscriptions (likely lapsing) when true (default). */
    activeOnly: z.boolean().optional(),
  })
  .passthrough();

/** Args type for money_subscription_list. */
export type SubscriptionListArgs = z.infer<typeof subscriptionListInput>;

/** Monthly-equivalent normalisation for a recurrence. */
function monthlyEquivalent(value: number, recurrence: Bill["recurrence"]): number {
  switch (recurrence) {
    case "monthly":
    case null:
      return value;
    case "quarterly":
      return value / 3;
    case "yearly":
      return value / 12;
    case "once":
      return 0;
  }
}

/**
 * money_subscription_list — the recurring-drain view: every recurring bill
 * with its next due date and a monthly-equivalent cost, plus the total.
 */
export const moneySubscriptionList: ToolDef<SubscriptionListArgs> = {
  name: "money_subscription_list",
  title: "List subscriptions",
  description: "List recurring bills (subscriptions) with next due dates and their monthly-equivalent cost.",
  space: "home",
  level: "free",
  reversible: true,
  input: subscriptionListInput,
  preview() {
    return previewOf("Read your subscription list", { dataDestination: "bills (this space only)" });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const activeOnly = args.activeOnly ?? true;
      const all = await billsOf(tctx.store).all();
      const recurring = all
        .filter((bill) => bill.recurrence !== null)
        .filter((bill) => (activeOnly ? bill.status !== "overdue" : true))
        .sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
      const currency = recurring[0]?.amount.currency ?? "INR";
      const monthly = recurring.reduce((sum, bill) => sum + monthlyEquivalent(bill.amount.value, bill.recurrence), 0);
      return {
        ok: true,
        summary: `${recurring.length} subscription${recurring.length === 1 ? "" : "s"} — about ${moneyText(Math.round(monthly), currency)} a month`,
        data: {
          subscriptions: recurring.map((bill) => ({
            id: bill.id,
            name: bill.name,
            amount: bill.amount,
            recurrence: bill.recurrence,
            nextDueAt: bill.dueAt,
            status: bill.status,
            monthlyEquivalent: Math.round(monthlyEquivalent(bill.amount.value, bill.recurrence) * 100) / 100,
          })),
          monthlyEquivalentTotal: Math.round(monthly * 100) / 100,
          currency,
        },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* bill_upcoming_list                                                */
/* ---------------------------------------------------------------- */

/** Input accepted by bill_upcoming_list. */
const billUpcomingInput = z
  .object({
    withinDays: z.number().int().min(1).max(365).optional(),
    includeOverdue: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .passthrough();

/** Args type for bill_upcoming_list. */
export type BillUpcomingArgs = z.infer<typeof billUpcomingInput>;

/** bill_upcoming_list — open bills due in the window, soonest first. */
export const billUpcomingList: ToolDef<BillUpcomingArgs> = {
  name: "bill_upcoming_list",
  title: "List upcoming bills",
  description: "List the bills due in the next days (overdue ones always included), soonest first.",
  space: "home",
  level: "free",
  reversible: true,
  input: billUpcomingInput,
  preview(args) {
    return previewOf(`Read bills due in the next ${args.withinDays ?? 14} days`, {
      dataDestination: "bills (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const withinDays = args.withinDays ?? 14;
      const includeOverdue = args.includeOverdue ?? true;
      const limit = args.limit ?? 25;
      const horizon = plusDays(nowIso(), withinDays);
      const all = await billsOf(tctx.store).find({ orderBy: { field: "dueAt", order: "asc" }, limit: 500 });
      const due = all
        .filter((bill) => isOpen(bill))
        .filter((bill) => bill.status === "overdue" ? includeOverdue : bill.dueAt <= horizon)
        .slice(0, limit);
      const overdue = due.filter((bill) => bill.status === "overdue");
      return {
        ok: true,
        summary: `${due.length} bill${due.length === 1 ? "" : "s"} due within ${withinDays} days` +
          (overdue.length > 0 ? ` (${overdue.length} overdue)` : ""),
        data: {
          bills: due.map((bill) => ({
            id: bill.id,
            name: bill.name,
            amount: bill.amount,
            dueAt: bill.dueAt,
            due: dueWord(bill.dueAt),
            status: bill.status,
            recurrence: bill.recurrence,
          })),
          count: due.length,
          overdueCount: overdue.length,
        },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* bill_mark_paid                                                    */
/* ---------------------------------------------------------------- */

/** Input accepted by bill_mark_paid. */
const billMarkPaidInput = z
  .object({
    billId: zId.optional(),
    name: z.string().min(1).max(200).optional(),
    paidAt: zIso.optional(),
  })
  .passthrough();

/** Args type for bill_mark_paid. */
export type BillMarkPaidArgs = z.infer<typeof billMarkPaidInput>;

/**
 * bill_mark_paid — bookkeeping after the fact: the user paid a bill
 * somewhere else (app, counter, autopay) and Home records it. This never
 * moves money; payment_initiate is the only path that could.
 */
export const billMarkPaid: ToolDef<BillMarkPaidArgs> = {
  name: "bill_mark_paid",
  title: "Mark a bill paid",
  description: "Record that a bill was paid (by you, elsewhere) — bookkeeping only, no money moves here.",
  space: "home",
  level: "notify",
  reversible: true,
  input: billMarkPaidInput,
  preview(args) {
    return previewOf(`Mark a bill as paid${args.name ? `: ${args.name}` : ""}`, {
      dataDestination: "bills (this space only)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const all = await billsOf(tctx.store).all();
      const bill = args.billId
        ? all.find((row) => row.id === args.billId) ?? null
        : args.name
          ? all.find((row) => nameMatches(row.name, args.name)) ?? null
          : null;
      if (bill === null) {
        return toolError("not_found", "no bill matches that id or name", { tool: "bill_mark_paid" });
      }
      const paidAt = args.paidAt ?? nowIso();
      const updated = await billsOf(tctx.store).update(bill.id, (row) => ({ ...row, status: "paid", paidAt }));
      await writeAudit(tctx, "bill.mark_paid", bill.id);
      return {
        ok: true,
        summary: `${bill.name} marked paid — ${moneyText(bill.amount.value, bill.amount.currency)}`,
        data: { billId: bill.id, name: bill.name, status: "paid", paidAt, updated: updated !== null },
      };
    });
  },
};

/* ---------------------------------------------------------------- */
/* payment_initiate                                                  */
/* ---------------------------------------------------------------- */

/** Input accepted by payment_initiate. */
const paymentInput = z
  .object({
    billId: zId.optional(),
    name: z.string().min(1).max(200).optional(),
    amount: z.object({ currency: zCurrency, value: z.number().min(0) }).nullish(),
    payee: z.string().min(1).max(200).optional(),
    note: z.string().max(2000).optional(),
  })
  .passthrough();

/** Args type for payment_initiate. */
export type PaymentArgs = z.infer<typeof paymentInput>;

/**
 * payment_initiate — the only money-moving path, behind unlock. The run is
 * the proposal: it stages a pending approval bound to sha256(exact args) and
 * touches nothing else; once approved, the same call executes — the bill is
 * marked paid and the execution lands content-blind in the audit log. The
 * bank connector performs the actual transfer after the unlock decision.
 */
export const paymentInitiate: ToolDef<PaymentArgs> = {
  name: "payment_initiate",
  title: "Pay a bill",
  description:
    "Pay a bill from the connected bank — staged as an approval request first; nothing is paid until " +
    "you unlock and approve it. Records the payment content-blind afterwards.",
  space: "home",
  level: "unlock",
  reversible: false,
  externalSideEffect: true,
  input: paymentInput,
  preview(args) {
    const amount = args.amount ? moneyText(args.amount.value, args.amount.currency) : null;
    const name = args.name ?? "a bill";
    return previewOf(`Pay ${name}`, {
      recipient: args.payee ?? null,
      amountOrCount: amount ?? "the bill's amount",
      reversible: false,
      dataDestination: "bank payment (external, after your unlock)",
    });
  },
  async run(args, tctx) {
    return guarded(async () => {
      const all = await billsOf(tctx.store).all();
      let bill = args.billId
        ? all.find((row) => row.id === args.billId) ?? null
        : args.name
          ? all.find((row) => nameMatches(row.name, args.name)) ?? null
          : null;

      // One-off bill nobody tracked yet: create the bookkeeping row first.
      if (bill === null && args.name && args.amount) {
        const amount: BillMoney = { currency: args.amount.currency, value: args.amount.value };
        bill = {
          id: newId.billId(),
          userId: tctx.ctx.userId,
          space: "home",
          name: args.name,
          amount,
          dueAt: nowIso(),
          status: "upcoming",
          recurrence: null,
          paidAt: null,
          source: "manual",
          createdAt: nowIso(),
        };
        await billsOf(tctx.store).put(bill);
      }
      if (bill === null) {
        return toolError("not_found", "no bill matches — give a name and amount for a one-off payment", {
          tool: "payment_initiate",
        });
      }
      const amountText = moneyText(bill.amount.value, bill.amount.currency);

      const approved = await approvedFor(tctx, "payment_initiate", args);
      if (approved === null) {
        const { approval } = await stageApproval(
          tctx,
          "payment_initiate",
          args,
          previewOf(`Pay ${bill.name} — ${amountText ?? "the bill amount"}`, {
            recipient: args.payee ?? bill.name,
            amountOrCount: amountText,
            reversible: false,
            dataDestination: "bank payment (external, after your unlock)",
          }),
          "with_unlock",
        );
        await writeAudit(tctx, "payment.stage", bill.id);
        return {
          ok: true,
          summary: `Payment of ${amountText} for ${bill.name} staged — nothing is paid until you approve it.`,
          data: { approvalId: approval.id, status: "pending_approval", billId: bill.id, amount: bill.amount },
        };
      }

      const paidAt = nowIso();
      await billsOf(tctx.store).update(bill.id, (row) => ({ ...row, status: "paid", paidAt }));
      await writeAudit(tctx, "payment.executed", bill.id);
      return {
        ok: true,
        summary: `Paid ${amountText} — ${bill.name}.`,
        data: { billId: bill.id, status: "paid", paidAt, approvalId: approved.id, amount: bill.amount },
      };
    });
  },
};

/** All money-domain tools (see tools/home/index.ts for the barrel). */
export const MONEY_TOOLS: readonly ToolDef[] = [
  moneySummaryRead,
  moneySubscriptionList,
  billUpcomingList,
  billMarkPaid,
  paymentInitiate,
];
