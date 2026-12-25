"use client";

/* ============================================================================
   BILLING — Module root
   ----------------------------------------------------------------------------
   What the fleet costs, one workspace. The desktop backend exposes one money
   source: the signed-in account's plan, credit buckets, and token balance
   (backend.credits). There is no spend ledger, budget envelope, or invoice
   record in the bridge contract, so those surfaces stay honest empty states
   instead of illustrative numbers.
   ========================================================================= */

import { ReceiptText } from '@/components/ui/icons';
import {
  EmptyState,
  PageBody,
  PageHeader,
  PageScroll,
} from "@/components/os/primitives";
import { useBootData } from "@/lib/stores/os-boot-store";

export function BillingModule() {
  const { credits } = useBootData();
  /* The live account line earns its place only when the backend reports
     a nonzero plan/add-on/token balance; an all-zero line is chrome over
     nothing, so both the line and its mention in the empty state drop. */
  const hasLiveLine =
    !!credits && (credits.plan.total > 0 || credits.addon.total > 0 || credits.tokens > 0);
  return (
    <PageScroll>
      <PageBody>
        <div className="space-y-5">
          <PageHeader
            title="Billing"
            subtitle="What you spent, your limits and your invoices."
          />

          <LiveCredits />

          <EmptyState
            icon={ReceiptText}
            title="Nothing to pay here"
            description={
              hasLiveLine
                ? "The line above is your account. Invoices are kept by the service you pay, not by this app."
                : "You pay the model services directly, with your own keys. Analytics shows how much your agents used."
            }
          />
        </div>
      </PageBody>
    </PageScroll>
  );
}

/* ============================================================================
   Live credits — the signed-in backend's own plan and token budget
   (window.selfimpulse.backend.credits). Rendered only when the backend
   answered; a local-only profile shows no account card.
   ========================================================================= */

function LiveCredits() {
  const { credits } = useBootData();
  if (!credits) return null;
  if (credits.plan.total === 0 && credits.addon.total === 0 && credits.tokens === 0) return null;
  const rows: { label: string; used: number; total: number }[] = [
    { label: "Plan", used: credits.plan.used, total: credits.plan.total },
    { label: "Add-on", used: credits.addon.used, total: credits.addon.total },
  ];
  return (
    <section
      aria-label="Live credits from the account"
      className="rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 text-[length:var(--t-12)] text-muted-foreground">
        <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
          Live account
        </span>
        <span>
          plan <span className="font-semibold text-foreground">{credits.planName || "—"}</span>
        </span>
        {rows.map((r) => (
          <span key={r.label}>
            {r.label.toLowerCase()}{" "}
            <span className="font-semibold tabular-nums text-foreground">
              {r.used.toLocaleString()}
            </span>{" "}
            / {r.total.toLocaleString()} ·{" "}
            <span className="tabular-nums">{Math.max(r.total - r.used, 0).toLocaleString()} left</span>
          </span>
        ))}
        <span>
          tokens <span className="font-semibold tabular-nums text-foreground">{credits.tokens.toLocaleString()}</span>
        </span>
      </div>
    </section>
  );
}

export default BillingModule;
