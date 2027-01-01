"use client";

/* ============================================================================
   MEMORY · settings cards — behavior toggles, instructions, open row
   ----------------------------------------------------------------------------
   The top of the Memory module: what the agent may learn and where, the
   standing instructions every prompt carries, and the door into the editable
   memory surfaces in the engine panel. Every field here is the live settings
   manifest — read and written through useSettings()/saveSettings, the same
   flow Settings · General uses. Nothing is sampled.
   ========================================================================= */

import { useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { ArrowUpRight, Brain } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { PublicSettings, SettingsPatch } from "@shared/types";
import { useSettings } from "../settings/use-settings";

/* The backend contract: memoryBehavior rides the settings manifest alongside
 * customInstructions. Declared locally so this card compiles against the
 * manifest whether or not the shared type has landed yet — unknown fields
 * pass through saveSettings untouched. */
type MemoryBehavior = {
  autoGenerate?: boolean;
  global?: boolean;
  project?: boolean;
};

type SettingsWithMemory = PublicSettings & { memoryBehavior?: MemoryBehavior };

const BEHAVIOR_ROWS: {
  key: keyof MemoryBehavior;
  label: string;
  subtext: string;
}[] = [
  {
    key: "autoGenerate",
    label: "Generate memory from chats",
    subtext:
      "When off, the agent stops learning from conversations automatically. Manual adds still work.",
  },
  {
    key: "global",
    label: "Global memory",
    subtext:
      "Preferences, habits, and long-term context that apply across every project.",
  },
  {
    key: "project",
    label: "Project memory",
    subtext: "Codebase rules and per-project context, kept with its workspace.",
  },
];

function CardHeading({ label, description }: { label: string; description?: string }) {
  return (
    <div>
      <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">{label}</h3>
      {description && (
        <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">{description}</p>
      )}
    </div>
  );
}

export function MemorySettingsCards({ onOpenEngine }: { onOpenEngine: () => void }) {
  const { settings, loading, error, reload } = useSettings();

  const behavior = (settings as SettingsWithMemory | null)?.memoryBehavior;
  /* Every flag defaults on — absent means the backend has not narrowed it. */
  const values: Required<MemoryBehavior> = {
    autoGenerate: behavior?.autoGenerate !== false,
    global: behavior?.global !== false,
    project: behavior?.project !== false,
  };

  const [savingKey, setSavingKey] = useState<keyof MemoryBehavior | null>(null);

  /* ——— instructions: local draft, seeded once from the manifest ——— */
  const [draft, setDraft] = useState("");
  const [seeded, setSeeded] = useState(false);
  const [savingInstructions, setSavingInstructions] = useState(false);

  useEffect(() => {
    if (!settings || seeded) return;
    setDraft(settings.customInstructions ?? "");
    setSeeded(true);
  }, [settings, seeded]);

  const savedInstructions = settings?.customInstructions ?? "";
  const instructionsDirty = draft !== savedInstructions;

  const changeBehavior = async (key: keyof MemoryBehavior, next: boolean) => {
    const api = window.selfimpulse;
    if (!api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Memory behavior is configured by the desktop app.",
      });
      return;
    }
    setSavingKey(key);
    try {
      const patch = { memoryBehavior: { ...values, [key]: next } } as unknown as SettingsPatch;
      await api.saveSettings(patch);
      await reload();
      const row = BEHAVIOR_ROWS.find((r) => r.key === key);
      toast.success(`${row?.label ?? "Memory behavior"} ${next ? "on" : "off"}`);
    } catch (err) {
      toast.error("Could not save the memory behavior", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
    } finally {
      setSavingKey(null);
    }
  };

  const saveInstructions = async () => {
    const api = window.selfimpulse;
    if (!api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "Instructions are saved by the desktop app.",
      });
      return;
    }
    setSavingInstructions(true);
    try {
      await api.saveSettings({ customInstructions: draft });
      toast.success("Instructions saved", {
        description: "Every prompt now carries these instructions.",
      });
      await reload();
    } catch (err) {
      toast.error("Could not save the instructions", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
    } finally {
      setSavingInstructions(false);
    }
  };

  return (
    <div className="space-y-3">
      {/* ——— memory behavior ——— */}
      <section aria-label="Memory behavior" className="rounded-xl border border-border bg-card/45 p-4">
        <CardHeading
          label="Memory behavior"
          description="What the agent may learn, and where it is allowed to keep it. Changes save immediately."
        />
        {error && (
          <p className="mt-3 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
            Could not read settings: {error}
          </p>
        )}
        <div className="mt-2 divide-y divide-border/70">
          {BEHAVIOR_ROWS.map((row) => (
            <div key={row.key} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-[length:var(--t-13)] font-medium text-foreground">{row.label}</p>
                <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{row.subtext}</p>
              </div>
              <Switch
                aria-label={row.label}
                checked={values[row.key]}
                disabled={loading || savingKey !== null}
                onCheckedChange={(next) => void changeBehavior(row.key, next)}
              />
            </div>
          ))}
        </div>
      </section>

      {/* ——— instructions ——— */}
      <section aria-label="Instructions" className="rounded-xl border border-border bg-card/45 p-4">
        <CardHeading
          label="Instructions"
          description="Standing instructions appended to every prompt. They ride along with memory in each session."
        />
        <label htmlFor="memory-instructions" className="sr-only">
          Instructions
        </label>
        <Textarea
          id="memory-instructions"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="e.g. keep explanations brief and to the point"
          disabled={loading}
          rows={3}
          className="mt-3 bg-background/60"
        />
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!instructionsDirty || savingInstructions}
            onClick={() => setDraft(savedInstructions)}
          >
            Discard
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!instructionsDirty || savingInstructions || loading}
            onClick={() => void saveInstructions()}
          >
            {savingInstructions ? "Saving…" : "Save instructions"}
          </Button>
        </div>
      </section>

      {/* ——— your memory ——— */}
      <section
        aria-label="Your memory"
        className="flex items-center gap-3 rounded-xl border border-border bg-card/45 p-4"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary/60 text-muted-foreground">
          <Brain className="size-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">Your memory</p>
          <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            View, add to, edit, or delete what&apos;s in memory.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onOpenEngine}>
          Open
          <ArrowUpRight className="size-3.5" aria-hidden />
        </Button>
      </section>
    </div>
  );
}
