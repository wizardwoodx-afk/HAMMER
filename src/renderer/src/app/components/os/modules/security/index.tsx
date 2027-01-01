"use client";

/* ============================================================================
   SECURITY — Module root
   ----------------------------------------------------------------------------
   What your agents may do, and everything they did. The desktop backend owns
   these surfaces: the live posture report (getSecurityPosture), the signed
   runtime audit ledger (auditEvents), the security shell (lock, shell vault,
   boot audit, IPC manifest, audit tail), the credential vault (saved logins
   and API keys), the egress redaction gateway, and single-action policy
   checks. Each card reads its own bridge and says so when it is unavailable.
   The tab is store-backed so entries can open a named section.
   ========================================================================= */

import { ViewTabs } from "@/components/os/primitives/view-tabs";
import type { ReactNode } from "react";
import { KeyRound, Scale, ScrollText, ShieldCheck, type LucideIcon } from '@/components/ui/icons';
import { EmptyState, PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useSelfImpulse, type SecurityTab } from "@/lib/stores/os-store";
import type { SecurityPosture } from "@shared/types";
import { cn } from "@/lib/utils";
import { AuditRecord } from "../audit/audit-record";
import { EgressGatewayCard } from "./egress-gateway-card";
import { IsolationCard, IsolationNoticeBanner } from "./isolation-card";
import { PolicyCheck } from "./policy-check";
import { SecurityShellCard } from "./security-shell-card";
import { VaultPanel } from "./vault-panel";

/* ——— tab vocabulary — order is the toggle's order ——— */

const TABS: { id: SecurityTab; label: string; icon: LucideIcon }[] = [
  { id: "posture", label: "Posture", icon: ShieldCheck },
  { id: "audit", label: "Audit log", icon: ScrollText },
  { id: "policies", label: "Policies", icon: Scale },
  { id: "keys", label: "Keys", icon: KeyRound },
];

/* ——— the module ——— */

export function SecurityModule() {
  /* the tab is store-backed so any entry that names a section (the activity
     feed's "open the ledger" rows) lands on that section, not the default */
  const tab = useSelfImpulse((s) => s.securityTab);
  const setTab = useSelfImpulse((s) => s.setSecurityTab);
  const { securityPosture } = useBootData();

  const attention = securityPosture
    ? securityPosture.items.filter((i) => i.state !== "good").length
    : 0;

  /* Per-tab meta — counts that describe what the view holds. */
  const meta: Record<SecurityTab, ReactNode> = {
    posture: securityPosture ? (
      <MetaBit>
        {attention} {attention === 1 ? "item needs" : "items need"} attention ·{" "}
        {securityPosture.items.length} checked
      </MetaBit>
    ) : (
      <MetaBit>no posture report yet</MetaBit>
    ),
    audit: null,
    policies: <MetaBit>single-action checks</MetaBit>,
    keys: <MetaBit>stored in the credential vault</MetaBit>,
  };

  return (
    <PageScroll>
      <PageBody>
        <div className="space-y-5">
          <PageHeader
            title="Security"
            subtitle="What your agents may do, and everything they did."
            meta={meta[tab]}
            actions={
              <ViewTabs label="Security views" tabs={TABS} value={tab} onChange={setTab} />
            }
          />

          <IsolationNoticeBanner />

          <h2 className="sr-only">{TABS.find((item) => item.id === tab)?.label ?? "Security"} controls</h2>
          {tab === "posture" && <PostureTab />}
          {tab === "audit" && <AuditRecord />}
          {tab === "policies" && <PolicyCheck />}
          {tab === "keys" && <VaultPanel />}
        </div>
      </PageBody>
    </PageScroll>
  );
}

/* ============================================================================
   Posture tab — the main process's own report (getSecurityPosture).
   Counts are real; each item carries the state the backend computed.
   ========================================================================= */

const STATE_DOT: Record<SecurityPosture["items"][number]["state"], string> = {
  good: "bg-success",
  attention: "bg-warning",
  off: "bg-muted-foreground/40",
};

function PostureTab() {
  const { securityPosture: posture } = useBootData();
  if (!posture) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <SecurityShellCard />
          <EgressGatewayCard />
        </div>
        <IsolationCard />
        <EmptyState
          icon={ShieldCheck}
          title="No posture report yet"
          description="The security check has not finished. It appears here when it does."
        />
      </div>
    );
  }

  const counts: { label: string; value: number | string }[] = [
    { label: "locked keys", value: posture.sealedSecrets },
    { label: "unprotected keys", value: posture.plaintextSecrets },
    { label: "model services", value: posture.providerCount },
    { label: "tool servers", value: posture.serverCount },
    { label: "channels", value: posture.channelCount },
    { label: posture.keychainAvailable ? "system lock in use" : "no system lock", value: "" },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <SecurityShellCard />
        <EgressGatewayCard />
      </div>
      <IsolationCard />
      <section aria-label="Live posture from the app" className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <span className="text-[length:var(--t-13)] font-medium text-foreground">
            Checked just now
          </span>
          {counts.map((c) => (
            <span key={c.label} className="text-[length:var(--t-12)] text-muted-foreground">
              <span className="font-semibold tabular-nums text-foreground">{c.value}</span>{" "}
              {c.label}
            </span>
          ))}
        </div>
        {posture.items.length > 0 && (
          <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
            {posture.items.map((item) => (
              <li key={item.id} className="flex items-start gap-2 text-[length:var(--t-12)]">
                <span
                  className={cn("mt-[6px] size-1.5 shrink-0 rounded-full", STATE_DOT[item.state])}
                  aria-hidden
                />
                <span className="min-w-0">
                  <span className="font-medium text-foreground">{item.label}</span>
                  <span className="text-muted-foreground">: {item.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ——— meta fragment — one quiet count chip ——— */

function MetaBit({ children }: { children: ReactNode }) {
  return (
    <span className="text-[length:var(--t-11)] font-medium tabular-nums text-muted-foreground">
      {children}
    </span>
  );
}

export default SecurityModule;
