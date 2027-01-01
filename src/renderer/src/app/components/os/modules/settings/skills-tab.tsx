"use client";

/* ============================================================================
   SETTINGS · SKILLS — the installed procedure registry
   ----------------------------------------------------------------------------
   The skills the desktop backend actually reports: SKILL.md bundles from the
   shipped library and from this workspace's skills folder. Each row is one
   real bundle; opening it reads the exact file the agent loads through the
   skills IPC. Nothing here is a scoreboard: no install counts, no invented
   authors or versions, no badges the backend did not supply.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OsLoader } from "@/components/loaders";
import {
  ChevronRight,
  Download,
  Plus,
  RefreshCw,
  Search,
  SearchX,
  Trash2,
  Wrench,
  X,
} from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { SkillSummary } from "@shared/types";
import type { OsAgent, OsSkill } from "@/lib/types/selfimpulse";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  ConfirmDialog,
  GhostButton,
  InfoChip,
  PrimaryButton,
  SettingsSection,
  SettingRow,
  SettingValue,
  TextInput,
} from "./shared";
import { useOsBoot } from "@/lib/stores/os-boot-store";
import { toSkill } from "@/lib/api/os-bridge";

interface SkillDetailState {
  skill: OsSkill;
  loading: boolean;
  error: string | null;
  content: string | null;
  source: string | null;
  files: number | null;
}

/** One row from the Skill Hub registry (`skillsHubList`). */
interface HubSkill {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  source: string;
  modality: string;
}

function writeInstalledSkills(next: SkillSummary[]): void {
  useOsBoot.setState((s) => ({ data: { ...s.data, skills: next.map(toSkill) } }));
}

export function SkillsTab({ skills, agents = [] }: { skills: OsSkill[]; agents?: OsAgent[] }) {
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<SkillDetailState | null>(null);
  const detailRequest = useRef(0);
  /* the create form: writes a real SKILL.md through the skills bridge */
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState({ name: "", description: "", body: "" });
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  /* workspace import: discovers .agents/skills, .skills or skills in a folder */
  const [importingOpen, setImportingOpen] = useState(false);
  const [workspacePath, setWorkspacePath] = useState("");
  const [importing, setImporting] = useState(false);

  /* the Skill Hub catalog: real rows from skillsHubList */
  const [hubSkills, setHubSkills] = useState<HubSkill[] | null>(null);
  const [hubError, setHubError] = useState<string | null>(null);
  const [hubUnavailable, setHubUnavailable] = useState(false);
  const [hubQuery, setHubQuery] = useState("");
  const [hubCategory, setHubCategory] = useState("all");
  const [installingHubId, setInstallingHubId] = useState<string | null>(null);

  const loaded = useOsBoot((s) => !!s.loaded.skills);
  const bootError = useOsBoot((s) => s.error);

  /* Real declaration links: an agent's configured skill slugs. Empty when the
     backend reports no agents, and then nothing is claimed. */
  const declaredOn = useMemo(() => {
    const map = new Map<string, OsAgent[]>();
    for (const agent of agents) {
      for (const slug of agent.skills ?? []) {
        const bucket = map.get(slug);
        if (bucket) bucket.push(agent);
        else map.set(slug, [agent]);
      }
    }
    return map;
  }, [agents]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [skills, query]);

  const searching = query.trim().length > 0;

  const openSkill = async (skill: OsSkill) => {
    const request = ++detailRequest.current;
    setDetail({ skill, loading: true, error: null, content: null, source: null, files: null });
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (!api?.readSkill) {
      setDetail((prev) =>
        prev && prev.skill.id === skill.id
          ? { ...prev, loading: false, error: "The desktop bridge does not expose skill files." }
          : prev,
      );
      return;
    }
    try {
      const found = await api.readSkill(skill.id);
      if (detailRequest.current !== request) return;
      setDetail((prev) =>
        prev && prev.skill.id === skill.id
          ? {
              ...prev,
              loading: false,
              content: found?.content ?? null,
              source: found?.source ?? null,
              files: found?.files ?? null,
              error: found ? null : "That skill is no longer on disk.",
            }
          : prev,
      );
    } catch (err) {
      if (detailRequest.current !== request) return;
      setDetail((prev) =>
        prev && prev.skill.id === skill.id
          ? {
              ...prev,
              loading: false,
              error: err instanceof Error ? err.message : "could not read the skill file",
            }
          : prev,
      );
    }
  };

  const owners = detail ? declaredOn.get(detail.skill.slug) ?? [] : [];

  /* Creates a real SKILL.md through the skills bridge, then folds the
     bridge's own returned list back into the boot store. */
  const createSkill = async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    const name = draft.name.trim();
    const description = draft.description.trim();
    if (!api?.createSkill) {
      toast.error("Skills bridge unavailable", {
        description: "Skills are written by the desktop app.",
      });
      return;
    }
    if (!name || !description) return;
    setSaving(true);
    try {
      const next = await api.createSkill({ name, description, body: draft.body });
      useOsBoot.setState((s) => ({ data: { ...s.data, skills: next.map(toSkill) } }));
      toast.success("Skill created", { description: name });
      setDraft({ name: "", description: "", body: "" });
      setCreating(false);
    } catch (err) {
      toast.error("Could not create the skill", {
        description: err instanceof Error ? err.message : "the skills service refused it",
      });
    } finally {
      setSaving(false);
    }
  };

  const loadHub = useCallback(async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.skillsHubList !== "function") {
      setHubUnavailable(true);
      setHubSkills(null);
      return;
    }
    setHubUnavailable(false);
    setHubError(null);
    try {
      const rows = await api.skillsHubList();
      setHubSkills(Array.isArray(rows) ? (rows as HubSkill[]) : []);
    } catch (err) {
      setHubSkills(null);
      setHubError(err instanceof Error ? err.message : "the skill hub did not answer");
    }
  }, []);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  const removeInstalledSkill = async (skill: OsSkill) => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.removeSkill !== "function") {
      toast.error("Skills bridge unavailable", {
        description: "Skills are removed by the desktop app.",
      });
      return;
    }
    setRemovingId(skill.id);
    try {
      const next = await api.removeSkill(skill.id);
      if (Array.isArray(next)) writeInstalledSkills(next);
      toast.success("Skill removed", { description: skill.name });
    } catch (err) {
      toast.error("Could not remove the skill", {
        description: err instanceof Error ? err.message : "the skills service refused it",
      });
    } finally {
      setRemovingId(null);
    }
  };

  const importWorkspace = async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    const path = workspacePath.trim();
    if (!path) return;
    if (typeof api?.importWorkspaceSkills !== "function") {
      toast.error("Workspace import unavailable", {
        description: "Skills are imported by the desktop app.",
      });
      return;
    }
    setImporting(true);
    try {
      const result: unknown = await api.importWorkspaceSkills(path);
      const imported: number | null = typeof result === "number" ? result : null;
      if (Array.isArray(result)) {
        writeInstalledSkills(result as SkillSummary[]);
      } else {
        const refreshed = await api.listSkills?.();
        if (Array.isArray(refreshed)) writeInstalledSkills(refreshed);
      }
      toast.success(
        imported != null
          ? `Imported ${imported} workspace ${imported === 1 ? "skill" : "skills"}`
          : "Workspace skills imported",
        { description: path },
      );
      setWorkspacePath("");
      setImportingOpen(false);
    } catch (err) {
      toast.error("Could not import workspace skills", {
        description: err instanceof Error ? err.message : "the skills service refused the folder",
      });
    } finally {
      setImporting(false);
    }
  };

  const installHubSkill = async (skill: HubSkill) => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.skillsHubInstall !== "function") {
      toast.error("Skill hub unavailable", {
        description: "Hub skills are installed by the desktop app.",
      });
      return;
    }
    setInstallingHubId(skill.id);
    try {
      const next = await api.skillsHubInstall(skill.id);
      if (Array.isArray(next)) {
        writeInstalledSkills(next);
      } else {
        const refreshed = await api.listSkills?.();
        if (Array.isArray(refreshed)) writeInstalledSkills(refreshed);
      }
      toast.success("Skill installed", { description: skill.name });
    } catch (err) {
      toast.error("Could not install the hub skill", {
        description: err instanceof Error ? err.message : "the skill hub did not answer",
      });
    } finally {
      setInstallingHubId(null);
    }
  };

  const installedNames = useMemo(
    () => new Set(skills.map((s) => s.name.trim().toLowerCase())),
    [skills],
  );

  const hubCategories = useMemo(() => {
    const set = new Set<string>();
    for (const skill of hubSkills ?? []) {
      if (skill.category.trim()) set.add(skill.category.trim().toLowerCase());
    }
    return [...set].sort();
  }, [hubSkills]);

  const hubFiltered = useMemo(() => {
    const rows = hubSkills ?? [];
    const q = hubQuery.trim().toLowerCase();
    return rows.filter((skill) => {
      if (hubCategory !== "all" && skill.category.trim().toLowerCase() !== hubCategory) return false;
      if (!q) return true;
      const haystack = `${skill.name} ${skill.description} ${skill.category} ${skill.tags.join(" ")}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [hubSkills, hubQuery, hubCategory]);

  return (
    <div className="space-y-5">
      {/* ——— toolbar: search over the registry, plus the real create door ——— */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.7}
            aria-hidden
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder="Search skills"
            aria-label="Search skills"
            className={cn(
              "h-8 w-44 rounded-lg border border-border bg-secondary/50 pl-8 pr-7 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground",
              "focus:border-ring/40 focus:outline-none sm:w-56",
            )}
          />
          {searching && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-[background-color,color,transform] duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <X className="size-3" strokeWidth={1.8} aria-hidden />
            </button>
          )}
        </div>
        <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {filtered.length} of {skills.length}
        </span>
        <GhostButton
          icon={Download}
          className="ml-auto"
          onClick={() => setImportingOpen((open) => !open)}
          aria-expanded={importingOpen}
        >
          Import workspace
        </GhostButton>
        <PrimaryButton
          icon={Plus}
          onClick={() => setCreating((open) => !open)}
          aria-expanded={creating}
        >
          New skill
        </PrimaryButton>
      </div>

      {importingOpen && (
        <div className="rounded-xl border border-border bg-card/50 p-3.5" aria-label="Import workspace skills">
          <p className="text-[length:var(--t-13)] font-medium text-foreground">Import from workspace</p>
          <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            Reads SKILL.md folders from .agents/skills, .skills or skills inside this folder and adds
            the ones that are not installed yet.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <TextInput
              aria-label="Workspace folder path"
              value={workspacePath}
              onChange={(event) => setWorkspacePath(event.target.value)}
              placeholder="Absolute path to a workspace folder"
              disabled={importing}
              className="min-w-0 flex-1"
            />
            <GhostButton
              disabled={importing}
              onClick={() => {
                setImportingOpen(false);
                setWorkspacePath("");
              }}
            >
              Cancel
            </GhostButton>
            <PrimaryButton
              icon={Download}
              disabled={importing || !workspacePath.trim()}
              spinning={importing}
              onClick={() => void importWorkspace()}
            >
              {importing ? "Importing…" : "Import skills"}
            </PrimaryButton>
          </div>
        </div>
      )}

      {creating && (
        <div className="rounded-xl border border-border bg-card/50 p-3.5" aria-label="New skill">
          <p className="text-[length:var(--t-13)] font-medium text-foreground">New skill</p>
          <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            Writes a SKILL.md into this workspace's skills folder. The library lists it
            immediately; verification runs before it is saved.
          </p>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            <TextInput
              aria-label="Skill name"
              value={draft.name}
              onChange={(event) => setDraft((d) => ({ ...d, name: event.target.value }))}
              placeholder="Name, e.g. Release checklist"
              disabled={saving}
            />
            <TextInput
              aria-label="Skill description"
              value={draft.description}
              onChange={(event) => setDraft((d) => ({ ...d, description: event.target.value }))}
              placeholder="When should the agent use it?"
              disabled={saving}
            />
            <textarea
              aria-label="Skill body"
              rows={4}
              value={draft.body}
              onChange={(event) => setDraft((d) => ({ ...d, body: event.target.value }))}
              placeholder="The procedure the agent follows, step by step…"
              disabled={saving}
              className="w-full resize-y rounded-lg border border-border bg-secondary/50 px-3.5 py-2 text-[length:var(--t-13)] leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none disabled:opacity-60 sm:col-span-2"
            />
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <GhostButton
              disabled={saving}
              onClick={() => {
                setCreating(false);
                setDraft({ name: "", description: "", body: "" });
              }}
            >
              Cancel
            </GhostButton>
            <PrimaryButton
              icon={Plus}
              disabled={saving || !draft.name.trim() || !draft.description.trim()}
              spinning={saving}
              onClick={() => void createSkill()}
            >
              {saving ? "Creating…" : "Create skill"}
            </PrimaryButton>
          </div>
        </div>
      )}

      {bootError && (
        <p className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          Could not read skills: {bootError}
        </p>
      )}

      {/* ——— the Skill Hub catalog: discovery, install, and installed state ——— */}
      <section
        aria-label="Skill hub"
        className="rounded-xl border border-border/50 bg-card/40 p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
              Skill hub
            </h3>
            <p className="mt-1 max-w-xl text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              Browse the built-in skill registry and install a procedure into your skills folder.
              Installed skills are marked and stay in sync with the list below.
            </p>
          </div>
          {!hubUnavailable && (
            <GhostButton
              icon={RefreshCw}
              className="h-7 px-2 text-[length:var(--t-12)]"
              disabled={hubSkills === null && !hubError}
              onClick={() => void loadHub()}
            >
              Refresh hub
            </GhostButton>
          )}
        </div>

        {hubUnavailable ? (
          <p className="mt-3 rounded-lg border border-border/60 bg-secondary/40 px-3 py-2 text-[length:var(--t-12)] text-muted-foreground">
            The skill hub is not available in this build.
          </p>
        ) : hubError ? (
          <div
            role="alert"
            className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2"
          >
            <span className="min-w-0 flex-1 text-[length:var(--t-12)] text-destructive">
              Could not read the skill hub: {hubError}
            </span>
            <GhostButton
              className="h-7 px-2 text-[length:var(--t-12)]"
              onClick={() => void loadHub()}
            >
              Retry
            </GhostButton>
          </div>
        ) : hubSkills === null ? (
          <div className="mt-4 flex items-center justify-center rounded-lg border border-border/50 bg-card/40 py-10">
            <OsLoader label="Reading the skill hub" />
          </div>
        ) : (
          <>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                  strokeWidth={1.7}
                  aria-hidden
                />
                <input
                  type="search"
                  value={hubQuery}
                  onChange={(event) => setHubQuery(event.target.value)}
                  onKeyDown={(event) => event.key === "Escape" && setHubQuery("")}
                  placeholder="Search the hub"
                  aria-label="Search the skill hub"
                  className="h-8 w-52 rounded-lg border border-border bg-secondary/50 pl-8 pr-3 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none sm:w-64"
                />
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Hub categories">
                <button
                  type="button"
                  aria-pressed={hubCategory === "all"}
                  onClick={() => setHubCategory("all")}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[length:var(--t-11)] transition duration-150 ease-out focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                    hubCategory === "all"
                      ? "border-ring/30 bg-ring/10 font-medium text-foreground"
                      : "border-border/70 bg-secondary/40 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  All
                </button>
                {hubCategories.map((category) => (
                  <button
                    key={category}
                    type="button"
                    aria-pressed={hubCategory === category}
                    onClick={() => setHubCategory(category)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-[length:var(--t-11)] capitalize transition duration-150 ease-out focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                      hubCategory === category
                        ? "border-ring/30 bg-ring/10 font-medium text-foreground"
                        : "border-border/70 bg-secondary/40 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                    )}
                  >
                    {category}
                  </button>
                ))}
              </div>
              <span className="ml-auto text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                {hubFiltered.length} of {hubSkills.length}
              </span>
            </div>

            {hubSkills.length === 0 ? (
              <div className="mt-3 rounded-lg border border-border/50 bg-card/40">
                <EmptyState
                  icon={Wrench}
                  title="No hub skills reported"
                  description="The built-in skill registry returned no procedures on this build."
                />
              </div>
            ) : hubFiltered.length === 0 ? (
              <div className="mt-3 rounded-lg border border-border/50 bg-card/40">
                <EmptyState
                  icon={SearchX}
                  title="No hub skills match"
                  description="Try a different word or category, or clear the hub search."
                  actionLabel="Clear hub search"
                  onAction={() => {
                    setHubQuery("");
                    setHubCategory("all");
                  }}
                />
              </div>
            ) : (
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {hubFiltered.map((skill) => {
                  const installed = installedNames.has(skill.name.trim().toLowerCase());
                  const busy = installingHubId === skill.id;
                  return (
                    <li
                      key={skill.id}
                      className="flex items-start gap-3 rounded-lg border border-border/60 bg-card/60 p-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                            {skill.name}
                          </p>
                          {skill.category && <InfoChip>{skill.category}</InfoChip>}
                        </div>
                        <p
                          className="mt-0.5 line-clamp-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground"
                          title={skill.description}
                        >
                          {skill.description || "No description reported"}
                        </p>
                        {skill.tags.length > 0 && (
                          <p className="mt-1 truncate text-[length:var(--t-11)] text-muted-foreground">
                            {skill.tags.slice(0, 4).join(" · ")}
                          </p>
                        )}
                      </div>
                      {installed ? (
                        <span className="inline-flex shrink-0 items-center gap-1 self-center rounded-full border border-success/25 bg-success/10 px-2 py-1 text-[length:var(--t-11)] font-medium text-success">
                          <span aria-hidden className="size-1.5 rounded-full bg-success" />
                          Installed
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`Install ${skill.name}`}
                          onClick={() => void installHubSkill(skill)}
                          className="inline-flex shrink-0 items-center gap-1 self-center rounded-lg border border-border/80 bg-secondary/60 px-2.5 py-1.5 text-[length:var(--t-12)] font-medium text-foreground transition duration-150 ease-out hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95] disabled:cursor-wait disabled:opacity-70"
                        >
                          <Plus className="size-3.5" strokeWidth={2.2} aria-hidden />
                          {busy ? "Installing…" : "Install"}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>

      {/* ——— the registry, or the honest state behind it ——— */}
      {!loaded ? (
        <div className="flex items-center justify-center rounded-xl border border-border/50 bg-card/50 py-16">
          <OsLoader label="Reading installed skills" />
        </div>
      ) : skills.length === 0 ? (
        <div className="rounded-xl border border-border/50 bg-card/50">
          <EmptyState
            icon={Wrench}
            title="No skills installed"
            description="Skills are SKILL.md procedures in the bundled library or in this workspace's skills folder. Add one there and it appears here."
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-border/50 bg-card/50">
          <EmptyState
            icon={SearchX}
            title="No skills match"
            description="Try part of the slug or the description, or clear the search."
            actionLabel="Clear search"
            onAction={() => setQuery("")}
          />
        </div>
      ) : (
        <SettingsSection label="Installed skills" hint={`${filtered.length} shown`}>
          {filtered.map((skill) => (
            <SettingRow
              key={skill.id}
              icon={Wrench}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-mono text-[length:var(--t-12)] font-medium">
                    {skill.name}
                  </span>
                  {skill.official && <InfoChip>bundled</InfoChip>}
                </span>
              }
              description={<span className="line-clamp-1" title={skill.description}>{skill.description}</span>}
              control={
                <>
                  <SettingValue>{timeAgo(skill.updatedAt)}</SettingValue>
                  <button
                    type="button"
                    onClick={() => void openSkill(skill)}
                    aria-label={`Open ${skill.name}`}
                    className="flex size-7 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-[background-color,color,transform] duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  >
                    <ChevronRight className="size-3.5" strokeWidth={1.8} aria-hidden />
                  </button>
                  {!skill.official && (
                    <ConfirmDialog
                      trigger={
                        <button
                          type="button"
                          disabled={removingId === skill.id}
                          aria-label={`Remove ${skill.name}`}
                          title="Remove skill"
                          className="flex size-7 items-center justify-center rounded-[var(--shape-control)] text-destructive/80 transition-[background-color,color,transform] duration-200 ease-out hover:bg-destructive/10 hover:text-destructive active:scale-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-50"
                        >
                          <Trash2 className="size-3.5" strokeWidth={1.8} aria-hidden />
                        </button>
                      }
                      title={`Remove ${skill.name}?`}
                      description="The SKILL.md bundle is deleted from this workspace's skills folder. Bundled skills are never touched."
                      confirmLabel="Remove skill"
                      onConfirm={() => void removeInstalledSkill(skill)}
                    />
                  )}
                </>
              }
            />
          ))}
        </SettingsSection>
      )}

      {/* ——— the reader: the real SKILL.md, straight from the skills IPC ——— */}
      <Dialog open={detail != null} onOpenChange={(open) => !open && setDetail(null)}>
        <DialogContent className="max-w-2xl rounded-xl">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2 text-[length:var(--t-14)]">
              <span className="font-mono text-[length:var(--t-13)]">{detail?.skill.name ?? ""}</span>
              {detail?.source && <InfoChip>{detail.source}</InfoChip>}
              {detail?.files != null && <InfoChip>{detail.files} files</InfoChip>}
            </DialogTitle>
            <DialogDescription className="text-[length:var(--t-13)] leading-relaxed">
              {detail?.skill.description}
            </DialogDescription>
          </DialogHeader>

          {owners.length > 0 && (
            <p className="text-[length:var(--t-11)] text-muted-foreground">
              Declared on{" "}
              {owners.map((agent) => (
                <span key={agent.id} className="mr-1 font-mono text-foreground/80">
                  {agent.name}
                </span>
              ))}
            </p>
          )}

          {detail?.loading ? (
            <div className="flex items-center justify-center rounded-lg border border-border bg-secondary/40 py-16">
              <OsLoader label="Reading SKILL.md" />
            </div>
          ) : detail?.error ? (
            <p className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
              {detail.error}
            </p>
          ) : (
            <pre className="scrollbar-minimal max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-secondary/40 p-3 font-mono text-[length:var(--t-12)] leading-relaxed text-foreground/90">
              {detail?.content ?? ""}
            </pre>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
