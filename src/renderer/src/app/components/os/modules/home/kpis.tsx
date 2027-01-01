"use client";

import {
  Activity,
  Bot,
  Database,
  MessagesSquare,
  type LucideIcon,
} from '@/components/ui/icons';
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { usePersona, activePersona, weightKpis } from "@/lib/stores/persona-store";
import { EmptyState, SectionHeading, StatCard } from "@/components/os/primitives";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

/* ============================================================================
   HOME — Company pulse
   The numbers leadership glances at daily, straight from the usage ledger:
   input/output tokens, total tokens, model calls. No spend KPI exists unless
   the backend actually reports one; a delta only appears when the backend
   reports a real prior window, so the cards never fake a percentage.
   ========================================================================= */

const KPI_ICONS: Record<string, LucideIcon> = {
  "kpi-tokens-in": MessagesSquare,
  "kpi-tokens-out": Bot,
  "kpi-tokens-total": Database,
  "kpi-calls": Activity,
};

/** Below this the delta rounds to "0.0%" — noise, not a signal. */
const MIN_DELTA = 0.05;

export function HomeKpis() {
  const data = useBootData();
  const loaded = useOsBoot((s) => s.loaded);
  const hydrated = loaded.analytics;
  /* ——— the persona's weights: the pulse leads with the numbers this
      operator actually runs on — the same set, re-ordered ——— */
  const personaId = usePersona((s) => s.persona);
  const persona = activePersona(personaId);
  const kpis = weightKpis(data.kpis, persona).slice(0, 4);

  return (
    <section aria-label="At a glance" aria-busy={!hydrated} className="mt-8">
      <SectionHeading
        label="At a glance"
        actions={
          <span className="text-[length:var(--t-11)] text-muted-foreground">
            from your usage
          </span>
        }
      />
      {/* One split per row: the divide hairline only makes sense where the
          item count equals the column count, so the grid stays single-column
          until lg. A wrapping 2-col step put a stray divider on the left edge
          of the second row and none between the rows. */}
      <div className="surface-strip mt-3 grid grid-cols-1 divide-y divide-border/45 overflow-hidden lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        {!hydrated && kpis.length === 0 ? (
          /* a genuine first load: the shape of what is coming. A refresh keeps the pulse already on screen. */
          <div className="lg:col-span-4">
<PageSkeleton kind="tiles" label="Loading numbers" />
</div>
        ) : kpis.length === 0 ? (
          <div className="lg:col-span-4">
            <EmptyState
              icon={Database}
              title="No usage recorded yet"
              description="Token and call counts appear here after your first message."
              className="py-8"
            />
          </div>
        ) : (
          kpis.map((kpi) => (
              <StatCard
                key={kpi.id}
                label={kpi.label}
                value={kpi.value}
                /* a delta under half a percent would render as "0.0%" with an
                   arrow, and a "flat" intent has no direction to claim */
                delta={
                  kpi.intent !== "flat" && Math.abs(kpi.delta) >= MIN_DELTA
                    ? kpi.delta
                    : undefined
                }
                deltaIntent={kpi.intent}
                icon={KPI_ICONS[kpi.id] ?? Activity}
                /* the strip is the card: each stat is a segment of it, flat
                   and equal. No segment gets an invented tint or its own
                   delayed entrance on top of the page's one entrance. */
                className="rounded-none border-0 bg-transparent shadow-none hover:translate-y-0 hover:shadow-none"
              />
          ))
        )}
      </div>
    </section>
  );
}
