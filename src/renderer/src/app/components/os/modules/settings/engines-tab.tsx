"use client";

/* ============================================================================
   SETTINGS · ENGINES — the two operating engines
   ----------------------------------------------------------------------------
   Home (personal) and Work (work) as the backend defines them:
   role, model policy, hidden settings, and the effective tool surface per
   engine.
   Everything is read from the main process (`engines.*` on the bridge); this
   tab never decides policy, it only shows what the engine answered and lets
   the operator probe a model choice against the policy.
   ========================================================================= */

import { useRef, useState } from "react";
import { ChevronDown, Cpu, Layers, Lock, ShieldCheck } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { useEnginePolicy, useEngines } from "@/lib/engines";
import type { EngineEffectiveToolsView, EngineId, EngineSummaryView } from "@/lib/engines";

import {
  SCOPE_GROUPS,
  canShare,
  effectiveScope,
  type ScopeChoice,
  type ScopeGroupId,
} from "@shared/engines/scope";
import { engineDisplayName } from "@shared/engines";
import {
  ENGINE_SCOPE_STORAGE_KEY,
  useSelfImpulse,
  type EngineScopePrefs,
} from "@/lib/stores/os-store";
import {
  FieldLabel,
  GhostButton,
  InfoChip,
  PrimaryButton,
  SettingsSection,
  SettingRow,
  StatusPill,
  TabIntro,
  TextInput,
} from "./shared";

const ACTION_TONE: Record<string, "neutral" | "success" | "warning" | "danger"> = {
  read: "success",
  local_reversible: "neutral",
  stageable: "warning",
  irreversible: "danger",
};

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

/* — one engine card: identity, model policy, then the two probes — */
export function EngineCard({ engine }: { engine: EngineSummaryView }) {
  const { checkModel } = useEnginePolicy();
  const [tools, setTools] = useState<EngineEffectiveToolsView | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolsError, setToolsError] = useState<string | null>(null);
  const [model, setModel] = useState("");
  const [cloud, setCloud] = useState(false);
  const [freeTier, setFreeTier] = useState(false);
  const [verdict, setVerdict] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadTools = async () => {
    const next = !toolsOpen;
    setToolsOpen(next);
    if (!next || tools) return;
    const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
    if (!api?.engines?.effectiveTools) {
      setToolsError("The desktop bridge does not expose the tool surface.");
      return;
    }
    try {
      setTools(await api.engines.effectiveTools({ engineId: engine.id }));
      setToolsError(null);
    } catch (error) {
      setToolsError(error instanceof Error ? error.message : "the engine did not answer");
    }
  };

  const runCheck = async () => {
    setBusy(true);
    try {
      const result = await checkModel(
        engine.id,
        model.trim() || null,
        model.trim() ? { id: model.trim(), cloud, freeTier } : undefined,
      );
      setVerdict(
        result.ok
          ? {
              ok: true,
              text: result.dataLeavesDevice
                ? "Allowed — this model sends data off this device."
                : "Allowed on this engine.",
            }
          : { ok: false, text: result.message },
      );
    } finally {
      setBusy(false);
    }
  };

  const policy = engine.modelPolicy;

  return (
    <SettingsSection
      label={engine.displayName}
      hint={engine.id}
      footer={
        <>
          <GhostButton
            icon={Layers}
            onClick={() => void loadTools()}
            aria-expanded={toolsOpen}
          >
            {toolsOpen ? "Hide effective tools" : "Effective tools"}
          </GhostButton>
        </>
      }
    >
      <SettingRow
        icon={Cpu}
        title={engine.role}
        description={engine.tagline}
        control={<InfoChip>{engine.settingsSections.length} settings sections</InfoChip>}
      />
      <SettingRow
        icon={ShieldCheck}
        title="Model policy"
        description={`Free-tier models ${yesNo(policy.allowFreeTierModels)} · explicit model choice ${policy.requireExplicitModelChoice ? "required" : "optional"} · data-leaves-device indicator ${yesNo(policy.showDataLeavesDeviceIndicator)}`}
        control={
          <StatusPill tone={policy.allowFreeTierModels ? "neutral" : "accent"}>
            {policy.allowFreeTierModels ? "free tier allowed" : "paid models only"}
          </StatusPill>
        }
      />
      <SettingRow
        title="Hidden settings"
        description="Keys this engine never shows in the UI, whatever the agent carries."
        control={
          <span className="flex flex-wrap justify-end gap-1">
            {engine.hiddenSettings.length === 0 ? (
              <span className="text-[length:var(--t-12)] text-muted-foreground">none</span>
            ) : (
              engine.hiddenSettings.map((key) => <InfoChip key={key}>{key}</InfoChip>)
            )}
          </span>
        }
      />

      {/* the effective tool surface, read when asked */}
      {toolsOpen && (
        <SettingRow
          title="Effective tools"
          description="The registry intersected with the engine's tool packs, annotated by action class."
        >
          {toolsError ? (
            <p className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
              {toolsError}
            </p>
          ) : !tools ? (
            <p className="text-[length:var(--t-12)] text-muted-foreground">Reading the tool surface…</p>
          ) : (
            <div className="space-y-2">
              <ul className="flex flex-wrap gap-1.5">
                {tools.tools.map((tool) => (
                  <li key={tool.id} className="flex items-center gap-1">
                    <InfoChip>{tool.id}</InfoChip>
                    <StatusPill tone={ACTION_TONE[tool.actionClass] ?? "neutral"} dot={false}>
                      {tool.actionClass.replace("_", " ")}
                    </StatusPill>
                  </li>
                ))}
              </ul>
              {tools.refused.length > 0 && (
                <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  Refused:{" "}
                  {tools.refused.map((r) => `${r.requested} (${r.reason.replace("_", " ")})`).join(", ")}
                </p>
              )}
            </div>
          )}
        </SettingRow>
      )}

      {/* probe a model choice against the policy */}
      <SettingRow
        title="Check a model"
        description="Ask the engine whether a model may run here before wiring it to an agent."
      >
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[180px] flex-1">
            <FieldLabel htmlFor={`model-${engine.id}`} hint="empty = the default">
              Model
            </FieldLabel>
            <TextInput
              id={`model-${engine.id}`}
              value={model}
              onChange={(event) => setModel(event.target.value)}
              placeholder="e.g. claude-sonnet-4-5"
              mono
            />
          </div>
          <label className="flex h-9 items-center gap-1.5 text-[length:var(--t-12)] text-muted-foreground">
            <input
              type="checkbox"
              checked={cloud}
              onChange={(event) => setCloud(event.target.checked)}
              className="size-3.5 accent-current"
            />
            cloud
          </label>
          <label className="flex h-9 items-center gap-1.5 text-[length:var(--t-12)] text-muted-foreground">
            <input
              type="checkbox"
              checked={freeTier}
              onChange={(event) => setFreeTier(event.target.checked)}
              className="size-3.5 accent-current"
            />
            free tier
          </label>
          <PrimaryButton onClick={() => void runCheck()} disabled={busy} spinning={busy}>
            Check
          </PrimaryButton>
        </div>
        {verdict && (
          <p
            role="status"
            className={cn(
              "mt-2 rounded-lg border px-3 py-2 text-[length:var(--t-12)] leading-relaxed",
              verdict.ok
                ? "border-success/25 bg-success/5 text-success"
                : "border-destructive/25 bg-destructive/5 text-destructive",
            )}
          >
            {verdict.text}
          </p>
        )}
      </SettingRow>
    </SettingsSection>
  );
}

/* — scope: where each settings group lives --------------------------------
   The 3-way matrix behind this tab. The view picks whose settings the list
   shows; each shareable group can be flipped to one value for both engines
   after one inline confirmation, and the data-boundary groups stay locked. */

type ScopeView = EngineId | "shared";

const VIEW_OPTIONS: ReadonlyArray<{ value: ScopeView; label: string }> = [
  { value: "personal", label: engineDisplayName("personal") },
  { value: "work", label: engineDisplayName("work") },
  { value: "shared", label: "Shared" },
];

const SCOPE_OPTIONS: ReadonlyArray<{ value: ScopeChoice; label: string }> = [
  { value: "personal", label: engineDisplayName("personal") },
  { value: "work", label: engineDisplayName("work") },
  { value: "shared", label: "Shared" },
];

/** The segmented control shared by the view switch and every group scope. */
function ScopeSegmented<T extends string>({
  label,
  value,
  options,
  onChange,
  compact = false,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (next: T) => void;
  compact?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex w-fit shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/50 p-1"
    >
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "rounded-[var(--shape-control)] font-medium transition-[background-color,color,transform] duration-200 ease-out motion-reduce:transition-none",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] active:duration-100",
              compact ? "h-6 px-2 text-[length:var(--t-11)]" : "h-7 px-3 text-[length:var(--t-12)]",
              active
                ? "bg-accent text-foreground ring-1 ring-border shadow-[0_1px_2px_color-mix(in_oklch,var(--foreground)_12%,transparent)]"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** The scope matrix: the view switch, then one row per settings group. */
export function EngineScopeSection() {
  const [view, setView] = useState<ScopeView>("personal");
  const [pending, setPending] = useState<ScopeGroupId | null>(null);
  /* the core's refusal of the last scope write, cleared by the next try */
  const [scopeError, setScopeError] = useState<string | null>(null);
  const scopeSeq = useRef<Partial<Record<ScopeGroupId, number>>>({});
  const prefs = useSelfImpulse((state) => state.engineScope);
  const setEngineScope = useSelfImpulse((state) => state.setEngineScope);

  const visibleGroups =
    view === "shared"
      ? SCOPE_GROUPS.filter(
          (group) =>
            !canShare(group.id) ||
            effectiveScope(group.id, prefs.scopes[group.id]) === "shared",
        )
      : SCOPE_GROUPS;

  /* the same decision goes to the main resolver, the enforcement copy: the
     renderer store mirrors it so the UI can never offer a scope the core
     refuses. A missing bridge (test render) leaves the local copy only. */
  const enginesBridge = typeof window === "undefined" ? undefined : window.selfimpulse?.engines;

  /* Put one group back exactly as it was before a refused write - only that
     group, so a concurrent change to another group survives - and persist the
     mirror so a reload cannot resurrect a scope the core rejected. */
  const revertGroup = (group: ScopeGroupId, previous: EngineScopePrefs) => {
    const current = useSelfImpulse.getState().engineScope;
    const restore = <T,>(
      source: Partial<Record<ScopeGroupId, T>>,
      value: T | undefined,
    ): Partial<Record<ScopeGroupId, T>> => {
      const next = { ...source };
      if (value === undefined) delete next[group];
      else next[group] = value;
      return next;
    };
    const next: EngineScopePrefs = {
      scopes: restore(current.scopes, previous.scopes[group]),
      shared: restore(current.shared, previous.shared[group]),
      seededFrom: restore(current.seededFrom, previous.seededFrom[group]),
    };
    useSelfImpulse.setState({ engineScope: next });
    try {
      window.localStorage.setItem(ENGINE_SCOPE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable in this profile - the in-memory mirror is still right */
    }
  };

  /* The scope switch is optimistic, but a refusal is never swallowed: revert
     the group and say why, instead of showing a scope the core refused. */
  const writeScope = (
    group: ScopeGroupId,
    previous: EngineScopePrefs,
    call: (() => Promise<unknown>) | undefined,
  ) => {
    if (!call) return;
    const seq = (scopeSeq.current[group] ?? 0) + 1;
    scopeSeq.current[group] = seq;
    setScopeError(null);
    void call().catch((error: unknown) => {
      if (scopeSeq.current[group] !== seq) return;
      revertGroup(group, previous);
      const label = SCOPE_GROUPS.find((entry) => entry.id === group)?.label ?? group;
      const reason = error instanceof Error && error.message ? error.message : "the core did not answer";
      setScopeError(`Could not save the ${label} scope: ${reason}`);
    });
  };

  const choose = (group: ScopeGroupId, next: ScopeChoice) => {
    if (next === effectiveScope(group, prefs.scopes[group])) return;
    if (next === "shared") {
      setPending(group);
      return;
    }
    setPending((current) => (current === group ? null : current));
    const previous = useSelfImpulse.getState().engineScope;
    setEngineScope(group, next);
    const bridge = enginesBridge;
    writeScope(
      group,
      previous,
      bridge?.scopeSet ? () => bridge.scopeSet!({ group, scope: next }) : undefined,
    );
  };

  const confirmShare = (group: ScopeGroupId) => {
    const seedFrom = view === "shared" ? undefined : view;
    /* A seed is only real when a shared value already exists to carry: the
       renderer holds no per-engine settings values, so without one this is
       just the scope flip - the resolver keeps each engine's own value until
       a shared one is saved. Never claim a copy that does not happen. */
    const seedValue = useSelfImpulse.getState().engineScope.shared[group];
    const canSeed = seedValue !== undefined && (seedFrom === "personal" || seedFrom === "work");
    const previous = useSelfImpulse.getState().engineScope;
    setEngineScope(group, "shared", canSeed ? seedFrom : undefined);
    setPending(null);
    const bridge = enginesBridge;
    writeScope(
      group,
      previous,
      canSeed && seedFrom
        ? bridge?.scopeSeed
          ? () => bridge.scopeSeed!({ group, engineId: seedFrom, value: seedValue })
          : undefined
        : bridge?.scopeSet
          ? () => bridge.scopeSet!({ group, scope: "shared" })
          : undefined,
    );
  };

  return (
    <SettingsSection label="Settings scope" hint="where each group lives">
      <SettingRow
        title="View"
        description="Whose settings this list shows. Flipping a group to Shared applies one value to both engines, seeded from the space you are viewing."
      >
        <ScopeSegmented
          label="Settings view"
          value={view}
          options={VIEW_OPTIONS}
          onChange={(next) => {
            setView(next);
            setPending(null);
          }}
        />
      </SettingRow>

      {scopeError && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-destructive"
        >
          {scopeError}
        </p>
      )}

      {visibleGroups.map((group) => {
        const locked = !canShare(group.id);
        const scope = effectiveScope(group.id, prefs.scopes[group.id]);
        const shared = !locked && scope === "shared";
        const note = locked
          ? group.lockedReason
          : shared
            ? group.shareWarning
            : undefined;
        return (
          <SettingRow
            key={group.id}
            title={group.label}
            description={group.description}
            control={
              locked ? (
                /* the one statement a locked group gets: no selector exists */
                <StatusPill tone="neutral" dot={false}>
                  <Lock className="size-3" strokeWidth={1.8} aria-hidden />
                  Never shared
                </StatusPill>
              ) : view === "shared" ? undefined : (
                /* the selector is the group's one scope statement - it both
                   says the scope and sets it; no second pill repeats it */
                <ScopeSegmented
                  label={`Scope for ${group.label}`}
                  value={scope}
                  options={SCOPE_OPTIONS}
                  onChange={(next) => choose(group.id, next)}
                  compact
                />
              )
            }
          >
            {note && (
              <p
                className={cn(
                  "text-[length:var(--t-11)] leading-relaxed",
                  locked ? "text-muted-foreground" : "text-warning",
                )}
              >
                {note}
              </p>
            )}
            {pending === group.id && (
              <div className="mt-2 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2.5">
                <p role="alert" className="text-[length:var(--t-12)] font-medium text-foreground">
                  Apply {group.label} to both engines?
                </p>
                <p className="mt-1 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  {group.shareWarning ??
                    "Both engines will read one value for this group."}
                  {prefs.shared[group.id] !== undefined
                    ? " The saved shared value applies to both engines."
                    : " Until you save one, each engine keeps its own settings."}
                </p>
                <div className="mt-2.5 flex justify-end gap-2">
                  <GhostButton onClick={() => setPending(null)}>Cancel</GhostButton>
                  <PrimaryButton onClick={() => confirmShare(group.id)}>Apply</PrimaryButton>
                </div>
              </div>
            )}
          </SettingRow>
        );
      })}
    </SettingsSection>
  );
}

export function EnginesTab() {
  const { engines } = useEngines();
  const [open, setOpen] = useState(true);

  return (
    <div className="space-y-5">
      <TabIntro
        title="Engines"
        description={`The two operating engines every agent belongs to: ${engineDisplayName("personal")} for everyday life admin, ${engineDisplayName("work")} for professional work. An agent's engine is fixed at creation; tools, models, and data access all resolve through it.`}
      />

      <EngineScopeSection />

      {engines.length === 0 ? (
        <p className="rounded-lg border border-border bg-secondary/30 px-3 py-2.5 text-[length:var(--t-12)] text-muted-foreground">
          The desktop bridge did not report any engines in this window.
        </p>
      ) : (
        <>
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="flex items-center gap-1.5 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronDown
              className={cn("size-3.5 transition-transform duration-200", !open && "-rotate-90")}
              aria-hidden
            />
            {open ? "Collapse" : "Expand"} engine details
          </button>
          {open && engines.map((engine) => <EngineCard key={engine.id} engine={engine} />)}
        </>
      )}

      <p className="pb-2 text-center text-[length:var(--t-11)] text-muted-foreground">
        Engine policy is enforced by the main process at the start of every turn
      </p>
    </div>
  );
}
