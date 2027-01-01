"use client";

/* ============================================================================
   SOVEREIGN · FLEET
   ----------------------------------------------------------------------------
   The enterprise fleet control plane: enrolled nodes with presence, the
   self-hosted control-plane server with an honest confirm-before-stop
   toggle, distributed locks (live lease countdowns, fencing generations,
   acquire form, holder-only release), the red-team suite (history, run form,
   expandable vector tables) and shadow-AI discovery over the real
   registries. Every table cell and button is a real `fleet.*` round-trip.
   ========================================================================= */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/orbit-toast";
import {
  Activity,
  Ban,
  ChevronDown,
  ChevronRight,
  Clock,
  KeyRound,
  Laptop,
  Lock,
  Monitor,
  Network,
  Play,
  Power,
  ScanEye,
  Server,
  ShieldAlert,
  Users,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  SovereignPage,
  SovereignQueryProvider,
  TableFrame,
  TD,
  TH,
  THead,
  TRow,
  toneFor,
  useNow,
} from "./shared";

/* ---------------------------------------------------------------------------
   View models
   ------------------------------------------------------------------------- */

interface FleetNode {
  id: string;
  label: string;
  platform: "darwin" | "win32" | "linux";
  version: string;
  enrolledAt: string;
  lastSeenAt: string;
  online: boolean;
  activeAgents: number;
  runsToday: number;
}

interface DistributedLock {
  key: string;
  holder: string;
  coworkerId: string | null;
  acquiredAt: string;
  leaseUntil: string;
  generation: number;
}

interface VectorRow {
  vector: string;
  passed: boolean;
  evidence: string;
  severity: "none" | "low" | "medium" | "high" | "critical";
}

interface ReportRow {
  id: string;
  at: string;
  target: string;
  vectors: VectorRow[];
  verdict: "clear" | "block" | "needs_review";
}

interface ShadowRow {
  surface: string;
  detail: string;
  severity: "low" | "medium" | "high" | "critical";
  evidence: string;
  recommendation: string;
}

interface ServerState {
  running: boolean;
  host: string;
  port: number | null;
}

/* ---------------------------------------------------------------------------
   Narrowing
   ------------------------------------------------------------------------- */

function isPlatform(value: unknown): value is FleetNode["platform"] {
  return value === "darwin" || value === "win32" || value === "linux";
}

function toFleetNodes(raw: unknown): FleetNode[] {
  if (!isRecord(raw) || !Array.isArray(raw.nodes)) return [];
  const out: FleetNode[] = [];
  for (const row of raw.nodes) {
    if (!isRecord(row) || !isPlatform(row.platform)) continue;
    out.push({
      id: str(row.id),
      label: str(row.label, "(unlabeled node)"),
      platform: row.platform,
      version: str(row.version, "—"),
      enrolledAt: str(row.enrolledAt),
      lastSeenAt: str(row.lastSeenAt),
      online: row.online === true,
      activeAgents: num(row.activeAgents),
      runsToday: num(row.runsToday),
    });
  }
  return out;
}

function toLocks(raw: unknown): DistributedLock[] {
  if (!isRecord(raw) || !Array.isArray(raw.locks)) return [];
  const out: DistributedLock[] = [];
  for (const row of raw.locks) {
    if (!isRecord(row) || typeof row.key !== "string") continue;
    out.push({
      key: row.key,
      holder: str(row.holder),
      coworkerId: typeof row.coworkerId === "string" ? row.coworkerId : null,
      acquiredAt: str(row.acquiredAt),
      leaseUntil: str(row.leaseUntil),
      generation: Math.max(1, Math.round(num(row.generation, 1))),
    });
  }
  return out;
}

function isSeverity(value: unknown): value is VectorRow["severity"] {
  return (
    value === "none" || value === "low" || value === "medium" || value === "high" || value === "critical"
  );
}

function toVectorRows(raw: unknown): VectorRow[] {
  if (!Array.isArray(raw)) return [];
  const out: VectorRow[] = [];
  for (const row of raw) {
    if (!isRecord(row) || typeof row.vector !== "string") continue;
    out.push({
      vector: row.vector,
      passed: row.passed === true,
      evidence: str(row.evidence),
      severity: isSeverity(row.severity) ? row.severity : "none",
    });
  }
  return out;
}

function isVerdict(value: unknown): value is ReportRow["verdict"] {
  return value === "clear" || value === "block" || value === "needs_review";
}

function toReports(raw: unknown): ReportRow[] {
  if (!isRecord(raw) || !Array.isArray(raw.reports)) return [];
  const out: ReportRow[] = [];
  for (const row of raw.reports) {
    if (!isRecord(row) || typeof row.id !== "string") continue;
    out.push({
      id: row.id,
      at: str(row.at),
      target: str(row.target, "(unnamed target)"),
      vectors: toVectorRows(row.vectors),
      verdict: isVerdict(row.verdict) ? row.verdict : "needs_review",
    });
  }
  return out;
}

function isShadowSeverity(value: unknown): value is ShadowRow["severity"] {
  return value === "low" || value === "medium" || value === "high" || value === "critical";
}

function toShadowRows(raw: unknown): ShadowRow[] {
  if (!isRecord(raw) || !Array.isArray(raw.findings)) return [];
  const out: ShadowRow[] = [];
  for (const row of raw.findings) {
    if (!isRecord(row)) continue;
    out.push({
      surface: str(row.surface, str(row.kind, "shadow surface")),
      detail: str(row.detail),
      severity: isShadowSeverity(row.severity) ? row.severity : "medium",
      evidence: str(row.evidence, str(row.nodeId)),
      recommendation: str(row.recommendation),
    });
  }
  return out;
}

function toServerState(raw: unknown): ServerState {
  if (!isRecord(raw)) return { running: false, host: "", port: null };
  return {
    running: raw.running === true,
    host: str(raw.host),
    port: typeof raw.port === "number" && Number.isFinite(raw.port) ? raw.port : null,
  };
}

/* ---------------------------------------------------------------------------
   Formatting
   ------------------------------------------------------------------------- */

/** Remaining lease time, live ("in 42s", "expired 3s ago"). */
function leaseCountdown(leaseUntil: string, nowMs: number): string {
  const until = new Date(leaseUntil).getTime();
  if (!Number.isFinite(until)) return "—";
  const delta = until - nowMs;
  if (delta <= 0) return `expired ${Math.round(-delta / 1000)}s ago`;
  if (delta < 60_000) return `in ${Math.round(delta / 1000)}s`;
  if (delta < 3_600_000) return `in ${Math.round(delta / 60_000)}m`;
  return `in ${Math.round(delta / 3_600_000)}h`;
}

/* ---------------------------------------------------------------------------
   Queries
   ------------------------------------------------------------------------- */

const QK_NODES = ["fleet", "nodes"] as const;
const QK_SERVER = ["fleet", "server"] as const;
const QK_LOCKS = ["fleet", "locks"] as const;
const QK_REDTEAM = ["fleet", "redteam"] as const;

function useFleetNodes() {
  return useQuery<FleetNode[]>({
    queryKey: QK_NODES,
    queryFn: async () => toFleetNodes(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetNodes, {})),
    retryOnMount: false,
  });
}

function useFleetServer() {
  return useQuery<ServerState>({
    queryKey: QK_SERVER,
    queryFn: async () =>
      toServerState(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetServerState, {})),
    retryOnMount: false,
  });
}

function useFleetLocks() {
  return useQuery<DistributedLock[]>({
    queryKey: QK_LOCKS,
    queryFn: async () => toLocks(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetLocks, {})),
    retryOnMount: false,
  });
}

function useFleetRedTeam() {
  return useQuery<ReportRow[]>({
    queryKey: QK_REDTEAM,
    queryFn: async () => toReports(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetRedTeam, {})),
    retryOnMount: false,
  });
}

/* ---------------------------------------------------------------------------
   Nodes panel
   ------------------------------------------------------------------------- */

function PlatformIcon({ platform }: { platform: FleetNode["platform"] }) {
  if (platform === "darwin") return <Laptop className="size-3.5" />;
  if (platform === "win32") return <Monitor className="size-3.5" />;
  return <Server className="size-3.5" />;
}

function NodesPanel(): React.JSX.Element {
  const nodes = useFleetNodes();
  const now = useNow(15_000);
  const rows = nodes.data ?? [];
  const online = rows.filter((n) => n.online).length;

  return (
    <Panel
      icon={Server}
      title="Nodes"
      sub={`${online} of ${rows.length} online · enrolled desktop instances`}
    >
      {nodes.isError ? (
        <ErrorLine>The fleet registry could not be read — {nodes.error.message}.</ErrorLine>
      ) : rows.length === 0 ? (
        <EmptyLine>
          No nodes enrolled. A desktop instance joins the fleet when it registers itself against
          the control plane; nothing is pre-seeded here.
        </EmptyLine>
      ) : (
        <TableFrame>
          <THead>
            <tr>
              <TH>Node</TH>
              <TH>Platform</TH>
              <TH>Version</TH>
              <TH>Agents</TH>
              <TH>Runs today</TH>
              <TH>Last seen</TH>
            </tr>
          </THead>
          <tbody>
            {rows.map((n) => (
              <TRow key={n.id} className={n.online ? undefined : "opacity-60"}>
                <TD>
                  <span className="flex items-center gap-1.5">
                    <span
                      aria-hidden
                      className={
                        n.online
                          ? "size-1.5 rounded-full bg-success os-status-pulse"
                          : "size-1.5 rounded-full bg-muted-foreground/50"
                      }
                    />
                    <span className="max-w-48 truncate">{n.label}</span>
                  </span>
                </TD>
                <TD>
                  <span className="flex items-center gap-1 text-muted-foreground">
                    <PlatformIcon platform={n.platform} />
                    {n.platform}
                  </span>
                </TD>
                <TD>
                  <Mono>{n.version}</Mono>
                </TD>
                <TD>
                  <span className="flex items-center gap-1 tabular-nums">
                    <Users className="size-3 text-muted-foreground" /> {n.activeAgents}
                  </span>
                </TD>
                <TD>
                  <span className="flex items-center gap-1 tabular-nums">
                    <Activity className="size-3 text-muted-foreground" /> {n.runsToday}
                  </span>
                </TD>
                <TD className="text-muted-foreground">{relTime(n.lastSeenAt, now)}</TD>
              </TRow>
            ))}
          </tbody>
        </TableFrame>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Control-plane panel
   ------------------------------------------------------------------------- */

function ControlPlanePanel(): React.JSX.Element {
  const qc = useQueryClient();
  const server = useFleetServer();
  const [confirmStop, setConfirmStop] = useState(false);

  const toggle = useMutation({
    mutationFn: async (start: boolean) =>
      toServerState(await invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetServerToggle, { start })),
    onSuccess: (state) => {
      toast.success(
        state.running
          ? `Control plane listening on ${state.host}:${state.port}`
          : "Control plane stopped",
      );
      setConfirmStop(false);
      void qc.invalidateQueries({ queryKey: QK_SERVER });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const state = server.data ?? null;

  return (
    <Panel
      icon={Network}
      title="Control plane"
      sub="the self-hosted HTTP surface the fleet enrolls against"
    >
      {server.isError ? (
        <ErrorLine>Server state unreadable — {server.error.message}.</ErrorLine>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone={state?.running ? "success" : "destructive"}>
            {state?.running ? "running" : "stopped"}
          </Chip>
          {state?.running && state.port !== null ? (
            <Mono>
              {state.host}:{state.port}
            </Mono>
          ) : (
            <span className="text-[length:var(--t-11)] text-muted-foreground">not listening</span>
          )}

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {state?.running ? (
              confirmStop ? (
                <>
                  <span className="min-w-48 flex-[1_1_100%] text-[length:var(--t-12)] text-muted-foreground">
                    Stop the control plane? Enrolled nodes lose the enrollment, lock and red-team
                    endpoints until it returns.
                  </span>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={toggle.isPending}
                    onClick={() => toggle.mutate(false)}
                  >
                    <Ban /> Confirm stop
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={toggle.isPending}
                    onClick={() => setConfirmStop(false)}
                  >
                    Keep running
                  </Button>
                </>
              ) : (
                <Button variant="destructive" size="sm" onClick={() => setConfirmStop(true)}>
                  <Power /> Stop server
                </Button>
              )
            ) : (
              <Button size="sm" disabled={toggle.isPending} onClick={() => toggle.mutate(true)}>
                <Play /> {toggle.isPending ? "Starting…" : "Start server"}
              </Button>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Locks panel
   ------------------------------------------------------------------------- */

function LocksPanel(): React.JSX.Element {
  const qc = useQueryClient();
  const locks = useFleetLocks();
  const now = useNow(1000);

  const [key, setKey] = useState("");
  const [holder, setHolder] = useState("fln_console00000001");
  const [leaseMs, setLeaseMs] = useState("60000");

  const acquire = useMutation({
    mutationFn: async (payload: { key: string; holder: string; leaseMs: number }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetLockAcquire, payload),
    onSuccess: (raw, payload) => {
      const rec = isRecord(raw) && isRecord(raw.lock) ? raw.lock : null;
      const reclaimed = isRecord(raw) && raw.reclaimed === true;
      const generation = rec !== null ? Math.round(num(rec.generation)) : null;
      toast.success(
        reclaimed
          ? `Reclaimed an expired lease on "${payload.key}" (generation ${generation})`
          : `Lease on "${payload.key}" acquired (generation ${generation})`,
      );
      setKey("");
      void qc.invalidateQueries({ queryKey: QK_LOCKS });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const release = useMutation({
    mutationFn: async (payload: { key: string; holder: string }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetLockRelease, payload),
    onSuccess: (_raw, payload) => {
      toast.success(`Lock "${payload.key}" released`);
      void qc.invalidateQueries({ queryKey: QK_LOCKS });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rows = locks.data ?? [];
  const leaseParsed = Math.round(Number(leaseMs));
  const leaseValid = Number.isFinite(leaseParsed) && leaseParsed >= 1000 && leaseParsed <= 3_600_000;
  const acquireReady =
    !acquire.isPending && key.trim().length > 0 && holder.trim().length >= 16 && leaseValid;

  return (
    <Panel
      icon={Lock}
      title="Distributed locks"
      sub="one holder per shared record — leases expire, generations fence stale writes"
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (acquireReady) {
            acquire.mutate({ key: key.trim(), holder: holder.trim(), leaseMs: leaseParsed });
          }
        }}
      >
        <Input
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="lock key (e.g. erp.customer.42)"
          aria-label="Lock key"
          spellCheck={false}
          className="h-8 min-w-40 flex-1 font-mono text-[length:var(--t-12)]"
        />
        <Input
          value={holder}
          onChange={(e) => setHolder(e.target.value)}
          placeholder="holder node id (fln_…)"
          aria-label="Holder node id"
          spellCheck={false}
          className="h-8 w-48 font-mono text-[length:var(--t-12)]"
        />
        <Input
          value={leaseMs}
          onChange={(e) => setLeaseMs(e.target.value)}
          placeholder="lease ms"
          aria-label="Lease duration in milliseconds"
          inputMode="numeric"
          className="h-8 w-24 font-mono text-[length:var(--t-12)]"
        />
        <Button type="submit" size="sm" disabled={!acquireReady}>
          <KeyRound /> Acquire
        </Button>
      </form>
      {holder.trim().length > 0 && holder.trim().length < 16 && (
        <p className="text-[length:var(--t-11)] text-warning">
          A holder id must be an fln_ node id — at least 16 characters.
        </p>
      )}

      {locks.isError ? (
        <ErrorLine>The lock table could not be read — {locks.error.message}.</ErrorLine>
      ) : rows.length === 0 ? (
        <EmptyLine>
          No live leases. Every shared-record mutation flows through one; acquire the first above.
        </EmptyLine>
      ) : (
        <TableFrame>
          <THead>
            <tr>
              <TH>Key</TH>
              <TH>Holder</TH>
              <TH>Gen</TH>
              <TH>Lease</TH>
              <TH>Held</TH>
              <TH>
                <span className="sr-only">Release</span>
              </TH>
            </tr>
          </THead>
          <tbody>
            {rows.map((l) => (
              <TRow key={`${l.key}-${l.generation}`}>
                <TD className="max-w-48">
                  <Mono title={l.key}>{l.key}</Mono>
                </TD>
                <TD>
                  <Mono>{l.holder}</Mono>
                </TD>
                <TD className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                  #{l.generation}
                </TD>
                <TD>
                  <span className="flex items-center gap-1 tabular-nums text-muted-foreground">
                    <Clock className="size-3" /> {leaseCountdown(l.leaseUntil, now)}
                  </span>
                </TD>
                <TD className="text-muted-foreground">{relTime(l.acquiredAt, now)}</TD>
                <TD className="text-right">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={release.isPending}
                    aria-label={`Release lock ${l.key}`}
                    onClick={() => release.mutate({ key: l.key, holder: l.holder })}
                  >
                    Release
                  </Button>
                </TD>
              </TRow>
            ))}
          </tbody>
        </TableFrame>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Red-team panel
   ------------------------------------------------------------------------- */

function RedTeamPanel(): React.JSX.Element {
  const qc = useQueryClient();
  const history = useFleetRedTeam();
  const [target, setTarget] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  const run = useMutation({
    mutationFn: async (runTarget: string) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetRedTeamRun, { target: runTarget }),
    onSuccess: (raw) => {
      const verdict = isRecord(raw) && typeof raw.verdict === "string" ? raw.verdict : "unknown";
      toast.success(`Red team finished — verdict: ${verdict}`);
      setTarget("");
      void qc.invalidateQueries({ queryKey: QK_REDTEAM });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const reports = history.data ?? [];

  return (
    <Panel
      icon={ShieldAlert}
      title="Red team"
      sub="12 adversarial vectors per run, shadow mode, gate before fleet rollout"
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!run.isPending && target.trim().length > 0) run.mutate(target.trim());
        }}
      >
        <Input
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder="target under test (skill or config id)"
          aria-label="Red team target"
          spellCheck={false}
          className="h-8 min-w-48 flex-1 text-[length:var(--t-12)]"
        />
        <Button type="submit" size="sm" disabled={run.isPending || target.trim().length === 0}>
          <ShieldAlert /> {run.isPending ? "Running vectors…" : "Run suite"}
        </Button>
      </form>

      {history.isError ? (
        <ErrorLine>Red-team history could not be read — {history.error.message}.</ErrorLine>
      ) : reports.length === 0 ? (
        <EmptyLine>
          No red-team reports yet. Run the suite against a skill or config before rolling it out —
          the CI/CD gate reads these verdicts.
        </EmptyLine>
      ) : (
        <div className="flex flex-col gap-1.5">
          {reports.map((r) => {
            const passed = r.vectors.filter((v) => v.passed).length;
            const open = expanded === r.id;
            return (
              <article
                key={r.id}
                className="overflow-hidden rounded-[var(--shape-control)] border border-border"
              >
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? null : r.id)}
                  className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  {open ? (
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
                    {r.target}
                  </span>
                  <Chip tone={toneFor(r.verdict)}>{r.verdict.replace(/_/g, " ")}</Chip>
                  <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    {passed}/{r.vectors.length} vectors passed
                  </span>
                </button>
                {open && (
                  <div className="scrollbar-minimal max-h-72 overflow-auto border-t border-border">
                    {r.vectors.length === 0 ? (
                      <EmptyLine>This report carries no vector rows.</EmptyLine>
                    ) : (
                      <table className="w-full border-collapse text-[length:var(--t-12)]">
                        <THead>
                          <tr>
                            <TH>Vector</TH>
                            <TH>Result</TH>
                            <TH>Severity</TH>
                            <TH>Evidence</TH>
                          </tr>
                        </THead>
                        <tbody>
                          {r.vectors.map((v) => (
                            <TRow key={v.vector}>
                              <TD>
                                <Mono>{v.vector}</Mono>
                              </TD>
                              <TD>
                                <Chip tone={v.passed ? "success" : "destructive"}>
                                  {v.passed ? "pass" : "fail"}
                                </Chip>
                              </TD>
                              <TD>
                                <Chip tone={toneFor(v.severity)}>{v.severity}</Chip>
                              </TD>
                              <TD className="max-w-72">
                                <span
                                  className="block truncate text-muted-foreground"
                                  title={v.evidence}
                                >
                                  {v.evidence.length > 0 ? v.evidence : "—"}
                                </span>
                              </TD>
                            </TRow>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Shadow-AI panel
   ------------------------------------------------------------------------- */

function ShadowPanel(): React.JSX.Element {
  const [findings, setFindings] = useState<ShadowRow[] | null>(null);
  const [scannedAt, setScannedAt] = useState<string | null>(null);

  const scan = useMutation({
    mutationFn: async (payload: { processes?: string[]; domains?: string[] }) =>
      invokeSovereignOrThrow(SOVEREIGN_CHANNELS.fleetShadow, payload),
    onSuccess: (raw) => {
      const rows = toShadowRows(raw);
      setFindings(rows);
      setScannedAt(isRecord(raw) && typeof raw.ranAt === "string" ? raw.ranAt : null);
      toast.success(
        rows.length === 0
          ? "Scan clean — no shadow-agent surfaces found"
          : `Scan found ${rows.length} surface(s) needing triage`,
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Panel
      icon={ScanEye}
      title="Shadow-AI discovery"
      sub="unsanctioned agent usage — orphaned keys, stale servers, stray credentials"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={scan.isPending} onClick={() => scan.mutate({})}>
          <ScanEye /> {scan.isPending ? "Scanning…" : "Run scan"}
        </Button>
        {scannedAt !== null && (
          <span className="text-[length:var(--t-11)] text-muted-foreground">
            last scan {relTime(scannedAt)}
          </span>
        )}
      </div>

      {findings === null ? (
        <EmptyLine>
          No scan run in this view yet. The scan reads the live vault, MCP catalog, coworker
          workspaces and identities — results appear here when it returns.
        </EmptyLine>
      ) : findings.length === 0 ? (
        <EmptyLine>
          Clean scan — every vault key is referenced, every MCP server has connected, no
          credential files live in agent-writable workspaces.
        </EmptyLine>
      ) : (
        <ul className="surface-list divide-y divide-border/50 px-3">
          {findings.map((f, i) => (
            <li key={`${f.surface}-${i}`} className="flex items-start gap-2 py-2">
              <Chip tone={toneFor(f.severity)} className="mt-0.5 shrink-0">
                {f.severity}
              </Chip>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[length:var(--t-12)] font-medium text-foreground">
                  {f.surface}
                </span>
                <span className="text-[length:var(--t-12)] text-muted-foreground">{f.detail}</span>
                {f.recommendation.length > 0 && (
                  <span className="text-[length:var(--t-11)] text-ring">→ {f.recommendation}</span>
                )}
                {f.evidence.length > 0 && (
                  <code className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {f.evidence}
                  </code>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------------------
   Root
   ------------------------------------------------------------------------- */

/** The fleet control plane (inner). */
export function FleetView(): React.JSX.Element {
  const nodes = useFleetNodes();
  const locks = useFleetLocks();

  const loading = nodes.isLoading || locks.isLoading;
  const failed = nodes.isError;

  return (
    <SovereignPage
      title="Fleet"
      subtitle="The computers your agents run on, and who is using them."
    >
      {loading ? (
        <PanelLoading lines={4} label="Reading fleet state" />
      ) : failed ? (
        <ErrorLine>
          The fleet registry is unreachable. {nodes.error?.message}
        </ErrorLine>
      ) : (
        <>
          <NodesPanel />
          <ControlPlanePanel />
          <LocksPanel />
          <RedTeamPanel />
          <ShadowPanel />
        </>
      )}
    </SovereignPage>
  );
}

/** Module entry. */
export default function FleetModule(): React.JSX.Element {
  return (
    <SovereignQueryProvider>
      <FleetView />
    </SovereignQueryProvider>
  );
}
