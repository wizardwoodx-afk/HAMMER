"use client";

/* ============================================================================
   SETTINGS · GENERAL — workspace identity
   ----------------------------------------------------------------------------
   The manifest fields the desktop owns: the agent's name (saved through
   saveSettings), the default model every session starts on, the folder the
   backend works in, and the two company surfaces (graphite / paper) wired
   straight to the theme store. Nothing here is a sample value: every field is
   read from getSettings() on mount and written back through the bridge.
   ========================================================================= */

import { useEffect, useRef, useState } from "react";
import { APP_VERSION } from "@shared/constants";
import { Check, X } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import { useSelfImpulse } from "@/lib/stores/os-store";
import {
  CUSTOM_PERSONA_LIMIT,
  CustomPersonaError,
  PERSONAS,
  usePersona,
  activePersona,
} from "@/lib/stores/persona-store";
import { replayBootCeremony } from "@/lib/stores/boot-ceremony-store";
import { useMilestones, MilestoneMark } from "@/components/os/emotion";
import { THEMES } from "@/lib/themes";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  ActionRow,
  GhostButton,
  MonoValue,
  PrimaryButton,
  SettingsSection,
  SettingRow,
  SettingValue,
  StatusPill,
  TextInput,
  ToggleChip,
  ToggleRow,
} from "./shared";
import { useSettings } from "./use-settings";
import { PreferencesExtras } from "./preferences-extras";

export function GeneralTab({ models, providers }: { models: OsModel[]; providers: OsProvider[] }) {
  const theme = useSelfImpulse((s) => s.theme);
  const setTheme = useSelfImpulse((s) => s.setTheme);
  /* ——— the experience rows: whose weights, whose ceremony, whose marks ——— */
  const personaId = usePersona((s) => s.persona);
  const setPersona = usePersona((s) => s.setPersona);
  const customPersonas = usePersona((s) => s.custom);
  const addCustomPersona = usePersona((s) => s.addCustomPersona);
  const removeCustomPersona = usePersona((s) => s.removeCustomPersona);
  const milestones = useMilestones();

  const { settings, loading, error, reload } = useSettings();

  /* ——— identity — local form state, seeded from the manifest on mount ——— */
  const [defaultModelId, setDefaultModelId] = useState("");
  const [savingProgressive, setSavingProgressive] = useState(false);
  const [contrastPct, setContrastPct] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem("selfimpulse.ui.contrast") ?? "100");
      return Number.isFinite(saved) ? Math.min(120, Math.max(80, saved)) : 100;
    } catch {
      return 100;
    }
  });
  const [glassOpacityPct, setGlassOpacityPct] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem("selfimpulse.ui.glassOpacity") ?? "80");
      return Number.isFinite(saved) ? Math.min(100, Math.max(40, saved)) : 80;
    } catch {
      return 80;
    }
  });
  const [sleepAfterMin, setSleepAfterMin] = useState<string>(() => {
    try {
      return window.localStorage.getItem("selfimpulse.avatar.sleepAfterMin") ?? "5";
    } catch {
      return "5";
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem("selfimpulse.avatar.sleepAfterMin", sleepAfterMin);
      window.dispatchEvent(new CustomEvent("selfimpulse:avatar-sleep-changed", { detail: sleepAfterMin }));
    } catch {
      /* ignore storage errors */
    }
  }, [sleepAfterMin]);

  useEffect(() => {
    try {
      window.localStorage.setItem("selfimpulse.ui.contrast", String(contrastPct));
      document.documentElement.dataset.contrast = contrastPct >= 110 ? "strong" : "normal";
      document.documentElement.style.setProperty("--si-contrast-pct", `${contrastPct}%`);
    } catch {
      /* ignore storage errors */
    }
  }, [contrastPct]);

  useEffect(() => {
    try {
      window.localStorage.setItem("selfimpulse.ui.glassOpacity", String(glassOpacityPct));
      document.documentElement.style.setProperty("--apple-glass-opacity", `${(glassOpacityPct / 100).toFixed(2)}`);
    } catch {
      /* ignore storage errors */
    }
  }, [glassOpacityPct]);

  /* ——— the custom-persona editor: inline, one row, never a dialog ——— */
  const [personaEditorOpen, setPersonaEditorOpen] = useState(false);
  const [personaDraftLabel, setPersonaDraftLabel] = useState("");
  const [personaDraftTagline, setPersonaDraftTagline] = useState("");
  const [personaEditorError, setPersonaEditorError] = useState<string | null>(null);
  const addPersonaChipRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!settings) return;
    setDefaultModelId(
      settings.defaultProviderId && settings.defaultModel
        ? `${settings.defaultProviderId}:${settings.defaultModel}`
        : "",
    );
  }, [settings]);

  const defaultModel = models.find((m) => m.id === defaultModelId);
  const workspace = settings?.backend?.workspace ?? null;
  const progressiveTools = settings?.progressiveTools === true;
  const activeTheme = THEMES.find((t) => t.id === theme);
  const persona = personaId ? activePersona(personaId) : null;

  const changeDefaultModel = async (next: string) => {
    const model = models.find((m) => m.id === next);
    const api = window.selfimpulse;
    if (!model || !api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "The default model is stored by the desktop app.",
      });
      return;
    }
    const previous = defaultModelId;
    setDefaultModelId(next);
    try {
      await api.saveSettings({
        defaultProviderId: model.providerId,
        defaultModel: model.name,
      });
      toast.success(`${model.name} is the workspace default`, {
        description: "New sessions open on this model unless a routing rule says otherwise.",
      });
      await reload();
    } catch (err) {
      setDefaultModelId(previous);
      toast.error("Could not change the default model", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
    }
  };

  const changeProgressiveTools = async (next: boolean) => {
    const api = window.selfimpulse;
    if (!api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Tool discovery is configured by the desktop app.",
      });
      return;
    }
    setSavingProgressive(true);
    try {
      await api.saveSettings({ progressiveTools: next });
      await reload();
      toast(next ? "Agents carry only the tools they need" : "Agents carry every tool", {
        description: next
          ? "Each message brings only what it needs."
          : "Every message brings all of them again.",
      });
    } catch (err) {
      toast.error("Could not save the permission", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
    } finally {
      setSavingProgressive(false);
    }
  };

  /* ——— custom personas: create inline, remove from the chip itself ——— */

  const focusAddPersonaChip = () => {
    addPersonaChipRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  };

  const closePersonaEditor = () => {
    setPersonaEditorOpen(false);
    setPersonaDraftLabel("");
    setPersonaDraftTagline("");
    setPersonaEditorError(null);
    focusAddPersonaChip();
  };

  const togglePersonaEditor = () => {
    if (personaEditorOpen) {
      closePersonaEditor();
      return;
    }
    setPersonaEditorError(null);
    setPersonaEditorOpen(true);
  };

  const createPersona = () => {
    try {
      const id = addCustomPersona({ label: personaDraftLabel, tagline: personaDraftTagline });
      setPersona(id);
      closePersonaEditor();
    } catch (err) {
      if (!(err instanceof CustomPersonaError)) throw err;
      setPersonaEditorError(
        err.reason === "empty"
          ? "Give the persona a name."
          : err.reason === "duplicate"
            ? "That name is already in use."
            : `Limit reached — up to ${CUSTOM_PERSONA_LIMIT} custom personas.`,
      );
    }
  };

  const removePersona = (id: string) => {
    removeCustomPersona(id);
    focusAddPersonaChip();
  };

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3"
        >
          <p className="min-w-0 flex-1 text-[length:var(--t-12)] text-destructive">
            Could not read settings. {error}
          </p>
          <button
            type="button"
            onClick={() => void reload()}
            className="h-7 shrink-0 rounded-[var(--shape-control)] border border-destructive/30 px-2.5 text-[length:var(--t-11)] font-medium text-destructive transition-colors hover:bg-destructive/10"
          >
            Retry
          </button>
        </div>
      )}

      {/* ——— identity ——— */}
      {/* Each agent carries its own name and face (see the Agents page);
          there is no app-wide agent name to confuse it with. */}
      <SettingsSection label="Workspace">
        <SettingRow
          title="Workspace folder"
          description="Where your agents read and save files."
          control={
            workspace ? (
              <MonoValue className="max-w-[280px]" title={workspace}>
                {workspace}
              </MonoValue>
            ) : (
              <SettingValue>{loading ? "Reading…" : "Not chosen"}</SettingValue>
            )
          }
        />
        <SettingRow
          title="Default model"
          description={
            defaultModel
              ? `New chats use ${defaultModel.name}, unless the agent has its own.`
              : "Every session starts on this model unless a routing rule says otherwise."
          }
          control={
            models.length === 0 ? (
              <SettingValue>No models declared yet</SettingValue>
            ) : (
              <Select value={defaultModelId} onValueChange={(v) => void changeDefaultModel(v)}>
                <SelectTrigger
                  aria-label="Default model"
                  className="h-8 w-[220px] rounded-lg border-border bg-secondary/50 text-[length:var(--t-12)]"
                >
                  <SelectValue placeholder="No default model set" />
                </SelectTrigger>
                <SelectContent>
                  {providers
                    .filter((p) => models.some((m) => m.providerId === p.id))
                    .map((p) => (
                      <SelectGroup key={p.id}>
                        <SelectLabel className="text-[length:var(--t-11)]">{p.name}</SelectLabel>
                        {models
                          .filter((m) => m.providerId === p.id)
                          .map((m) => (
                            <SelectItem key={m.id} value={m.id} className="text-[length:var(--t-13)]">
                              {m.name}
                            </SelectItem>
                          ))}
                      </SelectGroup>
                    ))}
                </SelectContent>
              </Select>
            )
          }
        />
      </SettingsSection>

      {/* ——— permissions: what the agent carries into each turn ——— */}
      <SettingsSection label="Permissions">
        <ToggleRow
          title="Carry only the tools a message needs"
          description="Cheaper and quicker on long chats. If an agent says it lacks a tool, switch this off."
          checked={progressiveTools}
          disabled={loading || savingProgressive}
          disabledReason={loading ? "Reading the saved permission…" : undefined}
          onCheckedChange={(v) => void changeProgressiveTools(v)}
        />
      </SettingsSection>

      {/* ——— appearance: one geometry, eight glazes ——— */}
      <SettingsSection label="Appearance">
        <SettingRow
          title="Theme"
          description="Changes the colours everywhere. Nothing moves."
          control={
            <StatusPill tone="accent" dot={false}>
              {activeTheme?.name ?? theme}
            </StatusPill>
          }
        >
          <div
            role="radiogroup"
            aria-label="Theme"
            className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4"
          >
            {THEMES.map((t) => {
              const active = theme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => {
                    setTheme(t.id);
                    toast(`${t.name} is on`, {
                      description: t.description,
                    });
                  }}
                  className={cn(
                    "group relative overflow-hidden rounded-2xl border p-2 text-left",
                    "transition-[border-color,background-color,transform] duration-200 ease-out",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] active:duration-100",
                    active
                      ? "border-ring/50 bg-ring/10 ring-2 ring-ring/30"
                      : "border-border bg-secondary/30 hover:border-foreground/20 hover:bg-accent/60",
                  )}
                >
                  {active && (
                    <span
                      aria-hidden
                      className="absolute right-2 top-2 z-10 flex size-5 items-center justify-center rounded-full bg-ring text-background shadow-sm"
                    >
                      <Check className="size-3" strokeWidth={2.6} />
                    </span>
                  )}
                  {/* dual-orb theme preview (inspired by Image 1): light/accent sphere + dark/surface sphere */}
                  <span
                    aria-hidden
                    className="relative flex h-[60px] items-center justify-center gap-3 overflow-hidden rounded-xl bg-black/[0.06] dark:bg-white/[0.02]"
                  >
                    <span
                      className="size-10 shrink-0 rounded-full border border-white/25 shadow-sm transition-transform duration-200 group-hover:scale-105"
                      style={{
                        background: `radial-gradient(circle at 32% 28%, #ffffff 0%, ${t.swatches.accent} 58%, ${t.swatches.bg} 100%)`,
                      }}
                    />
                    <span
                      className="size-10 shrink-0 rounded-full border border-white/15 shadow-sm transition-transform duration-200 group-hover:scale-105"
                      style={{
                        background: `radial-gradient(circle at 35% 30%, ${t.swatches.accent} 0%, ${t.swatches.surface} 46%, ${t.swatches.bg} 100%)`,
                      }}
                    />
                  </span>
                  <span className="mt-2 flex items-center justify-between gap-1 px-0.5 pb-0.5">
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                        {t.name}
                      </span>
                    </span>
                    <span
                      className="shrink-0 rounded-full bg-secondary px-1.5 py-px text-[length:var(--t-11)] text-muted-foreground"
                    >
                      {t.light ? "Light" : "Dark"}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </SettingRow>
        <SettingRow
          title="Contrast"
          description="Adjust the contrast of colors and borders across the interface."
          control={
            <div className="flex items-center gap-3">
              <span className="min-w-[44px] rounded-md border border-border bg-secondary/60 px-2 py-0.5 text-center font-mono text-[length:var(--t-11)] tabular-nums text-foreground">
                {contrastPct}%
              </span>
              <input
                type="range"
                min={80}
                max={120}
                step={5}
                value={contrastPct}
                aria-label="Contrast"
                onChange={(e) => setContrastPct(Number(e.target.value))}
                className="h-1.5 w-[140px] cursor-pointer appearance-none rounded-full bg-secondary accent-[var(--apple-accent)]"
              />
            </div>
          }
        />
        <SettingRow
          title="Glass opacity"
          description="Higher values make menus, dialogs, and popovers more solid."
          control={
            <div className="flex items-center gap-3">
              <span className="min-w-[44px] rounded-md border border-border bg-secondary/60 px-2 py-0.5 text-center font-mono text-[length:var(--t-11)] tabular-nums text-foreground">
                {glassOpacityPct}%
              </span>
              <input
                type="range"
                min={40}
                max={100}
                step={5}
                value={glassOpacityPct}
                aria-label="Glass opacity"
                onChange={(e) => setGlassOpacityPct(Number(e.target.value))}
                className="h-1.5 w-[140px] cursor-pointer appearance-none rounded-full bg-secondary accent-[var(--apple-accent)]"
              />
            </div>
          }
        />
        <SettingRow
          title="Agent sleep after quiet"
          description="How long idle coworkers stay awake before drifting asleep."
          control={
            <Select value={sleepAfterMin} onValueChange={setSleepAfterMin}>
              <SelectTrigger aria-label="Agent sleep after quiet" className="h-8 w-[140px] rounded-lg border-border bg-secondary/50 text-[length:var(--t-12)]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="2">2 minutes</SelectItem>
                <SelectItem value="5">5 minutes</SelectItem>
                <SelectItem value="10">10 minutes</SelectItem>
                <SelectItem value="never">Never</SelectItem>
              </SelectContent>
            </Select>
          }
        />
      </SettingsSection>

      {/* ——— workspace experience: whose weights, whose ceremony ——— */}
      <SettingsSection label="Workspace experience">
        <SettingRow
          title="Persona"
          description={
            persona
              ? `${persona.label} — ${persona.tagline}`
              : "Even-handed default — no persona chosen"
          }
          controlClassName="max-w-[62%] flex-wrap justify-end gap-1.5"
          control={
            <>
              <ToggleChip label="Default" active={personaId === null} onClick={() => setPersona(null)} />
              {PERSONAS.map((p) => (
                <ToggleChip
                  key={p.id}
                  label={p.label}
                  active={personaId === p.id}
                  onClick={() => setPersona(p.id)}
                />
              ))}
              {customPersonas.map((p) => {
                const active = personaId === p.id;
                return (
                  <span
                    key={p.id}
                    className={cn(
                      "group inline-flex h-7 items-center rounded-[var(--shape-control)] border text-[length:var(--t-12)] font-medium transition-[background-color,color,border-color] duration-200 ease-out",
                      active
                        ? "border-ring/25 bg-ring/10 text-foreground"
                        : "border-border bg-secondary/50 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => setPersona(p.id)}
                      className="inline-flex h-full items-center gap-1.5 rounded-l-[inherit] pl-2.5 pr-1 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-3.5 items-center justify-center rounded-[4px] border",
                          active ? "border-ring/40 bg-ring/15 text-ring" : "border-border",
                        )}
                      >
                        {active && <Check className="size-2.5" strokeWidth={2.4} />}
                      </span>
                      {p.label}
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${p.label} persona`}
                      onClick={() => removePersona(p.id)}
                      className="mr-0.5 flex size-5 items-center justify-center rounded-[4px] text-muted-foreground opacity-0 transition-[opacity,background-color,color] duration-200 ease-out group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    >
                      <X className="size-3" strokeWidth={2.2} aria-hidden />
                    </button>
                  </span>
                );
              })}
              <span ref={addPersonaChipRef} className="inline-flex">
                <ToggleChip
                  label="Add persona"
                  active={personaEditorOpen}
                  onClick={togglePersonaEditor}
                />
              </span>
              {personaEditorOpen && (
                <div
                  className="basis-full rounded-[var(--shape-control)] border border-border bg-secondary/30 p-2"
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      closePersonaEditor();
                    } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
                      e.preventDefault();
                      createPersona();
                    }
                  }}
                >
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <TextInput
                      autoFocus
                      aria-label="Persona name"
                      value={personaDraftLabel}
                      onChange={(e) => {
                        setPersonaDraftLabel(e.target.value);
                        if (personaEditorError) setPersonaEditorError(null);
                      }}
                      placeholder="Name"
                      maxLength={32}
                      className="h-7 w-[140px] rounded-[var(--shape-control)] px-2 text-[length:var(--t-12)]"
                    />
                    <TextInput
                      aria-label="Persona tagline (optional)"
                      value={personaDraftTagline}
                      onChange={(e) => setPersonaDraftTagline(e.target.value)}
                      placeholder="Tagline (optional)"
                      maxLength={80}
                      className="h-7 w-[180px] rounded-[var(--shape-control)] px-2 text-[length:var(--t-12)]"
                    />
                    <PrimaryButton
                      onClick={createPersona}
                      className="h-7 px-2.5 text-[length:var(--t-12)]"
                    >
                      Create
                    </PrimaryButton>
                    <GhostButton
                      onClick={closePersonaEditor}
                      className="h-7 px-2.5 text-[length:var(--t-12)]"
                    >
                      Cancel
                    </GhostButton>
                  </div>
                  {personaEditorError && (
                    <p
                      role="alert"
                      className="mt-1.5 text-right text-[length:var(--t-11)] text-destructive"
                    >
                      {personaEditorError}
                    </p>
                  )}
                </div>
              )}
            </>
          }
        />
        <ActionRow
          title="Boot ceremony"
          description="The staged cold-start — played once per browser, encore on the house."
          actionLabel="Replay"
          onAction={() => replayBootCeremony()}
        />
        {milestones.length > 0 && (
          <SettingRow title="Milestones" description="Marks earned on this workspace.">
            <div className="flex flex-wrap gap-1.5">
              {milestones.slice(0, 6).map((m) => (
                <MilestoneMark key={m.id + m.at} label={m.label} at={m.at} />
              ))}
            </div>
          </SettingRow>
        )}
      </SettingsSection>

      <PreferencesExtras />

      <SettingsSection label="About">
        <SettingRow
          title="SelfImpulse"
          description="Version installed on this computer."
          control={<MonoValue>v{APP_VERSION}</MonoValue>}
        />
      </SettingsSection>

      <p className="pb-2 text-center text-[length:var(--t-11)] text-muted-foreground">
        Settings live on this device and are read and written through the desktop bridge
      </p>
    </div>
  );
}
