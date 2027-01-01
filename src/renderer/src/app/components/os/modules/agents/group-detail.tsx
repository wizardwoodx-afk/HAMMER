"use client";

/* ============================================================================
   AGENTS module - one group's page
   ----------------------------------------------------------------------------
   A group is a named set of agents, listed like a chat. This page is the
   group's own file: the member stack and count, the member list (add and
   remove), the group's name and colour, its delete action, and the team
   dispatch surface.

   Dispatch honesty: groups live in this renderer's store only. No main-process
   service or IPC in this build accepts a group as a run target, so the team
   dispatch button is disabled and says what is missing. Sending the task text
   to one member's chat is real and offered beside it.
   ========================================================================= */

import { useMemo, useState } from "react";
import {
  Plus,
  Send,
  Trash2,
  Users,
  X,
} from "@/components/ui/icons";
import type { OsAgent } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import { AVATAR_COLOURS } from "./agent-avatar-data";
import { AgentAvatar } from "./agent-avatar";
import { agentToRow } from "./agent-sidebar-row";
import { GroupAvatarStack, type GroupMemberMark } from "./group-avatar-stack";
import { GROUP_TEAM_SIZE } from "./agent-group-row";
import { useAgentsView, type AgentGroup } from "./agents-view-store";
import { Crumb, MicroLabel } from "./shared";
import { SettingsGroup, SettingsRow, ValueText, RowLink } from "./settings-rows";

export interface AgentGroupDetailProps {
  group: AgentGroup;
  /** Every resolvable agent (manifest + live registry). */
  agents: OsAgent[];
  onBack: () => void;
  onOpenAgent: (id: string) => void;
}

export function AgentGroupDetail({ group, agents, onBack, onOpenAgent }: AgentGroupDetailProps) {
  const renameGroup = useAgentsView((state) => state.renameGroup);
  const recolourGroup = useAgentsView((state) => state.recolourGroup);
  const addGroupMember = useAgentsView((state) => state.addGroupMember);
  const removeGroupMember = useAgentsView((state) => state.removeGroupMember);
  const deleteGroup = useAgentsView((state) => state.deleteGroup);

  const setDraftAgentId = useSelfImpulse((state) => state.setDraftAgentId);
  const setComposerDraft = useSelfImpulse((state) => state.setComposerDraft);
  const setModule = useSelfImpulse((state) => state.setModule);

  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(group.name);
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [task, setTask] = useState("");

  const byId = useMemo(() => {
    const map = new Map<string, OsAgent>();
    for (const agent of agents) map.set(agent.id, agent);
    return map;
  }, [agents]);

  const members = useMemo(
    () =>
      group.memberIds
        .map((id) => byId.get(id))
        .filter((agent): agent is OsAgent => agent != null),
    [group.memberIds, byId],
  );
  const missing = group.memberIds.length - members.length;
  const candidates = useMemo(
    () => agents.filter((agent) => !group.memberIds.includes(agent.id)),
    [agents, group.memberIds],
  );

  const marks: GroupMemberMark[] = members.map((agent) => {
    const row = agentToRow(agent);
    return { id: agent.id, name: agent.name, colour: row.colour, shape: row.shape };
  });

  const teamReady = members.length >= GROUP_TEAM_SIZE;
  const trimmedTask = task.trim();

  const commitRename = () => {
    const next = renameDraft.trim();
    if (next) renameGroup(group.id, next);
    setRenaming(false);
  };

  const sendToMember = (agentId: string) => {
    if (!trimmedTask) return;
    setDraftAgentId(agentId);
    setComposerDraft(trimmedTask);
    setTask("");
    setModule("session");
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5">
      <div className="flex items-center gap-1.5">
        <Crumb onClick={onBack}>Groups</Crumb>
        <span className="truncate text-[length:var(--t-11)] font-medium text-foreground">
          {group.name}
        </span>
      </div>

      {/* — identity: the stack, the name, the honest member count — */}
      <section aria-label="Group identity" className="panel-surface p-4 sm:p-5">
        <div className="flex min-w-0 items-start gap-3.5">
          <GroupAvatarStack
            members={marks}
            size={44}
            max={3}
            label={`Members of ${group.name}`}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
                {group.name}
              </h1>
              {teamReady && (
                <span className="rounded-full border border-ring/25 bg-ring/10 px-1.5 py-0.5 text-[length:var(--t-11)] font-medium text-ring">
                  team
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
              {members.length} member{members.length === 1 ? "" : "s"}
              {missing > 0 && ` · ${missing} saved id${missing === 1 ? "" : "s"} no longer in the roster`}
              {teamReady ? " · works as one when a team run is available" : ""}
            </p>
          </div>
        </div>
      </section>

      {/* — members: the real roster of this group, add and remove inline — */}
      <SettingsGroup
        label="Members"
        hint={`${members.length} in this group`}
        footer={
          missing > 0 ? (
            <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              {missing} saved member id{missing === 1 ? " is" : "s are"} not in the
              current roster. They stay saved and appear again if that agent returns.
            </p>
          ) : undefined
        }
      >
        {members.length === 0 && (
          <div className="flex items-center gap-2.5 px-3.5 py-3 text-[length:var(--t-12)] text-muted-foreground">
            <Users className="size-4 shrink-0" strokeWidth={1.7} aria-hidden />
            No members yet. Add agents to make this group real.
          </div>
        )}
        {members.map((agent) => {
          const row = agentToRow(agent);
          return (
            <SettingsRow
              key={agent.id}
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <AgentAvatar
                    size={18}
                    colour={row.colour}
                    shape={row.shape}
                    status={row.presence}
                    seed={agent.id}
                  />
                  <button
                    type="button"
                    onClick={() => onOpenAgent(agent.id)}
                    className="truncate rounded-[var(--shape-control)] text-left transition-colors hover:text-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    {agent.name}
                  </button>
                </span>
              }
              description={agent.title || agent.role}
              control={
                <button
                  type="button"
                  aria-label={`Remove ${agent.name} from ${group.name}`}
                  title="Remove from group"
                  onClick={() => removeGroupMember(group.id, agent.id)}
                  className={cn(
                    "inline-flex size-7 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground",
                    "transition-[background-color,color,transform] duration-150 hover:bg-accent/60 hover:text-foreground active:scale-90",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  )}
                >
                  <X className="size-3.5" strokeWidth={1.8} aria-hidden />
                </button>
              }
            />
          );
        })}
        <SettingsRow
          icon={Plus}
          title="Add agents"
          description={
            candidates.length === 0
              ? "Every agent in the roster is already in this group."
              : `${candidates.length} agent${candidates.length === 1 ? "" : "s"} available.`
          }
          control={
            <RowLink
              label="Add agents to the group"
              expanded={adding}
              disabled={candidates.length === 0}
              onClick={() => setAdding((current) => !current)}
            />
          }
        >
          {adding && candidates.length > 0 && (
            <ul aria-label="Agents to add" className="grid gap-1 sm:grid-cols-2">
              {candidates.map((agent) => {
                const row = agentToRow(agent);
                return (
                  <li key={agent.id}>
                    <button
                      type="button"
                      aria-label={`Add ${agent.name} to ${group.name}`}
                      onClick={() => addGroupMember(group.id, agent.id)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-[var(--shape-control)] border border-border/60 bg-secondary/20 px-2 py-1.5 text-left",
                        "transition-[background-color,border-color] duration-150 hover:border-ring/40 hover:bg-accent/50",
                        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                      )}
                    >
                      <AgentAvatar
                        size={18}
                        colour={row.colour}
                        shape={row.shape}
                        seed={agent.id}
                      />
                      <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
                        {agent.name}
                      </span>
                      <Plus className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.9} aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </SettingsRow>
      </SettingsGroup>

      {/* — team dispatch: honest about the missing run target, real beside it — */}
      <section
        aria-label="Work as a team"
        className="space-y-3 rounded-[var(--shape-card)] border border-border/70 bg-[image:var(--gradient-surface)] p-4"
      >
        <div>
          <MicroLabel>Work as a team</MicroLabel>
          <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {teamReady
              ? `${members.length} agents in one group.`
              : `A group works as a team at ${GROUP_TEAM_SIZE} members; this one has ${members.length}.`}{" "}
            No team execution backend is wired in this build, so the group cannot run
            one shared task yet.
          </p>
        </div>
        <label htmlFor={`group-task-${group.id}`} className="sr-only">
          Team task
        </label>
        <textarea
          id={`group-task-${group.id}`}
          aria-label="Team task"
          value={task}
          onChange={(event) => setTask(event.target.value)}
          rows={3}
          placeholder="Describe the task the team should share…"
          className="w-full resize-none rounded-[var(--shape-control)] border border-border bg-background/60 px-3 py-2 text-[length:var(--t-13)] leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/20"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled
            title="No team execution backend is wired in this build."
            aria-describedby={`group-dispatch-note-${group.id}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3 text-[length:var(--t-13)] font-medium text-primary-foreground opacity-50"
          >
            <Send className="size-3.5" strokeWidth={1.7} aria-hidden />
            Dispatch to team
          </button>
          <p
            id={`group-dispatch-note-${group.id}`}
            className="text-[length:var(--t-11)] text-muted-foreground"
          >
            The group is stored in this window only; no service accepts it as a run target.
          </p>
        </div>
        {members.length > 0 && (
          <div className="space-y-1.5 border-t border-border/60 pt-3">
            <p className="text-[length:var(--t-11)] text-muted-foreground">
              Send the task to one member's chat instead:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {members.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  disabled={!trimmedTask}
                  onClick={() => sendToMember(agent.id)}
                  className={cn(
                    "inline-flex h-7 max-w-full items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2 text-[length:var(--t-12)] font-medium text-foreground",
                    "transition-[background-color,border-color,transform] duration-150 hover:border-ring/40 hover:bg-accent/60 active:scale-[0.97]",
                    "disabled:pointer-events-none disabled:opacity-50",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                  )}
                >
                  <span className="truncate">Send to {agent.name}</span>
                </button>
              ))}
            </div>
            <p className="text-[length:var(--t-11)] text-muted-foreground">
              Opens that member's chat with the task in the composer; the member runs it alone.
            </p>
          </div>
        )}
      </section>

      {/* — group settings: name, colour, delete - one value per row — */}
      <SettingsGroup label="Group settings">
        <SettingsRow
          title="Name"
          description="Shown in the rail and on this page."
          control={
            <>
              <ValueText tone="foreground">{group.name}</ValueText>
              <RowLink
                label="Rename the group"
                expanded={renaming}
                onClick={() => {
                  setRenameDraft(group.name);
                  setRenaming((current) => !current);
                }}
              />
            </>
          }
        >
          {renaming && (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                commitRename();
              }}
            >
              <input
                autoFocus
                aria-label="Group name"
                value={renameDraft}
                maxLength={48}
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setRenaming(false);
                  }
                }}
                className="h-8 min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-3 text-[length:var(--t-13)] text-foreground focus:border-ring/40 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!renameDraft.trim()}
                className="inline-flex h-8 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-2.5 text-[length:var(--t-12)] font-medium text-primary-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setRenaming(false)}
                className="inline-flex h-8 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
            </form>
          )}
        </SettingsRow>
        <SettingsRow
          title="Colour"
          description="Tints the group's stack ring and badge."
          control={
            <div
              role="group"
              aria-label="Group colour"
              className="flex flex-wrap items-center justify-end gap-1.5"
            >
              {AVATAR_COLOURS.map((colour) => (
                <button
                  key={colour.id}
                  type="button"
                  aria-label={`Group colour: ${colour.label}`}
                  aria-pressed={colour.id === group.colour}
                  onClick={() => recolourGroup(group.id, colour.id)}
                  style={{ backgroundColor: colour.hex }}
                  className={cn(
                    "size-4 rounded-full transition-[box-shadow,transform] duration-150 hover:scale-110 active:scale-95",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
                    colour.id === group.colour
                      ? "ring-2 ring-foreground/70 ring-offset-2 ring-offset-background"
                      : "ring-1 ring-inset ring-foreground/10",
                  )}
                />
              ))}
            </div>
          }
        />
        <SettingsRow
          icon={Trash2}
          title={<span className="text-destructive">Delete group</span>}
          description="Members stay in the roster; only the group is removed."
          control={
            confirmDelete ? (
              <div role="group" aria-label="Confirm delete group" className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    deleteGroup(group.id);
                    onBack();
                  }}
                  className="inline-flex h-7 items-center rounded-[var(--shape-control)] bg-destructive px-2.5 text-[length:var(--t-12)] font-medium text-destructive-foreground hover:bg-destructive/90"
                >
                  Delete group
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="inline-flex h-7 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-muted-foreground hover:text-foreground"
                >
                  Keep
                </button>
              </div>
            ) : (
              <RowLink label="Delete this group" onClick={() => setConfirmDelete(true)} />
            )
          }
        />
      </SettingsGroup>
    </div>
  );
}
