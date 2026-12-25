"use client";

/* ============================================================================
   SETTINGS module — the workspace system of record
   ----------------------------------------------------------------------------
   One glass panel, two panes: a narrow rail with a live search and grouped
   sections on the left, one airy content column on the right. Every section
   keeps its own body, so the rail is navigation, not chrome. The active tab
   lives in the workspace store (settingsTab) so deep links from other
   modules (Providers → Secrets) land on the right section; the search only
   narrows the rail and never mutates that state.
   ========================================================================= */

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { LucideIcon } from '@/components/ui/icons';
import {
  Activity,
  Boxes,
  Cable,
  CreditCard,
  Globe,
  History,
  KeyRound,
  Keyboard,
  Layers,
  Package,
  Plug,
  Puzzle,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  Webhook,
  Wrench,
  X,
  Zap,
} from '@/components/ui/icons';
import { useSelfImpulse, type SettingsTab } from "@/lib/stores/os-store";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { OsLoader } from "@/components/loaders";
import { cn } from "@/lib/utils";
import { GeneralTab } from "./general-tab";
import { MembersTab } from "./members-tab";
import { ModelsTab } from "./models-tab";
import { EnginesTab } from "./engines-tab";
import { ProvidersTab } from "./providers-tab";
import { SkillsTab } from "./skills-tab";
import { TriggersTab } from "./triggers-tab";
import { HooksTab } from "./hooks-tab";
import { SecretsTab } from "./secrets-tab";
import { PoliciesTab } from "./policies-tab";
import { BillingTab } from "./billing-tab";
import { ShortcutsTab } from "./shortcuts-tab";
import { BrowserTab } from "./browser-tab";
import { ConnectionsTab } from "./connections-tab";
import { ExtensionsTab } from "./extensions-tab";
import { MarketplaceTab } from "./marketplace-tab";
import { ProactiveTab } from "./proactive-tab";
import { RecoveryTab } from "./recoverr-tab";
import "./settings.css";

/* ————————————————————————————————————————————————————————
   Section registry — icon, label, hint, search keywords
   ———————————————————————————————————————————————————————— */

interface TabDef {
  id: SettingsTab;
  label: string;
  icon: LucideIcon;
  hint: string;
  keywords?: string;
  /** row titles this tab renders, so rail search reaches them */
  rows?: string[];
  /** the page subtitle, shown by the content header */
  description?: string;
  /** the tab no longer renders its own intro */
  ownsIntro?: boolean;
}

const TABS: TabDef[] = [
  {
    id: "general",
    label: "General",
    icon: SlidersHorizontal,
    hint: "Name, default model, appearance",
    keywords: "theme workspace identity agent name",
    rows: [
      "Workspace folder",
      "Default model",
      "Carry only the tools a message needs",
      "Theme",
      "Persona",
      "Boot ceremony",
      "Timeline detail",
      "Collapse long messages",
      "Background activity",
    ],
    description:
      "Names, the folder your agents work in, and how the app looks.",
    ownsIntro: true,
  },
  {
    id: "members",
    label: "Members",
    icon: Users,
    hint: "People and their roles",
    keywords: "people users team roles invite approvers agents roster",
    rows: ["People", "Agents", "Status", "Model", "Permissions", "Skills", "Budget"],
    description:
      "People and their roles, then the agent workforce with the status, model, and permissions the backend reports.",
    ownsIntro: true,
  },
  {
    id: "models",
    label: "Models",
    icon: Boxes,
    hint: "Models you can use",
    keywords: "catalog context thinking effort provider",
  },
  {
    id: "engines",
    label: "Engines",
    icon: Layers,
    hint: "Home and Work",
    keywords: "engine personal work space policy tools",
    rows: ["Model policy", "Hidden settings", "Effective tools", "Check a model"],
    description:
      "The two operating engines: what each allows, which tools it grants, and which models may run on it.",
  },
  {
    id: "providers",
    label: "Providers",
    icon: Plug,
    hint: "Built-in model and your own",
    keywords: "endpoint api key ollama openai anthropic model service",
  },
  {
    id: "connections",
    label: "Connections",
    icon: Cable,
    hint: "MCP servers and channels",
    keywords: "mcp server channel integration",
  },
  {
    id: "skills",
    label: "Skills",
    icon: Wrench,
    hint: "Reusable competencies",
    keywords: "tools capabilities plugins procedures",
    rows: ["Installed skills", "Bundled"],
    description:
      "Procedures packaged as SKILL.md, read live from the bundled library and this workspace. Open one to read the exact file an agent loads.",
    ownsIntro: true,
  },
  {
    id: "extensions",
    label: "Extensions",
    icon: Puzzle,
    hint: "MCP servers, plugins and skills",
    keywords: "extensions mcp plugins skills addons",
  },
  {
    id: "marketplace",
    label: "Marketplace",
    icon: Package,
    hint: "Ready-made agents",
    keywords: "marketplace agents ready-made catalog install role packs",
    rows: ["Ready-made agents", "Install", "Installed"],
    description:
      "Ready-made agents from the company role packs — each one with its department, playbooks, and KPIs, ready to install into this workspace.",
    ownsIntro: true,
  },
  {
    id: "triggers",
    label: "Triggers",
    icon: Zap,
    hint: "What starts agents",
    keywords: "automation schedule events cron webhook",
    rows: ["Scheduled triggers", "Event filter", "Recent runs"],
    description:
      "What starts agents with nobody at the keyboard — every row is a live schedule from the desktop scheduler.",
    ownsIntro: true,
  },
  {
    id: "hooks",
    label: "Hooks",
    icon: Webhook,
    hint: "Commands at lifecycle points",
    keywords: "hooks lifecycle session tool shell command events",
    rows: ["Add a hook", "Event", "Matcher", "Command", "Needs attention"],
    description:
      "Shell commands that run at lifecycle points. Each hook receives the JSON payload on stdin; a PreToolUse hook that exits non-zero or answers deny blocks the tool call.",
    ownsIntro: true,
  },
  {
    id: "proactive",
    label: "Proactive",
    icon: Activity,
    hint: "The watcher and its inbox",
    keywords: "proactive watcher insights suggestions scan background brief",
  },
  {
    id: "recovery",
    label: "Recovery",
    icon: History,
    hint: "Interrupted runs and staged effects",
    keywords:
      "recovery recover resume suspend cancel interrupted crash journal steps effects durable execution lease",
    rows: ["Recover", "Suspend", "Resume", "Cancel"],
    description:
      "Runs that stopped mid-step, paused runs and staged effects - verified against the journal hash chain, fenced by the task lease, and never re-applied.",
    ownsIntro: true,
  },
  {
    id: "secrets",
    label: "Secrets",
    icon: KeyRound,
    hint: "Encrypted credential vault",
    keywords: "api keys credentials tokens vault sealed",
    rows: ["API key", "Sealed", "Missing", "Revoke", "Replace"],
    description:
      "The credential vault — every key the agents run on, sealed by the main process. Values never cross this bridge.",
    ownsIntro: true,
  },
  {
    id: "policies",
    label: "Policies",
    icon: ShieldCheck,
    hint: "Operating rules",
    keywords: "permissions security rules access vault kill switch agents",
  },
  {
    id: "billing",
    label: "Billing",
    icon: CreditCard,
    hint: "Plan, credits, spend",
    keywords: "plan credits invoice usage",
  },
  {
    id: "shortcuts",
    label: "Shortcuts",
    icon: Keyboard,
    hint: "Every key the OS speaks",
    keywords: "keyboard hotkeys keys bindings",
    description:
      "Every binding the OS speaks — the same law the ? overlay shows and the palette runs under.",
    ownsIntro: true,
  },
  {
    id: "browser",
    label: "Browser",
    icon: Globe,
    hint: "Import from Edge or Chrome",
    keywords: "import bookmarks history profiles chrome edge",
    rows: ["Import bookmarks", "Import history"],
    description:
      "Which sites your agents can open as you, and bookmarks from Edge or Chrome. All of it stays on this computer.",
    ownsIntro: true,
  },
];

const TAB_BY_ID = Object.fromEntries(TABS.map((tab) => [tab.id, tab])) as Record<SettingsTab, TabDef>;

/* One rail, grouped by what the setting is about. */
const GROUPS: { id: string; label: string; tabs: SettingsTab[] }[] = [
  { id: "workspace", label: "Workspace", tabs: ["general", "members", "billing"] },
  { id: "models", label: "Models", tabs: ["models", "engines", "providers", "connections"] },
  { id: "agents", label: "Agents", tabs: ["skills", "extensions", "marketplace", "triggers", "hooks", "proactive", "recovery"] },
  { id: "security", label: "Security", tabs: ["policies", "secrets"] },
  { id: "computer", label: "This computer", tabs: ["shortcuts", "browser"] },
];

export function SettingsModule() {
  const settingsTab = useSelfImpulse((s) => s.settingsTab);
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);

  const { providers, models, agents, skills, triggers, members, sessions, usageSeries, credits } =
    useBootData();

  /* ——— boot guard: the settings domain is answered, empty or not. The
     backend owns the shell's data, so an empty workspace must render its
     honest empty states instead of spinning forever. ——— */
  const ready = useOsBoot((s) => !!s.loaded.providers);

  const [query, setQuery] = useState("");
  const contentRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);

  /* a new section starts at its own top, never at the previous scroll offset */
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [settingsTab]);

  const q = query.trim().toLowerCase();
  const matches = (tab: TabDef) =>
    !q ||
    `${tab.label} ${tab.hint} ${tab.keywords ?? ""} ${(tab.rows ?? []).join(" ")}`
      .toLowerCase()
      .includes(q);

  const filteredGroups = GROUPS.map((group) => ({
    ...group,
    tabs: group.tabs.filter((id) => matches(TAB_BY_ID[id])),
  })).filter((group) => group.tabs.length > 0);
  const resultCount = filteredGroups.reduce((sum, group) => sum + group.tabs.length, 0);
  const firstResult = filteredGroups[0]?.tabs[0];

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && firstResult) {
      event.preventDefault();
      setSettingsTab(firstResult);
    } else if (event.key === "Escape" && query) {
      event.preventDefault();
      setQuery("");
    } else if (event.key === "ArrowDown" && navRef.current) {
      event.preventDefault();
      navRef.current.querySelector<HTMLElement>("[data-nav-item]")?.focus();
    }
  };

  /* arrows walk the rail like a list; Home/End jump to its ends */
  const onNavKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>("[data-nav-item]"),
    );
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : event.key === "ArrowDown"
            ? Math.min(items.length - 1, current + 1)
            : Math.max(0, current - 1);
    items[next]?.focus();
  };

  const active = TAB_BY_ID[settingsTab];

  return (
    <div className="relative h-full min-h-0 overflow-hidden">
      <div aria-hidden className="settings-ambient pointer-events-none absolute inset-0 opacity-70" />

      <div className="relative h-full w-full p-3 sm:p-4">
        <div className="settings-panel flex h-full min-h-0 overflow-hidden rounded-[18px] border border-border/70 bg-card/60">
          {/* ————————————————— desktop rail ————————————————— */}
          <aside
            aria-label="Settings navigation"
            className="hidden w-[clamp(208px,22vw,256px)] shrink-0 flex-col border-r border-border/60 px-4 py-4 md:flex"
          >
            <div className="px-1 pb-3 pt-0.5">
              <p className="text-[length:var(--t-16)] font-semibold tracking-tight text-foreground">
                Settings
              </p>
              <p className="mt-1 text-[length:var(--t-12)] leading-snug text-muted-foreground">
                Everything about how the app and your agents work.
              </p>
            </div>

            <div className="pb-3">
              <SearchField
                id="settings-search"
                query={query}
                onQueryChange={setQuery}
                onKeyDown={onSearchKeyDown}
              />
            </div>

            <nav
              ref={navRef}
              aria-label="Settings sections"
              onKeyDown={onNavKeyDown}
              className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto"
            >
              {filteredGroups.length === 0 ? (
                <div className="px-2 py-6">
                  <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                    No setting matches “{query.trim()}”.
                  </p>
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    className="mt-2 text-[length:var(--t-12)] font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground"
                  >
                    Clear search
                  </button>
                </div>
              ) : (
                filteredGroups.map((group) => (
                  <div key={group.id} className="pb-1">
                    <p
                      aria-hidden
                      className="pb-1.5 pl-10 pr-2.5 pt-4 text-[length:var(--t-11)] font-semibold text-muted-foreground"
                    >
                      {group.label}
                    </p>
                    <ul className="space-y-0.5">
                      {group.tabs.map((id) => (
                        <li key={id}>
                          <NavItem
                            tab={TAB_BY_ID[id]}
                            active={settingsTab === id}
                            onClick={() => setSettingsTab(id)}
                          />
                        </li>
                      ))}
                    </ul>
                  </div>
                ))
              )}
            </nav>

            <p className="border-t border-border/60 px-2 pt-3 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              Stored on this device. Your messages go to the model you choose.
            </p>
          </aside>

          {/* ————————————————— content pane ————————————————— */}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* ————— small screens: search + horizontal section strip ————— */}
            <div className="border-b border-border/60 md:hidden">
              <div className="p-3">
                <SearchField
                  id="settings-search-mobile"
                  query={query}
                  onQueryChange={setQuery}
                  onKeyDown={onSearchKeyDown}
                />
              </div>
              <nav
                aria-label="Settings sections"
                className="scrollbar-minimal flex gap-1 overflow-x-auto px-3 pb-2"
              >
                {filteredGroups.flatMap((group) => group.tabs).map((id) => (
                  <NavPill
                    key={id}
                    tab={TAB_BY_ID[id]}
                    active={settingsTab === id}
                    onClick={() => setSettingsTab(id)}
                  />
                ))}
                {resultCount === 0 && (
                  <span className="flex items-center gap-2 px-1 py-1 text-[length:var(--t-12)] text-muted-foreground">
                    No section matches “{query.trim()}”.
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="font-medium text-foreground underline decoration-border underline-offset-4"
                    >
                      Clear
                    </button>
                  </span>
                )}
              </nav>
            </div>

            <div
              ref={contentRef}
              className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-7 [scrollbar-gutter:stable] sm:px-8 lg:px-10"
            >
              <div className="mx-auto w-full max-w-[760px]">
                {active?.ownsIntro && (
                  <header className="mb-5">
                    <h2 className="text-[length:var(--t-20)] font-semibold leading-tight tracking-tight text-foreground">
                      {active.label}
                    </h2>
                    {active.description && (
                      <p className="mt-1.5 max-w-2xl text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
                        {active.description}
                      </p>
                    )}
                  </header>
                )}

                {!ready ? (
                  <div className="flex h-72 flex-col items-center justify-center">
                    <OsLoader label="Loading settings" />
                  </div>
                ) : settingsTab === "general" ? (
                  <GeneralTab models={models} providers={providers} />
                ) : settingsTab === "members" ? (
                  <MembersTab members={members} agents={agents} models={models} />
                ) : settingsTab === "models" ? (
                  <ModelsTab models={models} providers={providers} />
                ) : settingsTab === "engines" ? (
                  <EnginesTab />
                ) : settingsTab === "providers" ? (
                  <ProvidersTab providers={providers} />
                ) : settingsTab === "connections" ? (
                  <ConnectionsTab />
                ) : settingsTab === "skills" ? (
                  <SkillsTab skills={skills} agents={agents} />
                ) : settingsTab === "triggers" ? (
                  <TriggersTab triggers={triggers} agents={agents} sessions={sessions} />
                ) : settingsTab === "hooks" ? (
                  <HooksTab />
                ) : settingsTab === "proactive" ? (
                  <ProactiveTab />
                ) : settingsTab === "recovery" ? (
                  <RecoveryTab />
                ) : settingsTab === "secrets" ? (
                  <SecretsTab />
                ) : settingsTab === "policies" ? (
                  <PoliciesTab />
                ) : settingsTab === "shortcuts" ? (
                  <ShortcutsTab />
                ) : settingsTab === "browser" ? (
                  <BrowserTab />
                ) : settingsTab === "extensions" ? (
                  <ExtensionsTab />
                ) : settingsTab === "marketplace" ? (
                  <MarketplaceTab />
                ) : settingsTab === "billing" ? (
                  <BillingTab usageSeries={usageSeries} credits={credits} />
                ) : (
                  /* exhaustive over SettingsTab today; if a tab is ever added
                     without a page it says so instead of silently showing
                     Billing */
                  <p className="rounded-lg border border-dashed border-border px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                    “{settingsTab}” has no settings page in this build.
                  </p>
                )}
              </div>
            </div>

            <div aria-live="polite" className="sr-only">
              {q ? `${resultCount} section${resultCount === 1 ? "" : "s"} match ${query.trim()}` : ""}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Search
   ———————————————————————————————————————————————————————— */

function SearchField({
  id,
  query,
  onQueryChange,
  onKeyDown,
}: {
  id: string;
  query: string;
  onQueryChange: (next: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">
        Search settings
      </label>
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        strokeWidth={1.8}
        aria-hidden
      />
      <input
        id={id}
        type="text"
        inputMode="search"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Search settings"
        autoComplete="off"
        spellCheck={false}
        className="h-8 w-full rounded-lg border border-transparent bg-secondary/50 pl-8 pr-8 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:bg-secondary/70 focus:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/20"
      />
      {query && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => onQueryChange("")}
          className="absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <X className="size-3" strokeWidth={2} aria-hidden />
        </button>
      )}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   One rail button
   ———————————————————————————————————————————————————————— */

function NavItem({
  tab,
  active,
  onClick,
}: {
  tab: TabDef;
  active: boolean;
  onClick: () => void;
}) {
  const Icon = tab.icon;
  return (
    <button
      type="button"
      data-nav-item
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex w-full items-center gap-2.5 rounded-xl py-[7px] pl-2.5 pr-3 text-left transition-colors duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        active
          ? "bg-ring/[0.11] text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {active && (
        <span aria-hidden className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-ring" />
      )}
      <span className="grid size-5 shrink-0 place-items-center">
        <Icon
          className={cn(
            "size-4 transition-colors",
            active ? "text-ring" : "text-muted-foreground/75 group-hover:text-foreground/80",
          )}
          strokeWidth={1.7}
          aria-hidden
        />
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[length:var(--t-13)] leading-tight",
            active ? "font-semibold" : "font-medium",
          )}
        >
          {tab.label}
        </span>
        <span className="mt-0.5 block truncate text-[length:var(--t-11)] leading-tight text-muted-foreground">
          {tab.hint}
        </span>
      </span>
    </button>
  );
}

function NavPill({
  tab,
  active,
  onClick,
}: {
  tab: TabDef;
  active: boolean;
  onClick: () => void;
}) {
  const Icon = tab.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border px-2.5 py-1 text-[length:var(--t-12)] font-medium transition-colors duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        active
          ? "border-ring/25 bg-ring/10 text-foreground"
          : "border-border/60 bg-secondary/40 text-muted-foreground hover:bg-accent/70 hover:text-foreground",
      )}
    >
      <Icon className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
      {tab.label}
    </button>
  );
}

export default SettingsModule;
