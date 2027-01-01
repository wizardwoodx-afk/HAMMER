"use client";

/* ============================================================================
   ANALYTICS module — usage, spend, and the company ledger
   ----------------------------------------------------------------------------
   One module, eight views on the same money and tokens: the overview
   dashboard, the token deep-dive, the cost view, the department load board,
   the audit ledger, the model fleet economics, the reliability posture, and
   the activity stream. The active view is the workspace store's analyticsTab;
   every view reads its slice of boot data and holds itself behind a data gate
   until that domain lands.
   ========================================================================= */

import { ViewTabs } from "@/components/os/primitives/view-tabs";
import type { LucideIcon } from '@/components/ui/icons';
import { Activity, Building2, Cpu, Gauge, ShieldCheck, Wallet } from '@/components/ui/icons';
import { useBootData } from "@/lib/stores/os-boot-store";
import { useSelfImpulse, type AnalyticsTab } from "@/lib/stores/os-store";
import { PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { AuditRecord } from "../audit/audit-record";
import { CostTab } from "./components/cost-tab";
import { DepartmentsTab } from "./components/departments-tab";
import { ModelsTab } from "./components/models-tab";
import { OverviewTab } from "./components/overview-tab";
import { ReliabilityTab } from "./components/reliability-tab";
import { UsageTab } from "./components/usage-tab";

/* ————————————————————————————————————————————————————————
   Tab vocabulary — order is the tab bar's order
   ———————————————————————————————————————————————————————— */

const ANALYTICS_TABS: { id: AnalyticsTab; label: string; icon: LucideIcon }[] = [
  { id: "overview", label: "Overview", icon: Gauge },
  { id: "usage", label: "Usage", icon: Activity },
  { id: "cost", label: "Cost", icon: Wallet },
  { id: "departments", label: "Departments", icon: Building2 },
  { id: "models", label: "Models", icon: Cpu },
  { id: "reliability", label: "Evals & reliability", icon: ShieldCheck },
];

export function AnalyticsModule() {
  const analyticsTab = useSelfImpulse((s) => s.analyticsTab);
  const setAnalyticsTab = useSelfImpulse((s) => s.setAnalyticsTab);
  const {
    usageSeries,
    sessions,
    departments,
    agents,
    providers,
    models,
    defaultProviderId,
  } = useBootData();

  /* a view with nothing behind it is not offered */
  const views = ANALYTICS_TABS.filter((tab) => {
    if (tab.id === analyticsTab || tab.id === "overview") return true;
    if (tab.id === "usage" || tab.id === "cost") return usageSeries !== null;
    if (tab.id === "departments") return departments.length > 0;
    return tab.id !== "models" || models.length > 0;
  });

  /* Per-tab meta row under the title — counts describe what the view holds,
     and only render once their domain has actually booted. */
  const meta: Record<AnalyticsTab, React.ReactNode> = {
    overview: null,
    usage:
      usageSeries && sessions.length > 0 ? (
        <>
          <MetaFrag>60-day token series</MetaFrag>
          <MetaFrag>{sessions.length} tracked sessions</MetaFrag>
        </>
      ) : null,
    cost:
      providers.length > 0 ? (
        <>
          <MetaFrag>{providers.length} providers</MetaFrag>
          {defaultProviderId && <MetaFrag>default route set</MetaFrag>}
        </>
      ) : null,
    departments:
      departments.length > 0 && agents.length > 0 ? (
        <>
          <MetaFrag>{departments.length} departments</MetaFrag>
          <MetaFrag>{agents.length} agents on the roster</MetaFrag>
        </>
      ) : null,
    audit: null,
    models:
      models.length > 0 ? (
        <>
          <MetaFrag>{models.length} configured models</MetaFrag>
          <MetaFrag>metadata from the provider settings</MetaFrag>
        </>
      ) : null,
    reliability:
      providers.length > 0 && sessions.length > 0 ? (
        <>
          <MetaFrag>{providers.length} providers on watch</MetaFrag>
          <MetaFrag>signals from the board and ledger</MetaFrag>
        </>
      ) : null,
    activity: null,
  };

  return (
    <PageScroll>
      <PageBody>
        <div className="space-y-5">
          <PageHeader
            title="Analytics"
            subtitle="How much your agents are used, and what it costs."
            meta={meta[analyticsTab]}
            actions={
              <ViewTabs label="Analytics view" tabs={views} value={analyticsTab} onChange={setAnalyticsTab} />
            }
          />

          {analyticsTab === "overview" && <OverviewTab />}
          {analyticsTab === "usage" && <UsageTab />}
          {analyticsTab === "cost" && <CostTab />}
          {analyticsTab === "departments" && <DepartmentsTab />}
          {(analyticsTab === "audit" || analyticsTab === "activity") && <AuditRecord />}
          {analyticsTab === "models" && <ModelsTab />}
          {analyticsTab === "reliability" && <ReliabilityTab />}
        </div>
      </PageBody>
    </PageScroll>
  );
}

/** Metadata fragment — one uppercase-ish stat chip under the page title. */
function MetaFrag({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[length:var(--t-11)] font-medium tabular-nums tracking-wide text-muted-foreground">
      {children}
    </span>
  );
}

export default AnalyticsModule;
