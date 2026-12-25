"use client";

/* ============================================================================
   AGENTS module — settings search registry
   ----------------------------------------------------------------------------
   One declarative table feeds the section rail and the search index, so a
   search result can only name a row this panel really renders. Every entry
   carries the anchor its row attaches, the section it lives in, and the words
   an operator would actually type for it. Ranking is tiered:
   title prefix > title substring > description or keyword.
   ========================================================================= */

export type SettingsSectionId =
  | "identity"
  | "brain"
  | "knows"
  | "does"
  | "rules"
  | "notifications"
  | "danger";

export interface SettingsSectionDef {
  id: SettingsSectionId;
  label: string;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = [
  { id: "identity", label: "Identity" },
  { id: "brain", label: "Brain" },
  { id: "knows", label: "Knows" },
  { id: "does", label: "Does" },
  { id: "rules", label: "Rules" },
  { id: "notifications", label: "Notifications" },
  { id: "danger", label: "Danger zone" },
];

const SECTION_ANCHOR_PREFIX = "agent-settings-section-";
const ROW_ANCHOR_PREFIX = "agent-setting-";

/** The DOM id of a section's card. */
export function sectionAnchor(id: SettingsSectionId): string {
  return `${SECTION_ANCHOR_PREFIX}${id}`;
}

/** The DOM id of one searchable row. */
export function rowAnchor(id: string): string {
  return `${ROW_ANCHOR_PREFIX}${id}`;
}

/** An inline editor a row owns; jumping to the row must open it first. */
export type SettingsInlineEditor = "instructions" | "memory" | "tools";

export interface SettingsSearchEntry {
  /** stable row id; also the anchor suffix */
  id: string;
  sectionId: SettingsSectionId;
  title: string;
  description: string;
  /** extra words an operator might type */
  keywords?: readonly string[];
  /** the inline editor this row hides when collapsed */
  reveals?: SettingsInlineEditor;
}

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  {
    id: "identity.avatar",
    sectionId: "identity",
    title: "Avatar",
    description: "The coworker's colour and face.",
    keywords: ["color", "colour", "glyph", "icon", "image"],
  },
  {
    id: "identity.name",
    sectionId: "identity",
    title: "Name",
    description: "The coworker's display name.",
    keywords: ["rename", "identity"],
  },
  {
    id: "identity.title",
    sectionId: "identity",
    title: "Title",
    description: "What this coworker does, shown on its card.",
    keywords: ["job", "role", "identity"],
  },
  {
    id: "identity.description",
    sectionId: "identity",
    title: "Description",
    description: "The long-form summary of this coworker.",
    keywords: ["about", "bio", "identity"],
  },
  {
    id: "brain.model",
    sectionId: "brain",
    title: "Model",
    description: "The language model this coworker runs on and the provider that serves it.",
    keywords: ["provider", "llm", "brain", "route"],
  },
  {
    id: "knows.instructions",
    sectionId: "knows",
    title: "Instructions",
    description: "Workspace instructions applied to every agent's prompt.",
    keywords: ["prompt", "custom", "system"],
    reveals: "instructions",
  },
  {
    id: "knows.memory",
    sectionId: "knows",
    title: "Memory",
    description: "Automatic learning, the personal vault and the workspace bank.",
    keywords: ["remember", "vault", "bank"],
    reveals: "memory",
  },
  {
    id: "knows.memories",
    sectionId: "knows",
    title: "Memories",
    description: "Notes the agent keeps across sessions.",
    keywords: ["notes", "recall"],
  },
  {
    id: "knows.skills",
    sectionId: "knows",
    title: "Skills",
    description: "Reusable procedures linked to this agent.",
    keywords: ["capabilities", "procedures"],
  },
  {
    id: "knows.files",
    sectionId: "knows",
    title: "Files",
    description: "Files the work account shares with this machine.",
    keywords: ["drive", "documents", "storage"],
  },
  {
    id: "does.check-in",
    sectionId: "does",
    title: "Check in on its own",
    description: "The workspace watcher that looks for work without being asked.",
    keywords: ["proactive", "watcher", "autonomy"],
  },
  {
    id: "does.routines",
    sectionId: "does",
    title: "Routines",
    description: "Teammate routines and scheduled runs.",
    keywords: ["schedule", "triggers", "automation"],
  },
  {
    id: "does.usage",
    sectionId: "does",
    title: "Usage",
    description: "Token and call counts for this agent.",
    keywords: ["tokens", "cost", "stats", "billing"],
  },
  {
    id: "does.apps",
    sectionId: "does",
    title: "Apps",
    description: "Apps assigned to this agent.",
    keywords: ["applications", "integrations"],
  },
  {
    id: "rules.tools",
    sectionId: "rules",
    title: "Tools",
    description: "The tool surface the engine allows this coworker.",
    keywords: ["capabilities", "packs", "refused"],
    reveals: "tools",
  },
  {
    id: "rules.permissions",
    sectionId: "rules",
    title: "Permissions",
    description: "Pattern-matched permission rules and the engine's approval posture.",
    keywords: ["approval", "policy", "access", "security"],
  },
  {
    id: "rules.folders",
    sectionId: "rules",
    title: "Folders",
    description: "Folder grants belong to each session.",
    keywords: ["files", "workspace", "access"],
  },
  {
    id: "rules.advanced",
    sectionId: "rules",
    title: "Advanced",
    description: "Engine policy, hidden settings and the effective tool surface.",
    keywords: ["engine", "settings", "policy"],
  },
  {
    id: "notifications.inbox",
    sectionId: "notifications",
    title: "Notify me",
    description: "Notifications land in the top-bar inbox.",
    keywords: ["inbox", "alerts", "approvals"],
  },
  {
    id: "danger.delete",
    sectionId: "danger",
    title: "Delete agent",
    description: "Permanently remove this coworker from the registry.",
    keywords: ["remove", "trash", "destroy"],
  },
];

export interface SettingsSearchHit {
  entry: SettingsSearchEntry;
  /** 0 title prefix, 1 title substring, 2 description or keyword */
  rank: 0 | 1 | 2;
}

export const SETTINGS_SEARCH_LIMIT = 12;

/** The best tier one entry matches at, or null when it does not match. */
export function searchRank(entry: SettingsSearchEntry, query: string): 0 | 1 | 2 | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const title = entry.title.toLowerCase();
  if (title.startsWith(q)) return 0;
  if (title.includes(q)) return 1;
  const corpus = [entry.description, ...(entry.keywords ?? [])].join(" ").toLowerCase();
  if (corpus.includes(q)) return 2;
  return null;
}

/**
 * Ranked matches for a query, best tier first, registry order inside a tier,
 * capped so the results list never becomes a second settings page.
 */
export function rankSettingsSearch(
  query: string,
  entries: readonly SettingsSearchEntry[] = SETTINGS_SEARCH_ENTRIES,
  limit: number = SETTINGS_SEARCH_LIMIT,
): SettingsSearchHit[] {
  const hits: SettingsSearchHit[] = [];
  for (const entry of entries) {
    const rank = searchRank(entry, query);
    if (rank !== null) hits.push({ entry, rank });
  }
  // Array.prototype.sort is stable, so registry order survives equal ranks.
  hits.sort((a, b) => a.rank - b.rank);
  return hits.slice(0, Math.max(0, limit));
}

export function sectionFor(id: SettingsSectionId): SettingsSectionDef {
  return SETTINGS_SECTIONS.find((section) => section.id === id) ?? SETTINGS_SECTIONS[0];
}
