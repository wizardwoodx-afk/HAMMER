"use client";

/* ============================================================================
   SOVEREIGN · KERNEL
   ----------------------------------------------------------------------------
   The deterministic policy kernel's console: the four privilege rings with
   their exhaustive surface map plus an honest surface → required-ring
   lookup, the trace feed of recent policy evaluations (verdict, matched
   rule, audited μs), the escalation ladder over autonomy error budgets, and
   the cross-model voting panel (propose, vote, review rounds with ballots
   and the human-tiebreak badge). Every panel reads a real `kernel.*`
   channel; responses are narrowed at this boundary.
   ========================================================================= */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/orbit-toast";
import {
  ArrowRight,
  Ban,
  HelpCircle,
  Layers,
  ListTree,
  MessagesSquare,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Timer,
  TrendingDown,
  TrendingUp,
  UserCheck,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  SOVEREIGN_CHANNELS,
  invokeSovereignOrThrow,
  isRecord,
  num,
  relTime,
  str,
} from "@/lib/sovereign-bridge";
import {
  Chip,
  EmptyLine,
  ErrorLine,
  Mono,
  Panel,
  PanelLoading,
  SELECT_CLASS,
  ShareBar,
  SovereignPage,
  SovereignQueryProvider,
  TableFrame,
  TD,
  TH,
  THead,
  TRow,
  toneFor,
} from "./shared";

/* ---------------------------------------------------------------------------
   View models
   ------------------------------------------------------------------------- */

type Ring = "ring0" | "ring1" | "ring2" | "ring3";
type Verdict = "allow" | "ask" | "block";

interface PolicyTrace {
  id: string;
  at: string;
  surface: string;
  coworkerId: string | null;
  ring: Ring;
  verdict: Verdict;
  matchedRule: string;
  evalMicros: number;
}

interface EscalationEvent {
  id: string;
  at: string;
  coworkerId: string;
  direction: "tightened" | "loosened";
  from: Verdict;
  to: Verdict;
  reason: string;
  budgetRemainingPercent: number;
}

interface BallotRow {
  provider: string;
  model: string;
  verdict: "approve" | "reject" | "abstain";
  confidence: number;
}

interface RoundRow {
  id: string;
  at: string;
  proposal: string;
  ballots: BallotRow[];
  outcome: "approved" | "rejected" | "tie";
  humanTiebreak: boolean;
}

interface RingTables {
  order: Ring[];
  surfaceMap: Record<string, Ring>;
}

/* ---------------------------------------------------------------------------
   Narrowing
   ------------------------------------------------------------------------- */

const RINGS: readonly Ring[] = ["ring0", "ring1", "ring2", "ring3"] as const;

function isRing(value: unknown): value is Ring {
  return value === "ring0" || value === "ring1" || value === "ring2" || value === "ring3";
}

function isVerdict(value: unknown): value is Verdict {
  return value === "allow" || value === "ask" || value === "block";
}

function toRingTables(raw: unknown): RingTables {
  if (!isRecord(raw) || !isRecord(raw.surfaceMap)) {
    return { order: [...RINGS], surfaceMap: {} };
  }
  const surfaceMap: Record<string, Ring> = {};
  for (const [surface, ring] of Object.entries(raw.surfaceMap)) {
    if (isRing(ring)) surfaceMap[surface] = ring;
  }
  const order = Array.isArray(raw.order) ? raw.order.filter(isRing) : [...RINGS];
  return { order: order.length > 0 ? order : [...RINGS], surfaceMap };
}

function toTraces(raw: unknown): PolicyTrace[] {
  if (!isRecord(raw) || !Array.isArray(raw.traces)) return [];
  const out: PolicyTrace[] = [];
  for (const row of raw.traces) {
    if (!isRecord(row) || !isRing(row.ring) || !isVerdict(row.verdict)) continue;
    out.push({
      id: str(row.id),
      at: str(row.at),
      surface: str(row.surface, "(unknown surface)"),
      coworkerId: typeof row.coworkerId === "string" ? row.coworkerId : null,
      ring: row.ring,
      verdict: row.verdict,
      matchedRule: str(row.matchedRule, "—"),
      evalMicros: Math.max(0, Math.round(num(row.evalMicros))),
    });
  }
  return out;
}

function toEscalations(raw: unknown): EscalationEvent[] {
  if (!isRecord(raw) || !Array.isArray(raw.escalations)) return [];
  const out: EscalationEvent[] = [];
  for (const row of raw.escalations) {
    if (
      !isRecord(row) ||
      !isVerdict(row.from) ||
      !isVerdict(row.to) ||
      (row.direction !== "tightened" && row.direction !== "loosened")
    ) {
      continue;
    }
    out.push({
      id: str(row.id),
      at: str(row.at),
      coworkerId: str(row.coworkerId),
      direction: row.direction,
      from: row.from,
      to: row.to,
      reason: str(row.reason, "—"),
      budgetRemainingPercent: Math.min(100, Math.max(0, num(row.budgetRemainingPercent))),
    });
  }
  return out;
}

function isBallotVerdict(value: unknown): value is BallotRow["verdict"] {
  return value === "approve" || value === "reject" || value === "abstain";
}

function isOutcome(value: unknown): value is RoundRow["outcome"] {
  return value === "approved" || value === "rejected" || value === "tie";
}

function toRound(row: unknown): RoundRow | null {
  if (!isRecord(row) || typeof row.id !== "string" || !isOutcome(row.outcome)) return null;
  const ballots: BallotRow[] = [];
  if (Array.isArray(row.ballots)) {
    for (const b of row.ballots) {
      if (!isRecord(b) || !isBallotVerdict(b.verdict)) continue;
      ballots.push({
        provider: str(b.provider, "(provider)"),
        model: str(b.model, "(model)"),
        verdict: b.verdict,
        confidence: Math.min(1, Math.max(0, num(b.confidence))),
      });
    }
  }
  return {
    id: row.id,
    at: str(row.at),
    proposal: str(row.proposal, "(no proposal text)"),
    ballots,
    outcome: row.outcome,
    humanTiebreak: row.humanTiebreak === true,
  };
}

function toRounds(raw: unknown): RoundRow[] {
  if (!isRecord(raw) || !Array.isArray(raw.rounds)) return [];
  const out: RoundRow[] = [];
  for (const row of raw.rounds) {
    const round = toRound(row);
    if (round !== null) out.push(round);
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Formatting
   ------------------------------------------------------------------------- */

/** Format an evaluation time: sub-millisecond budgets in μs. */
function fmtMicros(micros: number): string {
  if (micros < 1000) return `${micros}μs`;
  if (micros < 1_000_000) return `${(micros / 1000).toFixed(1)}ms`;
  return `${(micros / 1_000_000).toFixed(2)}s`;
}

/* ---------------------------------------------------------------------------
   Queries
   ------------------------------------------------------------------------- */

const QK_RINGS = ["kernel", "rings"] as const;
const QK_TRACES = ["kernel", "traces"] as const;
const QK_ESCALATIONS = ["kernel", "escalations"] as const;
const QK_VOTES = ["kernel", "votes"] as const;

function useKernelRings() {
  return useQuery<RingTables>({
    queryKey: QK_RINGS,
    queryFn: async () =>
      toRingTables(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.kernelRings, {})),
    retryOnMount: false,
  });
}

function useKernelTraces(limit: number) {
  return useQuery<PolicyTrace[]>({
    queryKey: [...QK_TRACES, limit] as const,
    queryFn: async () =>
      toTraces(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.kernelTraces, { limit })),
    retryOnMount: false,
  });
}

function useKernelEscalations() {
  return useQuery<EscalationEvent[]>({
    queryKey: QK_ESCALATIONS,
    queryFn: async () =>
      toEscalations(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.kernelEscalations, {})),
    retryOnMount: false,
  });
}

function useKernelVotes() {
  return useQuery<RoundRow[]>({
    queryKey: QK_VOTES,
    queryFn: async () => toRounds(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.kernelVotes, {})),
    retryOnMount: false,
  });
}

/* ---------------------------------------------------------------------------
   Rings reference
   ------------------------------------------------------------------------- */

const RING_BLURB: Record<Ring, string> = {
  ring0: "kernel / infrastructure — shell, secrets, fleet control",
  ring1: "workspace — files, memory, skills, model calls",
  ring2: "analysis + external comms — network, mail, a11y, clipboard",
  ring3: "untrusted content — parsing and browsing the outside world",
};

const RING_TONE: Record<Ring, string> = {
  ring0: "border-destructive/35",
  ring1: "border-warning/35",
  ring2: "border-success/35",
  ring3: "border-ring/35",
};

function RingCard({ ring, surfaces }: { ring: Ring; surfaces: string[] }): React.JSX.Element {
  return (
    <article
      className={`flex flex-col gap-1.5 rounded-[var(--shape-control)] border px-3 py-2.5 ${RING_TONE[ring]}`}
    >
      <header className="flex items-baseline justify-between">
        <h3 className="font-mono text-[length:var(--t-13)] font-bold text-foreground">{ring}</h3>
        <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {surfaces.length} surfaces
        </span>
      </header>
      <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
        {RING_BLURB[ring]}
      </p>
      <div className="scrollbar-minimal flex max-h-36 flex-wrap gap-1 overflow-y-auto">
        {surfaces.length === 0 ? (
          <span className="text-[length:var(--t-11)] text-muted-foreground">no surfaces pinned</span>
        ) : (
          surfaces.map((s) => (
            <code
              key={s}
              className="rounded-[4px] bg-secondary/70 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground"
            >
              {s}
            </code>
          ))
        )}
      </div>
    </article>
  );
}

function RingsPanel(): React.JSX.Element {
  const tables = useKernelRings();
  const [surface, setSurface] = useState("");
  const [lookup, setLookup] = useState<{ surface: string; requiredRing: Ring } | null>(null);

  const data = tables.data;
  const grouped =
    data !== undefined
      ? RINGS.map((ring) => ({
          ring,
          surfaces: Object.entries(data.surfaceMap)
            .filter(([, r]) => r === ring)
            .map(([s]) => s)
            .sort(),
        }))
      : RINGS.map((ring) => ({ ring, surfaces: [] as string[] }));

  const ask = useMutation({
    mutationFn: async (payload: { surface: string }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.kernelRingSave, payload),
    onSuccess: (raw, payload) => {
      if (!isRecord(raw) || !isRing(raw.requiredRing)) {
        toast.error("The kernel returned no ring for that surface");
        setLookup(null);
        return;
      }
      setLookup({ surface: payload.surface, requiredRing: raw.requiredRing });
      toast.success(`"${payload.surface}" requires ${raw.requiredRing}`);
    },
    onError: (e: Error) => {
      setLookup(null);
      toast.error(e.message);
    },
  });

  return (
    <Panel
      icon={Layers}
      title="Rings reference"
      sub="everything not listed is structurally denied — lower ring = more privilege"
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ask.isPending && surface.trim().length > 0) {
            ask.mutate({ surface: surface.trim() });
          }
        }}
      >
        <Input
          value={surface}
          onChange={(e) => {
            setSurface(e.target.value);
            setLookup(null);
          }}
          placeholder="surface id (e.g. fs.write.workspace)"
          aria-label="Surface to look up"
          spellCheck={false}
          className="h-8 min-w-48 flex-1 font-mono text-[length:var(--t-12)]"
        />
        <Button type="submit" size="sm" disabled={ask.isPending || surface.trim().length === 0}>
          <Search /> {ask.isPending ? "Asking the kernel…" : "surface → required ring"}
        </Button>
        {lookup !== null && (
          <span
            className="flex items-center gap-1.5 rounded-[var(--shape-control)] border border-ring/35 bg-ring/8 px-2.5 py-1 text-ring"
            data-testid="kernel-lookup-result"
          >
            <HelpCircle className="size-3" />
            <Mono>{lookup.surface}</Mono>
            <ArrowRight className="size-3" />
            <Chip tone={toneFor(lookup.requiredRing)}>{lookup.requiredRing}</Chip>
          </span>
        )}
      </form>
      <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
        A lookup, not a save: the form reads the kernel&apos;s exhaustive ring map. Unknown surfaces
        are denied — the kernel will say so instead of guessing.
      </p>

      {tables.isError ? (
        <ErrorLine>The ring tables could not be read — {tables.error.message}.</ErrorLine>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {grouped.map((g) => (
            <RingCard key={g.ring} ring={g.ring} surfaces={g.surfaces} />
          ))}
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Trace feed
   ------------------------------------------------------------------------- */

function TracesPanel(): React.JSX.Element {
  const qc = useQueryClient();
  const [limit, setLimit] = useState("50");
  const parsedLimit = Math.min(500, Math.max(1, Math.round(Number(limit)) || 50));
  const traces = useKernelTraces(parsedLimit);
  const rows = traces.data ?? [];

  return (
    <Panel
      icon={ListTree}
      title="Trace feed"
      sub="every gate decision, with the matched rule and the audited evaluation time"
    >
      <div className="flex flex-wrap items-center gap-2">
        <label
          className="text-[length:var(--t-11)] text-muted-foreground"
          htmlFor="si-kernel-trace-limit"
        >
          rows
        </label>
        <select
          id="si-kernel-trace-limit"
          className={SELECT_CLASS}
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
          aria-label="Trace rows"
        >
          <option value="25">25</option>
          <option value="50">50</option>
          <option value="150">150</option>
        </select>
        <Button
          variant="outline"
          size="sm"
          disabled={traces.isFetching}
          onClick={() => void qc.invalidateQueries({ queryKey: QK_TRACES })}
        >
          <RefreshCw /> {traces.isFetching ? "Reading…" : "Refresh"}
        </Button>
      </div>

      {traces.isError ? (
        <ErrorLine>The trace journal could not be read — {traces.error.message}.</ErrorLine>
      ) : rows.length === 0 ? (
        <EmptyLine>
          No policy evaluations recorded yet. Each gated tool call appends its decision here with
          the rule that made it.
        </EmptyLine>
      ) : (
        <TableFrame className="max-h-80">
          <THead>
            <tr>
              <TH>Surface</TH>
              <TH>Ring</TH>
              <TH>Verdict</TH>
              <TH>Matched rule</TH>
              <TH>Eval</TH>
              <TH>When</TH>
            </tr>
          </THead>
          <tbody>
            {rows.map((t) => (
              <TRow key={t.id}>
                <TD className="max-w-56">
                  <Mono title={t.surface}>{t.surface}</Mono>
                </TD>
                <TD>
                  <Chip tone={toneFor(t.ring)}>{t.ring}</Chip>
                </TD>
                <TD>
                  <span className="flex items-center gap-1">
                    <Chip tone={toneFor(t.verdict)}>
                      {t.verdict === "allow" && <ShieldCheck className="size-3" />}
                      {t.verdict === "block" && <Ban className="size-3" />}
                      {t.verdict === "ask" && <UserCheck className="size-3" />}
                      {t.verdict}
                    </Chip>
                  </span>
                </TD>
                <TD className="max-w-64">
                  <span
                    className="block truncate font-mono text-[length:var(--t-11)] text-muted-foreground"
                    title={t.matchedRule}
                  >
                    {t.matchedRule}
                  </span>
                </TD>
                <TD>
                  <span className="flex items-center gap-1 tabular-nums text-muted-foreground">
                    <Timer className="size-3" /> {fmtMicros(t.evalMicros)}
                  </span>
                </TD>
                <TD className="text-muted-foreground">{relTime(t.at)}</TD>
              </TRow>
            ))}
          </tbody>
        </TableFrame>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Escalation ladder
   ------------------------------------------------------------------------- */

function EscalationsPanel(): React.JSX.Element {
  const escalations = useKernelEscalations();
  const rows = escalations.data ?? [];

  return (
    <Panel
      icon={TrendingDown}
      title="Escalation ladder"
      sub="error budgets steer autonomy — burn tightens, recovery loosens"
    >
      {escalations.isError ? (
        <ErrorLine>The escalation ledger could not be read — {escalations.error.message}.</ErrorLine>
      ) : rows.length === 0 ? (
        <EmptyLine>
          No autonomy changes recorded. When a coworker&apos;s error budget burns down, the kernel
          tightens their verdicts here; SLO recovery loosens them back.
        </EmptyLine>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {rows.map((e) => (
            <li
              key={e.id}
              className={
                e.direction === "tightened"
                  ? "flex items-start gap-2.5 rounded-[var(--shape-control)] border border-border border-l-2 border-l-destructive px-3 py-2"
                  : "flex items-start gap-2.5 rounded-[var(--shape-control)] border border-border border-l-2 border-l-success px-3 py-2"
              }
            >
              <span
                className={
                  e.direction === "tightened"
                    ? "mt-0.5 text-destructive"
                    : "mt-0.5 text-success"
                }
              >
                {e.direction === "tightened" ? (
                  <TrendingDown className="size-3.5" />
                ) : (
                  <TrendingUp className="size-3.5" />
                )}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Mono>{e.coworkerId}</Mono>
                  <Chip tone={toneFor(e.from)}>{e.from}</Chip>
                  <ArrowRight className="size-3 text-muted-foreground" />
                  <Chip tone={toneFor(e.to)}>{e.to}</Chip>
                  <Chip tone={toneFor(e.direction)}>{e.direction}</Chip>
                </div>
                <p className="text-[length:var(--t-12)] text-muted-foreground">{e.reason}</p>
                <div className="flex items-center gap-2">
                  <span className="whitespace-nowrap text-[length:var(--t-11)] text-muted-foreground">
                    budget remaining {e.budgetRemainingPercent.toFixed(0)}%
                  </span>
                  <ShareBar
                    value={e.budgetRemainingPercent / 100}
                    tone={
                      e.budgetRemainingPercent < 25
                        ? "destructive"
                        : e.budgetRemainingPercent < 60
                          ? "warning"
                          : "success"
                    }
                    className="flex-1"
                    label="Budget remaining"
                  />
                </div>
              </div>
              <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                {relTime(e.at)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Voting panel
   ------------------------------------------------------------------------- */

function BallotRowView({ ballot }: { ballot: BallotRow }): React.JSX.Element {
  return (
    <li className="grid grid-cols-[1fr_70px_96px] items-center gap-2 rounded-[6px] px-2 py-1 hover:bg-accent/40">
      <span className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
        {ballot.provider}/{ballot.model}
      </span>
      <Chip tone={toneFor(ballot.verdict)} className="justify-center">
        {ballot.verdict}
      </Chip>
      <span className="text-right text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {(ballot.confidence * 100).toFixed(0)}% confidence
      </span>
    </li>
  );
}

function VotingPanel(): React.JSX.Element {
  const qc = useQueryClient();
  const votes = useKernelVotes();
  const [proposal, setProposal] = useState("");

  const vote = useMutation({
    mutationFn: async (payload: { proposal: string }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.kernelVote, payload),
    onSuccess: (raw, payload) => {
      const round = toRound(raw);
      const outcome = round?.outcome ?? "unknown";
      toast.success(`Vote concluded — outcome: ${outcome}`);
      if (round !== null) {
        toast.message(
          round.humanTiebreak
            ? "The models tied — the human tie-breaker decided this one."
            : `${round.ballots.length} ballots cast for "${payload.proposal.slice(0, 60)}"`,
        );
      }
      setProposal("");
      void qc.invalidateQueries({ queryKey: QK_VOTES });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rounds = votes.data ?? [];

  return (
    <Panel
      icon={MessagesSquare}
      title="Cross-model voting"
      sub="consequential proposals go to a majority vote across models"
    >
      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!vote.isPending && proposal.trim().length > 0) {
            vote.mutate({ proposal: proposal.trim() });
          }
        }}
      >
        <Textarea
          value={proposal}
          onChange={(e) => setProposal(e.target.value)}
          placeholder="the consequential proposal to put to a vote (e.g. delete the production dataset)"
          aria-label="Proposal to vote on"
          rows={3}
          className="min-h-14 text-[length:var(--t-12)]"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[length:var(--t-11)] text-muted-foreground">
            at least two models must answer; ties fall to the human tie-breaker
          </span>
          <Button type="submit" size="sm" disabled={vote.isPending || proposal.trim().length === 0}>
            <Play /> {vote.isPending ? "Voting…" : "Call the vote"}
          </Button>
        </div>
      </form>

      {votes.isError ? (
        <ErrorLine>The voting ledger could not be read — {votes.error.message}.</ErrorLine>
      ) : rounds.length === 0 ? (
        <EmptyLine>
          No voting rounds yet. When a proposal is consequential enough, the kernel asks several
          models to vote before it acts; each round is journaled here.
        </EmptyLine>
      ) : (
        <div className="scrollbar-minimal flex max-h-96 flex-col gap-1.5 overflow-y-auto">
          {rounds.map((r) => (
            <article
              key={r.id}
              className="flex flex-col gap-1.5 rounded-[var(--shape-control)] border border-border px-3 py-2"
            >
              <header className="flex flex-col gap-1">
                <p className="text-[length:var(--t-12)] text-foreground">{r.proposal}</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Chip tone={toneFor(r.outcome)}>{r.outcome}</Chip>
                  {r.humanTiebreak && (
                    <span
                      className="flex items-center gap-1 rounded-full border border-dashed border-warning/55 px-2 py-0.5 text-[length:var(--t-11)] text-warning"
                      title="the models tied; a human decided"
                    >
                      <UserCheck className="size-3" /> human tiebreak
                    </span>
                  )}
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {relTime(r.at)}
                  </span>
                </div>
              </header>
              {r.ballots.length === 0 ? (
                <p className="text-[length:var(--t-11)] text-muted-foreground">
                  no ballots recorded for this round
                </p>
              ) : (
                <ul className="flex flex-col gap-0.5">
                  {r.ballots.map((b) => (
                    <BallotRowView key={`${b.provider}-${b.model}`} ballot={b} />
                  ))}
                </ul>
              )}
            </article>
          ))}
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Root
   ------------------------------------------------------------------------- */

/** The kernel console (inner). */
export function KernelConsoleView(): React.JSX.Element {
  const rings = useKernelRings();
  const traces = useKernelTraces(50);

  const loading = rings.isLoading || traces.isLoading;

  return (
    <SovereignPage
      title="Kernel"
      subtitle="The rules every agent has to follow, and each time one was applied."
    >
      {loading ? (
        <PanelLoading lines={4} label="Reading kernel state" />
      ) : (
        <>
          <RingsPanel />
          <TracesPanel />
          <EscalationsPanel />
          <VotingPanel />
        </>
      )}
    </SovereignPage>
  );
}

/** Module entry. */
export default function KernelModule(): React.JSX.Element {
  return (
    <SovereignQueryProvider>
      <KernelConsoleView />
    </SovereignQueryProvider>
  );
}
