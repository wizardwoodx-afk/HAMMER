"use client";

import { useState } from "react";
import { ChevronDown, Plug, Sparkles, Unplug } from '@/components/ui/icons';
import { cn } from "@/lib/utils";
import { McpCatalogBrowser } from "./mcp-catalog-browser";

/* ============================================================================
   SESSION INSPECTOR — MCPs & skills view
   ----------------------------------------------------------------------------
   The plugboard: MCP servers the session can reach and the skills the agents
   carry, stacked as two labelled groups (no second tab bar inside a section
   that already exists to remove one). Each MCP card carries its meta chips and
   its backend-reported status dot; each skill is a light roster chip.
   ========================================================================= */

export interface SkillEntry {
  id: string;
  name: string;
  kind: "mcp" | "skill";
  detail: string;
  /** e.g. "6 tools" for MCP, "agent: Atlas" for a skill */
  meta: string;
  /** workspace-enabled flag — skills that are not enabled (or are only
      bundled library samples, see isBundledLibrarySkill) never render
      as active entries in this view */
  enabled: boolean;
}

/* ——— group header — micro-caps label on the left, count on the right ——— */
function GroupHeader({ label, count }: { label: string; count: number }) {
  return (
    <div className="flex items-baseline justify-between px-1">
      <span className="text-micro text-muted-foreground">{label}</span>
      <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
        {count}
      </span>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   One MCP card — server glyph, name, two-line detail, a meta row
   of mono chips, and the backend-reported status dot (success
   when enabled, muted when not).
   ———————————————————————————————————————————————————————— */
function McpCard({ entry, index }: { entry: SkillEntry; index: number }) {
  /* meta chips — the rail may pass a single string ("6 tools") or a
     "·"-separated rundown ("6 tools · used by 2 agents"); either way
     each chip renders mono micro in its own pill */
  const chips = entry.meta
    .split("·")
    .map((chip) => chip.trim())
    .filter(Boolean);

  return (
    <article
      className="si-depth-card animate-fade-in rounded-xl border border-border bg-card p-2.5 transition-colors duration-200"
      style={{ animationDelay: `${index * 60}ms` }}
    >
      <div className="flex items-start gap-2.5">
        {/* server glyph */}
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/60 text-muted-foreground">
          <Plug className="size-3.5" strokeWidth={1.7} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[length:var(--t-13)] font-medium leading-tight text-foreground">
            {entry.name}
          </p>
          <p className="mt-0.5 line-clamp-2 text-[length:var(--t-11)] leading-snug text-muted-foreground">
            {entry.detail}
          </p>
        </div>
      </div>
      {/* meta row — chips on the left, the status dot on the right */}
      <div className="mt-2 flex items-center gap-1.5">
        {chips.map((chip) => (
          <span
            key={chip}
            className="rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground"
          >
            {chip}
          </span>
        ))}
        <span
          className="ml-auto flex items-center"
          aria-label={entry.meta || (entry.enabled ? "Enabled" : "Disabled")}
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              entry.enabled ? "bg-success" : "bg-muted-foreground/50",
            )}
          />
        </span>
      </div>
    </article>
  );
}

/* ————————————————————————————————————————————————————————
   One skill chip — a wrapping pill with a Sparkles glyph, the skill
   name, and its meta in mono micro. Skills are lighter than servers:
   no card chrome, just the roster.
   ———————————————————————————————————————————————————————— */
function SkillChip({ entry, index }: { entry: SkillEntry; index: number }) {
  return (
    <li className="animate-fade-in" style={{ animationDelay: `${index * 60}ms` }}>
      <span className="inline-flex max-w-full cursor-default items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-2.5 py-1 transition-colors duration-150 hover:bg-accent/40">
        <Sparkles className="size-3 shrink-0 text-warning" strokeWidth={1.8} aria-hidden />
        <span className="truncate text-[length:var(--t-12)] font-medium text-foreground">
          {entry.name}
        </span>
        {entry.meta && (
          <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
            {entry.meta}
          </span>
        )}
      </span>
    </li>
  );
}

/* ————————————————————————————————————————————————————————
   Which skills are actually enabled here — the data source has no
   enabled flag for skills: the bridge maps backend skills onto OsSkill
   with official = (source === "bundled") and no installed/enabled
   signal, and the rail encodes a bundled skill with no owning agent as
   meta "bundled" (local/installed skills arrive with an owner agent or
   an empty meta). A bare "bundled" meta therefore marks a library
   sample shipped with the app, not a skill this workspace enabled —
   those skills must not render as if active.
   ———————————————————————————————————————————————————————— */
function isBundledLibrarySkill(entry: SkillEntry): boolean {
  return entry.meta.trim().toLowerCase() === "bundled";
}

/* ————————————————————————————————————————————————————————
   The bundled library — collapsed, count only in the header. The
   samples ship with the app and are not enabled for this workspace,
   so they are not listed as active skills; expanding the disclosure
   names them in a muted, dashed style that cannot read as enabled.
   ———————————————————————————————————————————————————————— */
function BundledLibrary({ entries }: { entries: SkillEntry[] }) {
  const [open, setOpen] = useState(false);
  if (entries.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between rounded-[var(--shape-control)] px-1 py-0.5 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground/25"
      >
        <span className="text-micro text-muted-foreground">Bundled library</span>
        <span className="flex items-center gap-1 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {entries.length}
          <ChevronDown
            className={cn("size-3.5 transition-transform duration-150", open && "rotate-180")}
            strokeWidth={1.8}
            aria-hidden
          />
        </span>
      </button>
      {open && (
        <div className="animate-fade-in flex flex-col gap-1.5 px-1">
          <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            Ships with the app — not enabled for this workspace.
          </p>
          <ul className="flex flex-wrap gap-1.5" aria-label="Bundled library skills (not enabled)">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-[var(--shape-control)] border border-dashed border-border px-2.5 py-1 text-muted-foreground"
              >
                <Sparkles className="size-3 shrink-0 opacity-60" strokeWidth={1.8} aria-hidden />
                <span className="truncate text-[length:var(--t-12)]">{entry.name}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   No enabled skills — the honest empty state for the skills group,
   shown even when the bundled library (below) is non-empty.
   ———————————————————————————————————————————————————————— */
function EmptySkills() {
  return (
    <p className="rounded-lg border border-dashed border-border/70 px-2.5 py-2 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
      No skills enabled — enable one to extend the agent.
    </p>
  );
}

/* ————————————————————————————————————————————————————————
   The empty plugboard — same quiet grammar as the other sections.
   ———————————————————————————————————————————————————————— */
function EmptyPlugboard() {
  return (
    <div className="animate-fade-in flex flex-col items-center justify-center gap-2.5 px-6 py-6 text-center">
      <span className="flex size-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
        <Unplug className="size-3.5" strokeWidth={1.5} aria-hidden />
      </span>
      <div className="space-y-0.5">
        <p className="text-[length:var(--t-12)] font-medium text-foreground">
          No MCP servers or skills
        </p>
        <p className="text-[length:var(--t-11)] text-muted-foreground">
          Connectors and skills this session can reach appear here
        </p>
      </div>
    </div>
  );
}

export function McpSkillsView({
  entries,
  onInstalled,
}: {
  entries: SkillEntry[];
  onInstalled?: () => void;
}) {
  const mcps = entries.filter((e) => e.kind === "mcp");
  const skills = entries.filter((e) => e.kind === "skill");
  /* active = enabled here and not a bundled library sample. Everything
     else (disabled, or bundled-only) folds into the collapsed bundled
     library count instead of rendering as an active skill chip. */
  const activeSkills = skills.filter((e) => e.enabled && !isBundledLibrarySkill(e));
  const bundledSkills = skills.filter((e) => !e.enabled || isBundledLibrarySkill(e));

  return (
    <div className="flex flex-col gap-4 p-3">
      {entries.length === 0 ? (
        <EmptyPlugboard />
      ) : (
        <>
          {mcps.length > 0 && (
            <section className="flex flex-col gap-1.5" aria-label="MCP servers">
              <GroupHeader label="MCP servers" count={mcps.length} />
              <div className="space-y-2">
                {mcps.map((entry, i) => (
                  <McpCard key={entry.id} entry={entry} index={i} />
                ))}
              </div>
            </section>
          )}

          {skills.length > 0 && (
            <section className="flex flex-col gap-1.5" aria-label="Skills">
              <GroupHeader label="Skills" count={activeSkills.length} />
              {activeSkills.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5">
                  {activeSkills.map((entry, i) => (
                    <SkillChip key={entry.id} entry={entry} index={i} />
                  ))}
                </ul>
              ) : (
                <EmptySkills />
              )}
              <BundledLibrary entries={bundledSkills} />
            </section>
          )}
        </>
      )}

      {/* ——— the catalog — the marketplace shelf behind the plugboard ——— */}
      <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
        <p className="text-micro px-1 text-muted-foreground">Catalog</p>
        <McpCatalogBrowser onInstalled={onInstalled} />
      </div>
    </div>
  );
}
