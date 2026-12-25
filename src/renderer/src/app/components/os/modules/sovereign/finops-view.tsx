"use client";

/* ============================================================================
   SOVEREIGN · FINOPS
   ----------------------------------------------------------------------------
   Where the money goes and who cut it off: the hybrid router's live policy
   posture with the audited prefix-cache savings, the spend-breaker board
   (per-scope caps with open-state resets), the FinOps summary (total vs
   attributed spend, waste ratio, per-model split) and the cost-per-outcome
   ledger. Ported onto the app design system; every panel reads or
   mutates a real sovereign channel.
   ========================================================================= */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/orbit-toast";
import {
  Gauge,
  Route,
  TrendingDown,
  TrendingUp,
  Zap,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import {
  SOVEREIGN_CHANNELS,
  invokeSovereignOrThrow,
  isRecord,
  num,
  optNum,
  optStr,
  relTime,
} from "@/lib/sovereign-bridge";
import {
  Chip,
  EmptyLine,
  ErrorLine,
  Panel,
  PanelLoading,
  ShareBar,
  SovereignPage,
  SovereignQueryProvider,
  TableFrame,
  TD,
  TH,
  THead,
  TRow,
} from "./shared";

/* ---------------------------------------------------------------------------
   View models
   ------------------------------------------------------------------------- */

interface RouterStatusView {
  policy: {
    cloudEnabled: boolean;
    confidentialCloudOptIn: boolean;
    complexityCloudThreshold: number | null;
    premiumThreshold: number | null;
  };
  localLane: boolean;
}

interface PrefixStats {
  entries: number;
  hits: number;
  misses: number;
  tokensSaved: number;
  microsSaved: number;
  hitRate: number;
}

interface BreakerRow {
  scope: string;
  ref: string;
  capMicros: number;
  spentMicros: number;
  open: boolean;
  trippedAt: string | null;
  resetsAt: string;
}

interface ModelRow {
  provider: string;
  model: string;
  costMicros: number;
  tokens: number;
  share: number;
}

interface FinOpsSummaryView {
  totalSpendMicros: number;
  attributedMicros: number;
  unattributedMicros: number;
  wasteMicros: number;
  wasteRatio: number;
  byModel: ModelRow[];
  perCompletedOutcome: {
    count: number;
    meanMicros: number;
    medianMicros: number;
    p90Micros: number;
  } | null;
  trend: { direction: string; slopeMicrosPerDay: number } | null;
  window: { from: string; to: string } | null;
}

interface OutcomeRow {
  outcomeId: string;
  kind: string;
  label: string;
  completedAt: string;
  contributions: { provider: string; model: string; costMicros: number; tokens: number }[];
  totalMicros: number;
  wasteMicros: number;
}

/* ---------------------------------------------------------------------------
   Narrowing
   ------------------------------------------------------------------------- */

function asPrefixStats(value: unknown): PrefixStats | null {
  if (!isRecord(value)) return null;
  const entries = optNum(value.entries);
  const hits = optNum(value.hits);
  const misses = optNum(value.misses);
  const tokensSaved = optNum(value.tokensSaved);
  const microsSaved = optNum(value.microsSaved);
  const hitRate = optNum(value.hitRate);
  if (
    entries === null ||
    hits === null ||
    misses === null ||
    tokensSaved === null ||
    microsSaved === null ||
    hitRate === null
  ) {
    return null;
  }
  return { entries, hits, misses, tokensSaved, microsSaved, hitRate };
}

function asRouterStatus(value: unknown): RouterStatusView | null {
  if (!isRecord(value)) return null;
  const policy = isRecord(value.policy) ? value.policy : null;
  if (policy === null) return null;
  return {
    policy: {
      cloudEnabled: policy.cloudEnabled !== false,
      confidentialCloudOptIn: policy.confidentialCloudOptIn === true,
      complexityCloudThreshold: optNum(policy.complexityCloudThreshold),
      premiumThreshold: optNum(policy.premiumThreshold),
    },
    localLane: value.localLane === true,
  };
}

function asBreaker(value: unknown): BreakerRow | null {
  if (!isRecord(value)) return null;
  const scope = optStr(value.scope);
  const ref = optStr(value.ref);
  const capMicros = optNum(value.capMicros);
  const spentMicros = optNum(value.spentMicros);
  const resetsAt = optStr(value.resetsAt);
  if (scope === null || ref === null || capMicros === null || spentMicros === null || resetsAt === null) {
    return null;
  }
  return {
    scope,
    ref,
    capMicros,
    spentMicros,
    open: value.open === true,
    trippedAt: optStr(value.trippedAt),
    resetsAt,
  };
}

function asBreakers(value: unknown): BreakerRow[] {
  if (!isRecord(value) || !Array.isArray(value.breakers)) return [];
  return value.breakers.map(asBreaker).filter((b): b is BreakerRow => b !== null);
}

function asModelRow(value: unknown): ModelRow | null {
  if (!isRecord(value)) return null;
  const provider = optStr(value.provider);
  const model = optStr(value.model);
  const costMicros = optNum(value.costMicros);
  const tokens = optNum(value.tokens);
  const share = optNum(value.share);
  if (provider === null || model === null || costMicros === null || tokens === null || share === null) {
    return null;
  }
  return { provider, model, costMicros, tokens, share };
}

function asSummary(value: unknown): FinOpsSummaryView | null {
  if (!isRecord(value)) return null;
  const totalSpendMicros = optNum(value.totalSpendMicros);
  const attributedMicros = optNum(value.attributedMicros);
  const unattributedMicros = optNum(value.unattributedMicros);
  const wasteMicros = optNum(value.wasteMicros);
  const wasteRatio = optNum(value.wasteRatio);
  if (
    totalSpendMicros === null ||
    attributedMicros === null ||
    unattributedMicros === null ||
    wasteMicros === null ||
    wasteRatio === null
  ) {
    return null;
  }
  const rawOutcome = isRecord(value.perCompletedOutcome) ? value.perCompletedOutcome : null;
  const perCompletedOutcome =
    rawOutcome === null
      ? null
      : {
          count: num(rawOutcome.count),
          meanMicros: num(rawOutcome.meanMicros),
          medianMicros: num(rawOutcome.medianMicros),
          p90Micros: num(rawOutcome.p90Micros),
        };
  const rawTrend = isRecord(value.trend) ? value.trend : null;
  const trend =
    rawTrend === null
      ? null
      : {
          direction: optStr(rawTrend.direction) ?? "flat",
          slopeMicrosPerDay: num(rawTrend.slopeMicrosPerDay),
        };
  const rawWindow = isRecord(value.window) ? value.window : null;
  const window =
    rawWindow === null
      ? null
      : { from: optStr(rawWindow.from) ?? "", to: optStr(rawWindow.to) ?? "" };
  return {
    totalSpendMicros,
    attributedMicros,
    unattributedMicros,
    wasteMicros,
    wasteRatio,
    byModel: Array.isArray(value.byModel)
      ? value.byModel.map(asModelRow).filter((m): m is ModelRow => m !== null)
      : [],
    perCompletedOutcome,
    trend,
    window,
  };
}

function asOutcome(value: unknown): OutcomeRow | null {
  if (!isRecord(value)) return null;
  const outcomeId = optStr(value.outcomeId);
  const kind = optStr(value.kind);
  const label = optStr(value.label);
  const completedAt = optStr(value.completedAt);
  const totalMicros = optNum(value.totalMicros);
  const wasteMicros = optNum(value.wasteMicros);
  if (
    outcomeId === null ||
    kind === null ||
    label === null ||
    completedAt === null ||
    totalMicros === null ||
    wasteMicros === null
  ) {
    return null;
  }
  const contributions: OutcomeRow["contributions"] = [];
  if (Array.isArray(value.contributions)) {
    for (const c of value.contributions) {
      if (!isRecord(c)) continue;
      const provider = optStr(c.provider);
      const model = optStr(c.model);
      if (provider === null || model === null) continue;
      contributions.push({
        provider,
        model,
        costMicros: num(c.costMicros),
        tokens: num(c.tokens),
      });
    }
  }
  return {
    outcomeId,
    kind: kind === "task" || kind === "run" || kind === "workflow" ? kind : "run",
    label,
    completedAt,
    contributions,
    totalMicros,
    wasteMicros,
  };
}

function asOutcomes(value: unknown): OutcomeRow[] {
  if (!isRecord(value) || !Array.isArray(value.outcomes)) return [];
  return value.outcomes.map(asOutcome).filter((o): o is OutcomeRow => o !== null);
}

/* ---------------------------------------------------------------------------
   Formatting
   ------------------------------------------------------------------------- */

/** Micros (1e-6 USD) → `$x.xx`, four decimals under one cent. */
function fmtUsd(micros: number): string {
  const usd = Math.abs(micros) / 1_000_000;
  const digits = usd >= 0.01 || usd === 0 ? 2 : 4;
  return `$${usd.toFixed(digits)}`;
}

/** Tokens with thousands separators. */
function fmtTokens(tokens: number): string {
  return tokens.toLocaleString("en-US");
}

/** 0..1 → `42.0%`. */
function fmtPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

/* ---------------------------------------------------------------------------
   Router header (router.status + router.prefixStats)
   ------------------------------------------------------------------------- */

function RouterHeader(): React.JSX.Element {
  const status = useQuery<RouterStatusView | null>({
    queryKey: [SOVEREIGN_CHANNELS.routerStatus],
    queryFn: async () => asRouterStatus(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.routerStatus, {})),
  });

  const prefix = useQuery<PrefixStats | null>({
    queryKey: [SOVEREIGN_CHANNELS.routerPrefixStats],
    queryFn: async () =>
      asPrefixStats(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.routerPrefixStats, {})),
  });

  const s = status.data ?? null;
  const p = prefix.data ?? null;
  const hitRate = p !== null ? p.hitRate : 0;

  return (
    <Panel
      icon={Route}
      title="Router"
      sub="the hybrid local/cloud decision — policy, lanes and prefix reuse"
    >
      {status.isLoading && <PanelLoading lines={2} label="Reading the router status" />}
      {status.isError && <ErrorLine>Router status unavailable — {status.error.message}</ErrorLine>}

      {s !== null && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip tone={s.policy.cloudEnabled ? "success" : "neutral"}>
            {s.policy.cloudEnabled ? "cloud lane enabled" : "cloud lane disabled"}
          </Chip>
          <Chip tone={s.localLane ? "warning" : "ring"}>
            {s.localLane ? "local-only mode" : "hybrid mode"}
          </Chip>
          <Chip>
            complexity ≥{" "}
            {s.policy.complexityCloudThreshold === null
              ? "—"
              : s.policy.complexityCloudThreshold.toFixed(2)}{" "}
            → cloud
          </Chip>
          <Chip>
            premium ≥{" "}
            {s.policy.premiumThreshold === null ? "—" : s.policy.premiumThreshold.toFixed(2)}
          </Chip>
          <Chip>
            confidential cloud: {s.policy.confidentialCloudOptIn ? "opted in" : "gated"}
          </Chip>
        </div>
      )}

      {prefix.isLoading && <PanelLoading lines={2} label="Reading the prefix cache statistics" />}
      {prefix.isError && (
        <ErrorLine>Prefix stats unavailable — {prefix.error.message}</ErrorLine>
      )}

      {p !== null && (
        <div className="surface-strip flex flex-col gap-2 px-3 py-2.5">
          <div className="flex items-baseline gap-2">
            <span className="text-[length:var(--t-28)] font-semibold leading-none tabular-nums tracking-tight text-foreground">
              {fmtPct(hitRate)}
            </span>
            <span className="text-[length:var(--t-11)] text-muted-foreground">
              prefix hit rate
            </span>
            <ShareBar
              value={hitRate}
              className="ml-auto w-32 self-center"
              label={`Prefix hit rate ${fmtPct(hitRate)}`}
            />
          </div>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
            {(
              [
                ["hits / misses", `${p.hits.toLocaleString("en-US")} / ${p.misses.toLocaleString("en-US")}`],
                ["entries", p.entries.toLocaleString("en-US")],
                ["tokens saved", fmtTokens(p.tokensSaved)],
                ["micros saved", fmtUsd(p.microsSaved)],
              ] as [string, string][]
            ).map(([k, v]) => (
              <div key={k} className="flex flex-col">
                <dt className="text-[length:var(--t-11)] text-muted-foreground">
                  {k}
                </dt>
                <dd className="text-[length:var(--t-13)] tabular-nums text-foreground">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Breakers board (router.breakers + the reset the API exposes)
   ------------------------------------------------------------------------- */

function BreakersBoard(): React.JSX.Element {
  const qc = useQueryClient();

  const breakers = useQuery<BreakerRow[]>({
    queryKey: [SOVEREIGN_CHANNELS.routerBreakers],
    queryFn: async () => asBreakers(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.routerBreakers, {})),
  });

  const reset = useMutation({
    mutationFn: (payload: { scope: string; ref: string }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.routerBreakerOpen, payload),
    onSuccess: (stateRaw) => {
      const state = asBreaker(stateRaw);
      toast.success(
        `Breaker ${state?.scope ?? ""}:${state?.ref ?? ""} reset — window reopened at ${fmtUsd(state?.spentMicros ?? 0)}`,
      );
      void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.routerBreakers] });
      void qc.invalidateQueries({ queryKey: [SOVEREIGN_CHANNELS.routerStatus] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rows = breakers.data ?? [];
  const openCount = rows.filter((b) => b.open).length;

  return (
    <Panel
      icon={Zap}
      title="Spend breakers"
      sub={
        rows.length > 0
          ? `${openCount} of ${rows.length} open — an open breaker refuses every cloud send on its scope`
          : "per-scope caps over real committed spend"
      }
    >
      {breakers.isLoading && <PanelLoading lines={3} label="Reading the spend breakers" />}
      {breakers.isError && <ErrorLine>Breakers unavailable — {breakers.error.message}</ErrorLine>}

      {!breakers.isLoading && !breakers.isError && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {rows.map((b) => {
            const pct = b.capMicros > 0 ? Math.min(100, (b.spentMicros / b.capMicros) * 100) : 0;
            return (
              <article
                key={`${b.scope}:${b.ref}`}
                className={
                  b.open
                    ? "flex flex-col gap-1.5 rounded-[var(--shape-control)] border border-destructive/35 bg-destructive/5 px-3 py-2"
                    : "flex flex-col gap-1.5 rounded-[var(--shape-control)] border border-border px-3 py-2"
                }
              >
                <header className="flex flex-wrap items-center gap-1.5">
                  <Chip tone="ring">{b.scope}</Chip>
                  <MonoInline>{b.ref}</MonoInline>
                  {b.open && <Chip tone="destructive">open</Chip>}
                </header>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[length:var(--t-16)] font-semibold tabular-nums text-foreground">
                    {fmtUsd(b.spentMicros)}
                  </span>
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    of {fmtUsd(b.capMicros)}
                  </span>
                  <span className="ml-auto text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {pct.toFixed(1)}%
                  </span>
                </div>
                <ShareBar
                  value={pct / 100}
                  tone={b.open ? "destructive" : pct >= 80 ? "warning" : "success"}
                  label={`${pct.toFixed(1)}% of cap spent`}
                />
                <footer className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {b.open && b.trippedAt !== null ? `tripped ${relTime(b.trippedAt)} · ` : ""}
                    resets {relTime(b.resetsAt)}
                  </span>
                  {b.open && (
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={reset.isPending}
                      onClick={() => reset.mutate({ scope: b.scope, ref: b.ref })}
                    >
                      Reset breaker
                    </Button>
                  )}
                </footer>
              </article>
            );
          })}
          {rows.length === 0 && (
            <div className="sm:col-span-2">
              <EmptyLine>
                No breakers registered — every scope ships with its default caps at send time.
              </EmptyLine>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

function MonoInline({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <code className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
      {children}
    </code>
  );
}

/* ---------------------------------------------------------------------------
   FinOps summary (finops.summary)
   ------------------------------------------------------------------------- */

function SummaryPanel(): React.JSX.Element {
  const summary = useQuery<FinOpsSummaryView | null>({
    queryKey: [SOVEREIGN_CHANNELS.finopsSummary],
    queryFn: async () => asSummary(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.finopsSummary, {})),
  });

  const s = summary.data ?? null;

  return (
    <Panel
      icon={Gauge}
      title="Spend summary"
      sub={
        s !== null && s.window !== null && s.window.from.length > 0
          ? `window ${relTime(s.window.from)} → ${relTime(s.window.to)}`
          : "total vs attributed spend, waste ratio and the per-model split"
      }
    >
      {summary.isLoading && <PanelLoading lines={3} label="Reading the FinOps summary" />}
      {summary.isError && <ErrorLine>Summary unavailable — {summary.error.message}</ErrorLine>}

      {s !== null && (
        <>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {(
              [
                ["total spend", fmtUsd(s.totalSpendMicros), "ring"],
                ["attributed to outcomes", fmtUsd(s.attributedMicros), "success"],
                ["unattributed", fmtUsd(s.unattributedMicros), "warning"],
                ["waste ratio", fmtPct(s.wasteRatio), s.wasteRatio > 0.1 ? "destructive" : "neutral"],
              ] as [string, string, "ring" | "success" | "warning" | "destructive" | "neutral"][]
            ).map(([label, value, tone]) => (
              <div
                key={label}
                className="flex flex-col gap-0.5 rounded-[var(--shape-control)] border border-border px-3 py-2"
              >
                <span
                  className={
                    tone === "destructive"
                      ? "text-[length:var(--t-20)] font-semibold tabular-nums leading-none text-destructive"
                      : tone === "success"
                        ? "text-[length:var(--t-20)] font-semibold tabular-nums leading-none text-success"
                        : tone === "warning"
                          ? "text-[length:var(--t-20)] font-semibold tabular-nums leading-none text-warning"
                          : "text-[length:var(--t-20)] font-semibold tabular-nums leading-none text-foreground"
                  }
                >
                  {value}
                </span>
                <span className="text-[length:var(--t-11)] text-muted-foreground">{label}</span>
              </div>
            ))}
          </div>

          {s.trend !== null && (
            <p className="flex items-center gap-1 text-[length:var(--t-12)] text-muted-foreground">
              {s.trend.direction === "up" ? (
                <TrendingUp className="size-3 text-destructive" />
              ) : s.trend.direction === "down" ? (
                <TrendingDown className="size-3 text-success" />
              ) : null}
              spend trend {s.trend.direction} — {fmtUsd(Math.abs(s.trend.slopeMicrosPerDay))} per
              day
            </p>
          )}

          {s.byModel.length > 0 && (
            <TableFrame>
              <THead>
                <tr>
                  <TH>provider / model</TH>
                  <TH>cost</TH>
                  <TH>tokens</TH>
                  <TH>share</TH>
                </tr>
              </THead>
              <tbody>
                {s.byModel.map((m) => (
                  <TRow key={`${m.provider}/${m.model}`}>
                    <TD className="max-w-56 truncate font-mono text-[length:var(--t-11)]">
                      {m.provider}/{m.model}
                    </TD>
                    <TD className="tabular-nums">{fmtUsd(m.costMicros)}</TD>
                    <TD className="tabular-nums text-muted-foreground">{fmtTokens(m.tokens)}</TD>
                    <TD>
                      <span className="flex items-center gap-2">
                        <ShareBar value={m.share} className="w-24" label={`${m.provider}/${m.model} share`} />
                        <span className="w-12 text-right text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                          {fmtPct(m.share)}
                        </span>
                      </span>
                    </TD>
                  </TRow>
                ))}
              </tbody>
            </TableFrame>
          )}

          {s.byModel.length === 0 && (
            <EmptyLine>
              No attributed model spend in window — every inference is still unattributed.
            </EmptyLine>
          )}

          {s.perCompletedOutcome !== null && s.perCompletedOutcome.count > 0 && (
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              {s.perCompletedOutcome.count} completed outcome
              {s.perCompletedOutcome.count === 1 ? "" : "s"} · mean{" "}
              {fmtUsd(s.perCompletedOutcome.meanMicros)} · median{" "}
              {fmtUsd(s.perCompletedOutcome.medianMicros)} · p90{" "}
              {fmtUsd(s.perCompletedOutcome.p90Micros)}
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Cost-per-outcome table (finops.outcomes)
   ------------------------------------------------------------------------- */

function OutcomesTable(): React.JSX.Element {
  const outcomes = useQuery<OutcomeRow[]>({
    queryKey: [SOVEREIGN_CHANNELS.finopsOutcomes],
    queryFn: async () => asOutcomes(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.finopsOutcomes, {})),
  });

  const rows = outcomes.data ?? [];
  const totalMicros = rows.reduce((sum, o) => sum + o.totalMicros, 0);
  const wasteMicros = rows.reduce((sum, o) => sum + o.wasteMicros, 0);
  const contributions = rows.reduce((sum, o) => sum + o.contributions.length, 0);

  return (
    <Panel
      icon={Gauge}
      title="Cost per outcome"
      sub={
        rows.length > 0
          ? `${rows.length} completed outcome${rows.length === 1 ? "" : "s"} · ${contributions} contributing inference${contributions === 1 ? "" : "s"}`
          : "what each completed outcome actually cost, end to end"
      }
    >
      {outcomes.isLoading && <PanelLoading lines={4} label="Reading the outcome costs" />}
      {outcomes.isError && (
        <ErrorLine>Outcome costs unavailable — {outcomes.error.message}</ErrorLine>
      )}

      {!outcomes.isLoading && !outcomes.isError && (
        <TableFrame className="max-h-96">
          <THead>
            <tr>
              <TH>outcome</TH>
              <TH>kind</TH>
              <TH>contribs</TH>
              <TH>total</TH>
              <TH>waste</TH>
              <TH>completed</TH>
            </tr>
          </THead>
          <tbody>
            {rows.map((o) => (
              <TRow key={o.outcomeId}>
                <TD className="max-w-56">
                  <span className="block truncate" title={o.label}>
                    {o.label}
                  </span>
                </TD>
                <TD>
                  <Chip>{o.kind}</Chip>
                </TD>
                <TD className="tabular-nums text-muted-foreground">{o.contributions.length}</TD>
                <TD className="tabular-nums">{fmtUsd(o.totalMicros)}</TD>
                <TD>
                  <span className={o.wasteMicros > 0 ? "tabular-nums text-destructive" : "text-muted-foreground"}>
                    {o.wasteMicros > 0 ? fmtUsd(o.wasteMicros) : "—"}
                  </span>
                </TD>
                <TD className="text-muted-foreground">{relTime(o.completedAt)}</TD>
              </TRow>
            ))}
          </tbody>
          {rows.length > 0 && (
            <tfoot className="border-t border-border bg-secondary/40">
              <tr>
                <TD className="font-medium">totals</TD>
                <TD />
                <TD className="tabular-nums text-muted-foreground">{contributions}</TD>
                <TD className="tabular-nums font-medium">{fmtUsd(totalMicros)}</TD>
                <TD>
                  <span className={wasteMicros > 0 ? "tabular-nums text-destructive" : "text-muted-foreground"}>
                    {wasteMicros > 0 ? fmtUsd(wasteMicros) : "—"}
                  </span>
                </TD>
                <TD className="text-muted-foreground">
                  {rows.length} outcome{rows.length === 1 ? "" : "s"}
                </TD>
              </tr>
            </tfoot>
          )}
        </TableFrame>
      )}

      {!outcomes.isLoading && !outcomes.isError && rows.length === 0 && (
        <EmptyLine>
          No completed outcomes yet — costs land here when tasks finish and their receipts roll up.
        </EmptyLine>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Root
   ------------------------------------------------------------------------- */

/** The FinOps + router console (inner). */
export function FinOpsView(): React.JSX.Element {
  return (
    <SovereignPage
      title="FinOps"
      subtitle="What each finished job cost, and the limits that stop overspending."
      meta={
        <span className="text-[length:var(--t-11)] text-muted-foreground">
          micros are USD × 1e6, straight from the ledger
        </span>
      }
    >
      <RouterHeader />
      <BreakersBoard />
      <SummaryPanel />
      <OutcomesTable />
    </SovereignPage>
  );
}

/** Module entry. */
export default function FinOpsModule(): React.JSX.Element {
  return (
    <SovereignQueryProvider>
      <FinOpsView />
    </SovereignQueryProvider>
  );
}
