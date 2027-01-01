"use client";

/* ============================================================================
   SELFIMPULSE — Palette search providers
   ----------------------------------------------------------------------------
   The provider layer that makes ⌘K search EVERYTHING: every module, session,
   person, doc, template, ticket, initiative, meeting, MCP server, skill,
   connector, agent, and this morning's activity — one tiny fuzzy scorer away.
   The company's catalogs import lazily, one domain per chunk (the boot
   store's own idiom), so the shell's first paint never pays for the
   palette's reach. Until a domain lands, its provider simply stays quiet.
   Results are pure data plus a routing verb: the palette closes first, then
   runs `perform` — a result never acts mid-typing.
   ========================================================================= */

import {
  FlaskConical,
  ListChecks,
  Palette,
  PanelLeft,
  Plug,
  Sparkles,
  SquareTerminal,
  type LucideIcon,
} from '@/components/ui/icons';
import { NAV_ICONS, NAV_ITEMS } from "@/lib/nav";
import type { ModuleId } from "@/lib/types/selfimpulse";
import type { SettingsTab } from "@/lib/stores/os-store";
import { shortcutLabel } from "@/lib/shortcut-label";

/* ——— the result contract ——— */

/** One findable thing in the company. Icons are component references, not
    serialized trees — the palette renders them its own way. */
export interface PaletteResult {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  keywords?: string[];
  perform: () => void;
}

/**
 * The narrow slice of routing the providers are allowed to do. The palette
 * adapts its stores into this shape once; providers never see a store, a
 * hook, or a router — only verbs. Everything except the two core routes and
 * the toast is optional, so a thinner host still gets full coverage.
 */
export interface PaletteContext {
  /** route the workspace to a module — the G-key map's programmatic twin */
  setModule: (id: ModuleId) => void;
  /** open a session by id — the sessions provider's primary verb */
  openSession: (id: string) => void;
  /** focus a connector's detail row (optional — routing still works) */
  setActiveConnectorId?: (id: string | null) => void;
  /** open a person's profile (optional — the people provider falls back to
      routing to the directory with a toast naming the person) */
  openPerson?: (id: string) => void;
  /** open a named Settings section (optional — routing still works) */
  openSettings?: (tab: SettingsTab) => void;
  /** the theme quick action, when the host palette owns one */
  toggleTheme?: () => void;
  /** the sidebar quick action, when the host palette owns one */
  toggleRail?: () => void;
  /** open the motion lab — the system diagnostics gallery, when the host
      palette owns the door (the ⌘⇧L overlay's programmatic twin) */
  openMotionLab?: () => void;
  /** a calm confirmation — where a result routes somewhere worth naming */
  toast: (title: string, description?: string) => void;
}

/* ============================================================================
   The fuzzy scorer
   ----------------------------------------------------------------------------
   A tiny, deterministic, dependency-free matcher: pure subsequence with the
   three bonuses that make it feel human — word starts, consecutive runs,
   and gaps that cost ground. Pure in, pure out; same query, same score,
   every time. No Math.random anywhere in this layer.
   ========================================================================= */

/**
 * Scores `query` against `target`. Returns null when the query is not a
 * subsequence of the target; otherwise a number where:
 *   +1    per matched character,
 *   +2    extra when the match lands on a word start,
 *   +1    extra for every character of a consecutive run,
 *   −0.25 for every character skipped along the way (gaps lose ground).
 * An empty query matches anything, neutrally, at score 0.
 */
export function fuzzyScore(query: string, target: string): number | null {
  const q = query.trim().toLowerCase();
  const t = target.trim().toLowerCase();
  if (q.length === 0) return 0;
  if (t.length === 0) return null;

  let score = 0;
  let qi = 0;
  let prevMatch = -2;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] !== q[qi]) continue;
    score += 1;
    if (ti === 0 || isWordBoundary(t[ti - 1])) score += 2;
    if (ti === prevMatch + 1) score += 1;
    else score -= 0.25 * (ti - prevMatch - 1);
    prevMatch = ti;
    qi++;
  }
  if (qi < q.length) return null; // ran out of target before the query
  return score;
}

/** The characters a word is allowed to start after — hints use "·" freely. */
function isWordBoundary(char: string): boolean {
  return char === " " || char === "-" || char === "_" || char === "/" ||
    char === "." || char === "·" || char === "(" || char === ")";
}

/**
 * The best score of one query across several fields (a label, its hint,
 * the keywords). Whichever field matches best wins; a null everywhere means
 * the thing simply does not match.
 */
function bestScore(query: string, fields: ReadonlyArray<string | undefined>): number | null {
  let best: number | null = null;
  for (const field of fields) {
    if (!field) continue;
    const score = fuzzyScore(query, field);
    if (score !== null && (best === null || score > best)) best = score;
  }
  return best;
}

/* ——— ranking machinery ——— */

/**
 * Ranks a catalog by a scorer: matched entries only, score descending,
 * original catalog order breaking ties — so the same query always returns
 * the same order, forever.
 */
function rankBy<T>(
  entries: readonly T[],
  scoreOf: (entry: T) => number | null,
): T[] {
  const scored: Array<{ entry: T; score: number; index: number }> = [];
  entries.forEach((entry, index) => {
    const score = scoreOf(entry);
    if (score !== null) scored.push({ entry, score, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((hit) => hit.entry);
}

/* ============================================================================
   The company's catalogs — loaded the way the boot store loads them
   ----------------------------------------------------------------------------
   Twelve domains, one lazy import each, cached for the life of the page.
   The palette calls `loadCompanyCatalogs()` the first time it opens; the
   chunks ride in parallel, and the providers see them on the next keystroke
   (or the same open, usually — the boot store has typically fetched most of
   these already). A domain that fails to load never takes the palette down:
   the next open simply tries again.
   ========================================================================= */

type AgentsModule = typeof import("@/lib/data/company/agents");
type SessionsModule = typeof import("@/lib/data/company/sessions");
type PeopleModule = typeof import("@/lib/data/company/people");
type KnowledgeModule = typeof import("@/lib/data/company/knowledge");
type TemplatesModule = typeof import("@/lib/data/company/templates");
type SupportModule = typeof import("@/lib/data/company/support");
type RoadmapModule = typeof import("@/lib/data/company/roadmap");
type MeetingsModule = typeof import("@/lib/data/company/meetings");
type McpCatalogModule = typeof import("@/lib/data/company/mcp-catalog");
type SkillsLibraryModule = typeof import("@/lib/data/company/skills-library");
type ConnectorsModule = typeof import("@/lib/data/company/connectors");
type ActivityModule = typeof import("@/lib/data/company/activity");

/** The twelve domains, as one addressable company. */
interface CompanyCatalogs {
  agents: AgentsModule;
  sessions: SessionsModule;
  people: PeopleModule;
  knowledge: KnowledgeModule;
  templates: TemplatesModule;
  support: SupportModule;
  roadmap: RoadmapModule;
  meetings: MeetingsModule;
  mcpCatalog: McpCatalogModule;
  skillsLibrary: SkillsLibraryModule;
  connectors: ConnectorsModule;
  activity: ActivityModule;
}

/* ——— module-scope cache: one browser, one palette, one company ——— */

let catalogs: CompanyCatalogs | null = null;
let loadPromise: Promise<void> | null = null;

/** Cross-domain lookups derived once, on load — names by id, nothing else. */
let agentNames: ReadonlyMap<string, string> = new Map();
let personNames: ReadonlyMap<string, string> = new Map();

/** True once every domain has landed — the palette re-renders its provider
    rows the moment this flips. */
export function companyCatalogsReady(): boolean {
  return catalogs !== null;
}

/**
 * Fetches the company's catalogs, once, lazily. Safe to call from anywhere,
 * any number of times — every caller shares the same single load.
 */
export function loadCompanyCatalogs(): Promise<void> {
  if (catalogs) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = Promise.all([
      import("@/lib/data/company/agents"),
      import("@/lib/data/company/sessions"),
      import("@/lib/data/company/people"),
      import("@/lib/data/company/knowledge"),
      import("@/lib/data/company/templates"),
      import("@/lib/data/company/support"),
      import("@/lib/data/company/roadmap"),
      import("@/lib/data/company/meetings"),
      import("@/lib/data/company/mcp-catalog"),
      import("@/lib/data/company/skills-library"),
      import("@/lib/data/company/connectors"),
      import("@/lib/data/company/activity"),
    ])
      .then(
        ([
          agents,
          sessions,
          people,
          knowledge,
          templates,
          support,
          roadmap,
          meetings,
          mcpCatalog,
          skillsLibrary,
          connectors,
          activity,
        ]) => {
          catalogs = {
            agents,
            sessions,
            people,
            knowledge,
            templates,
            support,
            roadmap,
            meetings,
            mcpCatalog,
            skillsLibrary,
            connectors,
            activity,
          };
          agentNames = new Map(agents.AGENTS.map((a) => [a.id, a.name]));
          personNames = new Map(people.PEOPLE.map((p) => [p.id, p.name]));
        },
      )
      .catch(() => {
        /* a domain still being authored is not the palette's problem — the
           providers search what landed, and the next open tries again */
        loadPromise = null;
      });
  }
  return loadPromise;
}

/* ——— small pure helpers ——— */

/** The agent's name, or "agent" when the roster doesn't know the id. */
function agentName(id: string): string {
  return agentNames.get(id) ?? "agent";
}

/** The person's name, or "someone" when the roster doesn't know the id. */
function personName(id: string): string {
  return personNames.get(id) ?? "someone";
}

/* ——— meeting formatting, deterministic ——— */

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

/** "2026-12-04" → "Dec 4" — parsed from the string, never the locale. */
function formatDay(date: string): string {
  const month = MONTHS[Number(date.slice(5, 7)) - 1] ?? "";
  const day = String(Number(date.slice(8, 10)));
  return `${month} ${day}`;
}

/** Minutes from midnight → "09:15" — the calendar chip's own format. */
function formatClock(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

/* ============================================================================
   The providers
   ----------------------------------------------------------------------------
   Each provider is a small function: query in, capped PaletteResults out.
   Group names follow the palette's own vocabulary where the surfaces
   overlap — "Go to", "Sessions", "Agents", "Actions" — so the palette can
   fold a provider row into the group it belongs to instead of double-
   rendering a second heading. The ids do the same: a provider row reuses
   the palette's own row ids (nav-, session-, agent-, action-), so
   whichever surface matched the query, the row renders exactly once.
   ========================================================================= */

/** A provider: one domain of the company, capped and ordered. */
type ProviderFn = (query: string, ctx: PaletteContext) => PaletteResult[];

/* ——— modules ——— */

/** How many modules one query may surface. */
const MODULE_CAP = 6;

const moduleResults: ProviderFn = (query, ctx) => {
  /* the palette's own opening view already walks the whole rail — the
     modules provider only exists to catch what plain substring matching
     misses ("rmp" → Roadmap), so it stays quiet until there's a query */
  if (!query) return [];
  return rankBy(NAV_ITEMS, (item) =>
    bestScore(query, [item.label, item.id, item.description, item.section]),
  )
    .slice(0, MODULE_CAP)
    .map((item) => ({
      id: `nav-${item.id}`,
      group: "Go to",
      label: item.label,
      hint: item.description,
      icon: NAV_ICONS[item.id],
      keywords: [item.id, item.section],
      perform: () => ctx.setModule(item.id),
    }));
};

/* ——— sessions ——— */

const SESSION_CAP = 6;

const sessionResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c) return [];
  /* curated default: the front of the live list — the same rows the
     palette's own opening view shows first, which keeps the curated set
     from ever double-rendering a session */
  if (!query) {
    return c.sessions.SESSIONS.slice(0, 3).map(sessionToResult(ctx));
  }
  return rankBy(c.sessions.SESSIONS, (s) =>
    bestScore(query, [s.title, agentName(s.agentId), s.status]),
  )
    .slice(0, SESSION_CAP)
    .map(sessionToResult(ctx));
};

/** A session as the palette already draws it — same label, same hint shape,
    same id convention — so fuzzy-found rows land as natives, not strangers. */
function sessionToResult(ctx: PaletteContext) {
  return (s: SessionsModule["SESSIONS"][number]): PaletteResult => ({
    id: `session-${s.id}`,
    group: "Sessions",
    label: s.title,
    hint: `${agentName(s.agentId)} · ${s.status}`,
    icon: NAV_ICONS.sessions,
    keywords: [s.status, agentName(s.agentId)],
    perform: () => ctx.openSession(s.id),
  });
}

/* ——— people ——— */

const PEOPLE_CAP = 6;

const peopleResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  return rankBy(c.people.PEOPLE, (p) =>
    bestScore(query, [p.name, p.title, p.department, p.team, p.skills.join(" ")]),
  )
    .slice(0, PEOPLE_CAP)
    .map((p) => ({
      id: `person-${p.id}`,
      group: "People",
      label: p.name,
      hint: `${p.title} · ${p.department}`,
      icon: NAV_ICONS.people,
      keywords: [p.department, p.team, ...p.skills],
      perform: () => {
        /* a host that can open a profile directly gets that; everyone else
           routes to the directory with the person named, never lost */
        if (ctx.openPerson) {
          ctx.openPerson(p.id);
          return;
        }
        ctx.setModule("people");
        ctx.toast(p.name, `${p.title} — the People directory`);
      },
    }));
};

/* ——— docs (the handbook) ——— */

const DOC_CAP = 5;

const docResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  /* primary: the catalog's own full-text search — titles, tags, summaries,
     section bodies, every term AND-ed; it is the honest way to find "refund
     policy" */
  const fullText = c.knowledge.searchKnowledge(query);
  /* fallback: fuzzy over the surface fields, which catches the
     subsequence queries AND-matching misses ("esclader" → the escalation
     ladder) */
  const fuzzy = rankBy(c.knowledge.KNOWLEDGE, (a) =>
    bestScore(query, [a.title, a.tags.join(" "), a.summary]),
  );
  const seen = new Set<string>();
  const merged: KnowledgeModule["KNOWLEDGE"] = [];
  for (const article of [...fullText, ...fuzzy]) {
    if (seen.has(article.id)) continue;
    seen.add(article.id);
    merged.push(article);
  }
  return merged.slice(0, DOC_CAP).map((article) => ({
    id: `doc-${article.id}`,
    group: "Docs",
    label: article.title,
    hint: `${article.category} · ${article.readMinutes} min read`,
    icon: NAV_ICONS.docs,
    keywords: article.tags,
    perform: () => {
      ctx.setModule("docs");
      ctx.toast(article.title, `Docs — the ${article.category.toLowerCase()} shelf`);
    },
  }));
};

/* ——— templates (the session library) ——— */

const TEMPLATE_CAP = 5;

const templateResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  return rankBy(c.templates.TEMPLATES, (t) =>
    bestScore(query, [t.name, t.category, t.description, t.outputs]),
  )
    .slice(0, TEMPLATE_CAP)
    .map((t) => ({
      id: `template-${t.id}`,
      group: "Templates",
      label: t.name,
      hint: `${t.category} · ${t.steps.length} steps`,
      icon: ListChecks,
      keywords: [t.category, t.outputs],
      perform: () => {
        ctx.setModule("sessions");
        ctx.toast(t.name, "Templates — the sessions library");
      },
    }));
};

/* ——— support (the queue) ——— */

const TICKET_CAP = 5;

const supportResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  return rankBy(c.support.SUPPORT_TICKETS, (t) =>
    bestScore(query, [t.subject, t.customer, t.status, t.priority, t.tags.join(" ")]),
  )
    .slice(0, TICKET_CAP)
    .map((t) => ({
      id: `ticket-${t.id}`,
      group: "Support",
      label: t.subject,
      hint: `${t.customer} · ${t.priority} · ${t.status.replace(/_/g, " ")}`,
      icon: NAV_ICONS.support,
      keywords: [t.customer, t.status, ...t.tags],
      perform: () => {
        ctx.setModule("support");
        ctx.toast(t.subject, `Support — ${t.id}`);
      },
    }));
};

/* ——— roadmap (the initiatives) ——— */

const INITIATIVE_CAP = 5;

const roadmapResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  return rankBy(c.roadmap.ROADMAP, (r) =>
    bestScore(query, [r.name, r.code, r.summary, r.quarter, r.status]),
  )
    .slice(0, INITIATIVE_CAP)
    .map((r) => ({
      id: `initiative-${r.id}`,
      group: "Roadmap",
      label: r.name,
      hint: `${r.code} · ${r.quarter} · ${r.status}`,
      icon: NAV_ICONS.roadmap,
      keywords: [r.code, r.quarter, r.status],
      perform: () => {
        ctx.setModule("roadmap");
        ctx.toast(r.name, `Roadmap — ${r.code} · ${r.quarter}`);
      },
    }));
};

/* ——— meetings (today and onward) ——— */

const MEETING_CAP = 4;

const meetingResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c) return [];
  /* the same definition of "today" the schedule module's agenda uses —
     both surfaces should always agree on which day it is */
  const today = new Date();
  if (!query) {
    /* curated default: the next three meetings, so opening the palette
       reads like the morning's first glance at the calendar */
    return c.meetings.upcomingMeetings(today.toISOString(), 3).map((m) => ({
      id: `meeting-${m.id}`,
      group: "Meetings",
      label: m.title,
      hint: `${c.meetings.meetingKindLabel(m.kind)} · ${formatDay(m.date)} · ${formatClock(m.startMinutes)}`,
      icon: NAV_ICONS.schedule,
      keywords: [m.location, ...m.attendees.map(personName)],
      perform: () => {
        ctx.setModule("schedule");
        ctx.toast(m.title, `Schedule — ${formatDay(m.date)}`);
      },
    }));
  }
  const upcoming = c.meetings.upcomingMeetings(today.toISOString(), c.meetings.MEETINGS.length);
  return rankBy(upcoming, (m) =>
    bestScore(query, [
      m.title,
      c.meetings.meetingKindLabel(m.kind),
      m.location,
      ...m.attendees.map(personName),
      ...m.agentAttendees.map(agentName),
    ]),
  )
    .slice(0, MEETING_CAP)
    .map((m) => ({
      id: `meeting-${m.id}`,
      group: "Meetings",
      label: m.title,
      hint: `${c.meetings.meetingKindLabel(m.kind)} · ${formatDay(m.date)} · ${formatClock(m.startMinutes)}`,
      icon: NAV_ICONS.schedule,
      keywords: [m.location, ...m.attendees.map(personName)],
      perform: () => {
        ctx.setModule("schedule");
        ctx.toast(m.title, `Schedule — ${formatDay(m.date)}`);
      },
    }));
};

/* ——— MCP servers & skills (the plugboard) ——— */

const MCP_CAP = 3;
const SKILL_CAP = 3;

const mcpSkillResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  /* MCP servers and skills live behind any session's inspector — the
     palette can't open that door directly, so it says exactly where it is */
  const servers = rankBy(c.mcpCatalog.MCP_SERVERS, (s) =>
    bestScore(query, [s.name, s.publisher, s.description, s.category]),
  )
    .slice(0, MCP_CAP)
    .map((s) => ({
      id: `mcp-${s.id}`,
      group: "MCP & skills",
      label: s.name,
      hint: `MCP · ${s.category} · ${s.tools.length} tools`,
      icon: Plug,
      keywords: [s.category, s.publisher],
      perform: () => {
        if (ctx.openSettings) ctx.openSettings("extensions");
        ctx.toast(
          `${s.name} — MCP server`,
          `${s.tools.length} tools · managed in Settings → Extensions → MCPs`,
        );
      },
    }));
  const skills = rankBy(c.skillsLibrary.SKILLS_LIBRARY, (s) =>
    bestScore(query, [s.name, s.category, s.summary, s.tags.join(" ")]),
  )
    .slice(0, SKILL_CAP)
    .map((s) => ({
      id: `skill-${s.id}`,
      group: "MCP & skills",
      label: s.name,
      hint: `Skill · ${s.category}`,
      icon: Sparkles,
      keywords: [s.category, ...s.tags],
      perform: () => {
        if (ctx.openSettings) ctx.openSettings("skills");
        ctx.toast(
          `${s.name} — session skill`,
          "Skills are managed in Settings → Skills (and ride along in every session)",
        );
      },
    }));
  return [...servers, ...skills];
};

/* ——— connectors ——— */

const CONNECTOR_CAP = 5;

const connectorResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  return rankBy(c.connectors.CONNECTORS, (conn) =>
    bestScore(query, [conn.name, conn.slug, conn.category, conn.description]),
  )
    .slice(0, CONNECTOR_CAP)
    .map((conn) => ({
      id: `connector-${conn.id}`,
      group: "Connected apps",
      label: conn.name,
      hint: `${conn.category} · ${conn.status}`,
      icon: NAV_ICONS.connectors,
      keywords: [conn.slug, conn.category],
      perform: () => {
        /* focus the connector's own detail row, then route — a host
           without the focus verb still lands on the right module */
        ctx.setActiveConnectorId?.(conn.id);
        ctx.setModule("connectors");
      },
    }));
};

/* ——— agents (the roster) ——— */

const AGENT_CAP = 6;

const agentResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  return rankBy(c.agents.AGENTS, (a) =>
    bestScore(query, [a.name, a.slug, a.title, a.role]),
  )
    .slice(0, AGENT_CAP)
    .map((a) => ({
      id: `agent-${a.id}`,
      group: "Agents",
      label: a.name,
      hint: a.title,
      icon: NAV_ICONS.agents,
      keywords: [a.slug, a.title],
      perform: () => ctx.setModule("agents"),
    }));
};

/* ——— activity (the company record) ——— */

const ACTIVITY_CAP = 5;

const activityResults: ProviderFn = (query, ctx) => {
  const c = catalogs;
  if (!c || !query) return [];
  return rankBy(c.activity.ACTIVITY, (e) =>
    bestScore(query, [e.title, e.detail, e.kind]),
  )
    .slice(0, ACTIVITY_CAP)
    .map((e) => ({
      id: `activity-${e.id}`,
      group: "Activity",
      label: e.title,
      hint: e.detail,
      icon: NAV_ICONS.activity,
      keywords: [e.kind, e.module],
      perform: () => {
        ctx.setModule("activity");
        ctx.toast(e.title, "Activity — the company record");
      },
    }));
};

/* ——— quick actions ——— */

const quickActionResults: ProviderFn = (query, ctx) => {
  /* ids intentionally reuse the palette's own action ids: whichever layer
     matched the query, the row renders exactly once */
  const actions: PaletteResult[] = [
    {
      id: "action-new-session",
      group: "Actions",
      label: "Start a new session",
      hint: "G H — the home composer",
      icon: NAV_ICONS.sessions,
      keywords: ["new", "session", "compose", "chat"],
      perform: () => ctx.setModule("home"),
    },
    {
      id: "action-terminal",
      group: "Actions",
      label: "Open a terminal",
      hint: "Computer — terminals, browsers, desktops",
      icon: SquareTerminal,
      keywords: ["terminal", "shell", "console", "selfimpulse"],
      perform: () => {
        ctx.setModule("computer");
        ctx.toast("Cloud computers", "Terminals, browsers, desktops — one per session");
      },
    },
    {
      id: "action-mcp",
      group: "Actions",
      label: "MCP servers",
      hint: "Settings → Extensions → MCPs",
      icon: Plug,
      keywords: ["mcp", "servers", "tools", "marketplace", "context", "protocol"],
      perform: () => {
        if (ctx.openSettings) ctx.openSettings("extensions");
        else ctx.toast("MCP servers", "Open Settings → Extensions → MCPs");
      },
    },
  ];
  /* the theme and sidebar actions only join when the host palette owns
     them — a palette that can't toggle shouldn't pretend to */
  if (ctx.toggleTheme) {
    actions.push({
      id: "action-theme",
      group: "Actions",
      label: "Toggle theme",
      hint: "The next glaze in the registry",
      icon: Palette,
      keywords: ["theme", "dark", "light", "glaze", "surface"],
      perform: () => ctx.toggleTheme?.(),
    });
  }
  if (ctx.toggleRail) {
    actions.push({
      id: "action-collapse",
      group: "Actions",
      label: "Toggle sidebar",
      hint: `${shortcutLabel("⌘B")} — the rail and the sidebar`,
      icon: PanelLeft,
      keywords: ["sidebar", "rail", "panels"],
      perform: () => ctx.toggleRail?.(),
    });
  }
  if (ctx.openMotionLab) {
    actions.push({
      id: "action-motion-lab",
      group: "Actions",
      label: "Motion Lab — system diagnostics",
      hint: `${shortcutLabel("⌘⇧L")} — every loader, skeleton, transition and animation`,
      icon: FlaskConical,
      keywords: [
        "motion",
        "lab",
        "diagnostics",
        "loaders",
        "skeletons",
        "transitions",
        "animations",
        "gallery",
      ],
      perform: () => ctx.openMotionLab?.(),
    });
  }
  if (!query) return actions; // curated default: the top actions, in order
  return rankBy(actions, (a) => bestScore(query, [a.label, ...(a.keywords ?? [])]));
};

/* ============================================================================
   buildResults
   ----------------------------------------------------------------------------
   Runs every provider, then interleaves their capped rows one group at a
   time (round-robin), so the palette's total cap can never starve the
   later groups — a broad query still surfaces People, Docs, Support and
   Roadmap before any group's second row. Deterministic end to end.
   ========================================================================= */

/** The provider table, in display order — modules and the live surfaces
    first, the company's domains after, actions last. */
const PROVIDERS: ReadonlyArray<{ id: string; run: ProviderFn }> = [
  { id: "modules", run: moduleResults },
  { id: "sessions", run: sessionResults },
  { id: "people", run: peopleResults },
  { id: "docs", run: docResults },
  { id: "templates", run: templateResults },
  { id: "support", run: supportResults },
  { id: "roadmap", run: roadmapResults },
  { id: "meetings", run: meetingResults },
  { id: "mcp-skills", run: mcpSkillResults },
  { id: "connectors", run: connectorResults },
  { id: "agents", run: agentResults },
  { id: "activity", run: activityResults },
  { id: "quick-actions", run: quickActionResults },
];

/**
 * The palette's one call: everything the company can find for a query.
 * An empty query returns the curated defaults — the live list's front
 * three sessions, the next three meetings, the top actions. Providers
 * whose catalogs haven't landed yet simply contribute nothing.
 */
export function buildResults(query: string, ctx: PaletteContext): PaletteResult[] {
  const q = query.trim();
  const groups = PROVIDERS.map((provider) => {
    /* one group with missing data must not take the palette, and with it the
       whole window, down */
    try {
      return provider.run(q, ctx);
    } catch (error) {
      console.warn(`[search] "${provider.id}" could not answer`, error);
      return [];
    }
  });
  return interleave(groups);
}

/**
 * Round-robin across the providers' rows: the first row of every group
 * before the second row of any group, and so on — order within a group is
 * preserved, and no id is ever emitted twice.
 */
function interleave(groups: ReadonlyArray<readonly PaletteResult[]>): PaletteResult[] {
  const out: PaletteResult[] = [];
  const seen = new Set<string>();
  const depth = groups.reduce((max, group) => Math.max(max, group.length), 0);
  for (let i = 0; i < depth; i++) {
    for (const group of groups) {
      const result = group[i];
      if (!result) continue;
      if (seen.has(result.id)) continue;
      seen.add(result.id);
      out.push(result);
    }
  }
  return out;
}
