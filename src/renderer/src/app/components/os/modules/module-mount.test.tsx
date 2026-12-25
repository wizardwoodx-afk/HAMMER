import { createElement, type ComponentType } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { useOsBoot } from "../../../lib/stores/os-boot-store";
import type { BootData } from "../../../lib/stores/os-boot-store";
import { useSelfImpulse } from "../../../lib/stores/os-store";
import type { AnalyticsTab, SettingsTab } from "../../../lib/stores/os-store";
import type {
  Department,
  DepartmentLoad,
  KpiStat,
  OsAgent,
  OsApp,
  OsAuditEvent,
  OsChangeRequest,
  OsComputer,
  OsConnector,
  OsDriveFolder,
  OsDriveNode,
  OsGoal,
  OsMember,
  OsMemoryDoc,
  OsMessage,
  OsModel,
  OsProvider,
  OsSessionSummary,
  OsSkill,
  OsSpace,
  OsSwarm,
  OsTrigger,
  TokenSeries,
} from "../../../lib/types/selfimpulse";

import { HomeModule } from "./home";
import { SessionsModule } from "./sessions";
import { SessionModule } from "./session";
import { AgentsModule } from "./agents";
import { OrganizationsModule } from "./organizations";
import { useOrgStore } from "./organizations/org-store";
import { AppsModule } from "./apps";
import { GoalsModule } from "./goals";
import { ReviewModule } from "./review";
import { InboxModule } from "./inbox";
import { ScheduleModule } from "./schedule";
import { SupportModule } from "./support";
import { MemoryModule } from "./memory";
import { DriveModule } from "./drive";
import { ConnectorsModule } from "./connectors";
import { ExtensionsModule } from "./extensions";
import { ComputerModule } from "./computer";
import { BrowserModule } from "./browser";
import { ProceederModule } from "./proceeder";
import { AnalyticsModule } from "./analytics";
import { EnterpriseModule } from "./enterprise";
import { ActivityModule } from "./activity";
import { PeopleModule } from "./people";
import { RoadmapModule } from "./roadmap";
import { BillingModule } from "./billing";
import { SecurityModule } from "./security";
import { DocsModule } from "./docs";
import { SpacesModule } from "./spaces";
import { SettingsModule } from "./settings";
import { GuideModule } from "./guide";
import { WhatsNewModule } from "./whatsnew";
import { ProfileModule } from "./profile";
import DurableView from "./sovereign/durable-view";
import FinOpsModule from "./sovereign/finops-view";
import FleetModule from "./sovereign/fleet-view";
import KernelModule from "./sovereign/kernel-view";
import A11yModule from "./sovereign/a11y-view";
import { TooltipProvider } from "../../ui/tooltip";
import { AppSidebar } from "../shell/app-sidebar";
import { TopBar } from "../shell/top-bar";
import { StatusBar } from "../shell/status-bar";
import { NoticesPopover } from "../shell/notices";
import { LiveModule } from "./live";
import { ThemePicker } from "../shell/theme-picker";
import { SearchPalette } from "../overlays/search-palette";
import { OsShortcutsOverlay } from "../overlays/os-shortcuts-overlay";

/* ============================================================================
   Every module surface, mounted in the happy-dom harness in both boot states:
   - empty   : the backend answered and has no rows (the honest empty state)
   - populated: one row in every boot domain
   The harness only asserts that each surface mounts without throwing and that
   its heading role lands; a crash here blanks the whole shell in the product.
   ========================================================================= */

const AT = "2026-12-18T09:00:00.000Z";

const agent: OsAgent = {
  id: "agent-atlas",
  name: "Atlas",
  slug: "atlas",
  title: "Chief of staff",
  role: "assistant",
  department: "operations",
  status: "active",
  description: "Coordinates the company.",
  bio: "Runs the workspace.",
  prompt: "",
  modelId: "model-1",
  temperature: 0.2,
  permissions: [],
  skills: ["research"],
  tools: ["web_search"],
  commands: [],
  connectors: ["slack"],
  accentIndex: 0,
  glyph: "A",
  stats: {
    sessionsCompleted: 3,
    successRate: 0.8,
    totalTokens: 1000,
    totalCost: 1.5,
    avgTurnsPerSession: 4,
    avgSessionMinutes: 12,
    lastActiveAt: AT,
  },
  createdAt: AT,
  isPrimary: true,
  budgetPerSession: 2,
};

const department: Department = {
  id: "operations",
  name: "Operations",
  description: "Keeps the company running.",
  colorToken: "ring",
  leadAgentId: "agent-atlas",
  headcountAgents: 1,
  headcountHumans: 1,
};

const session: OsSessionSummary = {
  id: "session-1",
  agentId: "agent-atlas",
  title: "Prepare the launch brief",
  status: "running",
  source: "web",
  spaceId: "space-1",
  labels: [{ name: "launch", colorToken: "ring" }],
  startedAt: AT,
  updatedAt: AT,
  turns: 2,
  usage: { inputTokens: 100, outputTokens: 50, cost: 0.2 },
  changeRequestId: "cr-1",
  computerId: "computer-1",
  starred: false,
  preview: "Drafting the brief",
};

const provider: OsProvider = {
  id: "provider-1",
  name: "Local Models",
  slug: "local",
  status: "connected",
  authKind: "api_key",
  hasCredential: true,
  defaultBaseUrl: "http://localhost:11434",
  modelsCount: 1,
  spendMonth: 0,
  latencyMs: 120,
  uptime: 0.99,
  docsUrl: "",
  glyph: "L",
  category: "open",
};

const model: OsModel = {
  id: "model-1",
  name: "Local Model",
  providerId: "provider-1",
  contextWindow: 32000,
  maxOutputTokens: 4096,
  pricing: { input: 0, output: 0 },
  speedTokensPerSec: 40,
  capabilities: ["text", "tools"],
  tier: "local",
  releasedAt: AT,
};

const space: OsSpace = {
  id: "space-1",
  name: "Launch",
  description: "Launch work.",
  colorToken: "ring",
  createdAt: AT,
  sessionCount: 1,
  pinned: true,
};

const connector: OsConnector = {
  id: "slack",
  name: "Slack",
  slug: "slack",
  category: "communication",
  status: "connected",
  glyph: "S",
  accentIndex: 0,
  description: "Team chat.",
  events: ["message"],
  scopes: ["chat:read"],
  connectedAt: AT,
  lastSyncAt: AT,
  eventsPerMonth: 10,
  usedByAgents: ["agent-atlas"],
  vaulted: true,
};

const skill: OsSkill = {
  id: "research",
  slug: "research",
  name: "Research",
  version: "1.0.0",
  description: "Find sources.",
  author: "workspace",
  installs: 1,
  yaml: "name: research",
  commands: [{ name: "/research", description: "Run research" }],
  installedOn: ["agent-atlas"],
  tools: ["web_search"],
  updatedAt: AT,
  official: false,
};

const trigger: OsTrigger = {
  id: "trigger-1",
  name: "Morning digest",
  kind: "schedule",
  agentId: "agent-atlas",
  pattern: "0 9 * * *",
  patternLabel: "Every day at 9",
  enabled: true,
  filter: "",
  lastFiredAt: AT,
  nextFireAt: null,
  firesPerWeek: 7,
  recentRuns: [{ at: AT, ok: true, sessionId: "session-1" }],
};

const app: OsApp = {
  id: "app-1",
  name: "Launch page",
  description: "A page.",
  status: "running",
  url: "http://localhost:3000",
  framework: "react",
  agentId: "agent-atlas",
  port: 3000,
  deployedAt: AT,
  commitSha: "abc1234",
  buildSeconds: 5,
  sizeKb: 120,
  requestsLast7d: 42,
  buildLog: ["built"],
  stack: ["react"],
  repoPath: "workspace/launch",
};

const goal: OsGoal = {
  id: "goal-1",
  title: "Ship the launch",
  definitionOfDone: "The page is live.",
  status: "in_progress",
  progress: 0.4,
  ownerAgentId: "agent-atlas",
  verifierAgentId: "agent-atlas",
  parentGoalId: null,
  checkins: [{ id: "checkin-1", at: AT, note: "Started", progress: 0.4, byAgentId: "agent-atlas" }],
  wakeSchedule: "daily",
  etaHours: 10,
  spentHours: 4,
  linkedSessionIds: ["session-1"],
  createdAt: AT,
};

const memoryDoc: OsMemoryDoc = {
  id: "memory-1",
  title: "Launch notes",
  kind: "note",
  tags: ["launch"],
  updatedAt: AT,
  content: "Remember the launch checklist.",
  pinned: true,
  authorId: "agent-atlas",
  words: 5,
};

const message: OsMessage = {
  id: "message-1",
  threadId: "thread-1",
  fromId: "member-1",
  channel: "email",
  subject: "Launch review",
  body: "Please review the brief.",
  at: AT,
  unread: true,
  starred: false,
  labels: [],
  replies: [],
  sessionId: null,
};

const changeRequest: OsChangeRequest = {
  id: "cr-1",
  number: 1,
  title: "Launch brief",
  agentId: "agent-atlas",
  branch: "launch-brief",
  status: "open",
  summary: "Adds the brief.",
  files: [
    {
      path: "docs/brief.md",
      status: "added",
      additions: 3,
      deletions: 0,
      hunks: [{ header: "@@ -0,0 +1,3 @@", lines: [{ type: "add", text: "# Brief" }] }],
    },
  ],
  additions: 3,
  deletions: 0,
  createdAt: AT,
  updatedAt: AT,
  comments: [],
  checks: [{ name: "lint", status: "pass", detail: "ok" }],
  reviewerId: "member-1",
};

const auditEvent: OsAuditEvent = {
  id: "audit-1",
  at: AT,
  actorKind: "agent",
  actorId: "agent-atlas",
  action: "session.start",
  target: "session-1",
  severity: "info",
  detail: "Started a session.",
};

const driveRoot: OsDriveNode = {
  id: "drive-root",
  name: "Workspace",
  kind: "folder",
  children: [
    { id: "drive-file", name: "brief.md", kind: "file", sizeBytes: 10, updatedAt: AT },
  ],
};

const driveFolder: OsDriveFolder = {
  id: "drive-root",
  name: "Workspace",
  description: "Workspace files.",
  icon: "folder",
  nodeCount: 1,
  updatedAt: AT,
};

const member: OsMember = {
  id: "member-1",
  name: "Sam Owner",
  email: "sam@example.com",
  role: "owner",
  title: "Founder",
  glyph: "S",
  accentIndex: 0,
  createdAt: AT,
  lastActiveAt: AT,
  approvesReviews: true,
  notificationsDigest: "instant",
};

const computer: OsComputer = {
  id: "computer-1",
  sessionId: "session-1",
  agentId: "agent-atlas",
  status: "running",
  template: "node-22",
  specs: { vcpu: 2, ramGb: 4, diskGb: 20 },
  region: "local",
  uptimeMinutes: 12,
  idleSleepMin: 15,
  ports: [{ port: 3000, service: "web" }],
  installedTools: ["node"],
  costPerHour: 0,
};

const swarm: OsSwarm = {
  id: "swarm-1",
  name: "Launch swarm",
  description: "Builds the launch.",
  sessionId: "session-1",
  nodes: [
    { id: "node-1", label: "Atlas", kind: "lead", agentId: "agent-atlas", status: "running", x: 10, y: 10, detail: "Leads" },
    { id: "node-2", label: "Writer", kind: "agent", agentId: "agent-atlas", status: "done", x: 50, y: 10, detail: "Writes" },
  ],
  edges: [{ from: "node-1", to: "node-2", label: "delegates", status: "done" }],
  startedAt: AT,
  status: "running",
};

const kpi: KpiStat = {
  id: "kpi-1",
  label: "Tokens used",
  value: "1.2K",
  delta: 0,
  spark: [1, 2, 3],
  intent: "flat",
};

const usageSeries: TokenSeries = {
  input: [{ t: AT, v: 100 }],
  output: [{ t: AT, v: 50 }],
  cost: [{ t: AT, v: 0.2 }],
};

const departmentLoad: DepartmentLoad = {
  departmentId: "operations",
  sessions: 1,
  tokens: 150,
  cost: 0.2,
  successRate: 0.8,
};

function populatedBoot(): BootData {
  return {
    agents: [agent],
    departments: [department],
    spaces: [space],
    sessions: [session],
    providers: [provider],
    models: [model],
    defaultProviderId: "provider-1",
    defaultModel: "model-1",
    connectors: [connector],
    skills: [skill],
    triggers: [trigger],
    apps: [app],
    goals: [goal],
    memoryDocs: [memoryDoc],
    messages: [message],
    changeRequests: [changeRequest],
    auditEvents: [auditEvent],
    driveRoots: [driveRoot],
    driveFolders: [driveFolder],
    members: [member],
    computers: [computer],
    swarms: [swarm],
    kpis: [kpi],
    usageSeries,
    departmentLoad: [departmentLoad],
    securityPosture: null,
    credits: null,
  };
}

/* Every cross-reference points at a row that no longer exists: a deleted
   agent, a removed member, an archived session. The backend can hand the
   UI exactly this after a delete, so no module may crash on it. */
function danglingBoot(): BootData {
  const data = populatedBoot();
  return {
    ...data,
    sessions: data.sessions.map((s) => ({
      ...s,
      agentId: "ghost-agent",
      spaceId: "ghost-space",
      computerId: "ghost-computer",
      changeRequestId: "ghost-cr",
    })),
    messages: data.messages.map((m) => ({
      ...m,
      fromId: "ghost-person",
      sessionId: "ghost-session",
      replies: [{ id: "ghost-reply", authorId: "ghost-author", body: "?", at: AT }],
    })),
    goals: data.goals.map((g) => ({
      ...g,
      ownerAgentId: "ghost-agent",
      verifierAgentId: "ghost-agent",
      parentGoalId: "ghost-goal",
      checkins: g.checkins.map((c) => ({ ...c, byAgentId: "ghost-agent" })),
      linkedSessionIds: ["ghost-session"],
    })),
    apps: data.apps.map((a) => ({ ...a, agentId: "ghost-agent" })),
    agents: data.agents.map((a) => ({ ...a, department: "operations" as const })),
    connectors: data.connectors.map((c) => ({ ...c, usedByAgents: ["ghost-agent"] })),
    skills: data.skills.map((s) => ({ ...s, installedOn: ["ghost-agent"] })),
    triggers: data.triggers.map((t) => ({
      ...t,
      agentId: "ghost-agent",
      recentRuns: t.recentRuns.map((r) => ({ ...r, sessionId: "ghost-session" })),
    })),
    changeRequests: data.changeRequests.map((cr) => ({
      ...cr,
      agentId: "ghost-agent",
      reviewerId: "ghost-person",
    })),
    computers: data.computers.map((c) => ({
      ...c,
      agentId: "ghost-agent",
      sessionId: "ghost-session",
    })),
    swarms: data.swarms.map((s) => ({ ...s, sessionId: "ghost-session" })),
    auditEvents: data.auditEvents.map((e) => ({ ...e, actorId: "ghost-actor" })),
  };
}

function allLoaded(): Record<string, boolean> {
  const keys = [
    ...Object.keys(useOsBoot.getState().data),
    "inbox",
    "review",
    "audit",
    "analytics",
  ];
  return Object.fromEntries(keys.map((key) => [key, true]));
}

function resetStores(): void {
  useOrgStore.setState({ organizations: [], members: [], tasks: [], approvals: [], journal: [] });
  useOsBoot.setState({ data: populatedBoot(), loaded: allLoaded(), loading: false, error: null });
  useSelfImpulse.setState((state) => ({
    ...state,
    activeModule: "home",
    activeSessionId: null,
    activeAgentId: null,
    activeAppId: null,
    activeGoalId: null,
    activeMessageId: null,
    activeChangeRequestId: null,
    activeConnectorId: null,
    activeComputerId: null,
    settingsTab: "general",
    agentsTab: "roster",
    analyticsTab: "overview",
    searchOpen: false,
    shortcutsOpen: false,
    railExpanded: true,
  }));
}

function emptyBoot(): void {
  useOsBoot.setState({
    data: { ...emptyData },
    loaded: allLoaded(),
    loading: false,
    error: null,
  });
}

const emptyData: BootData = {
  agents: [],
  departments: [],
  spaces: [],
  sessions: [],
  providers: [],
  models: [],
  defaultProviderId: null,
  defaultModel: null,
  connectors: [],
  skills: [],
  triggers: [],
  apps: [],
  goals: [],
  memoryDocs: [],
  messages: [],
  changeRequests: [],
  auditEvents: [],
  driveRoots: [],
  driveFolders: [],
  members: [],
  computers: [],
  swarms: [],
  kpis: [],
  usageSeries: null,
  departmentLoad: [],
  securityPosture: null,
  credits: null,
};

const SURFACES: Array<{ name: string; Component: ComponentType }> = [
  { name: "home", Component: HomeModule },
  { name: "sessions", Component: SessionsModule },
  { name: "session", Component: SessionModule },
  { name: "agents", Component: AgentsModule },
  { name: "organizations", Component: OrganizationsModule },
  { name: "apps", Component: AppsModule },
  { name: "goals", Component: GoalsModule },
  { name: "review", Component: ReviewModule },
  { name: "inbox", Component: InboxModule },
  { name: "schedule", Component: ScheduleModule },
  { name: "support", Component: SupportModule },
  { name: "memory", Component: MemoryModule },
  { name: "drive", Component: DriveModule },
  { name: "connectors", Component: ConnectorsModule },
  { name: "extensions", Component: ExtensionsModule },
  { name: "computer", Component: ComputerModule },
  { name: "browser", Component: BrowserModule },
  { name: "proceeder", Component: ProceederModule },
  { name: "analytics", Component: AnalyticsModule },
  { name: "enterprise", Component: EnterpriseModule },
  { name: "activity", Component: ActivityModule },
  { name: "people", Component: PeopleModule },
  { name: "roadmap", Component: RoadmapModule },
  { name: "billing", Component: BillingModule },
  { name: "security", Component: SecurityModule },
  { name: "docs", Component: DocsModule },
  { name: "spaces", Component: SpacesModule },
  { name: "settings", Component: SettingsModule },
  { name: "guide", Component: GuideModule },
  { name: "whatsnew", Component: WhatsNewModule },
  { name: "profile", Component: ProfileModule },
  { name: "durable", Component: DurableView },
  { name: "finops", Component: FinOpsModule },
  { name: "fleet", Component: FleetModule },
  { name: "kernel", Component: KernelModule },
  { name: "a11y", Component: A11yModule },
];

/** The app root's provider stack (main.tsx): one tooltip provider for the
 *  whole app. Surfaces are mounted inside it exactly as the product mounts
 *  them, so a tooltip inside a row is not mistaken for a module crash. */
function mount(Component: ComponentType): HTMLElement {
  render(createElement(TooltipProvider, null, createElement(Component)));
  /* the whole body, not the RTL container: overlay content portals out */
  return document.body;
}

/* ============================================================================
   The accessibility sweep: every interactive element a module renders must
   carry an accessible name, every form control a label, and every dialog a
   name of its own. Deliberately conservative (title counts as a name, as it
   does in the accessibility tree) so the sweep reports real defects only.
   ========================================================================= */

function accessibleName(el: Element): string {
  const aria = el.getAttribute("aria-label")?.trim();
  if (aria) return aria;
  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy) {
    const names = labelledBy
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent?.trim() ?? "")
      .filter(Boolean);
    if (names.length > 0) return names.join(" ");
  }
  const text = el.textContent?.replace(/\s+/g, " ").trim();
  if (text) return text;
  const title = el.getAttribute("title")?.trim();
  if (title) return title;
  const alt = el.getAttribute("alt")?.trim();
  if (alt) return alt;
  const value = el.getAttribute("value")?.trim();
  if (el.tagName === "INPUT" && (el.getAttribute("type") ?? "text") === "submit" && value) {
    return value;
  }
  return "";
}

function labelledControl(el: Element): boolean {
  if (accessibleName(el)) return true;
  const id = el.getAttribute("id");
  if (id && el.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`)) return true;
  return el.closest("label") != null;
}

function a11yViolations(root: HTMLElement): string[] {
  const violations: string[] = [];
  const describe = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    const cls = (el.getAttribute("class") ?? "").split(/\s+/).slice(0, 4).join(".");
    return `<${tag}${cls ? ` class="${cls}"` : ""}>`;
  };
  const named = root.querySelectorAll(
    [
      "button",
      "a[href]",
      "[role=button]",
      "[role=tab]",
      "[role=switch]",
      "[role=checkbox]",
      "[role=radio]",
      "[role=menuitem]",
      "[role=option]",
    ].join(","),
  );
  for (const el of named) {
    if (!accessibleName(el)) {
      violations.push(`unnamed interactive ${describe(el)}`);
    }
  }
  for (const el of root.querySelectorAll("input:not([type=hidden]), select, textarea")) {
    if (!labelledControl(el)) {
      violations.push(`unlabelled control ${describe(el)}`);
    }
  }
  for (const el of root.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
    if (!accessibleName(el)) {
      violations.push(`unnamed dialog ${describe(el)}`);
    }
  }
  for (const el of root.querySelectorAll('[role="tab"]')) {
    if (!el.closest('[role="tablist"]')) {
      violations.push(`tab outside a tablist ${describe(el)}`);
    }
    if (!el.hasAttribute("aria-selected")) {
      violations.push(`tab without aria-selected ${describe(el)}`);
    }
  }
  for (const el of root.querySelectorAll("[aria-expanded], [aria-pressed]")) {
    const attr = el.hasAttribute("aria-expanded") ? "aria-expanded" : "aria-pressed";
    const value = el.getAttribute(attr);
    if (value !== "true" && value !== "false") {
      violations.push(`${attr}="${value}" is not a boolean ${describe(el)}`);
    }
  }
  for (const el of root.querySelectorAll("img")) {
    if (!el.hasAttribute("alt")) {
      violations.push(`img without alt ${describe(el)}`);
    }
  }
  /* two elements sharing an id break every aria-labelledby / label[for]
     pointing at it */
  const seenIds = new Map<string, number>();
  for (const el of root.querySelectorAll("[id]")) {
    const id = el.id;
    seenIds.set(id, (seenIds.get(id) ?? 0) + 1);
  }
  for (const [id, count] of seenIds) {
    if (count > 1) violations.push(`duplicate id "${id}" ×${count}`);
  }
  /* a focusable control inside aria-hidden is focusable but unnamable */
  for (const hidden of root.querySelectorAll('[aria-hidden="true"]')) {
    const focusable = hidden.querySelector(
      'button, a[href], input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex="-1"])',
    );
    if (focusable) {
      violations.push(`focusable ${describe(focusable)} inside aria-hidden`);
    }
  }
  return violations;
}

/* happy-dom's Web Animations implementation rejects the animation's finished
   promise when a motion component unmounts mid-flight, which Vitest reports as
   an unhandled error. A no-op driver keeps the mount/unmount sweep quiet
   without changing what the components render. */
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: () =>
      ({
        cancel() {},
        finish() {},
        play() {},
        pause() {},
        onfinish: null,
        finished: Promise.resolve(),
      }) as unknown as Animation,
  });
});

afterEach(() => {
  cleanup();
});

describe("module surfaces mount (empty boot)", () => {
  it.each(SURFACES.map(({ name, Component }) => [name, Component] as const))(
    "%s mounts with no rows",
    (_name, Component) => {
      resetStores();
      emptyBoot();
      const container = mount(Component);
      expect(a11yViolations(container)).toEqual([]);
    },
  );
});

describe("module surfaces mount (populated boot)", () => {
  it.each(SURFACES.map(({ name, Component }) => [name, Component] as const))(
    "%s mounts with one row per domain",
    (_name, Component) => {
      resetStores();
      const container = mount(Component);
      expect(a11yViolations(container)).toEqual([]);
    },
  );
});

describe("module surfaces mount (dangling references)", () => {
  it.each(SURFACES.map(({ name, Component }) => [name, Component] as const))(
    "%s mounts when cross-references point at deleted rows",
    (_name, Component) => {
      resetStores();
      useOsBoot.setState({ data: danglingBoot(), loaded: allLoaded(), loading: false, error: null });
      const container = mount(Component);
      expect(a11yViolations(container)).toEqual([]);
    },
  );
});

/* ============================================================================
   Every store-driven tab, in both boot states. A tab is its own surface:
   a section that crashes only when opened is invisible to the module mount.
   ========================================================================= */

const SETTINGS_TABS: SettingsTab[] = [
  "general",
  "members",
  "models",
  "engines",
  "providers",
  "connections",
  "skills",
  "extensions",
  "triggers",
  "hooks",
  "proactive",
  "secrets",
  "policies",
  "billing",
  "shortcuts",
  "browser",
];

const ANALYTICS_TABS: AnalyticsTab[] = [
  "overview",
  "usage",
  "cost",
  "departments",
  "audit",
  "models",
  "reliability",
  "activity",
];

const BOOT_STATES = [
  ["empty", emptyBoot],
  ["populated", () => undefined],
] as const;

describe("settings sections mount", () => {
  it.each(
    BOOT_STATES.flatMap(([state, seed]) =>
      SETTINGS_TABS.map((tab) => [state, tab, seed] as const),
    ),
  )("settings/%s/%s", (state, tab, seed) => {
    resetStores();
    seed();
    useSelfImpulse.setState({ settingsTab: tab });
    const container = mount(SettingsModule);
    expect(a11yViolations(container)).toEqual([]);
  });
});

describe("analytics tabs mount", () => {
  it.each(
    BOOT_STATES.flatMap(([state, seed]) =>
      ANALYTICS_TABS.map((tab) => [state, tab, seed] as const),
    ),
  )("analytics/%s/%s", (state, tab, seed) => {
    resetStores();
    seed();
    useSelfImpulse.setState({ analyticsTab: tab });
    const container = mount(AnalyticsModule);
    expect(a11yViolations(container)).toEqual([]);
  });
});

/* ============================================================================
   The shell's own surfaces: the one nav in both of its states, the top bar,
   the status line and the overlay front doors.
   ========================================================================= */

const SHELL_SURFACES: Array<{
  name: string;
  Component: ComponentType;
  before?: () => void;
}> = [
  { name: "sidebar/expanded", Component: AppSidebar, before: () => useSelfImpulse.setState({ railExpanded: true }) },
  { name: "sidebar/rail", Component: AppSidebar, before: () => useSelfImpulse.setState({ railExpanded: false }) },
  { name: "top-bar", Component: TopBar },
  { name: "status-bar", Component: StatusBar },
  { name: "notices", Component: NoticesPopover },
  { name: "live", Component: LiveModule },
  {
    name: "theme-picker",
    Component: () => createElement(ThemePicker, { variant: "topbar" }),
  },
  {
    name: "search-palette",
    Component: SearchPalette,
    before: () => useSelfImpulse.setState({ searchOpen: true }),
  },
  {
    name: "shortcuts-overlay",
    Component: OsShortcutsOverlay,
    before: () => useSelfImpulse.setState({ shortcutsOpen: true }),
  },
];

describe("shell surfaces mount", () => {
  it.each(
    BOOT_STATES.flatMap(([state, seed]) =>
      SHELL_SURFACES.map((surface) => [state, surface, seed] as const),
    ),
  )("shell/%s/%s", (state, surface, seed) => {
    resetStores();
    seed();
    surface.before?.();
    const root = mount(surface.Component);
    expect(a11yViolations(root)).toEqual([]);
  });
});

describe("frameless title bar", () => {
  it("maximizes on a double-click of the drag strip, but a control keeps its own", () => {
    resetStores();
    const windowControl = vi.fn(() => Promise.resolve());
    (window as unknown as { selfimpulse: unknown }).selfimpulse = { windowControl };
    try {
      const root = mount(TopBar);
      const header = root.querySelector("header");
      expect(header).not.toBeNull();
      fireEvent.doubleClick(header!);
      expect(windowControl).toHaveBeenCalledWith("maximize");
      windowControl.mockClear();
      fireEvent.doubleClick(
        within(root).getByRole("button", { name: "Search (Command K)" }),
      );
      expect(windowControl).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
    }
  });
});

describe("agents views mount", () => {
  it.each(
    BOOT_STATES.flatMap(([state, seed]) =>
      (["roster", "departments", "detail"] as const).map(
        (view) => [state, view, seed] as const,
      ),
    ),
  )("agents/%s/%s", (state, view, seed) => {
    resetStores();
    seed();
    useSelfImpulse.setState({
      agentsTab: view === "departments" ? "departments" : "roster",
      activeAgentId: view === "detail" ? agent.id : null,
    });
    const container = mount(AgentsModule);
    expect(a11yViolations(container)).toEqual([]);
  });
});

/* ============================================================================
   Secondary views behind a click: a module's first screen is not the whole
   module. Each row mounts the surface, walks the named controls in order and
   sweeps what the final view renders.
   ========================================================================= */

type Step = string | { role: string; name: string };

function clickStep(root: HTMLElement, step: Step): void {
  if (typeof step === "object") {
    fireEvent.click(within(root).getAllByRole(step.role, { name: step.name })[0]);
    return;
  }
  const el = within(root).getByText(step);
  const target =
    el.closest('button, [role="radio"], [role="tab"], [role="button"], a') ?? el;
  fireEvent.click(target);
}

const CLICK_THROUGH: Array<{
  name: string;
  Component: ComponentType;
  steps: Step[];
  seed?: () => void;
}> = [
  { name: "security/audit", Component: SecurityModule, steps: ["Audit log"] },
  { name: "security/policies", Component: SecurityModule, steps: ["Policies"] },
  { name: "security/keys", Component: SecurityModule, steps: ["Keys"] },
  {
    name: "extensions/skills",
    Component: ExtensionsModule,
    steps: [{ role: "tab", name: "Skills" }],
  },
  {
    name: "extensions/connectors",
    Component: ExtensionsModule,
    steps: [{ role: "tab", name: "Connected apps" }],
  },
  { name: "memory/engine", Component: MemoryModule, steps: ["Facts"] },
  { name: "memory/ledger", Component: MemoryModule, steps: ["What was saved"] },
  { name: "memory/conflicts", Component: MemoryModule, steps: ["Conflicts"] },
  { name: "memory/graph", Component: MemoryModule, steps: ["Graph"] },
  { name: "memory/decay", Component: MemoryModule, steps: ["Fading"] },
  { name: "guide/tours", Component: GuideModule, steps: ["Tours"] },
  { name: "guide/keyboard", Component: GuideModule, steps: ["Keyboard"] },
  { name: "guide/reference", Component: GuideModule, steps: ["Reference"] },
  { name: "inbox/messages", Component: InboxModule, steps: ["Messages"] },
  {
    name: "inbox/messages/thread",
    Component: InboxModule,
    steps: ["Messages", "Launch review"],
  },
  {
    name: "agents/detail/prompt",
    Component: AgentsModule,
    seed: () => useSelfImpulse.setState({ activeAgentId: agent.id }),
    steps: ["Prompt & permissions"],
  },
  {
    name: "agents/detail/skills",
    Component: AgentsModule,
    seed: () => useSelfImpulse.setState({ activeAgentId: agent.id }),
    steps: [{ role: "tab", name: "Skills" }],
  },
  {
    name: "agents/detail/sessions",
    Component: AgentsModule,
    seed: () => useSelfImpulse.setState({ activeAgentId: agent.id }),
    steps: [{ role: "tab", name: "Chats" }],
  },
  {
    name: "agents/detail/stats",
    Component: AgentsModule,
    seed: () => useSelfImpulse.setState({ activeAgentId: agent.id }),
    steps: ["Stats"],
  },
  {
    name: "apps/detail",
    Component: AppsModule,
    seed: () => useSelfImpulse.setState({ activeAppId: app.id }),
    steps: [],
  },
  {
    name: "goals/detail",
    Component: GoalsModule,
    seed: () => useSelfImpulse.setState({ activeGoalId: goal.id }),
    steps: [],
  },
  {
    name: "review/detail",
    Component: ReviewModule,
    seed: () => useSelfImpulse.setState({ activeChangeRequestId: changeRequest.id }),
    steps: [],
  },
  {
    name: "connectors/detail",
    Component: ConnectorsModule,
    seed: () => useSelfImpulse.setState({ activeConnectorId: connector.id }),
    steps: [],
  },
  {
    name: "computer/detail/files",
    Component: ComputerModule,
    seed: () => useSelfImpulse.setState({ activeComputerId: computer.id }),
    steps: ["Files"],
  },
  {
    name: "computer/detail/processes",
    Component: ComputerModule,
    seed: () => useSelfImpulse.setState({ activeComputerId: computer.id }),
    steps: ["Processes"],
  },
  {
    name: "computer/detail/ports",
    Component: ComputerModule,
    seed: () => useSelfImpulse.setState({ activeComputerId: computer.id }),
    steps: ["Ports"],
  },
  {
    name: "computer/detail/workflows",
    Component: ComputerModule,
    seed: () => useSelfImpulse.setState({ activeComputerId: computer.id }),
    steps: ["Workflows"],
  },
];

describe("secondary views mount behind a click", () => {
  it.each(CLICK_THROUGH.map((entry) => [entry.name, entry] as const))(
    "%s",
    (_name, entry) => {
      resetStores();
      entry.seed?.();
      const root = mount(entry.Component);
      for (const step of entry.steps) clickStep(root, step);
      expect(a11yViolations(root)).toEqual([]);
    },
  );
});

/* ============================================================================
   Adversarial boots: the same surfaces fed what a real backend can send at
   the edges of its contract. A module that only survives one tidy row is a
   module that blanks the shell the first time production sends fifty.
   ========================================================================= */

const MANY = 120;

function many<T>(row: T, n: number, tag: (r: T, i: number) => T): T[] {
  return Array.from({ length: n }, (_, i) => (i === 0 ? row : tag(row, i)));
}

/** 120 rows in every domain: pagination boundaries, scroll areas, aggregate
 *  counts and any key-by-index bug show up here. The first row keeps its
 *  original id so every cross-reference still resolves. */
function hugeBoot(): BootData {
  const data = populatedBoot();
  return {
    ...data,
    agents: many(agent, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    departments: many(department, MANY, (r, i) => ({ ...r, id: "operations", name: `${r.name} ${i}` })),
    spaces: many(space, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    sessions: many(session, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, title: `${r.title} ${i}` })),
    providers: many(provider, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    models: many(model, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    connectors: many(connector, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    skills: many(skill, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    triggers: many(trigger, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    apps: many(app, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    goals: many(goal, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, title: `${r.title} ${i}` })),
    memoryDocs: many(memoryDoc, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, title: `${r.title} ${i}` })),
    messages: many(message, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, subject: `${r.subject} ${i}` })),
    changeRequests: many(changeRequest, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, title: `${r.title} ${i}` })),
    auditEvents: many(auditEvent, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}` })),
    driveFolders: many(driveFolder, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    members: many(member, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    computers: many(computer, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}` })),
    swarms: many(swarm, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, name: `${r.name} ${i}` })),
    kpis: many(kpi, MANY, (r, i) => ({ ...r, id: `${r.id}-${i}`, label: `${r.label} ${i}` })),
    departmentLoad: many(departmentLoad, MANY, (r, i) => ({ ...r, sessions: r.sessions + i })),
  };
}

const LONG = "A backend-provided string that is far longer than any column was drawn for ".repeat(30);

/* Enumerated fields stay valid: they are covered by the unknown-value boot
   below; this boot is about free text and numeric extremity. */
const ENUM_KEYS = new Set([
  "status", "kind", "role", "source", "framework", "tier", "category", "authKind",
  "channel", "severity", "actorKind", "department", "intent", "notificationsDigest",
  "type", "colorToken", "icon", "glyph", "language",
]);

function isReferenceKey(key: string): boolean {
  return key === "id" || key.endsWith("Id") || key === "from" || key === "to" || key === "threadId";
}

function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T/.test(value);
}

function hostile(value: unknown, key = ""): unknown {
  if (typeof value === "string") {
    if (isReferenceKey(key) || ENUM_KEYS.has(key) || isIsoDate(value)) return value;
    return LONG;
  }
  if (typeof value === "number") {
    /* zero stays zero (it is the honest "none"), everything else explodes
       past every formatter, clamp and layout budget */
    return value === 0 ? 0 : value * 1e9;
  }
  if (Array.isArray(value)) return value.map((v) => hostile(v, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, hostile(v, k)]),
    );
  }
  return value;
}

/** Long text, out-of-range rates, absurd counts: overflow, NaN formatting and
 *  division by a field nobody clamped. */
function hostileBoot(): BootData {
  return hostile(populatedBoot()) as BootData;
}

/** Optional collections omitted, nullable fields absent: a backend that
 *  drops empty arrays instead of sending [] must not crash the row render. */
function sparseRow<T>(row: T): T {
  if (row == null || typeof row !== "object" || Array.isArray(row)) return row;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
    if (Array.isArray(value)) continue;
    if (value === null) {
      out[key] = undefined;
      continue;
    }
    out[key] = sparseRow(value);
  }
  return out as T;
}

function sparseBoot(): BootData {
  const data = populatedBoot();
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.map(sparseRow) : sparseRow(value),
    ]),
  ) as unknown as BootData;
}

/** A backend that stamps a field it cannot date: relative times, day buckets
 *  and any .toISOString() on the way must degrade, never throw. */
function badDates(value: unknown, key = ""): unknown {
  if (typeof value === "string") {
    return key.endsWith("At") || isIsoDate(value) ? "not-a-date" : value;
  }
  if (Array.isArray(value)) return value.map((v) => badDates(v, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, badDates(v, k)]),
    );
  }
  return value;
}

function badDatesBoot(): BootData {
  return badDates(populatedBoot()) as BootData;
}

/** Values a newer backend can send before the UI knows them: an unknown enum
 *  member must fall back, never blank the module. */
function futureBoot(): BootData {
  const data = populatedBoot();
  const unknown = (): never => "unrecognized" as never;
  return {
    ...data,
    agents: data.agents.map((r) => ({ ...r, status: unknown(), department: "robotics" as never })),
    departments: data.departments.map((r) => ({ ...r, id: "robotics" as never, colorToken: "no-such-token" })),
    sessions: data.sessions.map((r) => ({ ...r, status: unknown(), source: unknown() })),
    providers: data.providers.map((r) => ({ ...r, status: unknown(), authKind: unknown(), category: unknown() })),
    models: data.models.map((r) => ({ ...r, tier: unknown(), capabilities: ["telepathy" as never] })),
    connectors: data.connectors.map((r) => ({ ...r, status: unknown(), category: unknown() })),
    triggers: data.triggers.map((r) => ({ ...r, kind: unknown() })),
    apps: data.apps.map((r) => ({ ...r, status: unknown(), framework: unknown() })),
    goals: data.goals.map((r) => ({ ...r, status: unknown() })),
    memoryDocs: data.memoryDocs.map((r) => ({ ...r, kind: unknown() })),
    messages: data.messages.map((r) => ({ ...r, channel: unknown() })),
    changeRequests: data.changeRequests.map((r) => ({ ...r, status: unknown() })),
    auditEvents: data.auditEvents.map((r) => ({ ...r, severity: unknown(), actorKind: unknown() })),
    computers: data.computers.map((r) => ({ ...r, status: unknown() })),
    swarms: data.swarms.map((r) => ({ ...r, status: unknown() })),
  };
}

const EDGE_BOOTS: Array<[string, () => void]> = [
  ["huge", () => useOsBoot.setState({ data: hugeBoot(), loaded: allLoaded(), loading: false, error: null })],
  ["hostile", () => useOsBoot.setState({ data: hostileBoot(), loaded: allLoaded(), loading: false, error: null })],
  ["sparse", () => useOsBoot.setState({ data: sparseBoot(), loaded: allLoaded(), loading: false, error: null })],
  ["future", () => useOsBoot.setState({ data: futureBoot(), loaded: allLoaded(), loading: false, error: null })],
  ["bad-dates", () => useOsBoot.setState({ data: badDatesBoot(), loaded: allLoaded(), loading: false, error: null })],
  ["error", () => useOsBoot.setState({ data: { ...emptyData }, loaded: {}, loading: false, error: "Backend unreachable: connection refused" })],
  ["loading", () => useOsBoot.setState({ data: { ...emptyData }, loaded: {}, loading: true, error: null })],
];

describe("module surfaces mount (adversarial boots)", () => {
  it.each(
    EDGE_BOOTS.flatMap(([state, seed]) =>
      SURFACES.map(({ name, Component }) => [state, name, Component, seed] as const),
    ),
  )("%s/%s", (_state, _name, Component, seed) => {
    resetStores();
    seed();
    const container = mount(Component);
    expect(a11yViolations(container)).toEqual([]);
  });
});

describe("module surfaces survive rapid remounts", () => {
  it.each(SURFACES.map(({ name, Component }) => [name, Component] as const))(
    "%s mounts, unmounts and mounts again",
    (_name, Component) => {
      resetStores();
      for (let i = 0; i < 3; i++) {
        const { unmount } = render(
          createElement(TooltipProvider, null, createElement(Component)),
        );
        unmount();
      }
      const container = mount(Component);
      expect(a11yViolations(container)).toEqual([]);
    },
  );
});

/* ============================================================================
   Sparse boot through every tab and secondary view: the missing-collection
   crashes that hide behind a click are the same reads as the default screen.
   ========================================================================= */

function sparseStores(): void {
  resetStores();
  useOsBoot.setState({ data: sparseBoot(), loaded: allLoaded(), loading: false, error: null });
}

describe("tabbed views mount (sparse boot)", () => {
  it.each(SETTINGS_TABS.map((tab) => [tab] as const))(
    "settings/sparse/%s",
    (tab) => {
      sparseStores();
      useSelfImpulse.setState({ settingsTab: tab });
      const container = mount(SettingsModule);
      expect(a11yViolations(container)).toEqual([]);
    },
  );

  it.each(ANALYTICS_TABS.map((tab) => [tab] as const))(
    "analytics/sparse/%s",
    (tab) => {
      sparseStores();
      useSelfImpulse.setState({ analyticsTab: tab });
      const container = mount(AnalyticsModule);
      expect(a11yViolations(container)).toEqual([]);
    },
  );
});

describe("secondary views mount (sparse boot)", () => {
  it.each(CLICK_THROUGH.map((entry) => [entry.name, entry] as const))(
    "%s",
    (_name, entry) => {
      sparseStores();
      entry.seed?.();
      const root = mount(entry.Component);
      for (const step of entry.steps) clickStep(root, step);
      expect(a11yViolations(root)).toEqual([]);
    },
  );
});
