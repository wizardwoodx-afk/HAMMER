"use client";

/* ============================================================================
   SETTINGS · BILLING — the plan envelope
   ----------------------------------------------------------------------------
   Only what the desktop backend actually reports: the signed-in account's
   plan and add-on credits (window.selfimpulse.backend.credits, carried in the
   boot data) and this cycle's model spend summed from the real 30-day cost
   series. No invoice ledger, no card on file, no seat math unless the backend
   owns one.
   ========================================================================= */

import { useMemo } from "react";
import { CreditCard } from '@/components/ui/icons';
import type { BackendCredits } from "@shared/types";
import type { TokenSeries } from "@/lib/types/selfimpulse";
import { EmptyState, MeterRow, formatCost, formatTokens } from "@/components/os/primitives";
import { PanelCard, TabIntro } from "./shared";

export function BillingTab({
  usageSeries,
  credits,
}: {
  usageSeries: TokenSeries | null;
  credits: BackendCredits | null;
}) {
  /* ——— this cycle's model spend, summed from the 30-day cost series ——— */
  const usage = useMemo(() => {
    if (!usageSeries) return null;
    const last30 = (points: TokenSeries["cost"] | undefined) => (points ?? []).slice(-30);
    const sum = (points: TokenSeries["cost"] | undefined) =>
      (points ?? []).reduce((total, point) => total + point.v, 0);
    return {
      spend: Math.round(sum(last30(usageSeries.cost)) * 100) / 100,
      input: sum(last30(usageSeries.input)),
      output: sum(last30(usageSeries.output)),
    };
  }, [usageSeries]);

  return (
    <div className="space-y-5">
      <TabIntro
        title="Billing"
        description="Your plan, your credits and what you spent this month."
      />

      {!credits && !usage ? (
        <PanelCard
          title="No billing account connected"
          description="There is no plan or usage to show yet."
        >
          <EmptyState
            icon={CreditCard}
            title="Nothing to bill yet"
            description="Sign in, or send one message, and your usage appears here."
          />
        </PanelCard>
      ) : (
        <>
          {/* ——— the plan, as the account backend reports it ——— */}
          <PanelCard
            title={credits?.planName ? `${credits.planName} plan` : "Plan"}
            description="Credit totals come straight from the signed-in account; nothing here is prorated locally."
          >
            {credits ? (
              <div className="space-y-4">
                <MeterRow
                  label="Plan credits"
                  value={credits.plan.used}
                  max={credits.plan.total}
                  right={`${formatTokens(credits.plan.remaining)} of ${formatTokens(credits.plan.total)} left`}
                />
                {credits.addon.total > 0 && (
                  <MeterRow
                    label="Add-on credits"
                    value={credits.addon.used}
                    max={credits.addon.total}
                    right={`${formatTokens(credits.addon.remaining)} of ${formatTokens(credits.addon.total)} left`}
                    colorToken="success"
                  />
                )}
                <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-border bg-border">
                  <div className="bg-card px-3 py-2.5">
                    <dt className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                      Plan used
                    </dt>
                    <dd className="mt-0.5 text-[length:var(--t-14)] font-semibold tabular-nums text-foreground">
                      {formatTokens(credits.plan.used)}
                    </dd>
                  </div>
                  <div className="bg-card px-3 py-2.5">
                    <dt className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                      Add-on left
                    </dt>
                    <dd className="mt-0.5 text-[length:var(--t-14)] font-semibold tabular-nums text-foreground">
                      {formatTokens(credits.addon.remaining)}
                    </dd>
                  </div>
                  <div className="bg-card px-3 py-2.5">
                    <dt className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                      Tokens
                    </dt>
                    <dd className="mt-0.5 text-[length:var(--t-14)] font-semibold tabular-nums text-foreground">
                      {formatTokens(credits.tokens)}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : (
              <p className="text-[length:var(--t-13)] text-muted-foreground">
                No plan reported by the account backend on this profile.
              </p>
            )}
          </PanelCard>

          {/* ——— model spend from the real usage series ——— */}
          <PanelCard
            title="Model spend, last 30 days"
            description="Added up at the price your provider charges."
          >
            {usage ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-border bg-secondary/30 px-3.5 py-3">
                  <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                    Spend
                  </p>
                  <p className="mt-1 text-[length:var(--t-18)] font-semibold tabular-nums text-foreground">
                    {formatCost(usage.spend)}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-secondary/30 px-3.5 py-3">
                  <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                    Input tokens
                  </p>
                  <p className="mt-1 text-[length:var(--t-18)] font-semibold tabular-nums text-foreground">
                    {formatTokens(usage.input)}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-secondary/30 px-3.5 py-3">
                  <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                    Output tokens
                  </p>
                  <p className="mt-1 text-[length:var(--t-18)] font-semibold tabular-nums text-foreground">
                    {formatTokens(usage.output)}
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-[length:var(--t-13)] text-muted-foreground">
                The backend did not report a usage series for this profile.
              </p>
            )}
          </PanelCard>
        </>
      )}

      <p className="pb-2 text-center text-[length:var(--t-11)] text-muted-foreground">
        Credit balances and invoices are owned by the account backend
      </p>
    </div>
  );
}
