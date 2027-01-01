"use client";

/* ============================================================================
   AGENTS module — the company roster
   ----------------------------------------------------------------------------
   One module, three views: the roster grid, the departments view, and —
   when the store holds an activeAgentId — the full agent detail file.
   The roster / departments choice is the store's (agentsTab); the department
   filter is module-local so departments can hand one over; the detail tabs
   are detail-local. Data comes from the boot store.
   ========================================================================= */

import { ViewTabs } from "@/components/os/primitives/view-tabs";
import { useMemo, useState } from "react";
import { Plus } from '@/components/ui/icons';
import type { DepartmentId, OsAgent } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { setAgentEngine } from "@/lib/agent-settings";
import { PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { RosterTab } from "./roster-tab";
import { DepartmentsTab } from "./departments-tab";
import { AgentDetail } from "./agent-detail";
import { AgentGroupRow } from "./agent-group-row";
import { agentToRow, mergeAgentRows, teammateToRow, type AgentRowModel } from "./agent-sidebar-row";
import { NewAgentPage, type NewAgentDraft } from "./new-agent-page";
import { faceForName, writeFace } from "./faces/spec";
import type { CoworkerBlueprint } from "./coworker-blueprints";
import { AgentGroupCreate } from "./group-create";
import { AgentGroupDetail } from "./group-detail";
import { WorkforcePanel } from "./workforce-panel";
import { useAgentsView } from "./agents-view-store";
import { teammateToOsAgent, useTeammates, type TeammateView } from "./teammates";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

export function AgentsModule() {
  const { agents, departments, sessions, skills, connectors } = useBootData();
  const agentsReady = useOsBoot((s) => s.loaded.agents);
  const activeAgentId = useSelfImpulse((s) => s.activeAgentId);
  const setActiveAgentId = useSelfImpulse((s) => s.setActiveAgentId);
  const agentsTab = useSelfImpulse((s) => s.agentsTab);
  const setAgentsTab = useSelfImpulse((s) => s.setAgentsTab);

  /* module-local: which department the roster is filtered to */
  const [departmentFilter, setDepartmentFilter] = useState<DepartmentId | "all">("all");
  /* the new-agent page (store-backed so sidebar / quick actions can open it
     directly), and a counter that nudges the workforce board to re-read its
     snapshot the moment a creation lands */
  const newAgentOpen = useSelfImpulse((s) => s.agentsCreateOpen);
  const setNewAgentOpen = useSelfImpulse((s) => s.setAgentsCreateOpen);
  const [draftTemplate, setDraftTemplate] = useState<NewAgentDraft | null>(null);
  const [workforceVersion, setWorkforceVersion] = useState(0);
  /* the live coworker registry: the rail lists it beside the manifest, and a
     freshly created coworker is refreshable by bumping this counter */
  const [registryVersion, setRegistryVersion] = useState(0);
  const { teammates } = useTeammates(registryVersion);
  /* the create bridge's answer, kept until the registry list catches up, so
     the new agent opens immediately instead of flashing the roster */
  const [createdTeammate, setCreatedTeammate] = useState<TeammateView | null>(null);
  const noteAgentCreated = useAgentsView((s) => s.noteAgentCreated);
  const detailTabRequest = useAgentsView((s) => s.detailTabRequest);
  const groups = useAgentsView((s) => s.groups);
  const activeGroupId = useAgentsView((s) => s.activeGroupId);
  const setActiveGroupId = useAgentsView((s) => s.setActiveGroupId);
  /* the group builder is module-local; the selected group lives in the view store */
  const [groupCreateOpen, setGroupCreateOpen] = useState(false);

  /* A registry coworker opened from the rail resolves to the same detail
     file as a manifest agent, so both lists share one selection. */
  const teammateAgent = useMemo(() => {
    if (activeAgentId == null) return undefined;
    const view =
      teammates.find((entry) => entry.id === activeAgentId) ??
      (createdTeammate?.id === activeAgentId ? createdTeammate : undefined);
    return view ? teammateToOsAgent(view) : undefined;
  }, [activeAgentId, teammates, createdTeammate]);
  const agent =
    activeAgentId != null
      ? agents.find((a) => a.id === activeAgentId) ?? teammateAgent
      : undefined;
  
  /* Every agent a group can hold: the manifest plus the live registry, one
     view each. A group stores ids, so this list is only for resolution. */
  const allAgents = useMemo(() => {
    const seen = new Set<string>();
    const out: OsAgent[] = [];
    for (const entry of [...agents, ...teammates.map(teammateToOsAgent)]) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(entry);
    }
    return out;
  }, [agents, teammates]);
  const workingNow = allAgents.filter((a) => a.status === "working").length;
  const rows = useMemo(
    () =>
      new Map(
        mergeAgentRows(
          agents.map((entry) => agentToRow(entry)),
          teammates.map((view) => teammateToRow(view)),
        ).map((row) => [row.id, row]),
      ),
    [agents, teammates],
  );
  const activeGroup = groups.find((group) => group.id === activeGroupId) ?? null;

  const pickDepartment = (dept: DepartmentId | "all") => {
    setDepartmentFilter(dept);
    setAgentsTab("roster");
  };

  const openAgent = (id: string) => {
    setNewAgentOpen(false);
    setGroupCreateOpen(false);
    setActiveGroupId(null);
    setActiveAgentId(id);
  };

  const openGroup = (id: string) => {
    setNewAgentOpen(false);
    setGroupCreateOpen(false);
    setActiveAgentId(null);
    setActiveGroupId(id);
  };

  const startGroupCreate = () => {
    setNewAgentOpen(false);
    setActiveAgentId(null);
    setActiveGroupId(null);
    setGroupCreateOpen(true);
  };

  const handleCreated = (created: TeammateView | null) => {
    /* the new coworker becomes the selection immediately; the registry list
       refreshes behind it so the rail can show the same row at the top */
    if (created) {
      /* the engine is fixed at creation and the status snapshot does not
         carry it: remember it in the per-agent settings store (the same one
         the workspace and the session identity read) so the choice survives
         navigation and restarts */
      if (created.engineId) setAgentEngine(created.id, created.engineId);
      noteAgentCreated(created.id);
      setCreatedTeammate(created);
      setActiveAgentId(created.id);
      setRegistryVersion((value) => value + 1);
    }
    setWorkforceVersion((value) => value + 1);
    setDraftTemplate(null);
    setNewAgentOpen(false);
  };

  const customizeTemplate = (bp: CoworkerBlueprint) => {
    setDraftTemplate({
      engineId: bp.engineId,
      name: bp.name,
      description: bp.tagline,
      briefText: bp.brief,
      facePick: writeFace(faceForName(bp.faceSeed)),
    });
    setNewAgentOpen(true);
  };

  const membersOf = (ids: readonly string[]) =>
    ids
      .map((id) => rows.get(id))
      .filter((row): row is AgentRowModel => row != null)
      .map((row) => ({ id: row.id, name: row.name, colour: row.colour, shape: row.shape }));

  return (
    <PageScroll>
      <PageBody>
        <div className="min-w-0">
          <div className="min-w-0">
            {newAgentOpen ? (
              <NewAgentPage
                initialDraft={draftTemplate}
                onCancel={() => {
                  setDraftTemplate(null);
                  setNewAgentOpen(false);
                }}
                onCreated={handleCreated}
              />
            ) : groupCreateOpen ? (
              <AgentGroupCreate
                agents={allAgents}
                onCancel={() => setGroupCreateOpen(false)}
              />
            ) : activeGroup ? (
              <AgentGroupDetail
                key={activeGroup.id}
                group={activeGroup}
                agents={allAgents}
                onBack={() => setActiveGroupId(null)}
                onOpenAgent={openAgent}
              />
            ) : agent ? (
              <AgentDetail
                agent={agent}
                agents={agents}
                skills={skills}
                sessions={sessions}
                connectors={connectors}
                tabRequest={detailTabRequest}
              />
            ) : !agentsReady ? (
              <PageSkeleton kind="people" label="Loading agents" />
            ) : (
              <div className="space-y-5">
            <PageHeader
              title="Coworkers"
              subtitle="Persistent coworkers who work for you. Each coworker spawns ephemeral event-driven sub-agents when a job or trigger needs them."
              meta={
                <span className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[length:var(--t-12)] tabular-nums text-muted-foreground">
                  <span>
                    {allAgents.length} {allAgents.length === 1 ? "coworker" : "coworkers"}
                  </span>
                  {departments.length > 0 && <span>{departments.length} departments</span>}
                  {workingNow > 0 && <span className="text-foreground">{workingNow} working now</span>}
                </span>
              }
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  {departments.length > 0 && (
                  /* roster / departments — the store's tab */
                  <ViewTabs
                    label="Agents view"
                    tabs={[{ id: "roster", label: "Roster" }, { id: "departments", label: "Departments" }]}
                    value={agentsTab === "departments" ? "departments" : "roster"}
                    onChange={setAgentsTab}
                  />
                  )}
                  <button
                    type="button"
                    onClick={startGroupCreate}
                    className="inline-flex h-8 items-center rounded-lg px-2.5 text-[length:var(--t-13)] font-medium text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    New group
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewAgentOpen(true)}
                    className="si-key-primary inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] bg-primary px-3 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    <Plus className="size-4" strokeWidth={1.9} aria-hidden />
                    New agent
                  </button>
                </div>
              }
            />

            {agentsTab === "departments" ? (
              <DepartmentsTab
                agents={agents}
                departments={departments}
                sessions={sessions}
                onPickDepartment={pickDepartment}
              />
            ) : (
              <RosterTab
                agents={allAgents}
                sessions={sessions}
                departments={departments}
                departmentFilter={departmentFilter}
                onDepartmentFilter={setDepartmentFilter}
                onHiredTemplate={handleCreated}
                onCustomizeTemplate={customizeTemplate}
              />
            )}

            {groups.length > 0 && (
              <section aria-label="Agent groups" className="space-y-1">
                <h2 className="text-[length:var(--t-14)] font-medium text-foreground">Groups</h2>
                <ul className="-mx-2">
                  {groups.map((group) => (
                    <li key={group.id}>
                      <AgentGroupRow
                        group={group}
                        members={membersOf(group.memberIds)}
                        onOpen={() => openGroup(group.id)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <WorkforcePanel refreshSignal={workforceVersion} />

              </div>
            )}
          </div>
        </div>
      </PageBody>
    </PageScroll>
  );
}

export default AgentsModule;
