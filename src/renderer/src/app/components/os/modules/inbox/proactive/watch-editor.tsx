"use client";

/* ============================================================================
   PROACTIVE LOOP · WATCH EDITOR
   ----------------------------------------------------------------------------
   Standing watches are the always-on jobs an agent carries: which signals
   they listen to, what firing does, and the three fences (severity floor,
   cool-down, per-day cap) that keep a busy day from becoming an interrupt
   storm. Everything here is the real bridge: the list and the form write the
   loop's own state document, and an empty list means no watch exists yet.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import type {
  ProactiveLoopSignalKind,
  ProactiveLoopWatchCreateInput,
  ProactiveLoopWatchDisposition,
  ProactiveLoopWatchView,
} from "@shared/types";
import { Switch } from "@/components/ui/switch";
import {
  FieldLabel,
  InfoChip,
  PanelCard,
  PrimaryButton,
  TextInput,
  ToggleChip,
} from "./ui";

export const SIGNAL_KINDS: ProactiveLoopSignalKind[] = [
  "task_aging",
  "goal_at_risk",
  "kpi_gap",
  "channel_mention",
  "file_changed",
  "cadence_event",
  "inbox_idle",
  "handoff_stalled",
  "budget_pressure",
];

const DISPOSITIONS: { id: ProactiveLoopWatchDisposition; label: string; hint: string }[] = [
  { id: "draft_initiative", label: "Draft initiative", hint: "Raises a candidate for the initiative ledger." },
  { id: "message_owner", label: "Message owner", hint: "Sends the brief into the owner's lane." },
  { id: "surface_only", label: "Surface only", hint: "Shows the signal without acting on it." },
];

function signalLabel(kind: ProactiveLoopSignalKind): string {
  return kind.replace(/_/g, " ");
}

export function WatchEditor() {
  const [watches, setWatches] = useState<ProactiveLoopWatchView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [coworkerId, setCoworkerId] = useState("");
  const [label, setLabel] = useState("");
  const [kinds, setKinds] = useState<ProactiveLoopSignalKind[]>(["handoff_stalled"]);
  const [disposition, setDisposition] = useState<ProactiveLoopWatchDisposition>("message_owner");
  const [cooldown, setCooldown] = useState("240");
  const [maxPerDay, setMaxPerDay] = useState("3");
  const [floor, setFloor] = useState("0.5");

  const api = typeof window !== "undefined" ? window.selfimpulse?.agentSystems?.proactiveLoop : undefined;

  const load = useCallback(async () => {
    if (!api) {
      setLoading(false);
      return;
    }
    try {
      setWatches(await api.watches.list({}));
    } catch (err) {
      toast.error("Could not read the watch ledger", {
        description: err instanceof Error ? err.message : "the loop did not answer",
      });
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleKind = (kind: ProactiveLoopSignalKind) => {
    setKinds((current) =>
      current.includes(kind) ? current.filter((entry) => entry !== kind) : [...current, kind],
    );
  };

  const create = async () => {
    if (!api) return;
    const input: ProactiveLoopWatchCreateInput = {
      coworkerId: coworkerId.trim(),
      label: label.trim(),
      signalKinds: kinds,
      disposition,
      cooldownMinutes: Number(cooldown),
      maxPerDay: Number(maxPerDay),
      severityFloor: Number(floor),
    };
    setBusy("create");
    try {
      await api.watches.create(input);
      setLabel("");
      toast("Watch installed");
      await load();
    } catch (err) {
      toast.error("The watch was not installed", {
        description: err instanceof Error ? err.message : "the loop refused it",
      });
    } finally {
      setBusy(null);
    }
  };

  const setEnabled = async (watch: ProactiveLoopWatchView, enabled: boolean) => {
    if (!api) return;
    setBusy(`enabled:${watch.id}`);
    try {
      await api.watches.setEnabled({ watchId: watch.id, enabled });
      await load();
    } catch (err) {
      toast.error("That switch did not take", {
        description: err instanceof Error ? err.message : "the loop did not answer",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <PanelCard
      title="Standing watches"
      description="Always-on jobs an agent carries. A watch fires one action at most per heartbeat cycle, and only after its severity floor, cool-down and per-day cap all agree."
    >
      {loading ? (
        <OsLoader label="Reading the watch ledger" />
      ) : !api ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so watches cannot be shown or edited.
        </p>
      ) : watches.length === 0 ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          No watch exists yet. A watch is what turns a signal into a decision — install one below, or
          bootstrap the company to install the roster's own watches.
        </p>
      ) : (
        <ul className="space-y-2">
          {watches.map((watch) => (
            <li
              key={watch.id}
              className="flex items-start gap-3 rounded-xl border border-border/70 bg-card/40 px-3.5 py-3"
            >
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-[length:var(--t-13)] font-medium text-foreground">
                  {watch.label}
                  <InfoChip>{watch.disposition.replace(/_/g, " ")}</InfoChip>
                  <InfoChip>{watch.signalKinds.map(signalLabel).join(", ")}</InfoChip>
                </p>
                <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
                  owner {watch.coworkerId} · floor {watch.severityFloor} · cool-down {watch.cooldownMinutes}m
                  · cap {watch.maxPerDay}/day · fired {watch.firedAt.length}
                </p>
              </div>
              <Switch
                checked={watch.enabled}
                disabled={busy !== null}
                onCheckedChange={(checked) => void setEnabled(watch, checked)}
                aria-label={`Enable watch ${watch.label}`}
              />
            </li>
          ))}
        </ul>
      )}

      {api && (
        <div className="mt-5 space-y-4 rounded-xl border border-border/60 bg-secondary/20 p-4">
          <p className="text-[length:var(--t-12)] font-medium text-foreground/80">Install a watch</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <FieldLabel>Owning agent id</FieldLabel>
              <TextInput
                value={coworkerId}
                onChange={(event) => setCoworkerId(event.target.value)}
                placeholder="the agent's id"
                aria-label="Owning agent id"
              />
            </div>
            <div>
              <FieldLabel>Label</FieldLabel>
              <TextInput
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder="Support inbox SLA"
                aria-label="Watch label"
              />
            </div>
          </div>

          <div>
            <FieldLabel>Listens to</FieldLabel>
            <div className="flex flex-wrap gap-1.5">
              {SIGNAL_KINDS.map((kind) => (
                <ToggleChip
                  key={kind}
                  label={signalLabel(kind)}
                  active={kinds.includes(kind)}
                  onClick={() => toggleKind(kind)}
                />
              ))}
            </div>
          </div>

          <div>
            <FieldLabel>When it fires</FieldLabel>
            <div className="flex flex-wrap gap-1.5">
              {DISPOSITIONS.map((entry) => (
                <ToggleChip
                  key={entry.id}
                  label={entry.label}
                  active={disposition === entry.id}
                  onClick={() => setDisposition(entry.id)}
                />
              ))}
            </div>
            <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
              {DISPOSITIONS.find((entry) => entry.id === disposition)?.hint}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <FieldLabel hint="minutes">Cool-down</FieldLabel>
              <TextInput
                value={cooldown}
                inputMode="numeric"
                onChange={(event) => setCooldown(event.target.value.replace(/[^0-9]/g, ""))}
                aria-label="Cool-down minutes"
              />
            </div>
            <div>
              <FieldLabel hint="fires per day">Daily cap</FieldLabel>
              <TextInput
                value={maxPerDay}
                inputMode="numeric"
                onChange={(event) => setMaxPerDay(event.target.value.replace(/[^0-9]/g, ""))}
                aria-label="Fires per day"
              />
            </div>
            <div>
              <FieldLabel hint="0..1">Severity floor</FieldLabel>
              <TextInput
                value={floor}
                inputMode="decimal"
                onChange={(event) => setFloor(event.target.value.replace(/[^0-9.]/g, ""))}
                aria-label="Severity floor"
              />
            </div>
          </div>

          <PrimaryButton
            disabled={
              busy !== null ||
              coworkerId.trim() === "" ||
              label.trim() === "" ||
              kinds.length === 0
            }
            onClick={() => void create()}
          >
            Install watch
          </PrimaryButton>
        </div>
      )}
    </PanelCard>
  );
}
