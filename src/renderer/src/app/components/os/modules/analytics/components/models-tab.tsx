"use client";

/* ============================================================================
   ANALYTICS — Models tab
   ----------------------------------------------------------------------------
   The model fleet as the backend actually knows it: the models declared in
   Settings → Providers, grouped by their provider, plus the usage ledger's
   own token and call totals. The backend reports no per-model pricing, spend
   or latency, so those charts are gone rather than modeled: an empty card
   says what is missing, and nothing is invented to fill it.
   ========================================================================= */

import { useMemo } from "react";
import { BrainCircuit, Coins, Cpu, Server } from '@/components/ui/icons';
import { BarChart } from "@/components/charts";
import type { CategoryDatum } from "@/components/charts";
import { Grid, StatCard, TagChip } from "@/components/os/primitives";
import { useBootData } from "@/lib/stores/os-boot-store";
import { ChartCard, DataGate } from "./shared";

export function ModelsTab() {
  const { models, providers, kpis } = useBootData();

  /* models grouped under the provider that declares them */
  const byProvider = useMemo(() => {
    const counts = new Map<string, number>();
    for (const model of models) {
      counts.set(model.providerId, (counts.get(model.providerId) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([id, count]) => ({
        id,
        name: providers.find((p) => p.id === id)?.name ?? id,
        count,
      }))
      .sort((a, b) => b.count - a.count);
  }, [models, providers]);

  const providerName = (id: string) =>
    providers.find((p) => p.id === id)?.name ?? id;

  const kpiValue = (id: string) => kpis.find((k) => k.id === id)?.value ?? "—";

  const chartData = useMemo<CategoryDatum[]>(
    () => byProvider.map((row) => ({ label: row.name, value: row.count })),
    [byProvider],
  );

  return (
    <DataGate
      ready={models.length > 0}
      emptyTitle="No models configured"
      emptyDescription="Settings → Providers declares no models, so there is no model fleet to show."
    >
      <div className="space-y-3 sm:space-y-4">
        <Grid cols={4} className="gap-3">
          <StatCard
            label="Models configured"
            value={String(models.length)}
            deltaIntent="flat"
            icon={Cpu}
            footer="declared in Settings → Providers"
          />
          <StatCard
            label="Providers"
            value={String(providers.length)}
            deltaIntent="flat"
            icon={Server}
            footer="configured model providers"
          />
          <StatCard
            label="Tokens used"
            value={kpiValue("kpi-tokens-total")}
            deltaIntent="flat"
            icon={Coins}
            footer="from the usage ledger"
          />
          <StatCard
            label="Model calls"
            value={kpiValue("kpi-calls")}
            deltaIntent="flat"
            icon={BrainCircuit}
            footer="from the usage ledger"
          />
        </Grid>

        <ChartCard
          title="Models by provider"
          badge={`${byProvider.length} providers`}
          footer="How many model ids each configured provider declares. The backend stores ids only, so there is no pricing, latency or spend to rank."
        >
          <BarChart
            data={chartData}
            horizontal
            width={640}
            height={240}
            ariaLabel="Models by provider — the number of declared model ids per configured provider"
          />
        </ChartCard>

        <ChartCard
          title="Model catalog"
          badge={`${models.length} models`}
          bodyClassName="overflow-x-auto"
          footer="Every model the provider settings declare. Metadata the provider does not report stays absent rather than being filled in."
        >
          <table className="w-full min-w-[640px] text-[length:var(--t-13)]">
            <caption className="sr-only">Configured models and their providers</caption>
            <thead>
              <tr className="border-b border-border text-left">
                <th
                  scope="col"
                  className="py-2 pr-4 text-[length:var(--t-11)] font-medium text-muted-foreground"
                >
                  Model
                </th>
                <th
                  scope="col"
                  className="py-2 pr-4 text-[length:var(--t-11)] font-medium text-muted-foreground"
                >
                  Provider
                </th>
                <th
                  scope="col"
                  className="py-2 pr-4 text-[length:var(--t-11)] font-medium text-muted-foreground"
                >
                  Capabilities
                </th>
                <th
                  scope="col"
                  className="hidden py-2 text-[length:var(--t-11)] font-medium text-muted-foreground lg:table-cell"
                >
                  Notes
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {models.map((model) => (
                <tr key={model.id} className="align-top transition-colors duration-150 hover:bg-accent/40">
                  <td className="py-2.5 pr-4">
                    <span className="font-medium text-foreground">{model.name}</span>
                    <span className="block font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {model.id}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4 text-muted-foreground">
                    {providerName(model.providerId)}
                  </td>
                  <td className="py-2.5 pr-4">
                    <span className="flex flex-wrap gap-1">
                      {(model.capabilities ?? []).map((cap) => (
                        <TagChip key={cap}>{cap}</TagChip>
                      ))}
                    </span>
                  </td>
                  <td className="hidden max-w-[360px] py-2.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground lg:table-cell">
                    {model.notes ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ChartCard>
      </div>
    </DataGate>
  );
}
