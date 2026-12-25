/* ============================================================================
   EXTENSIONS — pure model
   ----------------------------------------------------------------------------
   Every row the Extensions page shows, normalized from the real bridges:

     · Plugins    marketplaceCatalog() — the main process's own rows
                  (slug/name/description/tagline/category/creatorName/
                  version/installed/installedAt, plus apps[].server.auth).
                  `installed` is the catalog's own flag; a plugin whose apps
                  declare auth entries needs credentials before it can be
                  added, and no renderer surface collects them today.
     · Skills     listSkills() SkillSummary[] — present in the list means
                  available to load (installed). Ranked bundled first, the
                  same ordering the settings Extensions tab uses.
     · Connectors boot toolkits (OsConnector, from connectorsState) merged
                  with the MCP servers saved in settings
                  (getSettings().mcpServers), live status from listMcp()
                  where the bridge answers.

   Nothing here invents catalog copy: categories, featured flags, verified
   chips and dates all come from fields the sources actually carry. When a
   source carries no featured flag (marketplace rows, boot toolkits), the
   featured set is honestly empty. The one featured set the data does mark
   is the bundled skill library (source === "bundled").
   ============================================================================ */

import type { McpServerConfig, McpServerStatus, SkillSummary } from "@shared/types";
import type { OsConnector } from "@/lib/types/selfimpulse";

export type ExtKind = "plugins" | "skills" | "connectors";

/** What the card's right-hand action does — rendered honestly by the UI. */
export type ExtAction =
  | { type: "installed" }
  | { type: "install"; slug: string }
  | { type: "auth" }
  | { type: "open-connector"; id: string }
  | { type: "manage-mcp" }
  | { type: "status" };

export interface ExtItem {
  id: string;
  kind: ExtKind;
  name: string;
  description: string;
  /** Humanized category label for the chip row, or null when the source
      carries no category at all. */
  categoryLabel: string | null;
  /** 1–2 character tile glyph derived from the name. */
  glyph: string;
  /** Small source chip next to the name (creator, transport, vaulted…). */
  badge: string | null;
  /** Only ever true when the source row itself says verified/official. */
  verified: boolean;
  /** Only ever true when the source marks the row featured/bundled. */
  featured: boolean;
  /** ISO date the source reports (installedAt / updatedAt), when present. */
  date: string | null;
  /** Part of "My extensions" — installed / connected / configured by the user. */
  mine: boolean;
  action: ExtAction;
  /** Honest state text for chip-style actions ("Installed", "Connected"…). */
  statusLabel: string | null;
}

/** The chip row's special (non-category) filters, in display order. */
export type ExtChip = "new" | "featured" | "all" | string;

export interface ExtCategory {
  label: string;
  count: number;
}

/* ————————————————————————————————————————————————————————
   Small pure helpers
   ———————————————————————————————————————————————————————— */

const CATEGORY_SPECIAL: Record<string, string> = {
  crm: "CRM",
  http: "HTTP",
  sse: "SSE",
  stdio: "Stdio",
};

/** "data-analytics" → "Data Analytics"; "crm" → "CRM". */
export function humanizeCategory(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!clean) return "";
  const special = CATEGORY_SPECIAL[clean];
  if (special) return special;
  return clean
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => CATEGORY_SPECIAL[word] ?? word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function glyphOf(name: string): string {
  const clean = name.trim();
  return (clean.charAt(0) || "?").toUpperCase();
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/* ————————————————————————————————————————————————————————
   Plugins ← marketplaceCatalog() unknown rows
   ———————————————————————————————————————————————————————— */

/** True when any app on the plugin declares an authorization requirement. */
function pluginRequiresAuth(rec: Record<string, unknown>): boolean {
  const apps = rec.apps;
  if (!Array.isArray(apps)) return false;
  for (const app of apps) {
    if (!app || typeof app !== "object") continue;
    const server = (app as Record<string, unknown>).server;
    if (!server || typeof server !== "object") continue;
    const auth = (server as Record<string, unknown>).auth;
    if (Array.isArray(auth) && auth.length > 0) return true;
  }
  return false;
}

export function normalizePlugins(catalog: unknown[]): ExtItem[] {
  const out: ExtItem[] = [];
  for (const entry of catalog) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const slug = str(rec.slug).trim();
    const name = str(rec.name).trim() || slug || "Plugin";
    const id = slug || name;
    const installed = rec.installed === true;
    const requiresAuth = !installed && pluginRequiresAuth(rec);
    const category = str(rec.category).trim();
    const creator = str(rec.creatorName).trim();
    out.push({
      id: `plugin:${id}`,
      kind: "plugins",
      name,
      description: str(rec.description).trim() || str(rec.tagline).trim(),
      categoryLabel: category ? humanizeCategory(category) : null,
      glyph: glyphOf(name),
      badge: creator && creator !== name ? creator : null,
      verified: rec.verified === true || rec.official === true,
      featured: rec.featured === true,
      date: typeof rec.installedAt === "string" && rec.installedAt ? rec.installedAt : null,
      mine: installed,
      action: installed
        ? { type: "installed" }
        : requiresAuth
          ? { type: "auth" }
          : { type: "install", slug: id },
      statusLabel: installed ? "Installed" : requiresAuth ? "Authorization needed" : null,
    });
  }
  return out;
}

/* ————————————————————————————————————————————————————————
   Skills ← listSkills() SkillSummary[]
   ———————————————————————————————————————————————————————— */

function skillRank(skill: SkillSummary): number {
  return skill.source === "bundled"
    ? skill.id.startsWith("si-")
      ? 1
      : 0
    : skill.source === "local"
      ? 2
      : 3;
}

export function skillSourceLabel(skill: SkillSummary): string {
  return skill.source === "bundled"
    ? "Built-in"
    : skill.source === "local"
      ? "Yours"
      : "Installed";
}

export function normalizeSkills(skills: SkillSummary[]): ExtItem[] {
  return [...skills]
    .sort((a, b) => skillRank(a) - skillRank(b) || a.name.localeCompare(b.name))
    .map((skill) => ({
      id: `skill:${skill.id}`,
      kind: "skills" as const,
      name: skill.name || skill.id,
      description: skill.description ?? "",
      categoryLabel: skillSourceLabel(skill),
      glyph: glyphOf(skill.name || skill.id),
      badge: null,
      verified: false,
      /* The bundled library is the featured set the data actually marks. */
      featured: skill.source === "bundled",
      date: skill.updatedAt ?? null,
      mine: true,
      action: { type: "installed" } as ExtAction,
      statusLabel: "Installed",
    }));
}

/* ————————————————————————————————————————————————————————
   Connectors ← boot toolkits + settings MCP servers
   ———————————————————————————————————————————————————————— */

function mcpStatusLabel(
  server: McpServerConfig,
  statuses: ReadonlyMap<string, McpServerStatus>,
): string {
  const live = statuses.get(server.id);
  if (live?.status === "ready") return "Connected";
  if (live?.status === "error") return "Error";
  if (live?.status === "starting") return "Starting";
  if (live?.status === "stopped") return server.enabled ? "Disconnected" : "Paused";
  return server.enabled ? "Enabled" : "Paused";
}

export function normalizeConnectors(
  boot: OsConnector[],
  mcpServers: McpServerConfig[],
  mcpStatuses: ReadonlyMap<string, McpServerStatus>,
): ExtItem[] {
  const toolkits: ExtItem[] = boot.map((connector) => {
    const connected = connector.status === "connected";
    const error = connector.status === "error";
    return {
      id: `connector:${connector.id}`,
      kind: "connectors" as const,
      name: connector.name,
      description: connector.description ?? "",
      categoryLabel: humanizeCategory(connector.category),
      glyph: connector.glyph?.trim() ? connector.glyph.trim().charAt(0).toUpperCase() : glyphOf(connector.name),
      badge: connector.vaulted ? "Vaulted" : null,
      verified: false,
      featured: false,
      date: connector.connectedAt ?? null,
      mine: connected || error,
      action: connected
        ? ({ type: "installed" } as ExtAction)
        : error
          ? ({ type: "status" } as ExtAction)
          : ({ type: "open-connector", id: connector.id } as ExtAction),
      statusLabel: connected
        ? "Connected"
        : error
          ? "Error"
          : connector.status === "available"
            ? "Available"
            : "Not connected",
    };
  });

  const mcps: ExtItem[] = mcpServers.map((server) => {
    const remote = server.transport === "http" || server.transport === "sse";
    const commandLine = remote
      ? (server.url ?? "no URL")
      : [server.command, ...server.args].filter(Boolean).join(" ");
    const label = mcpStatusLabel(server, mcpStatuses);
    return {
      id: `mcp:${server.id}`,
      kind: "connectors" as const,
      name: server.name || server.id,
      description: commandLine,
      categoryLabel: humanizeCategory(server.transport ?? "stdio"),
      glyph: glyphOf(server.name || server.id),
      badge: server.preset ?? server.source ?? null,
      verified: false,
      featured: false,
      date: null,
      mine: true,
      action: { type: "manage-mcp" } as ExtAction,
      statusLabel: label,
    };
  });

  return [...toolkits, ...mcps];
}

/* ————————————————————————————————————————————————————————
   Derivation: categories, filtering, sections, counts
   ———————————————————————————————————————————————————————— */

/** Category chips that exist in the data, most-populated first. */
export function deriveCategories(items: ExtItem[]): ExtCategory[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.categoryLabel) continue;
    counts.set(item.categoryLabel, (counts.get(item.categoryLabel) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Search + chip filter over one tab's items. Pure; order preserved. */
export function filterItems(items: ExtItem[], query: string, chip: ExtChip): ExtItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (chip === "featured" && !item.featured) return false;
    if (chip !== "new" && chip !== "featured" && chip !== "all" && item.categoryLabel !== chip) {
      return false;
    }
    if (!q) return true;
    const haystack = `${item.name} ${item.description} ${item.categoryLabel ?? ""} ${item.badge ?? ""}`.toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * The two discovery sections. "New & noteworthy" leads with the most
 * recently dated rows (the catalog's own order breaks ties, which for
 * plugins is the main process's catalog order); "Featured" carries only
 * rows the source itself marks featured, minus rows already shown above.
 */
export function sectionize(items: ExtItem[]): { noteworthy: ExtItem[]; featured: ExtItem[] } {
  const dated = items
    .map((item, index) => ({ item, index, time: item.date ? Date.parse(item.date) : NaN }))
    .sort((a, b) => {
      const aDated = Number.isFinite(a.time);
      const bDated = Number.isFinite(b.time);
      if (aDated && bDated) return b.time - a.time || a.index - b.index;
      if (aDated) return -1;
      if (bDated) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
  const noteworthy = dated.slice(0, 6);
  const shown = new Set(noteworthy.map((item) => item.id));
  const featured = items.filter((item) => item.featured && !shown.has(item.id));
  return { noteworthy, featured };
}

/** "My extensions" count for one tab: rows the user actually has. */
export function mineCount(items: ExtItem[]): number {
  return items.filter((item) => item.mine).length;
}

/** Recently installed rail list: dated rows, newest first. */
export function recentInstalled(items: ExtItem[], limit = 5): ExtItem[] {
  return items
    .filter((item) => item.date !== null && Number.isFinite(Date.parse(item.date)))
    .sort((a, b) => Date.parse(b.date as string) - Date.parse(a.date as string))
    .slice(0, limit);
}

const FALLBACK_SUBTITLE: Record<ExtKind, string> = {
  plugins: "Read live from the marketplace catalog",
  skills: "Read live from the skill library",
  connectors: "Read live from the connector registry and saved MCP servers",
};

/**
 * Hero subtitle in the reference's shape — "With Productivity, Design…" —
 * built only from category labels the data carries.
 */
export function discoverySubtitle(kind: ExtKind, items: ExtItem[]): string {
  const categories = deriveCategories(items).map((c) => c.label);
  if (categories.length === 0) return FALLBACK_SUBTITLE[kind];
  const lead = categories.slice(0, 3).join(", ");
  const extra = categories.length - 3;
  return extra > 0 ? `With ${lead} +${extra} more` : `With ${lead}`;
}
