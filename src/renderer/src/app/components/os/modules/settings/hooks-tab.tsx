"use client";

/* ============================================================================
   SETTINGS · HOOKS — shell commands at agent lifecycle points
   ----------------------------------------------------------------------------
   Every hook is a real record from the hooks service: one event, an optional
   tool-name glob (PreToolUse/PostToolUse), and a shell command that receives
   the JSON payload on stdin. The safety verdict is computed in main at
   create time — the banner below is the surface that keeps a flagged,
   enabled hook from running unnoticed. A PreToolUse hook that exits
   non-zero, or prints {"decision":"deny"}, blocks the tool call.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import type { HookEventView, HookRecordView } from "@shared/types";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
  Webhook,
} from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { EmptyState } from "@/components/os/primitives";
import {
  GhostButton,
  InfoChip,
  PrimaryButton,
  SelectRow,
  SettingsSection,
  SettingRow,
  StatusPill,
  TextInput,
} from "./shared";

const EVENTS: HookEventView[] = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "SubagentStart",
  "QueryEnd",
];

export function HooksTab() {
  const [hooks, setHooks] = useState<HookRecordView[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [event, setEvent] = useState<HookEventView>("SessionStart");
  const [matcher, setMatcher] = useState("");
  const [command, setCommand] = useState("");
  const [adding, setAdding] = useState(false);
  /* event groups start open; a collapsed group keeps its header + count visible */
  const [collapsed, setCollapsed] = useState<Partial<Record<HookEventView, boolean>>>({});

  const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
  const hooksApi = api?.agentSystems;

  const load = useCallback(async () => {
    const bridge =
      typeof window !== "undefined" ? window.selfimpulse?.agentSystems : undefined;
    if (!bridge?.hooksList) {
      setLoading(false);
      return;
    }
    try {
      setHooks(await bridge.hooksList());
    } catch (err) {
      toast.error("Could not load hooks", {
        description: err instanceof Error ? err.message : "the hooks service did not answer",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const flaggedEnabled = useMemo(
    () => (hooks ?? []).filter((hook) => hook.enabled && hook.safety === "needs-attention"),
    [hooks],
  );

  const groups = useMemo(
    () =>
      EVENTS.map((candidate) => ({
        event: candidate,
        hooks: (hooks ?? []).filter((hook) => hook.event === candidate),
      })).filter((group) => group.hooks.length > 0),
    [hooks],
  );

  const act = async (key: string, action: () => Promise<unknown>, ok: string) => {
    setBusyId(key);
    try {
      await action();
      toast(ok);
      await load();
    } catch (err) {
      toast.error("That change did not take", {
        description: err instanceof Error ? err.message : "the hooks service did not answer",
      });
    } finally {
      setBusyId(null);
    }
  };

  const addHook = async () => {
    if (!hooksApi || !command.trim() || adding) return;
    setAdding(true);
    try {
      const created = await hooksApi.hooksCreate({
        event,
        ...(matcher.trim() ? { matcher: matcher.trim() } : {}),
        command: command.trim(),
      });
      setCommand("");
      setMatcher("");
      await load();
      if (created.safety === "needs-attention") {
        toast("Hook “needs attention”", {
          description: created.safetyReason ?? "The safety scan flagged this command.",
        });
      } else {
        toast("Hook added");
      }
    } catch (err) {
      toast.error("Could not add the hook", {
        description: err instanceof Error ? err.message : "the hooks service did not answer",
      });
    } finally {
      setAdding(false);
    }
  };

  const isToolEvent = event === "PreToolUse" || event === "PostToolUse";

  return (
    <div className="space-y-6">
      {loading ? (
        <OsLoader label="Reading hooks" />
      ) : !hooksApi?.hooksList ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so hooks cannot be shown or changed.
        </p>
      ) : (
        <>
          {/* ——— safety banner: the one thing that must not go unnoticed ——— */}
          {flaggedEnabled.length > 0 ? (
            <SettingsSection label="Needs attention">
              <SettingRow
                icon={AlertTriangle}
                title={`${flaggedEnabled.length} enabled ${flaggedEnabled.length === 1 ? "hook" : "hooks"} failed the safety scan`}
                description="They still run — disable the ones you did not mean to trust."
                control={<StatusPill tone="warning">Flagged</StatusPill>}
              />
              {flaggedEnabled.map((hook) => (
                <SettingRow
                  key={hook.id}
                  className="pl-12"
                  title={<span className="block truncate font-mono text-[length:var(--t-12)]" title={hook.command}>{hook.command}</span>}
                  description={`${hook.event}${hook.safetyReason ? ` — ${hook.safetyReason}` : ""}`}
                  control={
                    <GhostButton
                      disabled={busyId === hook.id}
                      onClick={() =>
                        void act(hook.id, () => hooksApi.hooksSetEnabled({ id: hook.id, enabled: false }), "Hook disabled")
                      }
                    >
                      Disable
                    </GhostButton>
                  }
                />
              ))}
            </SettingsSection>
          ) : (
            <div className="flex items-center gap-2.5 rounded-xl border border-success/25 bg-success/[0.07] px-4 py-3">
              <CheckCircle2 className="size-4 shrink-0 text-success" strokeWidth={1.8} aria-hidden />
              <p className="text-[length:var(--t-13)] text-foreground">
                All enabled hooks passed the safety check
              </p>
            </div>
          )}

          {/* ——— hook groups, one collapsible section per lifecycle event,
              the configured total printed once above them ——— */}
          {hooks && hooks.length === 0 ? (
            <div className="rounded-xl border border-border/50 bg-card/50">
              <EmptyState
                icon={Webhook}
                title="No hooks yet"
                description="Hooks run your shell commands at lifecycle points and can block a tool call before it runs. Add the first one below — it receives the event payload as JSON on stdin."
              />
            </div>
          ) : (
            <>
            {hooks && hooks.length > 0 && (
              <p className="px-1 text-[length:var(--t-12)] text-muted-foreground">
                Configured hooks{" "}
                <span className="font-mono tabular-nums text-foreground">{hooks.length}</span>
                <span className="text-muted-foreground">
                  {" "}· {groups.length} {groups.length === 1 ? "event" : "events"}
                </span>
              </p>
            )}
            {groups.map((group) => {
              const isCollapsed = collapsed[group.event] === true;
              const Chevron = isCollapsed ? ChevronRight : ChevronDown;
              return (
                <section key={group.event} className="space-y-2" aria-label={group.event}>
                  <button
                    type="button"
                    aria-expanded={!isCollapsed}
                    onClick={() =>
                      setCollapsed((prev) => ({ ...prev, [group.event]: !isCollapsed }))
                    }
                    className="flex w-full items-center gap-1.5 rounded-[var(--shape-control)] px-1 py-0.5 text-left text-[length:var(--t-11)] font-semibold text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                  >
                    <Chevron className="size-3" strokeWidth={2} aria-hidden />
                    {group.event}
                    <span className="rounded-full bg-secondary/70 px-1.5 font-mono text-[length:var(--t-11)] font-normal tabular-nums tracking-normal text-muted-foreground">
                      {group.hooks.length}
                    </span>
                  </button>
                  {!isCollapsed && (
                    <div className="overflow-hidden rounded-xl border border-border/50 bg-card/50">
                      <div className="divide-y divide-border/50">
                        {group.hooks.map((hook) => (
                          <HookRow
                            key={hook.id}
                            hook={hook}
                            busy={busyId === hook.id}
                            onToggle={(enabled) =>
                              void act(
                                hook.id,
                                () => hooksApi.hooksSetEnabled({ id: hook.id, enabled }),
                                enabled ? "Hook enabled" : "Hook disabled",
                              )
                            }
                            onDelete={() =>
                              void act(hook.id, () => hooksApi.hooksDelete({ id: hook.id }), "Hook deleted")
                            }
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              );
            })}
            </>
          )}

          {/* ——— add a hook ——— */}
          <SettingsSection
            label="Add a hook"
            footer={
              <PrimaryButton
                icon={Plus}
                disabled={!command.trim() || adding}
                spinning={adding}
                onClick={() => void addHook()}
              >
                Add hook
              </PrimaryButton>
            }
          >
            <SelectRow
              title="Event"
              description="When the command runs."
              value={event}
              onValueChange={(value) => setEvent(value)}
              options={EVENTS.map((candidate) => ({ value: candidate, label: candidate }))}
              ariaLabel="Hook event"
            />
            <SettingRow
              title="Matcher"
              description={
                isToolEvent
                  ? "Tool glob, e.g. run_*"
                  : "Only PreToolUse and PostToolUse take a matcher."
              }
              control={
                <TextInput
                  mono
                  aria-label="Matcher"
                  value={matcher}
                  disabled={!isToolEvent}
                  onChange={(next) => setMatcher(next.target.value)}
                  placeholder="tool glob, e.g. run_*"
                  autoComplete="off"
                  spellCheck={false}
                  className="h-8 w-[220px]"
                />
              }
            />
            <SettingRow
              title="Command"
              description="Runs under the platform shell with a 10-second timeout. It is safety-scanned when saved."
              control={
                <TextInput
                  mono
                  aria-label="Hook command"
                  value={command}
                  onChange={(next) => setCommand(next.target.value)}
                  placeholder="echo ready"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={500}
                  className="h-8 w-[min(260px,40vw)]"
                  onKeyDown={(e) => e.key === "Enter" && void addHook()}
                />
              }
            />
          </SettingsSection>
        </>
      )}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   One hook row
   ———————————————————————————————————————————————————————— */

function HookRow({
  hook,
  busy,
  onToggle,
  onDelete,
}: {
  hook: HookRecordView;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onDelete: () => void;
}) {
  const flagged = hook.safety === "needs-attention";
  return (
    <SettingRow
      title={<span className="block truncate font-mono text-[length:var(--t-12)]" title={hook.command}>{hook.command}</span>}
      description={
        flagged && hook.safetyReason
          ? hook.safetyReason
          : `${hook.event}${hook.matcher ? ` · matcher ${hook.matcher}` : ""}`
      }
      control={
        <>
          {hook.matcher && <InfoChip className="font-mono">{hook.matcher}</InfoChip>}
          <StatusPill tone={flagged ? "warning" : "success"}>
            {flagged ? "Needs attention" : "Trusted"}
          </StatusPill>
          <Switch
            aria-label={`${hook.enabled ? "Disable" : "Enable"} hook: ${hook.command}`}
            checked={hook.enabled}
            disabled={busy}
            onCheckedChange={onToggle}
          />
          <button
            type="button"
            aria-label={`Delete hook: ${hook.command}`}
            disabled={busy}
            onClick={onDelete}
            className="flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground/80 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50"
          >
            <Trash2 className="size-3.5" strokeWidth={1.8} aria-hidden />
          </button>
        </>
      }
    />
  );
}
