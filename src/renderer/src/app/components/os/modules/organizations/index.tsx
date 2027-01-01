"use client";

/* ============================================================================
   ORGANIZATIONS — holders for your agents, and the orchestrator above them
   ----------------------------------------------------------------------------
   Two jobs in one page.

   HOLDERS. An organization is a container with a goal, a wallet and a
   chart. The agents you already built — in Agents, or from a role library
   such as a CompanyOS pack — are added straight into seats here. Empty
   template chairs can also be filled with a real coworker on the spot.

   ORCHESTRATOR. Give the CEO a goal and a pattern — handoff, sequential,
   concurrent, group chat, or Magentic decomposition — and it plans who
   takes each part. When a part has nobody, it proposes a hire and waits
   for your approval (which expires in a day if ignored). Every step is
   journaled durably, so a run survives the app closing, and the wallet
   law applies throughout: warn at 80%, pause at 100%, board override to
   lift. Spawn caps only narrow down the chart, and leaf seats never hire.

   The money on this page is seat allowance — your planning budget for the
   chart — labelled as such, never dressed up as metered usage.
   ============================================================================ */

import { useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import {
  Building2,
  Check,
  Clock,
  ListChecks,
  Network,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  UserPlus,
  Users,
  Wallet,
  X,
} from "@/components/ui/icons";
import { PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { AgentAvatar } from "../agents/agent-avatar";
import { useTeammates } from "../agents/teammates";
import {
  ORG_PATTERNS,
  ORG_TEMPLATES,
  ROLE_TEMPLATES,
  approvalExpired,
  budgetState,
  canSpawn,
  formatMoney,
  liveApprovalStatus,
  memberById,
  orgMembers,
  orgPattern,
  rootMember,
  type JournalEntry,
  type OrgApproval,
  type OrgMember,
  type OrgPatternId,
  type OrgTask,
  type Organization,
} from "./org-model";
import { useOrgStore } from "./org-store";
import "./organizations.css";

/* ————————————————————————————————————————————————————————
   Small helpers
   ———————————————————————————————————————————————————————— */

function timeOfDay(ts: number): string {
  const date = new Date(ts);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function countdown(expiresAt: number, now: number): string {
  const left = expiresAt - now;
  if (left <= 0) return "expired";
  const hours = Math.floor(left / 3_600_000);
  if (hours >= 1) return `${hours}h left`;
  const minutes = Math.max(1, Math.floor(left / 60_000));
  return `${minutes}m left`;
}

const TIER_LABEL: Record<OrgMember["tier"], string> = {
  executive: "Executive",
  manager: "Manager",
  specialist: "Specialist",
  leaf: "Leaf · executes",
};

function Chip({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "warn" | "bad" | "good" }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4",
        tone === "neutral" && "bg-foreground/[0.07] text-muted-foreground",
        tone === "warn" && "bg-warning/10 text-warning",
        tone === "bad" && "bg-destructive/10 text-destructive",
        tone === "good" && "bg-success/10 text-success",
      )}
    >
      {children}
    </span>
  );
}

function Panel({ title, icon, children, actions, id }: { title: string; icon: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode; id?: string }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-border pt-5">
      <header className="mb-3 flex items-center justify-between gap-3">
        <h2 tabIndex={id ? -1 : undefined} className="flex items-center gap-2 text-[length:var(--t-13)] font-semibold text-foreground outline-none">
          <span className="text-muted-foreground">{icon}</span>
          {title}
        </h2>
        {actions}
      </header>
      {children}
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   Create panel
   ———————————————————————————————————————————————————————— */

function CreateOrgPanel({ onCreated, onClose }: { onCreated: (org: Organization) => void; onClose: () => void }) {
  const createOrganization = useOrgStore((state) => state.createOrganization);
  const [name, setName] = useState("");
  const [goal, setGoal] = useState("");
  const [templateId, setTemplateId] = useState<string>("starter-crew");
  const [budget, setBudget] = useState("2000");

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const dollars = Number.parseFloat(budget);
    const org = createOrganization({
      name: trimmed,
      goal: goal.trim(),
      templateId: templateId || undefined,
      monthlyBudgetCents: Number.isFinite(dollars) && dollars > 0 ? Math.round(dollars * 100) : 2000_00,
    });
    toast.success(`Organization “${org.name}” created`, {
      description: templateId ? "Its first chart is seated. Add your agents next." : "Add your agents into its seats.",
    });
    onCreated(org);
  };

  return (
    <section aria-label="New organization" className="border-t border-border pt-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[length:var(--t-12)] font-medium text-muted-foreground">Name</span>
          <input
            className="si-org-input"
            placeholder="Acme Studio"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="Organization name"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[length:var(--t-12)] font-medium text-muted-foreground">Monthly seat allowance (US$)</span>
          <input
            className="si-org-input"
            inputMode="decimal"
            value={budget}
            onChange={(event) => setBudget(event.target.value)}
            aria-label="Monthly seat allowance in dollars"
          />
        </label>
      </div>
      <label className="mt-3 block">
        <span className="mb-1 block text-[length:var(--t-12)] font-medium text-muted-foreground">What is this company for?</span>
        <input
          className="si-org-input"
          placeholder="Ship helpful content every week without hiring anyone"
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
          aria-label="Organization goal"
        />
      </label>
      <fieldset className="mt-4">
        <legend className="mb-2 text-[length:var(--t-12)] font-medium text-muted-foreground">Start from a chart</legend>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Organization template">
          {ORG_TEMPLATES.map((template) => {
            const active = templateId === template.id;
            return (
              <button
                key={template.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => {
                  setTemplateId(active ? "" : template.id);
                  if (!active && template.suggestedBudgetCents) {
                    setBudget(String(Math.round(template.suggestedBudgetCents / 100)));
                  }
                }}
                className={cn(
                  "rounded-[10px] p-3 text-left transition-colors",
                  active
                    ? "bg-foreground/[0.06] shadow-[inset_2px_0_0_var(--ring)]"
                    : "hover:bg-foreground/[0.04]",
                )}
              >
                <span className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                  <Network aria-hidden className="size-3.5 text-muted-foreground" />
                  {template.name}
                </span>
                <span className="mt-1 block text-[12px] leading-relaxed text-muted-foreground">{template.blurb}</span>
                <span className="mt-1.5 block text-[11px] text-muted-foreground">
                  {template.seats.length} seats · click again for a blank chart
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="mt-4 flex items-center gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={!name.trim()}
          className="inline-flex items-center gap-1.5 rounded-full bg-foreground px-4 py-2 text-[13px] font-medium text-background disabled:opacity-40"
        >
          <Building2 aria-hidden className="size-4" />
          Found the organization
        </button>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded-[10px] border border-border px-4 py-2 text-[13px] text-muted-foreground hover:text-foreground"
        >
          <X aria-hidden className="size-4" />
          Cancel
        </button>
      </div>
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   The chart (members tree)
   ———————————————————————————————————————————————————————— */

function MemberRow({
  org,
  member,
  members,
  now,
}: {
  org: Organization;
  member: OrgMember;
  members: OrgMember[];
  now: number;
}) {
  const createAgentForSeat = useOrgStore((state) => state.createAgentForSeat);
  const seatFromTemplate = useOrgStore((state) => state.seatFromTemplate);
  const [picking, setPicking] = useState(false);
  const [roleId, setRoleId] = useState(ROLE_TEMPLATES.find((role) => role.tier === "leaf")?.id ?? "executor");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>();

  const verdict = canSpawn({ org, members, parentId: member.id, now });
  const manager = memberById(members, member.managerId);

  const addSeat = () => {
    const result = seatFromTemplate({ orgId: org.id, roleId, managerId: member.id });
    if (result.reason) {
      setNote(result.reason);
    } else {
      setNote("Seat added. Create its agent whenever you are ready.");
      setPicking(false);
    }
  };

  const createAgent = async () => {
    setBusy(true);
    const ok = await createAgentForSeat(member.id).catch(() => false);
    setBusy(false);
    if (ok) {
      toast.success(`${member.name} is now a real coworker`);
    } else {
      toast.error(`Could not create ${member.name}`, {
        description: "The agent registry did not answer. The seat stays empty — try again once the registry is reachable.",
      });
    }
  };

  return (
    <li>
      <div
        className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-foreground/[0.04]"
        style={{ marginLeft: `${member.depth * 22}px` }}
      >
        <AgentAvatar seed={member.id} face={member.avatarFace} size="sm" label={member.name} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-foreground">{member.name}</span>
            <Chip>{TIER_LABEL[member.tier]}</Chip>
            {member.teammateId ? <Chip tone="good">Agent</Chip> : <Chip>Empty chair</Chip>}
          </span>
          <span className="block truncate text-[12px] text-muted-foreground">
            {member.job}
            {manager ? ` · reports to ${manager.name}` : " · the CEO chair"}
            {` · $${formatMoney(member.monthlyCostCents)}/mo seat`}
          </span>
        </span>
        {!member.teammateId && member.roleId && (
          <button
            type="button"
            onClick={() => void createAgent()}
            disabled={busy}
            className="shrink-0 rounded-[10px] border border-border px-3 py-1 text-[12px] font-medium text-foreground hover:border-foreground/40 disabled:opacity-50"
          >
            {busy ? "Creating…" : "Create agent"}
          </button>
        )}
        {verdict.ok ? (
          <button
            type="button"
            onClick={() => setPicking((value) => !value)}
            aria-expanded={picking}
            className="inline-flex shrink-0 items-center gap-1 rounded-[10px] border border-border px-3 py-1 text-[12px] text-muted-foreground hover:text-foreground"
          >
            <Plus aria-hidden className="size-3.5" />
            Seat under
          </button>
        ) : (
          <span className="hidden max-w-52 text-right text-[11px] leading-snug text-muted-foreground sm:block" role="note">
            {(verdict.reason ?? "").split(". ")[0]}.
          </span>
        )}
      </div>
      {picking && verdict.ok && (
        <div className="ml-2 flex flex-wrap items-center gap-2 py-1.5" style={{ marginLeft: `${member.depth * 22 + 44}px` }}>
          <select
            className="si-org-input w-auto"
            value={roleId}
            onChange={(event) => setRoleId(event.target.value)}
            aria-label={`Role to seat under ${member.name}`}
          >
            {ROLE_TEMPLATES.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
                {role.personaName ? ` (${role.personaName})` : ""} · {TIER_LABEL[role.tier]}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={addSeat}
            className="rounded-[10px] bg-foreground px-3 py-1.5 text-[12px] font-medium text-background"
          >
            Add the seat
          </button>
        </div>
      )}
      {note && (
        <p className="py-1 text-[12px] text-muted-foreground" style={{ marginLeft: `${member.depth * 22 + 44}px` }} role="status">
          {note}
        </p>
      )}
    </li>
  );
}

function ChartPanel({ org, members }: { org: Organization; members: OrgMember[] }) {
  const now = Date.now();
  const ordered = useMemo(
    () => [...members].sort((a, b) => a.depth - b.depth || a.createdAt - b.createdAt),
    [members],
  );
  if (ordered.length === 0) {
    return (
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        No seats yet. Bind one of your agents below, or seat a role to create a new coworker here.
      </p>
    );
  }
  return (
    <div className="si-org-tree-line pl-2">
      <ul className="space-y-0.5">
        {ordered.map((member) => (
          <MemberRow key={member.id} org={org} member={member} members={members} now={now} />
        ))}
      </ul>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Add your agents (bind existing coworkers)
   ———————————————————————————————————————————————————————— */

function AddAgentsPanel({ org, members }: { org: Organization; members: OrgMember[] }) {
  const bindExistingAgent = useOrgStore((state) => state.bindExistingAgent);
  const { teammates, available, loading, error } = useTeammates();
  const [managerId, setManagerId] = useState<string>("");
  const boundIds = new Set(members.map((member) => member.teammateId).filter(Boolean));
  const unbound = teammates.filter((teammate) => !boundIds.has(teammate.id));
  const root = rootMember(members, org.id);
  const effectiveManager = managerId || root?.id;

  if (!available) {
    return (
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        The agent registry is not reachable in this window, so your built agents cannot be listed
        here. They still exist in Agents — binding needs the registry bridge.
      </p>
    );
  }
  if (loading) return <p className="text-[13px] text-muted-foreground">Reading your agents…</p>;
  if (error) return <p className="text-[13px] text-muted-foreground">{error}</p>;
  if (unbound.length === 0) {
    return (
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {teammates.length === 0
          ? "No agents built yet. Create one in Agents — or seat a role in the chart and create it here."
          : "Every agent you have built is already seated in this organization."}
      </p>
    );
  }
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
          Reports to
          <select
            className="si-org-input w-auto"
            value={effectiveManager ?? ""}
            onChange={(event) => setManagerId(event.target.value)}
            aria-label="Manager for newly bound agents"
          >
            {members.length === 0 && <option value="">The CEO chair (first seat)</option>}
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ul className="space-y-1">
        {unbound.map((teammate) => (
          <li key={teammate.id} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 hover:bg-foreground/[0.04]">
            <AgentAvatar seed={teammate.id} face={teammate.avatarFace} size="sm" label={teammate.name} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-foreground">{teammate.name}</span>
              <span className="block truncate text-[12px] text-muted-foreground">{teammate.job}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                const member = bindExistingAgent({
                  orgId: org.id,
                  teammate,
                  managerId: effectiveManager || undefined,
                });
                if (member) toast.success(`${teammate.name} seated in ${org.name}`);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-[10px] border border-border px-3 py-1 text-[12px] font-medium text-foreground hover:border-foreground/40"
            >
              <UserPlus aria-hidden className="size-3.5" />
              Add to chart
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The orchestrator (plan + run)
   ———————————————————————————————————————————————————————— */

function TaskPanel({ org, members, tasks }: { org: Organization; members: OrgMember[]; tasks: OrgTask[] }) {
  const planRun = useOrgStore((state) => state.planRun);
  const runTask = useOrgStore((state) => state.runTask);
  const cancelTask = useOrgStore((state) => state.cancelTask);
  const [goal, setGoal] = useState(org.goal);
  const [pattern, setPattern] = useState<OrgPatternId>("magentic");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setGoal(org.goal);
  }, [org.id, org.goal]);

  const budget = budgetState(org, members);
  const latest = tasks[0];

  const plan = () => {
    const text = goal.trim();
    if (!text) return;
    planRun({ orgId: org.id, goal: text, pattern });
  };

  const run = async (taskId: string) => {
    setBusy(true);
    await runTask(taskId).catch(() => undefined);
    setBusy(false);
  };

  return (
    <div>
      <label className="block">
        <span className="mb-1 block text-[length:var(--t-12)] font-medium text-muted-foreground">The goal for this run</span>
        <textarea
          className="si-org-input min-h-16 resize-y"
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
          aria-label="Run goal"
          placeholder="Research three competitors, then draft the launch post"
        />
      </label>

      <fieldset className="mt-3">
        <legend className="mb-2 text-[length:var(--t-12)] font-medium text-muted-foreground">How the CEO runs it</legend>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Orchestration pattern">
          {ORG_PATTERNS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={pattern === item.id}
              onClick={() => setPattern(item.id)}
              className={cn(
                "rounded-full border px-3 py-1.5 text-[12px] font-medium",
                pattern === item.id
                  ? "bg-foreground/[0.08] text-foreground"
                  : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">{orgPattern(pattern).blurb}</p>
      </fieldset>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={plan}
          disabled={!goal.trim()}
          className="inline-flex items-center gap-1.5 rounded-[10px] border border-border px-4 py-2 text-[13px] font-medium text-foreground hover:border-foreground/40 disabled:opacity-40"
        >
          <ListChecks aria-hidden className="size-4" />
          Plan the run
        </button>
        {budget.level === "paused" && (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-destructive" role="alert">
            <TriangleAlert aria-hidden className="size-3.5" />
            Wallet paused — runs wait for a board override.
          </span>
        )}
      </div>

      {latest && (
        <div className="mt-4 border-t border-border pt-3" aria-label="Latest run plan">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-semibold text-foreground">“{latest.goal}”</span>
            <Chip>{orgPattern(latest.pattern).label}</Chip>
            <Chip tone={latest.status === "done" ? "good" : latest.status === "waiting_approval" ? "warn" : "neutral"}>
              {latest.status.replace("_", " ")}
            </Chip>
          </div>
          <ol className="mt-2 space-y-1.5">
            {latest.steps.map((step, index) => {
              const member = memberById(members, step.memberId);
              return (
                <li key={index} className="flex items-start gap-2 text-[13px]">
                  {member ? (
                    <AgentAvatar seed={member.id} face={member.avatarFace} size="xs" label={member.name} />
                  ) : (
                    <span className="mt-0.5 inline-flex size-[18px] shrink-0 items-center justify-center rounded-full border border-dashed border-border text-[10px] text-muted-foreground">
                      ?
                    </span>
                  )}
                  <span className="min-w-0">
                    <span className="font-medium text-foreground">{step.title}</span>
                    <span className="block text-[12px] leading-relaxed text-muted-foreground">
                      {member ? `Taken by ${member.name}. ` : "Waiting for a hire to take this. "}
                      {step.detail}
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
          {latest.status === "waiting_approval" && (
            <p className="mt-2 text-[12px] leading-relaxed text-warning" role="status">
              The planner wants to hire first. Approve or reject it in the board inbox — approvals
              expire after 24 hours, and the run waits safely either way.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void run(latest.id)}
              disabled={busy || budget.level === "paused" || latest.status === "running" || latest.status === "done" || latest.status === "cancelled" || latest.status === "waiting_approval"}
              title={latest.status === "waiting_approval" ? "Waiting for a hire approval in the board inbox" : undefined}
              className="inline-flex items-center gap-1.5 rounded-full bg-foreground px-4 py-2 text-[13px] font-medium text-background disabled:opacity-40"
            >
              <Play aria-hidden className="size-4" />
              {busy ? "Running…" : "Run it"}
            </button>
            {(latest.status === "planning" || latest.status === "waiting_approval") && (
              <button
                type="button"
                onClick={() => cancelTask(latest.id)}
                className="inline-flex items-center gap-1.5 rounded-[10px] border border-border px-4 py-2 text-[13px] text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden className="size-4" />
                Cancel run
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Board inbox (approvals)
   ———————————————————————————————————————————————————————— */

function ApprovalsPanel({ approvals }: { org: Organization; approvals: OrgApproval[] }) {
  const decideApproval = useOrgStore((state) => state.decideApproval);
  const [now] = useState(() => Date.now());
  const pending = approvals.filter((approval) => liveApprovalStatus(approval, now) === "pending");
  const decided = approvals.filter((approval) => approval.status !== "pending").slice(0, 4);

  if (approvals.length === 0) {
    return (
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        Nothing is waiting on the board. Hires the CEO proposes, and wallet overrides, land here
        for your yes or no — and expire on their own after a day.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {pending.map((approval) => (
        <div key={approval.id} className="border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip tone="warn">{approval.kind === "hire" ? "Proposed hire" : approval.kind === "budget_override" ? "Wallet override" : "Spawn"}</Chip>
            <span className={cn("inline-flex items-center gap-1 text-[11px]", approvalExpired(approval, now) ? "text-destructive" : "text-muted-foreground")}>
              <Clock aria-hidden className="size-3" />
              {countdown(approval.expiresAt, now)}
            </span>
          </div>
          <p className="mt-1.5 text-[13px] leading-relaxed text-foreground">{approval.summary}</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => void decideApproval(approval.id, true)}
              className="inline-flex items-center gap-1 rounded-full bg-foreground px-3 py-1.5 text-[12px] font-medium text-background"
            >
              <Check aria-hidden className="size-3.5" />
              Approve
            </button>
            <button
              type="button"
              onClick={() => void decideApproval(approval.id, false)}
              className="inline-flex items-center gap-1 rounded-[10px] border border-border px-3 py-1.5 text-[12px] text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden className="size-3.5" />
              Reject
            </button>
          </div>
        </div>
      ))}
      {pending.length === 0 && <p className="text-[13px] text-muted-foreground">The board is clear.</p>}
      {decided.length > 0 && (
        <ul className="space-y-1 pt-1">
          {decided.map((approval) => (
            <li key={approval.id} className="flex items-center gap-2 text-[12px] text-muted-foreground">
              <Chip tone={approval.status === "approved" ? "good" : approval.status === "expired" ? "warn" : "neutral"}>
                {liveApprovalStatus(approval, now)}
              </Chip>
              <span className="truncate">{approval.summary}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Journal (the durable audit trail)
   ———————————————————————————————————————————————————————— */

const JOURNAL_LABEL: Record<JournalEntry["kind"], string> = {
  "org.created": "Founded",
  "seat.bound": "Seated",
  "seat.created": "Created",
  "run.planned": "Planned",
  "run.started": "Running",
  "step.done": "Step done",
  "run.spawned": "Spawned",
  "hire.proposed": "Hire proposed",
  "approval.decided": "Decided",
  "approval.expired": "Expired",
  "budget.warn": "Wallet warning",
  "budget.pause": "Wallet paused",
  "budget.override": "Override",
  "run.done": "Run done",
  "run.failed": "Run failed",
  note: "Note",
};

function JournalPanel({ org, journal }: { org: Organization; journal: JournalEntry[] }) {
  const entries = journal.filter((entry) => entry.orgId === org.id).slice(-60).reverse();
  if (entries.length === 0) {
    return (
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        The journal is empty. Every plan, hire, step and wallet event lands here — durably, in
        order, and readable after the app closes.
      </p>
    );
  }
  return (
    <ol className="si-org-journal space-y-1.5 pr-1" aria-label="Organization journal">
      {entries.map((entry) => (
        <li key={entry.id} className="flex gap-2 text-[12px] leading-relaxed">
          <span className="shrink-0 tabular-nums text-muted-foreground">{timeOfDay(entry.ts)}</span>
          <span className="min-w-0">
            <span className="font-medium text-foreground">{JOURNAL_LABEL[entry.kind]}</span>
            <span className="text-muted-foreground"> — {entry.message}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/* ————————————————————————————————————————————————————————
   Org detail column
   ———————————————————————————————————————————————————————— */

/** Scroll a panel into view and land focus on its heading (keyboard parity
    for the sticky section index). Reduced motion jumps, never slides. */
function jumpToPanel(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const reduced =
    typeof window !== "undefined" &&
    (window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.documentElement.getAttribute("data-motion-mode") === "reduced");
  el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  const heading = el.querySelector("h2");
  if (heading instanceof HTMLElement) {
    window.setTimeout(() => heading.focus({ preventScroll: true }), reduced ? 0 : 350);
  }
}

function OrgDetail({ org }: { org: Organization }) {
  const members = useOrgStore((state) => state.members);
  const tasks = useOrgStore((state) => state.tasks);
  const approvals = useOrgStore((state) => state.approvals);
  const journal = useOrgStore((state) => state.journal);
  const proposeBudgetOverride = useOrgStore((state) => state.proposeBudgetOverride);
  const setBudget = useOrgStore((state) => state.setBudget);
  const deleteOrganization = useOrgStore((state) => state.deleteOrganization);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState<string | undefined>();

  const orgMembersList = useMemo(() => orgMembers(members, org.id), [members, org.id]);
  const orgTasks = useMemo(
    () => tasks.filter((task) => task.orgId === org.id).sort((a, b) => b.createdAt - a.createdAt),
    [tasks, org.id],
  );
  const orgApprovals = useMemo(
    () => approvals.filter((approval) => approval.orgId === org.id).sort((a, b) => b.createdAt - a.createdAt),
    [approvals, org.id],
  );
  const budget = budgetState(org, orgMembersList);
  const now = Date.now();
  const pendingCount = orgApprovals.filter((approval) => liveApprovalStatus(approval, now) === "pending").length;

  const applyBudget = () => {
    const dollars = Number.parseFloat(budgetDraft ?? "");
    if (!Number.isFinite(dollars) || dollars < 0) return;
    setBudget(org.id, Math.round(dollars * 100));
    setBudgetDraft(undefined);
    toast.success(`Monthly seat allowance set to $${formatMoney(Math.round(dollars * 100))}`);
  };

  return (
    <div className="min-w-0 space-y-4">
      <section className="border-t border-border pt-5" aria-label="Organization summary">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-serif text-xl font-medium text-foreground">{org.name}</h2>
            {org.goal && <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">{org.goal}</p>}
          </div>
          {confirmDelete ? (
            <span className="flex items-center gap-2 text-[12px]">
              <span className="text-muted-foreground">Delete this organization and its journal?</span>
              <button
                type="button"
                onClick={() => deleteOrganization(org.id)}
                className="rounded-full bg-destructive px-3 py-1 font-medium text-destructive-foreground hover:bg-destructive/90"
              >
                Delete
              </button>
              <button type="button" onClick={() => setConfirmDelete(false)} className="rounded-[10px] border border-border px-3 py-1 text-muted-foreground">
                Keep
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label={`Delete ${org.name}`}
              className="inline-flex items-center gap-1 rounded-[10px] border border-border px-3 py-1 text-[12px] text-muted-foreground hover:text-foreground"
            >
              <Trash2 aria-hidden className="size-3.5" />
              Delete
            </button>
          )}
        </div>

        <div className="mt-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Wallet aria-hidden className="size-3.5" />
              Seat allowance: <strong className="font-medium text-foreground">${formatMoney(budget.committedCents)}</strong> of $
              {formatMoney(org.monthlyBudgetCents)} committed ({budget.pct}%)
            </span>
            {budget.level === "warn" && <Chip tone="warn">Past the {org.warnPct}% warning line</Chip>}
            {budget.level === "paused" && <Chip tone="bad">Paused at cap</Chip>}
            {budget.overrideActive && <Chip tone="good">Board override active</Chip>}
            <span>Depth cap {org.depthCap} · breadth cap {org.breadthCap} · {orgMembersList.length} seat(s)</span>
          </div>
          <div className="si-org-meter mt-2" data-level={budget.level} role="progressbar" aria-valuenow={budget.pct} aria-valuemin={0} aria-valuemax={100} aria-label="Seat allowance used">
            <span style={{ transform: `scaleX(${Math.min(100, budget.pct) / 100})` }} />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {budgetDraft === undefined ? (
              <button type="button" onClick={() => setBudgetDraft(String(Math.round(org.monthlyBudgetCents / 100)))} className="text-[12px] font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground">
                Adjust the allowance
              </button>
            ) : (
              <span className="flex items-center gap-2">
                <input
                  className="si-org-input w-32"
                  inputMode="decimal"
                  value={budgetDraft}
                  onChange={(event) => setBudgetDraft(event.target.value)}
                  aria-label="New monthly allowance in dollars"
                />
                <button type="button" onClick={applyBudget} className="rounded-[10px] bg-foreground px-3 py-1.5 text-[12px] font-medium text-background">
                  Save
                </button>
                <button type="button" onClick={() => setBudgetDraft(undefined)} className="rounded-[10px] border border-border px-3 py-1.5 text-[12px] text-muted-foreground">
                  Cancel
                </button>
              </span>
            )}
            {budget.level === "paused" && (
              <button
                type="button"
                onClick={() => {
                  proposeBudgetOverride(org.id);
                  toast.success("Override request sent to the board inbox");
                }}
                className="inline-flex items-center gap-1.5 rounded-[10px] border border-border px-3 py-1.5 text-[12px] font-medium text-foreground hover:border-foreground/40"
              >
                <ShieldCheck aria-hidden className="size-3.5" />
                Ask the board for an override
              </button>
            )}
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            Seat allowance is your planning budget for the chart's seats — shown plainly, never
            dressed up as metered model usage.
          </p>
        </div>
      </section>

      {/* round ten: a sticky in-page index — the detail is five panels deep,
          and the board inbox (the loudest state on the page) should be one
          tap away from anywhere, not a scroll away. */}
      <nav
        aria-label={`${org.name} sections`}
        className="si-org-sectionnav sticky top-3 z-10 -mx-1 flex flex-wrap items-center gap-1 rounded-[10px] border border-border/70 bg-background/80 px-1.5 py-1 backdrop-blur-md"
      >
        {[
          { id: "si-org-run", label: "Run a goal" },
          { id: "si-org-chart", label: "Company chart" },
          { id: "si-org-agents", label: "Add agents" },
          { id: "si-org-inbox", label: "Board inbox", badge: pendingCount > 0 ? pendingCount : undefined },
          { id: "si-org-journal", label: "Journal" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => jumpToPanel(item.id)}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-medium text-muted-foreground transition-[background-color,color] duration-150 ease-out hover:bg-foreground/[0.07] hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            {item.label}
            {item.badge !== undefined && (
              <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-warning/15 px-1 text-[11px] font-semibold tabular-nums text-warning">
                {item.badge}
              </span>
            )}
          </button>
        ))}
      </nav>

      <Panel title="Organization orchestrator" icon={<Network aria-hidden className="size-4" />} id="si-org-run">
        <TaskPanel org={org} members={orgMembersList} tasks={orgTasks} />
      </Panel>

      <Panel title="Company chart" icon={<Network aria-hidden className="size-4" />} id="si-org-chart">
        <ChartPanel org={org} members={orgMembersList} />
      </Panel>

      <Panel title="Add your agents" icon={<Users aria-hidden className="size-4" />} id="si-org-agents">
        <AddAgentsPanel org={org} members={orgMembersList} />
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel
          title="Board inbox"
          icon={<ShieldCheck aria-hidden className="size-4" />}
          id="si-org-inbox"
          actions={pendingCount > 0 ? <Chip tone="warn">{pendingCount} waiting</Chip> : undefined}
        >
          <ApprovalsPanel org={org} approvals={orgApprovals} />
        </Panel>
        <Panel title="Journal" icon={<ListChecks aria-hidden className="size-4" />} id="si-org-journal">
          <JournalPanel org={org} journal={journal} />
        </Panel>
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Module root
   ———————————————————————————————————————————————————————— */

export function OrganizationsModule() {
  const organizations = useOrgStore((state) => state.organizations);
  const members = useOrgStore((state) => state.members);
  const approvals = useOrgStore((state) => state.approvals);
  const sweepExpired = useOrgStore((state) => state.sweepExpired);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    sweepExpired();
  }, [sweepExpired]);

  const selected = organizations.find((org) => org.id === selectedId) ?? organizations[0];
  const now = Date.now();
  const pendingTotal = approvals.filter((approval) => liveApprovalStatus(approval, now) === "pending").length;
  const boundCount = members.filter((member) => member.teammateId).length;

  return (
    <PageScroll>
      <PageBody>
        <PageHeader
          title="Organizations"
          subtitle="Holders for the agents you have built, with a CEO orchestrator above them. Add your agents into seats, give the CEO a goal, and it plans who does each part — hiring only with your approval, journaling every step."
          meta={
            <>
              <Chip>{organizations.length} organization(s)</Chip>
              <Chip>{members.length} seat(s) · {boundCount} bound to real agents</Chip>
              {pendingTotal > 0 && <Chip tone="warn">{pendingTotal} approval(s) waiting on the board</Chip>}
            </>
          }
          actions={
            <button
              type="button"
              onClick={() => setCreating((value) => !value)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-foreground px-4 py-2 text-[13px] font-medium text-background"
            >
              <Plus aria-hidden className="size-4" />
              New organization
            </button>
          }
        />

        {creating && (
          <div className="mt-4">
            <CreateOrgPanel
              onCreated={(org) => {
                setSelectedId(org.id);
                setCreating(false);
              }}
              onClose={() => setCreating(false)}
            />
          </div>
        )}

        {organizations.length === 0 && !creating ? (
          <section className="mt-6 rounded-2xl border border-dashed border-border p-6" aria-label="Getting started">
            <h2 className="flex items-center gap-2 font-serif text-lg font-medium text-foreground">
              <Building2 aria-hidden className="size-5 text-muted-foreground" />
              No organizations yet
            </h2>
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
              An organization is a company-shaped holder: a goal, a wallet, and a chart of seats.
              Found one from a template — or blank — then add the agents you have already built
              straight into its seats. The CEO seat then plans runs, proposes hires for your
              approval, and journals everything it does.
            </p>
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-foreground px-4 py-2 text-[13px] font-medium text-background"
            >
              <Plus aria-hidden className="size-4" />
              Found your first organization
            </button>
          </section>
        ) : (
          <div className="mt-4 grid items-start gap-4 xl:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
            <nav aria-label="Your organizations" className="space-y-2">
              {organizations.map((org) => {
                const orgMembersList = members.filter((member) => member.orgId === org.id);
                const budget = budgetState(org, orgMembersList);
                const active = selected?.id === org.id;
                return (
                  <button
                    key={org.id}
                    type="button"
                    onClick={() => setSelectedId(org.id)}
                    aria-current={active ? "true" : undefined}
                    className={cn(
                      "w-full rounded-2xl border p-3 text-left transition-colors",
                      active ? "border-ring bg-card" : "border-border bg-card/40 hover:border-foreground/30",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Building2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground">{org.name}</span>
                      {budget.level !== "ok" && (
                        <Chip tone={budget.level === "paused" ? "bad" : "warn"}>
                          {budget.level === "paused" ? "Paused" : "Near cap"}
                        </Chip>
                      )}
                    </span>
                    {org.goal && <span className="mt-1 block truncate text-[12px] text-muted-foreground">{org.goal}</span>}
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      {orgMembersList.length} seat(s) · ${formatMoney(budget.committedCents)} of ${formatMoney(org.monthlyBudgetCents)}
                    </span>
                  </button>
                );
              })}
            </nav>
            {selected && <OrgDetail org={selected} />}
          </div>
        )}
      </PageBody>
    </PageScroll>
  );
}

export default OrganizationsModule;
