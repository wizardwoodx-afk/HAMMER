"use client";

/* ============================================================================
   SETTINGS · CONNECTIONS — MCP servers and channels
   ----------------------------------------------------------------------------
   Two lists the desktop backend owns:
     · MCP servers  read from getSettings().mcpServers and written back with
                    saveSettings({ mcpServers }) (the main process restarts
                    the affected servers on a change).
     · Channels     read from getSettings().channels. The manifest only carries
                    the public ChannelRecord (hasToken, counters), and
                    SettingsPatch has no channels key, so channel writes go
                    through the dedicated channel IPC (upsertChannel /
                    removeChannel) instead of pretending the settings save
                    accepts them.
   Creatable here: the unified webhook and Telegram (direct bot polling,
   deny-by-default pairing). WhatsApp uses the Cloud API direct transport
   (signature-verified inbound, Graph API outbound); email has no direct
   transport in this build and rides the gateway webhook plane.
   ========================================================================= */

import { useSelfImpulse } from "@/lib/stores/os-store";
import { useState } from "react";
import { Plus, Trash2, Webhook } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { ChannelRecord, ChannelState, McpServerConfig, McpTransport } from "@shared/types";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  ConfirmDialog,
  FieldLabel,
  GhostButton,
  InfoChip,
  PanelCard,
  PrimaryButton,
  TabIntro,
  TextInput,
} from "./shared";
import { useSettings } from "./use-settings";
import { SignInAccountsPanel } from "./sign-in-accounts";
import { McpPinReviewsPanel } from "./mcp-pin-reviews-panel";

const TRANSPORTS: McpTransport[] = ["stdio", "http", "sse"];

export function ConnectionsTab() {
  const { settings, loading, error, setSettings, apply } = useSettings();
  const [busy, setBusy] = useState<string | null>(null);

  /* ——— MCP draft ——— */
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<McpTransport>("stdio");
  const [mcpCommand, setMcpCommand] = useState("");
  const [mcpArgs, setMcpArgs] = useState("");
  const [mcpUrl, setMcpUrl] = useState("");

  /* ——— channel drafts — unified webhook + Telegram (direct polling) ——— */
  const [channelName, setChannelName] = useState("");
  const [telegramName, setTelegramName] = useState("");
  const [telegramToken, setTelegramToken] = useState("");
  const [waPhoneId, setWaPhoneId] = useState("");
  const [waVerifyToken, setWaVerifyToken] = useState("");
  const [waAppSecret, setWaAppSecret] = useState("");
  const [waAccessToken, setWaAccessToken] = useState("");

  /* ————————————————————————————————————————————————————————
     MCP servers — settings save is the write path
     ———————————————————————————————————————————————————————— */

  const writeMcp = async (servers: McpServerConfig[], key: string): Promise<boolean> => {
    const api = window.selfimpulse;
    if (!api?.saveSettings) {
      toast.error("Desktop bridge unavailable", {
        description: "MCP servers are stored by the desktop app.",
      });
      return false;
    }
    setBusy(key);
    try {
      const saved = await api.saveSettings({ mcpServers: servers });
      setSettings(saved);
      return true;
    } catch (err) {
      toast.error("Could not save MCP servers", {
        description: err instanceof Error ? err.message : "settings write failed",
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const toggleMcp = async (server: McpServerConfig, enabled: boolean) => {
    if (!settings) return;
    const saved = await writeMcp(
      settings.mcpServers.map((row) => (row.id === server.id ? { ...row, enabled } : row)),
      `mcp:${server.id}`,
    );
    if (saved) {
      toast(
        enabled ? `${server.name} enabled` : `${server.name} paused`,
        {
          description: enabled
            ? "The main process restarts the server on the next settings change."
            : "Configured but not started; it can be enabled again at any time.",
        },
      );
    }
  };

  const removeMcp = async (server: McpServerConfig) => {
    if (!settings) return;
    const saved = await writeMcp(
      settings.mcpServers.filter((row) => row.id !== server.id),
      `mcp:${server.id}`,
    );
    if (saved) {
      toast(`${server.name} removed`, {
        description: "Its tools leave the catalog once the main process disconnects it.",
      });
    }
  };

  const addMcp = async () => {
    if (!settings) return;
    const name = mcpName.trim();
    if (!name) {
      toast.error("Name the server first", { description: "The name is what the tool list shows." });
      return;
    }
    let url: string | undefined;
    if (mcpTransport !== "stdio") {
      const raw = mcpUrl.trim();
      try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("scheme");
        url = raw;
      } catch {
        toast.error("Enter a valid http(s) URL", { description: "Remote MCP servers are reached by URL." });
        return;
      }
    } else if (!mcpCommand.trim()) {
      toast.error("Enter the command", { description: "stdio servers start from a command line." });
      return;
    }
    const config: McpServerConfig = {
      id: `mcp-${crypto.randomUUID()}`,
      name,
      transport: mcpTransport,
      command: mcpTransport === "stdio" ? mcpCommand.trim() : "",
      args:
        mcpTransport === "stdio"
          ? mcpArgs.trim().split(/\s+/).filter(Boolean)
          : [],
      ...(url ? { url } : {}),
      enabled: true,
      source: "manual",
    };
    const saved = await writeMcp([...settings.mcpServers, config], "mcp:add");
    if (saved) {
      setMcpName("");
      setMcpCommand("");
      setMcpArgs("");
      setMcpUrl("");
      toast.success(`${name} added`, {
        description: "Saved to settings — the main process connects it on the next restart.",
      });
    }
  };

  /* ————————————————————————————————————————————————————————
     Channels — the dedicated channel IPC, not the settings patch
     ———————————————————————————————————————————————————————— */

  const applyChannelState = (state: ChannelState) => apply({ channels: state.channels });

  const toggleChannel = async (channel: ChannelRecord, enabled: boolean) => {
    const api = window.selfimpulse;
    if (!api?.upsertChannel) {
      toast.error("Desktop bridge unavailable", {
        description: "Channels are managed by the desktop app.",
      });
      return;
    }
    setBusy(`channel:${channel.id}`);
    try {
      const state = await api.upsertChannel({
        id: channel.id,
        kind: channel.kind,
        name: channel.name,
        enabled,
      });
      applyChannelState(state);
      toast(enabled ? `${channel.name} enabled` : `${channel.name} paused`);
    } catch (err) {
      toast.error(`Could not update ${channel.name}`, {
        description: err instanceof Error ? err.message : "channel write failed",
      });
    } finally {
      setBusy(null);
    }
  };

  const removeChannel = async (channel: ChannelRecord) => {
    const api = window.selfimpulse;
    if (!api?.removeChannel) {
      toast.error("Desktop bridge unavailable");
      return;
    }
    setBusy(`channel:${channel.id}`);
    try {
      const state = await api.removeChannel(channel.id);
      applyChannelState(state);
      toast(`${channel.name} removed`, { description: "Its endpoint stops accepting messages." });
    } catch (err) {
      toast.error(`Could not remove ${channel.name}`, {
        description: err instanceof Error ? err.message : "channel write failed",
      });
    } finally {
      setBusy(null);
    }
  };

  const addChannel = async () => {
    const api = window.selfimpulse;
    if (!api?.upsertChannel) {
      toast.error("Desktop bridge unavailable");
      return;
    }
    const name = channelName.trim() || "Local webhook";
    setBusy("channel:add");
    try {
      const state = await api.upsertChannel({ kind: "webhook", name, enabled: true });
      applyChannelState(state);
      setChannelName("");
      toast.success(`${name} added`, {
        description: "The webhook token is generated and sealed by the main process.",
      });
    } catch (err) {
      toast.error("Could not add the webhook", {
        description: err instanceof Error ? err.message : "channel write failed",
      });
    } finally {
      setBusy(null);
    }
  };

  const addTelegram = async () => {
    const api = window.selfimpulse;
    if (!api?.upsertChannel) {
      toast.error("Desktop bridge unavailable");
      return;
    }
    const token = telegramToken.trim();
    if (!token) {
      toast.error("Paste the bot token first", {
        description: "Create the bot with BotFather (/newbot), then paste its token here. It is sealed locally and never shown again.",
      });
      return;
    }
    // Shape guard only (mirrors the main-process check): catches a pasted
    // chat id, bot name, or URL before the token is sealed and polling starts.
    if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(token)) {
      toast.error("That doesn't look like a bot token", {
        description: "Expected \"<bot id>:<token>\" from BotFather, with no spaces. Copy it exactly and try again.",
      });
      return;
    }
    const name = telegramName.trim() || "Telegram";
    setBusy("channel:telegram-add");
    try {
      const state = await api.upsertChannel({ kind: "telegram", name, enabled: true, token });
      applyChannelState(state);
      setTelegramName("");
      setTelegramToken("");
      toast.success(`${name} added`, {
        description: "Polling starts now. Inbound chats are deny-by-default — pair your chat id from the channel's pairing prompt before it can talk.",
      });
    } catch (err) {
      toast.error("Could not add Telegram", {
        description: err instanceof Error ? err.message : "channel write failed",
      });
    } finally {
      setBusy(null);
    }
  };

  const addWhatsApp = async () => {
    const api = window.selfimpulse;
    if (!api?.upsertChannel) {
      toast.error("Desktop bridge unavailable");
      return;
    }
    if (!waPhoneId.trim() || !waVerifyToken.trim() || !waAppSecret.trim() || !waAccessToken.trim()) {
      toast.error("Fill in all four WhatsApp fields first", {
        description: "Phone number ID, verify token, app secret, and access token all live in your WhatsApp → API Setup.",
      });
      return;
    }
    setBusy("channel:whatsapp-add");
    try {
      const state = await api.upsertChannel({
        kind: "whatsapp",
        name: "WhatsApp",
        enabled: true,
        whatsappPhoneId: waPhoneId.trim(),
        whatsappVerifyToken: waVerifyToken.trim(),
        token: `${waAppSecret.trim()}\n${waAccessToken.trim()}`
      });
      applyChannelState(state);
      setWaAppSecret("");
      setWaAccessToken("");
      toast.success("WhatsApp channel added", {
        description: "Point WhatsApp webhook callback at this machine's /inbound/<channel id> URL (public HTTPS tunnel or reverse proxy required — WhatsApp cannot reach loopback), use the same verify token, and subscribe to messages.",
      });
    } catch (err) {
      toast.error("Could not add WhatsApp", {
        description: err instanceof Error ? err.message : "channel write failed",
      });
    } finally {
      setBusy(null);
    }
  };

  const busyNow = busy !== null;

  return (
    <div className="space-y-5">
      <TabIntro
        title="Connections"
        description="Optional extras: the tools and message routes attached to this workspace. Nothing here is required — the app works without them."
      />

      {error && (
        <p className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          Could not read settings: {error}
        </p>
      )}

      {/* ————————————————— MCP servers ————————————————— */}
      <PanelCard
        title="MCP servers"
        description="Extra tools from outside services. Changes are saved and the desktop app restarts the affected servers."
      >
        {!settings ? (
          <EmptyState
            icon={Webhook}
            title={loading ? "Reading servers…" : "Settings unavailable"}
            description={loading ? undefined : "The desktop bridge did not answer."}
            className="py-8"
          />
        ) : settings.mcpServers.length === 0 ? (
          <EmptyState
            icon={Webhook}
            title="No MCP servers configured"
            description="Add a stdio command or a remote URL below. Only servers saved in settings are listed here."
            className="py-8"
          />
        ) : (
          <div className="divide-y divide-border">
            {settings.mcpServers.map((server) => {
              const remote = server.transport === "http" || server.transport === "sse";
              const commandLine = remote
                ? server.url ?? "no URL"
                : [server.command, ...server.args].join(" ");
              return (
                <div
                  key={server.id}
                  className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                        {server.name}
                      </p>
                      <InfoChip>{server.transport ?? "stdio"}</InfoChip>
                      {server.preset && (
                        <InfoChip className="capitalize">{server.preset}</InfoChip>
                      )}
                      {!server.enabled && <InfoChip>paused</InfoChip>}
                    </div>
                    <p
                      className="mt-0.5 truncate font-mono text-[length:var(--t-11)] text-muted-foreground"
                      title={commandLine}
                    >
                      {commandLine}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Switch
                      aria-label={`${server.enabled ? "Pause" : "Enable"} ${server.name}`}
                      checked={server.enabled}
                      disabled={busyNow}
                      onCheckedChange={(v) => void toggleMcp(server, v)}
                    />
                    <ConfirmDialog
                      trigger={
                        <GhostButton
                          icon={Trash2}
                          tone="danger"
                          className="h-7 px-2 text-[length:var(--t-12)]"
                          disabled={busyNow}
                        >
                          Remove
                        </GhostButton>
                      }
                      title={`Remove ${server.name}?`}
                      description="The server entry is deleted from settings and its tools leave the catalog. Installed files stay on disk."
                      confirmLabel="Remove server"
                      onConfirm={() => void removeMcp(server)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* ——— add form ——— */}
        <div className="mt-4 grid gap-2.5 border-t border-border pt-3.5 sm:grid-cols-2">
          <div>
            <FieldLabel htmlFor="mcp-name">Name</FieldLabel>
            <TextInput
              id="mcp-name"
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="Filesystem tools"
            />
          </div>
          <div>
            <FieldLabel>Transport</FieldLabel>
            <Select value={mcpTransport} onValueChange={(v) => setMcpTransport(v as McpTransport)}>
              <SelectTrigger className="h-9 w-full rounded-lg border-border bg-secondary/50 text-[length:var(--t-13)]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TRANSPORTS.map((transport) => (
                  <SelectItem key={transport} value={transport} className="text-[length:var(--t-13)]">
                    {transport}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {mcpTransport === "stdio" ? (
            <>
              <div>
                <FieldLabel htmlFor="mcp-command">Command</FieldLabel>
                <TextInput
                  id="mcp-command"
                  mono
                  value={mcpCommand}
                  onChange={(e) => setMcpCommand(e.target.value)}
                  placeholder="npx"
                />
              </div>
              <div>
                <FieldLabel htmlFor="mcp-args" hint="space separated">
                  Arguments
                </FieldLabel>
                <TextInput
                  id="mcp-args"
                  mono
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="-y @modelcontextprotocol/server-filesystem"
                />
              </div>
            </>
          ) : (
            <div className="sm:col-span-2">
              <FieldLabel htmlFor="mcp-url">Server URL</FieldLabel>
              <TextInput
                id="mcp-url"
                mono
                value={mcpUrl}
                onChange={(e) => setMcpUrl(e.target.value)}
                placeholder="https://mcp.example.com/sse"
              />
            </div>
          )}
          <div className="flex justify-end sm:col-span-2">
            <PrimaryButton
              icon={Plus}
              onClick={() => void addMcp()}
              disabled={busyNow || !settings}
              spinning={busy === "mcp:add"}
            >
              Add server
            </PrimaryButton>
          </div>
        </div>
      </PanelCard>

      {/* ————————————————— Channels ————————————————— */}
      <PanelCard
        title="Channels"
        description="Ways for messages to reach your assistant, such as a webhook or a chat bot."
      >
        {!settings ? (
          <EmptyState
            icon={Webhook}
            title={loading ? "Reading channels…" : "Settings unavailable"}
            description={loading ? undefined : "The desktop bridge did not answer."}
            className="py-8"
          />
        ) : settings.channels.length === 0 ? (
          <EmptyState
            icon={Webhook}
            title="No channels configured"
            description="Add the unified webhook or a Telegram bot below to accept inbound messages on this machine."
            className="py-8"
          />
        ) : (
          <div className="divide-y divide-border">
            {settings.channels.map((channel) => (
              <div
                key={channel.id}
                className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                      {channel.name}
                    </p>
                    <InfoChip>{channel.kind}</InfoChip>
                    {channel.hasToken && <InfoChip>token sealed</InfoChip>}
                    {(channel.kind === "whatsapp" || channel.kind === "email") && (
                      <InfoChip>no direct transport</InfoChip>
                    )}
                    {!channel.enabled && <InfoChip>off</InfoChip>}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {[
                      channel.kind === "webhook"
                        ? `/inbound/${channel.id}${channel.port ? ` · :${channel.port}` : ""}`
                        : channel.kind === "telegram"
                          ? "long polling"
                          : "no direct transport",
                      `${channel.messagesIn} in / ${channel.messagesOut} out`,
                      channel.lastMessageAt ? timeAgo(channel.lastMessageAt) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {channel.error && (
                    <p className="mt-0.5 text-[length:var(--t-11)] text-destructive">{channel.error}</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Switch
                    aria-label={`${channel.enabled ? "Pause" : "Enable"} ${channel.name}`}
                    checked={channel.enabled}
                    disabled={busyNow || (channel.kind !== "webhook" && channel.kind !== "telegram")}
                    onCheckedChange={(v) => void toggleChannel(channel, v)}
                  />
                  <ConfirmDialog
                    trigger={
                      <GhostButton
                        icon={Trash2}
                        tone="danger"
                        className="h-7 px-2 text-[length:var(--t-12)]"
                        disabled={busyNow}
                      >
                        Remove
                      </GhostButton>
                    }
                    title={`Remove ${channel.name}?`}
                    description="The channel record is deleted and its endpoint stops accepting messages. The sealed token is discarded with it."
                    confirmLabel="Remove channel"
                    onConfirm={() => void removeChannel(channel)}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-3.5">
          <div className="min-w-0 flex-1">
            <FieldLabel htmlFor="channel-name">Webhook name</FieldLabel>
            <TextInput
              id="channel-name"
              value={channelName}
              onChange={(e) => setChannelName(e.target.value)}
              placeholder="Local webhook"
              onKeyDown={(e) => e.key === "Enter" && void addChannel()}
            />
          </div>
          <PrimaryButton
            icon={Plus}
            onClick={() => void addChannel()}
            disabled={busyNow || !settings}
            spinning={busy === "channel:add"}
          >
            Add webhook
          </PrimaryButton>
        </div>
        <p className="mt-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The webhook token is generated and sealed server-side and is never shown in this
          window.
        </p>

        {/* Telegram — direct bot polling, token sealed locally */}
        <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-3.5">
          <div className="min-w-0 flex-1">
            <FieldLabel htmlFor="telegram-name">Telegram name</FieldLabel>
            <TextInput
              id="telegram-name"
              value={telegramName}
              onChange={(e) => setTelegramName(e.target.value)}
              placeholder="My Telegram bot"
            />
          </div>
          <div className="min-w-0 flex-1">
            <FieldLabel htmlFor="telegram-token">Bot token</FieldLabel>
            <input
              id="telegram-token"
              type="password"
              value={telegramToken}
              onChange={(e) => setTelegramToken(e.target.value)}
              placeholder="BotFather token"
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(e) => e.key === "Enter" && void addTelegram()}
              className="h-9 w-full rounded-lg border border-border bg-background/60 px-2.5 font-mono text-[length:var(--t-13)] text-foreground outline-none transition-colors placeholder:font-sans placeholder:text-muted-foreground focus-visible:border-ring/50"
            />
          </div>
          <PrimaryButton
            icon={Plus}
            onClick={() => void addTelegram()}
            disabled={busyNow || !settings || !telegramToken.trim()}
            spinning={busy === "channel:telegram-add"}
          >
            Add Telegram
          </PrimaryButton>
        </div>
        <p className="mt-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Create the bot with BotFather (<span className="font-mono">/newbot</span>), then paste
          its token. Inbound chats are deny-by-default: pair your chat id when it first messages
          the bot, and only paired chats can talk. The token is sealed locally and never shown
          again.
        </p>

        {/* WhatsApp — Cloud API direct transport (signature-verified inbound,
            Graph API outbound). WhatsApp requires a public HTTPS callback. */}
        <div className="mt-4 rounded-xl border border-border bg-secondary/30 px-3.5 py-3">
          <p className="text-[length:var(--t-13)] font-medium text-foreground">WhatsApp</p>
          <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            Direct Cloud API transport: inbound messages are verified with the{" "}
            <span className="font-mono">X-Hub-Signature-256</span> HMAC against your app secret,
            replies go out through the Graph API. WhatsApp requires a public HTTPS callback URL —
            expose this machine's channel port through your tunnel or reverse proxy, then set
            the callback to{" "}
            <span className="font-mono">https://&lt;your-host&gt;/inbound/&lt;channel id&gt;</span>{" "}
            with the same verify token, and subscribe to{" "}
            <span className="font-mono">messages</span>. Both secrets are sealed locally and
            never shown again.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="wa-phone-id">Phone number ID</FieldLabel>
              <TextInput
                id="wa-phone-id"
                value={waPhoneId}
                onChange={(e) => setWaPhoneId(e.target.value)}
                placeholder="WhatsApp → API Setup"
              />
            </div>
            <div>
              <FieldLabel htmlFor="wa-verify-token">Webhook verify token (invent one)</FieldLabel>
              <TextInput
                id="wa-verify-token"
                value={waVerifyToken}
                onChange={(e) => setWaVerifyToken(e.target.value)}
                placeholder="Same value in WhatsApp webhook config"
              />
            </div>
            <div>
              <FieldLabel htmlFor="wa-app-secret">App secret</FieldLabel>
              <input
                id="wa-app-secret"
                type="password"
                value={waAppSecret}
                onChange={(e) => setWaAppSecret(e.target.value)}
                placeholder="Verifies inbound signatures"
                autoComplete="off"
                spellCheck={false}
                className="h-9 w-full rounded-lg border border-border bg-background/60 px-2.5 font-mono text-[length:var(--t-13)] text-foreground outline-none transition-colors placeholder:font-sans placeholder:text-muted-foreground focus-visible:border-ring/50"
              />
            </div>
            <div>
              <FieldLabel htmlFor="wa-access-token">Access token</FieldLabel>
              <input
                id="wa-access-token"
                type="password"
                value={waAccessToken}
                onChange={(e) => setWaAccessToken(e.target.value)}
                placeholder="Sends outbound messages"
                autoComplete="off"
                spellCheck={false}
                onKeyDown={(e) => e.key === "Enter" && void addWhatsApp()}
                className="h-9 w-full rounded-lg border border-border bg-background/60 px-2.5 font-mono text-[length:var(--t-13)] text-foreground outline-none transition-colors placeholder:font-sans placeholder:text-muted-foreground focus-visible:border-ring/50"
              />
            </div>
          </div>
          <div className="mt-3">
            <PrimaryButton
              icon={Plus}
              onClick={() => void addWhatsApp()}
              disabled={busyNow || !settings}
              spinning={busy === "channel:whatsapp-add"}
            >
              Add WhatsApp
            </PrimaryButton>
          </div>
        </div>
      </PanelCard>

      <McpPinReviewsPanel />

      <SignInAccountsPanel />

      <AppsPanel />
    </div>
  );
}

/* Mail, calendar and the rest are connected on their own page; there is one
   place to add the key, not two that disagree. */
function AppsPanel() {
  const setModule = useSelfImpulse((s) => s.setModule);
  return (
    <PanelCard
      title="Connected apps"
      description="Mail, calendar, documents, customers and more. Your agents can look in them, and ask you before changing anything."
    >
      <div className="mt-3">
        <GhostButton onClick={() => setModule("connectors")}>Open connected apps</GhostButton>
      </div>
    </PanelCard>
  );
}
