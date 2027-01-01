"use client";

/* ============================================================================
   CHANNELS module
   ----------------------------------------------------------------------------
   The one place to connect and govern the agent's messaging channels. Every
   row is the channel service's own record: kind, live status (with the reason
   when it is not running), endpoint, enabled switch and last activity. The
   manage dialog carries the credentials (write-only, sealed) and the access
   policy (allowlist + pairing queue). Transports this build does not run are
   stated as such instead of being offered.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import type { ChannelAuditEntry, ChannelRecord, ChannelState } from "@shared/types";
import {
  AtSign,
  Ban,
  Bot,
  CircleCheck,
  Clock,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  SearchX,
  Settings2,
  Trash2,
  Webhook,
  X,
} from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  EmptyState,
  PageBody,
  PageHeader,
  PageScroll,
  StatusBadge,
  timeAgo,
} from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { ChannelDialog } from "./channel-dialog";
import {
  CHANNEL_KIND_LABEL,
  auditLabel,
  auditTone,
  channelEndpoint,
  channelStatus,
  channelTransportNote,
  pendingCountByChannel,
} from "./channel-model";

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

function kindIcon(kind: ChannelRecord["kind"]) {
  switch (kind) {
    case "telegram":
      return Bot;
    case "webhook":
      return Webhook;
    case "whatsapp":
      return MessageSquare;
    case "email":
      return AtSign;
  }
}

export function ChannelsModule() {
  const [state, setState] = useState<ChannelState | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ channel: ChannelRecord | null } | null>(null);
  const [removing, setRemoving] = useState<ChannelRecord | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [audit, setAudit] = useState<ChannelAuditEntry[] | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const api = bridge();
    if (!api?.channelState) {
      setPhase("error");
      setLoadError("This build does not expose the channel bridge.");
      return;
    }
    try {
      const next = await api.channelState();
      setState(next);
      setPhase("ready");
      setLoadError(null);
    } catch (error) {
      setPhase("error");
      setLoadError(error instanceof Error ? error.message : "The channel service did not answer.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadAudit = useCallback(async () => {
    const api = bridge();
    if (!api?.channelAuditTrail) return;
    try {
      setAudit(await api.channelAuditTrail(20));
      setAuditError(null);
    } catch (error) {
      setAuditError(error instanceof Error ? error.message : "The audit tail is unavailable.");
    }
  }, []);

  useEffect(() => {
    if (phase === "ready") void loadAudit();
  }, [phase, loadAudit]);

  /* Keep the open dialog pointed at the fresh record: the access panel writes
     through upsert, and its allowlist must re-read what the store now holds. */
  const applyState = useCallback((next: ChannelState) => {
    setState(next);
    setEditing((current) => {
      if (!current || !current.channel) return current;
      const fresh = next.channels.find((entry) => entry.id === current.channel?.id);
      return fresh ? { channel: fresh } : null;
    });
  }, []);

  const channels = useMemo(() => state?.channels ?? [], [state]);
  const pendingByChannel = useMemo(() => pendingCountByChannel(state), [state]);
  const pendingTotal = state?.pairingRequests?.length ?? 0;
  const enabledCount = channels.filter((channel) => channel.enabled).length;

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return channels;
    return channels.filter((channel) =>
      `${channel.name} ${channel.kind} ${channel.id} ${channel.error ?? ""}`
        .toLowerCase()
        .includes(needle),
    );
  }, [channels, query]);

  const toggle = async (channel: ChannelRecord, enabled: boolean) => {
    const api = bridge();
    if (!api?.upsertChannel) return;
    setBusyId(channel.id);
    try {
      const next = await api.upsertChannel({
        id: channel.id,
        kind: channel.kind,
        name: channel.name,
        enabled,
      });
      setState(next);
      toast(enabled ? `${channel.name} enabled` : `${channel.name} stopped`);
    } catch (error) {
      toast.error(`Could not update ${channel.name}`, {
        description: error instanceof Error ? error.message : "channel write failed",
      });
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (channel: ChannelRecord) => {
    const api = bridge();
    if (!api?.removeChannel) return;
    setBusyId(channel.id);
    try {
      const next = await api.removeChannel(channel.id);
      setState(next);
      setRemoving(null);
      toast(`${channel.name} removed`, { description: "Its endpoint stops accepting messages." });
      void loadAudit();
    } catch (error) {
      toast.error(`Could not remove ${channel.name}`, {
        description: error instanceof Error ? error.message : "channel write failed",
      });
    } finally {
      setBusyId(null);
    }
  };

  const restart = async () => {
    const api = bridge();
    if (!api?.restartChannels) return;
    setBusyId("restart");
    try {
      setState(await api.restartChannels());
      toast("Channel service restarted");
    } catch (error) {
      toast.error("Could not restart the channel service", {
        description: error instanceof Error ? error.message : "the backend did not answer",
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <PageScroll>
      <PageBody>
        <PageHeader
          title="Channels"
          subtitle="Where people can write to your agents, and who may."
          actions={
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void restart()}
                disabled={busyId !== null || phase !== "ready"}
              >
                <RefreshCw className="size-3.5" aria-hidden />
                Restart
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => setEditing({ channel: null })}
                disabled={phase !== "ready"}
              >
                <Plus className="size-3.5" aria-hidden />
                Add channel
              </Button>
            </>
          }
          meta={
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {channels.length > 0 && (
                <span>
                  <span className="font-medium text-foreground/80">{enabledCount}</span> of {channels.length} on
                </span>
              )}
              {pendingTotal > 0 && (
                <span>
                  <span className="font-medium text-foreground/80">{pendingTotal}</span>{" "}
                  {pendingTotal === 1 ? "person is" : "people are"} waiting to be let in
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 rounded-full",
                    state?.running ? "bg-success" : "bg-muted-foreground/60",
                  )}
                />
                {state?.running ? "Listening for messages" : "Not listening"}
              </span>
            </span>
          }
        />

        {phase === "loading" ? (
          <LoadingBones />
        ) : phase === "error" ? (
          <div role="alert" className="mt-6">
            <EmptyState
              icon={Ban}
              title="Channels could not be read"
              description={loadError ?? "The channel service did not answer."}
              actionLabel="Try again"
              onAction={() => void load()}
            />
          </div>
        ) : (
          <>
            {channels.length > 0 && (
              <div className="relative mt-5 max-w-sm">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
                  aria-hidden
                />
                <Input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setQuery("");
                  }}
                  placeholder="Search channels"
                  aria-label="Search channels"
                  className="h-8 pl-8 pr-7 text-[length:var(--t-13)]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="Clear search"
                    className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90"
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                )}
              </div>
            )}

            <div className="mt-4">
              {channels.length === 0 ? (
                <EmptyState
                  icon={MessageSquare}
                  title="No channels yet"
                  description="Add a Telegram bot or a local webhook and the agent can answer where you already talk."
                  actionLabel="Add your first channel"
                  onAction={() => setEditing({ channel: null })}
                />
              ) : filtered.length === 0 ? (
                <EmptyState
                  icon={SearchX}
                  title="No channels match"
                  description="Try the channel name, its kind, or part of an error message."
                />
              ) : (
                <ul className="space-y-2" aria-label="Channels">
                  {filtered.map((channel) => (
                    <ChannelRow
                      key={channel.id}
                      channel={channel}
                      state={state}
                      pendingCount={pendingByChannel[channel.id] ?? 0}
                      busy={busyId === channel.id}
                      onManage={() => setEditing({ channel })}
                      onToggle={(enabled) => void toggle(channel, enabled)}
                      onRemove={() => setRemoving(channel)}
                    />
                  ))}
                </ul>
              )}
            </div>

            <section aria-label="What each channel needs" className="mt-8">
              <h2 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
                What each one needs
              </h2>
              <dl className="mt-2 grid gap-x-8 gap-y-2 text-[length:var(--t-12)] leading-relaxed sm:grid-cols-2">
                <div className="flex gap-3">
                  <dt className="w-20 shrink-0 font-medium text-foreground">Telegram</dt>
                  <dd className="text-muted-foreground">People write to a bot you own. Someone new has to be approved by you first.</dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-20 shrink-0 font-medium text-foreground">WhatsApp</dt>
                  <dd className="text-muted-foreground">Needs a WhatsApp Business number and a public web address that points at this computer.</dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-20 shrink-0 font-medium text-foreground">Webhook</dt>
                  <dd className="text-muted-foreground">For your own programs on this computer. Each one needs the secret key you give it.</dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-20 shrink-0 font-medium text-foreground">Email</dt>
                  <dd className="text-muted-foreground">Not available yet.</dd>
                </div>
              </dl>
            </section>

            <AuditSection
              audit={audit}
              error={auditError}
              channels={channels}
              onRefresh={() => void loadAudit()}
            />
          </>
        )}
      </PageBody>

      {editing && (
        <ChannelDialog
          channel={editing.channel}
          state={state}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            applyState(next);
            void loadAudit();
          }}
          onReload={async () => {
            const api = bridge();
            if (!api?.channelState) return;
            const next = await api.channelState();
            applyState(next);
            void loadAudit();
          }}
        />
      )}

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The channel record is deleted and its endpoint stops accepting messages. The sealed
              credential is discarded with it, and the chat pairing is forgotten.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (removing) void remove(removing);
              }}
            >
              Remove channel
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageScroll>
  );
}

function ChannelRow({
  channel,
  state,
  pendingCount,
  busy,
  onManage,
  onToggle,
  onRemove,
}: {
  channel: ChannelRecord;
  state: ChannelState | null;
  pendingCount: number;
  busy: boolean;
  onManage: () => void;
  onToggle: (enabled: boolean) => void;
  onRemove: () => void;
}) {
  const status = channelStatus(channel, state);
  const endpoint = channelEndpoint(channel, state);
  const Icon = kindIcon(channel.kind);
  const badgeStatus =
    status.tone === "running" ? "active" : status.tone === "error" ? "error" : "stopped";

  return (
    <li className="flex flex-col gap-3 rounded-[var(--shape-surface)] border border-border bg-card px-4 py-3 sm:flex-row sm:items-center">
      <span
        aria-hidden
        className="flex size-9 shrink-0 items-center justify-center rounded-[var(--shape-control)] border border-border bg-secondary/40 text-muted-foreground"
      >
        <Icon className="size-4" />
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">
            {channel.name}
          </p>
          <span className="inline-flex h-5 items-center rounded-full border border-border bg-secondary/50 px-2 text-[length:var(--t-11)] text-muted-foreground">
            {CHANNEL_KIND_LABEL[channel.kind]}
          </span>
          <StatusBadge status={badgeStatus} label={status.label} pulse={false} />
          {!channel.hasToken && (
            <span className="inline-flex h-5 items-center rounded-full border border-destructive/25 bg-destructive/10 px-2 text-[length:var(--t-11)] text-destructive">
              no credential
            </span>
          )}
          {pendingCount > 0 && (
            <span className="inline-flex h-5 items-center gap-1 rounded-full border border-warning/25 bg-warning/10 px-2 text-[length:var(--t-11)] tabular-nums text-warning">
              {pendingCount} pairing
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
          {endpoint ?? `${channelTransportNote(channel.kind)} · no endpoint`}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[length:var(--t-11)] text-muted-foreground">
          <span className="tabular-nums">
            {channel.messagesIn} in / {channel.messagesOut} out
          </span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3" aria-hidden />
            {channel.lastMessageAt ? `last activity ${timeAgo(channel.lastMessageAt)}` : "no activity yet"}
          </span>
        </p>
        {status.reason && (
          <p className="mt-1 text-[length:var(--t-11)] leading-relaxed text-destructive">
            {status.reason}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Switch
          aria-label={`${channel.enabled ? "Stop" : "Enable"} ${channel.name}`}
          checked={channel.enabled}
          disabled={busy}
          onCheckedChange={onToggle}
        />
        <Button type="button" variant="outline" size="sm" onClick={onManage} disabled={busy}>
          <Settings2 className="size-3.5" aria-hidden />
          Manage
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onRemove}
          disabled={busy}
          className="text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="size-3.5" aria-hidden />
          Remove
        </Button>
      </div>
    </li>
  );
}

function AuditSection({
  audit,
  error,
  channels,
  onRefresh,
}: {
  audit: ChannelAuditEntry[] | null;
  error: string | null;
  channels: ChannelRecord[];
  onRefresh: () => void;
}) {
  const names = useMemo(
    () => new Map(channels.map((channel) => [channel.id, channel.name])),
    [channels],
  );
  return (
    <section aria-label="Recent channel decisions" className="mt-8">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
          Recent decisions
        </h2>
        <Button type="button" variant="ghost" size="sm" onClick={onRefresh}>
          <RefreshCw className="size-3.5" aria-hidden />
          Refresh
        </Button>
      </div>
      <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
        Who was let in and who was turned away. The messages themselves are never shown here.
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      ) : audit === null ? (
        <p className="mt-2 text-[length:var(--t-12)] text-muted-foreground">Reading decisions…</p>
      ) : audit.length === 0 ? (
        <p className="mt-2 rounded-[var(--shape-control)] border border-dashed border-border px-3 py-2 text-[length:var(--t-12)] text-muted-foreground">
          No channel decisions yet. Inbound messages, refusals and pairing approvals appear here.
        </p>
      ) : (
        <ol className="mt-2 divide-y divide-border rounded-[var(--shape-control)] border border-border">
          {[...audit].reverse().map((entry, index) => {
            const tone = auditTone(entry.event);
            return (
              <li
                key={`${entry.at}-${index}`}
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5 text-[length:var(--t-11)]"
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    tone === "good"
                      ? "bg-success"
                      : tone === "bad"
                        ? "bg-destructive"
                        : "bg-muted-foreground/60",
                  )}
                />
                <span className="font-medium text-foreground">{auditLabel(entry.event)}</span>
                <span className="text-muted-foreground">
                  {names.get(entry.channelId) ?? entry.channelId}
                </span>
                {entry.chatId && (
                  <span className="font-mono text-muted-foreground">chat {entry.chatId}</span>
                )}
                {entry.detail && <span className="text-muted-foreground">· {entry.detail}</span>}
                <span className="ml-auto tabular-nums text-muted-foreground">
                  {timeAgo(entry.at)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/* Static bones while the channel service answers: shape only, no shimmer. */
function LoadingBones() {
  return (
    <div className="mt-6 space-y-2" aria-hidden>
      {[0, 1, 2].map((index) => (
        <div
          key={index}
          className="h-[78px] rounded-[var(--shape-surface)] border border-border bg-card/40"
        />
      ))}
      <div className="flex items-center gap-1.5 pt-2 text-[length:var(--t-11)] text-muted-foreground">
        <CircleCheck className="size-3.5" />
        Reading channels from the main process…
      </div>
    </div>
  );
}

export default ChannelsModule;
