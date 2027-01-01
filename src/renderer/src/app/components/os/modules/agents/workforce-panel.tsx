"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Pause, Play, Plus, ShieldAlert, Sparkles } from "@/components/ui/icons";
import { toast } from "@/lib/orbit-toast";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useBootData } from "@/lib/stores/os-boot-store";
import { SessionStatusDot, useLiveTaskOverrides } from "@/components/os/shell/app-sidebar";
import { LiveRunTrace } from "./live-run-trace";

const PART_OF = { work: "Work", personal: "Personal", shared: "Work and personal" } as const;
/* the lead the app creates for you carries a line written for the model */
const LEAD_JOB = "Splits a big job into parts, hands them out, and checks what comes back.";
const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

interface SpecialistCharterView {
  id: string;
  slug: string;
  shortName: string;
  primaryJob: string;
  standingNote: string;
  role: "lead" | "specialist";
  compartment: "work" | "personal" | "shared";
  chamberPath: string;
  modelBinding: { providerId: string; modelId: string };
  allotmentCents: number;
  status: string;
}

interface DispatchTaskView {
  id: string;
  missionId: string;
  title: string;
  state: "queued" | "active" | "blocked" | "done";
  ownerSpecialistId: string;
  compartment: "work" | "personal" | "shared";
  receiptIds: string[];
  spentCents: number;
  budgetCents: number;
}

interface MorningBriefView {
  generatedAt: string;
  headline: string;
  workSummary: string;
  personalSummary: string;
  activeTasks: number;
  blockedTasks: number;
  proactiveHighlights: Array<{ id: string; title: string }>;
}

interface WorkforceSnapshotView {
  specialists: SpecialistCharterView[];
  tasks: DispatchTaskView[];
  killState: { workPaused: boolean; personalPaused: boolean };
  totalBudgetCents: number;
  totalSpentCents: number;
}

const STATE_BADGE: Record<DispatchTaskView["state"], string> = {
  queued: "border-border bg-secondary text-muted-foreground",
  active: "border-ring/30 bg-ring/10 text-ring",
  blocked: "border-warning/30 bg-warning/10 text-warning",
  done: "border-success/30 bg-success/10 text-success",
};

type TaskStateFilter = "all" | DispatchTaskView["state"];

function elapsedLabel(iso: string, nowMs: number): string {
  const start = Date.parse(iso);
  if (!Number.isFinite(start)) return "";
  const secs = Math.max(0, Math.floor((nowMs - start) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, "0")}m`;
}

export function WorkforcePanel({ refreshSignal = 0 }: { refreshSignal?: number }) {
  const [snapshot, setSnapshot] = useState<WorkforceSnapshotView | null>(null);
  const [stateFilter, setStateFilter] = useState<TaskStateFilter>("all");
  const [selectedLiveId, setSelectedLiveId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const bootSessions = useBootData().sessions;
  /* Live task-event overrides (same stream the sidebar Working section
   * uses) merged over the boot snapshot — a run started after boot still
   * appears here the moment it starts, not at next reload. */
  const liveOverrides = useLiveTaskOverrides();
  const liveNow = useMemo(() => {
    const byId = new Map(bootSessions.map((s) => [s.id, s]));
    for (const summary of liveOverrides.values()) byId.set(summary.id, summary);
    return [...byId.values()]
      .filter((s) => s.status === "running" || s.status === "waiting")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 4);
  }, [bootSessions, liveOverrides]);
  const [brief, setBrief] = useState<MorningBriefView | null>(null);
  const [showSpawn, setShowSpawn] = useState(false);
  const [shortName, setShortName] = useState("");
  const [primaryJob, setPrimaryJob] = useState("");
  const [standingNote, setStandingNote] = useState("");
  const [compartment, setCompartment] = useState<"work" | "personal">("work");
  const [modelId, setModelId] = useState("default");
  const [missionGoal, setMissionGoal] = useState("");
  const [missionBudget, setMissionBudget] = useState(500);
  const [spawning, setSpawning] = useState(false);
  const [decomposing, setDecomposing] = useState(false);
  const [togglingKill, setTogglingKill] = useState<"work" | "personal" | null>(null);
  const [loadingBrief, setLoadingBrief] = useState(false);

  const api =
    typeof window !== "undefined"
      ? (window.selfimpulse as unknown as {
          workforce?: {
            snapshot: () => Promise<WorkforceSnapshotView>;
            spawn: (input: Record<string, unknown>) => Promise<SpecialistCharterView>;
            decompose: (input: Record<string, unknown>) => Promise<DispatchTaskView[]>;
            updateTask: (id: string, state: DispatchTaskView["state"]) => Promise<DispatchTaskView>;
            killCompartment: (c: "work" | "personal", paused: boolean) => Promise<void>;
            morningBrief: () => Promise<MorningBriefView>;
          };
        })?.workforce
      : undefined;

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const next = await api.snapshot();
      setSnapshot(next);
    } catch {
      /* bridge unavailable in web preview */
    }
  }, [api]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    void refresh();
    /* Live board: re-snapshot quietly every 10s while mounted so dispatch
     * states and spend stay current without a manual reload; a creation
     * elsewhere bumps refreshSignal and re-reads immediately. */
    const timer = setInterval(() => void refreshRef.current(), 10_000);
    return () => clearInterval(timer);
  }, [refresh, refreshSignal]);

  /* Ticking clock only while something is live (elapsed labels). */
  useEffect(() => {
    if (!liveNow.length) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [liveNow.length]);

  const handleSpawn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (spawning || !api || !shortName.trim() || !primaryJob.trim()) return;
    setSpawning(true);
    try {
      const created = await api.spawn({
        shortName: shortName.trim(),
        primaryJob: primaryJob.trim(),
        standingNote: standingNote.trim(),
        compartment,
        modelBinding: { providerId: "local", modelId: modelId.trim() || "default" },
        allotmentCents: 500,
      });
      toast.success(`Specialist "${created.shortName}" spawned in its own Chamber`);
      setShortName("");
      setPrimaryJob("");
      setStandingNote("");
      setShowSpawn(false);
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSpawning(false);
    }
  };

  const handleDecompose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (decomposing || !api || !missionGoal.trim()) return;
    setDecomposing(true);
    try {
      await api.decompose({
        goal: missionGoal.trim(),
        compartment,
        budgetCents: missionBudget,
      });
      setMissionGoal("");
      toast.success("Mission dispatched to Workforce board");
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setDecomposing(false);
    }
  };

  const toggleKill = async (target: "work" | "personal", paused: boolean) => {
    if (togglingKill !== null || !api) return;
    setTogglingKill(target);
    try {
      await api.killCompartment(target, paused);
      toast(
        paused
          ? `${target === "work" ? "Work" : "Personal"} compartment paused (fail-closed)`
          : `${target === "work" ? "Work" : "Personal"} compartment resumed`,
      );
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingKill(null);
    }
  };

  const loadMorningBrief = async () => {
    if (loadingBrief || !api) return;
    setLoadingBrief(true);
    try {
      const next = await api.morningBrief();
      setBrief(next);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingBrief(false);
    }
  };

  if (!snapshot) return null;

  return (
    <section aria-label="Specialist Workforce" className="space-y-4 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="flex items-center gap-2 text-[length:var(--t-15)] font-semibold text-foreground">
            Bigger jobs
          </h2>
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            A lead splits the job and passes the parts to specialists.
            {snapshot.totalSpentCents > 0 &&
              ` $${(snapshot.totalSpentCents / 100).toFixed(2)} of $${(snapshot.totalBudgetCents / 100).toFixed(2)} used.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={snapshot.killState.workPaused ? "destructive" : "outline"}
            disabled={togglingKill !== null}
            onClick={() => void toggleKill("work", !snapshot.killState.workPaused)}
          >
            {snapshot.killState.workPaused ? (
              <Play className="size-3.5" aria-hidden />
            ) : (
              <Pause className="size-3.5" aria-hidden />
            )}
            {togglingKill === "work"
              ? "Updating…"
              : snapshot.killState.workPaused
                ? "Resume work"
                : "Pause work"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={snapshot.killState.personalPaused ? "destructive" : "outline"}
            disabled={togglingKill !== null}
            onClick={() => void toggleKill("personal", !snapshot.killState.personalPaused)}
          >
            {snapshot.killState.personalPaused ? (
              <Play className="size-3.5" aria-hidden />
            ) : (
              <Pause className="size-3.5" aria-hidden />
            )}
            {togglingKill === "personal"
              ? "Updating…"
              : snapshot.killState.personalPaused
                ? "Resume personal"
                : "Pause personal"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loadingBrief}
            onClick={() => void loadMorningBrief()}
          >
            <Sparkles className="size-3.5" aria-hidden />
            {loadingBrief ? "Loading…" : "Morning brief"}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setShowSpawn((v) => !v)}
            aria-expanded={showSpawn}
            aria-controls="workforce-spawn-form"
          >
            <Plus className="size-3.5" aria-hidden />
            Add a specialist
          </Button>
        </div>
      </div>

      {/* ——— live now: sessions working this instant, with elapsed ——— */}
      {liveNow.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
            Live now
          </span>
          {liveNow.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSelectedLiveId((prev) => (prev === s.id ? null : s.id))}
              aria-pressed={selectedLiveId === s.id}
              title="Show live run trace"
              className={cn(
                "inline-flex min-h-6 max-w-60 items-center gap-1.5 rounded-full border py-0.5 pl-2 pr-2.5 text-[length:var(--t-11)] font-medium text-foreground transition-[background-color,border-color] duration-150 ease-out",
                selectedLiveId === s.id
                  ? "border-ring/50 bg-ring/20"
                  : "border-ring/30 bg-ring/10 hover:bg-ring/15",
              )}
            >
              <SessionStatusDot status={s.status} />
              <span className="truncate">{s.title}</span>
              <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                {elapsedLabel(s.startedAt ?? s.updatedAt, nowMs)}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* ——— live run trace for the selected working session ——— */}
      {selectedLiveId && (
        <LiveRunTrace
          taskId={selectedLiveId}
          title={liveNow.find((s) => s.id === selectedLiveId)?.title ?? selectedLiveId}
        />
      )}

      {brief && (
        <div className="rounded-lg border border-ring/30 bg-secondary/40 p-3 text-[length:var(--t-12)]">
          <div className="flex items-center justify-between gap-2 font-medium text-foreground">
            <span>{brief.headline}</span>
            <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
              {brief.activeTasks} active · {brief.blockedTasks} blocked
            </span>
          </div>
          <p className="mt-1 text-muted-foreground">{brief.workSummary}</p>
          <p className="text-muted-foreground">{brief.personalSummary}</p>
        </div>
      )}

      {showSpawn && (
        <form id="workforce-spawn-form" onSubmit={(e) => void handleSpawn(e)} className="grid gap-2 rounded-lg border border-border bg-secondary/30 p-3 sm:grid-cols-2">
          <input
            value={shortName}
            onChange={(e) => setShortName(e.target.value)}
            placeholder="Short name (e.g. Analyst)"
            aria-label="Short name"
            className="h-8 rounded-md border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground"
            required
          />
          <input
            value={primaryJob}
            onChange={(e) => setPrimaryJob(e.target.value)}
            placeholder="One primary job"
            aria-label="Primary job"
            className="h-8 rounded-md border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground"
            required
          />
          <input
            value={standingNote}
            onChange={(e) => setStandingNote(e.target.value)}
            placeholder="Standing note on how it works"
            aria-label="Standing note"
            className="h-8 rounded-md border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground sm:col-span-2"
          />
          <div className="flex items-center gap-2">
            <select
              aria-label="Compartment"
              value={compartment}
              onChange={(e) => setCompartment(e.target.value as "work" | "personal")}
              className="h-8 rounded-md border border-border bg-background px-2 text-[length:var(--t-12)] text-foreground"
            >
              <option value="work">Work compartment</option>
              <option value="personal">Personal compartment</option>
            </select>
            <input
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              placeholder="Model binding (e.g. default)"
              aria-label="Model binding"
              className="h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-[length:var(--t-12)] text-foreground"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={spawning}
              onClick={() => setShowSpawn(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={spawning || !shortName.trim() || !primaryJob.trim()}
            >
              {spawning ? "Creating…" : "Create Chamber & Charter"}
            </Button>
          </div>
        </form>
      )}

      {/* Specialist Chambers */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {snapshot.specialists.map((spec) => (
          <div key={spec.id} className="rounded-lg border border-border bg-background p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-[length:var(--t-13)] text-foreground">
                {spec.shortName}
              </span>
              <span className="text-[length:var(--t-12)] text-muted-foreground">
                {PART_OF[spec.compartment]}
              </span>
            </div>
            <p className="mt-1 line-clamp-2 text-[length:var(--t-12)] text-muted-foreground">
              {spec.id === "spec_lead" && spec.primaryJob.startsWith("Decompose Principal") ? LEAD_JOB : spec.primaryJob}
            </p>
            <div className="mt-2 flex items-center justify-between text-[length:var(--t-11)] text-muted-foreground">
              <span className="tabular-nums">May spend up to {dollars(spec.allotmentCents)}</span>
            </div>
          </div>
        ))}
      </div>

      {/* Dispatch Board */}
      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[length:var(--t-13)] font-medium text-foreground">
            Jobs
          </h3>
          <form onSubmit={(e) => void handleDecompose(e)} className="flex items-center gap-1.5">
            <input
              value={missionGoal}
              onChange={(e) => setMissionGoal(e.target.value)}
              disabled={decomposing}
              placeholder="What should get done?"
              aria-label="What should get done"
              className="h-7 w-52 rounded-md border border-border bg-background px-2 text-[length:var(--t-12)] text-foreground disabled:opacity-50"
            />
            <input
              type="number"
              min={0}
              step={0.5}
              value={missionBudget / 100}
              onChange={(e) => setMissionBudget(Math.max(0, Math.round((Number(e.target.value) || 0) * 100)))}
              disabled={decomposing}
              aria-label="The most it may spend, in dollars"
              title="The most it may spend, in dollars"
              className="h-7 w-20 rounded-md border border-border bg-background px-2 font-mono text-[length:var(--t-12)] text-foreground disabled:opacity-50"
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={decomposing || !missionGoal.trim()}
            >
              {decomposing ? "Starting…" : "Start"}
            </Button>
          </form>
        </div>

        {/* ——— task-state filters (counts ride along) ——— */}
        {snapshot.tasks.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Show jobs by state">
            {(["all", "active", "blocked", "queued", "done"] as TaskStateFilter[]).map((value) => {
              const count = value === "all" ? snapshot.tasks.length : snapshot.tasks.filter((t) => t.state === value).length;
              const active = stateFilter === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStateFilter(value)}
                  className={cn(
                    "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[length:var(--t-11)] font-medium capitalize transition-colors",
                    active
                      ? "border-ring/40 bg-ring/10 text-ring"
                      : "border-border bg-secondary/40 text-muted-foreground hover:text-foreground",
                  )}
                >
                  {value}
                  <span className="font-mono tabular-nums opacity-70">{count}</span>
                </button>
              );
            })}
          </div>
        )}

        {snapshot.tasks.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            No jobs yet.
          </p>
        ) : snapshot.tasks.filter((t) => stateFilter === "all" || t.state === stateFilter).length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            No {stateFilter} jobs right now.
          </p>
        ) : (
          <div className="space-y-1.5">
            {snapshot.tasks
              .filter((t) => stateFilter === "all" || t.state === stateFilter)
              .slice(0, 8)
              .map((task) => (
              <div
                key={task.id}
                className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-[length:var(--t-12)]"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground">{task.title}</p>
                  <p className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {snapshot.specialists.find((s) => s.id === task.ownerSpecialistId)?.shortName ?? "Not given to anyone"} · {dollars(task.spentCents)} of {dollars(task.budgetCents)}
                  </p>
                </div>
                <span
                  className={cn(
                    "rounded-[var(--shape-control)] border px-2 py-0.5 font-mono text-[length:var(--t-11)]",
                    STATE_BADGE[task.state],
                  )}
                >
                  {task.state}
                </span>
                {task.state === "blocked" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void api?.updateTask(task.id, "active").then(refresh)}
                    aria-label={`Resume ${task.title}`}
                    title="Carry on with this job"
                  >
                    <Play className="size-3.5" aria-hidden />
                  </Button>
                )}
                {task.state !== "done" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void api?.updateTask(task.id, "done").then(refresh)}
                    aria-label={`Mark ${task.title} done`}
                  >
                    <CheckCircle2 className="size-3.5" aria-hidden />
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {(snapshot.killState.workPaused || snapshot.killState.personalPaused) && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          <ShieldAlert className="size-4 shrink-0" aria-hidden />
          Fail-closed compartment kill switch active. Actions in paused compartments are blocked.
        </div>
      )}
    </section>
  );
}
