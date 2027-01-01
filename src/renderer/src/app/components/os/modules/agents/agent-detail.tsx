"use client";

/* ============================================================================
   AGENTS module — one agent's own page
   ----------------------------------------------------------------------------
   Choosing an agent opens this room. On the left: who it is, a field to talk
   to it, and its chats; the deeper views (overview, prompt, skills, stats) are
   tabs beside the chats. Its settings stand in the third panel, which can be put
   away. Where there is no third panel they sit under the chats.
   ========================================================================= */

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowLeft, ArrowUp, PanelRight, SquarePen } from "@/components/ui/icons";
import type { OsAgent, OsConnector, OsSessionSummary, OsSkill } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useEngines } from "@/lib/engines";
import { engineRoleLabel } from "@shared/engines";
import { engineForAgent, useAgentSettings } from "@/lib/agent-settings";
import { AgentAvatar, presenceWord } from "./agent-avatar";
import { avatarColour } from "./agent-avatar-data";
import { presenceFromAgentStatus } from "./agent-sidebar-row";
import { hasDepartment, useTeammates } from "./teammates";
import { useAgentFaceLook } from "../session/agent-face";
import { SidePanel, useSideHost } from "../../shell/side-panel";
import { cn } from "@/lib/utils";
import { DetailTabBar, PROMPT_SECTION_ID, useScrollToSection } from "./shared";
import { DetailOverview } from "./detail-overview";
import { DetailPrompt } from "./detail-prompt";
import { DetailSettings } from "./detail-settings";
import { DetailSkills } from "./detail-skills";
import { DetailSessions } from "./detail-sessions";
import { DetailKnowledge } from "./detail-knowledge";
import { framingForChat, useAgentKnowledge } from "./agent-knowledge";
import { useAgentChats } from "./agent-chats";
import { DetailStats } from "./detail-stats";
import type { DetailTabRequest } from "./agents-view-store";
import type { DetailTab } from "./shared";

/** The settings block's scroll anchor (rail menu and deep links land here). */
export const AGENT_SETTINGS_SECTION_ID = "agent-detail-settings";
/** The secondary tabs' scroll anchor. */
const MORE_SECTION_ID = "agent-detail-more";

export interface AgentDetailProps {
  agent: OsAgent;
  /** the whole roster — the stats pane compares against its maxima */
  agents: OsAgent[];
  skills: OsSkill[];
  sessions: OsSessionSummary[];
  connectors: OsConnector[];
  /** A one-shot request (from a rail row's menu) to open a tab or settings. */
  tabRequest?: DetailTabRequest | null;
}

interface ProactiveSummary {
  enabled: boolean;
  cadenceMinutes: number;
  watchingCount: number;
}

export function AgentDetail({ agent, agents, skills, sessions, connectors, tabRequest }: AgentDetailProps) {
  const [tab, setTab] = useState<DetailTab>("sessions");
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [quickPrompt, setQuickPrompt] = useState("");
  const [proactive, setProactive] = useState<ProactiveSummary | null>(null);
  /* one-shot tab requests: a repeat of the same tab still applies via nonce */
  const appliedTabRequest = useRef<number | null>(null);
  const scrollToSection = useScrollToSection();
  /* a different agent starts its own page: no carried tab, no carried draft */
  const shownAgentId = useRef(agent.id);

  useEffect(() => {
    if (shownAgentId.current === agent.id) return;
    shownAgentId.current = agent.id;
    setTab("sessions");
    setQuickPrompt("");
    appliedTabRequest.current = null;
  }, [agent.id]);

  useEffect(() => {
    if (!tabRequest || appliedTabRequest.current === tabRequest.nonce) return;
    appliedTabRequest.current = tabRequest.nonce;
    if (tabRequest.tab === "settings") {
      setSettingsOpen(true);
      scrollToSection(AGENT_SETTINGS_SECTION_ID);
      return;
    }
    setTab(tabRequest.tab);
    scrollToSection(MORE_SECTION_ID);
  }, [tabRequest, scrollToSection]);

  const setActiveAgentId = useSelfImpulse((s) => s.setActiveAgentId);
  const setDraftAgentId = useSelfImpulse((s) => s.setDraftAgentId);
  const setComposerDraft = useSelfImpulse((s) => s.setComposerDraft);
  const setModule = useSelfImpulse((s) => s.setModule);
  const requestNewSession = useSelfImpulse((s) => s.requestNewSession);
  const { engineFor } = useEngines();
  const agentSettings = useAgentSettings();
  const agentEngine = engineForAgent(agentSettings, agent.id, "work");

  const agentSessions = sessions.filter((s) => s.agentId === agent.id);
  const chats = useAgentChats(agent.id, agentSessions);
  const agentSkills = skills.filter((sk) => (agent.skills ?? []).includes(sk.slug));

  useEffect(() => {
    let live = true;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (!api?.proactiveList) {
      setProactive(null);
      return;
    }
    void api
      .proactiveList()
      .then((snap) => {
        if (!live || !snap?.status?.config) return;
        setProactive({
          enabled: snap.status.config.enabled,
          cadenceMinutes: snap.status.config.cadenceMinutes,
          watchingCount: snap.status.watching?.length ?? 0,
        });
      })
      .catch(() => {
        if (!live) return;
        setProactive(null);
      });
    return () => {
      live = false;
    };
  }, [agent.id]);

  /* the same face as on the card and in the sidebar */
  const look = useAgentFaceLook(agent);
  /* the shell gives settings a panel of its own; without one they sit below */
  const beside = useSideHost((state) => state.host) !== null;

  const localKnowledge = useAgentKnowledge((state) => state.byAgent[agent.id]);
  const { teammates } = useTeammates();
  const attachedInstructions = teammates.find((entry) => entry.id === agent.id)?.instructions;
  const startSession = (draft = "") => {
    setDraftAgentId(agent.id);
    /* a brief kept only on this computer still rides chats started here;
       a coworker brief already travels as its standing instructions and is
       not prepended twice */
    const framed = framingForChat(agent.name, localKnowledge, draft, attachedInstructions);
    setComposerDraft(framed);
    /* a draft opens as its own live session; an empty one must not fall
       back to whichever session was last open */
    if (framed.trim()) setModule("session");
    else requestNewSession();
  };

  const handleQuickSend = () => {
    startSession(quickPrompt.trim());
  };

  const toggleSettings = () => {
    /* stacked under the chats it opens out of sight, so go to it */
    if (!settingsOpen && !beside) requestAnimationFrame(() => scrollToSection(AGENT_SETTINGS_SECTION_ID));
    setSettingsOpen((open) => !open);
  };

  /* The role badge: the bridge summary when it has loaded, the registry
     otherwise (the same entry the bridge serves). */
  const enginePillLabel = engineFor(agentEngine)?.roleLabel ?? engineRoleLabel(agentEngine);

  const facts = [
    presenceWord(presenceFromAgentStatus(agent.status)),
    enginePillLabel,
    hasDepartment(agent) ? agent.department : null,
    `Check in on its own: ${proactive?.enabled ? `On · ${proactive.cadenceMinutes}m` : "Off"}`,
  ].filter((fact): fact is string => Boolean(fact));

  const tint = { "--agent": avatarColour(look.colour).hex } as CSSProperties;
  const settings = (
    <DetailSettings
      agent={agent}
      onOpenTab={(next) => {
        setTab(next);
        scrollToSection(MORE_SECTION_ID);
      }}
    />
  );

  return (
    <div
      data-carry-page={agent.id}
      className="grid gap-y-8"
      style={tint}
    >
      <div className="@container mx-auto w-full min-w-0 max-w-4xl">
        {/* ——— the bar: the way back, and the two things to do here ——— */}
        <div className="flex h-9 items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setActiveAgentId(null)}
            className={cn(QUIET_KEY, "-ml-2")}
          >
            <ArrowLeft className="size-4" strokeWidth={1.8} aria-hidden />
            All agents
          </button>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => startSession()} className={QUIET_KEY}>
              <SquarePen className="size-4" strokeWidth={1.7} aria-hidden />
              New chat
            </button>
            <button
              type="button"
              aria-pressed={settingsOpen}
              aria-label={`Settings for ${agent.name}`}
              title="Settings"
              onClick={toggleSettings}
              className={cn(QUIET_KEY, settingsOpen && "text-foreground")}
            >
              <PanelRight className="size-4" strokeWidth={1.7} aria-hidden />
            </button>
          </div>
        </div>

        {/* ——— who this is ——— */}
        <header className="si-stage-band group mt-3">
          <div className="si-stage-who">
            <h1>{agent.name}</h1>
            {agent.title && <p className="line-clamp-3">{agent.title}</p>}
            <p className="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums [&>span:first-child]:first-letter:uppercase [&>span]:inline-block">
              {facts.map((fact) => (
                <span key={fact}>{fact}</span>
              ))}
            </p>
          </div>
          <div className="si-stage-face">
            <AgentAvatar
              size={104}
              colour={look.colour}
              shape={look.shape}
              seed={agent.id}
              label={`Avatar for ${agent.name}`}
            />
          </div>
        </header>

        {/* ——— talk to it ——— */}
        <section aria-label={`Chat with ${agent.name}`} className="si-stage-field">
          <div className="si-field flex items-end gap-2 rounded-[18px] border border-border bg-card py-2 pl-4 pr-2">
            <textarea
              value={quickPrompt}
              onChange={(e) => setQuickPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleQuickSend();
                }
              }}
              placeholder={`Message ${agent.name}…`}
              aria-label={`Message ${agent.name}`}
              rows={1}
              className="composer-quiet field-sizing-content max-h-48 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[length:var(--t-15)] leading-6 text-foreground outline-none placeholder:text-muted-foreground"
            />
            <button
              type="button"
              aria-label="Send"
              disabled={!quickPrompt.trim()}
              onClick={handleQuickSend}
              className="flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-foreground text-background transition-[background-color,color,transform] duration-150 active:scale-95 disabled:bg-secondary disabled:text-muted-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <ArrowUp className="size-4" strokeWidth={2} aria-hidden />
            </button>
          </div>
        </section>

        {/* ——— its chats, and everything else there is to know ——— */}
        <section
          id={MORE_SECTION_ID}
          aria-label={`More about ${agent.name}`}
          className="mt-8 scroll-mt-4 space-y-4"
        >
          <DetailTabBar
            active={tab}
            onChange={setTab}
            sessionCount={chats.length}
            skillCount={agentSkills.length}
          />
          <div
            role="tabpanel"
            id={`agent-tabpanel-${tab}`}
            aria-labelledby={`agent-tab-${tab}`}
            tabIndex={0}
            className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          >
            {tab === "sessions" && <DetailSessions agent={agent} chats={chats} />}
            {tab === "overview" && (
              <DetailOverview agent={agent} skills={skills} connectors={connectors} />
            )}
            {tab === "knowledge" && <DetailKnowledge agent={agent} />}
            {tab === "prompt" && (
              <div id={PROMPT_SECTION_ID}>
                <DetailPrompt agent={agent} skills={skills} />
              </div>
            )}
            {tab === "skills" && <DetailSkills agent={agent} skills={skills} />}
            {tab === "stats" && (
              <DetailStats agent={agent} agents={agents} sessions={agentSessions} />
            )}
          </div>
        </section>
      </div>

      {settingsOpen && beside && (
        <SidePanel name="agent-settings" label="Agent settings" initial={400}>
          <div id={AGENT_SETTINGS_SECTION_ID} style={tint} className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-5 pb-8 pt-4">
            {settings}
          </div>
        </SidePanel>
      )}
      {settingsOpen && !beside && (
        <aside id={AGENT_SETTINGS_SECTION_ID} aria-label="Agent settings" className="min-w-0 scroll-mt-4">
          {settings}
        </aside>
      )}
    </div>
  );
}

const QUIET_KEY =
  "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[length:var(--t-13)] font-medium text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-foreground/[0.06] hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";
