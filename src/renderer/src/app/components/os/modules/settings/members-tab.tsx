"use client";

/* ============================================================================
   SETTINGS · MEMBERS — the humans and the agent workforce
   ----------------------------------------------------------------------------
   Two honest rosters. People come from the membership list the backend
   reports, with no locally invented seats and no invite bridge to pretend
   with. Agents come from the boot data: status, model, permissions, skills,
   and budget are the backend's own values, grouped per agent and expanded on
   demand so a workforce of a hundred still reads.
   ========================================================================= */

import { Fragment, useState } from "react";
import { ChevronDown, Users } from '@/components/ui/icons';
import type { OsAgent, OsMember, OsModel } from "@/lib/types/selfimpulse";
import {
  AgentAvatar,
  EmptyState,
  formatDate,
  timeAgo,
} from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import {
  InfoChip,
  SettingsSection,
  SettingRow,
  SettingValue,
  StatusPill,
} from "./shared";
import { AgentFace } from "@/components/os/modules/session/agent-face";

/* The agents module's own status vocabulary, one tone per state. */
const STATUS_LABELS: Record<OsAgent["status"], { label: string; tone: "neutral" | "success" | "warning" | "danger" | "accent" }> = {
  active: { label: "Active", tone: "accent" },
  working: { label: "Working", tone: "success" },
  waiting: { label: "Waiting", tone: "warning" },
  sleeping: { label: "Sleeping", tone: "neutral" },
  error: { label: "Error", tone: "danger" },
  draft: { label: "Draft", tone: "neutral" },
};

const MODE_LABELS: Record<string, string> = {
  read_only: "read only",
  default: "default",
  auto_approve: "auto approve",
  plan_first: "plan first",
};

export function MembersTab({
  members,
  agents = [],
  models = [],
}: {
  members: OsMember[];
  agents?: OsAgent[];
  models?: OsModel[];
}) {
  const approvers = members.filter((m) => m.approvesReviews).length;
  const admins = members.filter((m) => m.role === "admin" || m.role === "owner").length;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? id;

  return (
    <div className="space-y-6">
      {/* ——— the people the backend reports ——— */}
      <SettingsSection
        label="People"
        hint={`${members.length} member${members.length === 1 ? "" : "s"} · ${approvers} approvers · ${admins} admins`}
      >
        {members.length === 0 ? (
          <div className="px-4 py-8">
            <EmptyState
              icon={Users}
              title="No member roster available"
              description="Inviting people is not available in this version."
            />
          </div>
        ) : (
          members.map((member) => (
            <SettingRow
              key={member.id}
              title={
                <span className="flex items-center gap-2.5">
                  <AgentAvatar
                    glyph={member.glyph}
                    name={member.name}
                    accentIndex={member.accentIndex}
                    size="md"
                  />
                  <span className="min-w-0">
                    <span className="block truncate" title={member.name}>
                      {member.name}
                    </span>
                    <span className="block truncate text-[length:var(--t-12)] font-normal text-muted-foreground" title={member.email}>
                      {member.email}
                    </span>
                  </span>
                </span>
              }
              control={
                <>
                  {member.approvesReviews && <InfoChip>Approves reviews</InfoChip>}
                  <StatusPill tone={member.role === "owner" ? "accent" : "neutral"} dot={false}>
                    <span className="capitalize">{member.role}</span>
                  </StatusPill>
                </>
              }
            >
              <div className="flex flex-wrap items-center gap-1.5 pl-[42px]">
                {member.title && <InfoChip>{member.title}</InfoChip>}
                <InfoChip>Digest {member.notificationsDigest}</InfoChip>
                <InfoChip>Active {timeAgo(member.lastActiveAt)}</InfoChip>
                <InfoChip>Joined {formatDate(member.createdAt)}</InfoChip>
              </div>
            </SettingRow>
          ))
        )}
      </SettingsSection>

      {/* ——— the agent workforce, one expandable group per agent ——— */}
      <SettingsSection label="Agents" hint={`${agents.length} agent${agents.length === 1 ? "" : "s"}`}>
        {agents.length === 0 ? (
          <SettingRow
            title="No agents reported"
            description="Create an agent from the Agents module and its status, model, and permissions appear here."
            control={<StatusPill tone="neutral">Empty</StatusPill>}
          />
        ) : (
          agents.map((agent) => {
            const open = expanded.has(agent.id);
            const status = STATUS_LABELS[agent.status] ?? STATUS_LABELS.active;
            const permissions = agent.permissions ?? [];
            const permissionCount = permissions.length;
            return (
              <Fragment key={agent.id}>
                <SettingRow
                  className={cn(open && "bg-secondary/20")}
                  title={
                    <span className="flex items-center gap-2.5">
                      <AgentFace agent={agent} size={30} />
                      <span className="min-w-0">
                        <span className="block truncate">{agent.name}</span>
                        <span className="block truncate font-mono text-[length:var(--t-11)] font-normal text-muted-foreground">
                          {agent.slug} · {agent.title}
                        </span>
                      </span>
                      {agent.isPrimary && <InfoChip>Primary</InfoChip>}
                    </span>
                  }
                  control={
                    <>
                      <StatusPill tone={status.tone}>{status.label}</StatusPill>
                      <button
                        type="button"
                        onClick={() => toggle(agent.id)}
                        aria-expanded={open}
                        aria-label={`${open ? "Hide" : "Show"} details for ${agent.name}`}
                        className="flex size-7 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground/80 transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        <ChevronDown
                          className={cn("size-3.5 transition-transform duration-200 ease-out", open && "rotate-180")}
                          strokeWidth={1.8}
                          aria-hidden
                        />
                      </button>
                    </>
                  }
                />
                {open && (
                  <>
                    <SettingRow
                      className="pl-12"
                      title="Model"
                      description="The model this agent runs on."
                      control={
                        agent.modelId ? (
                          <SettingValue mono title={agent.modelId}>
                            {modelName(agent.modelId)}
                          </SettingValue>
                        ) : (
                          <SettingValue>Not set</SettingValue>
                        )
                      }
                    />
                    <SettingRow
                      className="pl-12"
                      title="Permissions"
                      description={
                        permissionCount === 0
                          ? "No tool permissions declared; the workspace default applies."
                          : `${permissionCount} tool permission${permissionCount === 1 ? "" : "s"} declared.`
                      }
                      control={
                        <SettingValue>
                          {permissionCount > 0
                            ? `${permissions.filter((p) => p.mode === "auto_approve").length} auto · ${permissions.filter((p) => p.approver === "human").length} need you`
                            : "Workspace default"}
                        </SettingValue>
                      }
                    >
                      {permissionCount > 0 && (
                        <ul className="flex flex-wrap gap-1.5">
                          {permissions.map((permission) => (
                            <li key={permission.name}>
                              <InfoChip className="font-mono">
                                {permission.name} · {MODE_LABELS[permission.mode] ?? permission.mode} ·{" "}
                                {permission.approver}
                              </InfoChip>
                            </li>
                          ))}
                        </ul>
                      )}
                    </SettingRow>
                    <SettingRow
                      className="pl-12"
                      title="Skills & tools"
                      description="What this agent can load into a turn."
                      control={
                        <SettingValue>
                          {(agent.skills ?? []).length} skills · {(agent.tools ?? []).length} tools
                        </SettingValue>
                      }
                    />
                    <SettingRow
                      className="pl-12"
                      title="Budget"
                      description="Hourly ceiling before it pauses and asks."
                      control={<SettingValue mono>${agent.budgetPerSession.toFixed(2)}/h</SettingValue>}
                    />
                  </>
                )}
              </Fragment>
            );
          })
        )}
      </SettingsSection>

      <p className="pb-2 text-center text-[length:var(--t-11)] text-muted-foreground">
        Membership is owned by the account backend; agent state is reported by the desktop bridge
      </p>
    </div>
  );
}
