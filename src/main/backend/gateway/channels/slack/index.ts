/**
 * Slack Channel Plugin â€” native Slack integration for Autopilot.
 *
 * Uses Slack Bolt SDK for bot connection and Slack Web API.
 * SelfImpulse Autopilot â€” fully native, no external gateway dependency.
 */
import { App, LogLevel } from "@slack/bolt";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, botTokenFields, oauth2Fields, commonChannelFields } from "../../plugins";

/** Fields of a Bolt message/app-mention event read by this channel. */
interface SlackMessageEventLike {
  bot_id?: string;
  subtype?: string;
  channel: string;
  channel_type?: string;
  team_id?: string;
  text?: string;
  files?: Array<{ name: string; mimetype?: string }>;
}

export class SlackChannelPlugin extends BaseChannelPlugin {
  private app: App | null = null;
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();

  readonly manifest: ChannelConfigSchema = {
    id: "slack",
    name: "Slack",
    description: "Connect Autopilot to Slack workspaces",
    icon: "slack",
    category: "collaboration",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      ...botTokenFields,
      ...oauth2Fields,
      {
        key: "appToken",
        label: "App-Level Token",
        type: "password",
        required: true,
        placeholder: "xapp-...",
        help: "App-level token with connections:write scope for Socket Mode",
      },
      {
        key: "allowedChannels",
        label: "Allowed Channel IDs",
        type: "textarea",
        required: false,
        placeholder: "C1234567890\nC0987654321",
        help: "Comma or newline separated channel IDs to listen in (optional)",
      },
      {
        key: "respondToDms",
        label: "Respond to DMs",
        type: "boolean",
        required: false,
        default: true,
        help: "Allow Autopilot to respond in direct messages",
      },
      {
        key: "mentionOnly",
        label: "Only Respond to Mentions",
        type: "boolean",
        required: false,
        default: false,
        help: "Only respond when @mentioned in channels",
      },
    ],
    capabilities: {
      inbound: true,
      outbound: true,
      media: true,
      threads: true,
      reactions: true,
      editing: true,
      deletion: true,
      typing: true,
      readReceipts: false,
    },
  };

  async connect(): Promise<void> {
    if (this.connected || this.connecting) return;
    this.connecting = true;

    const botToken = this.config.botToken as string;
    const appToken = this.config.appToken as string;
    const signingSecret = this.config.signingSecret as string;

    if (!botToken || !appToken) {
      throw new Error("Slack bot token and app token required");
    }

    this.app = new App({
      token: botToken,
      ...(signingSecret ? { signingSecret } : {}),
      logLevel: LogLevel.INFO,
      socketMode: true,
      appToken: appToken,
    });

    this.app.event("app_mention", async ({ event }) => {
      await this.handleMessage(event, true);
    });

    this.app.event("message", async ({ event }) => {
      if (event.subtype) return; // Skip bot messages, edits, etc.
      await this.handleMessage(event, false);
    });

    this.app.event("reaction_added", async () => {
      this.handleReaction();
    });

    this.app.event("reaction_removed", async () => {
      this.handleReaction();
    });

this.app.error(async (error) => {
      console.error("[Autopilot:Slack] Error:", error);
      this.emitConnectionChange(false, error.message);
    });

    try {
      await this.app.start();
      this.connected = true;
      console.log("[Autopilot:Slack] Connected via Socket Mode");
      this.emitConnectionChange(true, "Connected via Socket Mode");
    } catch (error) {
      this.connecting = false;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    if (this.app) {
      await this.app.stop();
      this.app = null;
    }
    this.connected = false;
    this.connecting = false;
    this.emitConnectionChange(false, "Disconnected");
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.app || !this.connected) {
      throw new Error("Slack app not connected");
    }

    const channelId = message.peer?.id;
    if (!channelId) {
      throw new Error("No channel ID in outbound message");
    }

    try {
      await this.app.client.chat.postMessage({
        channel: channelId,
        text: message.text,
      });
    } catch (error) {
      console.error("[Autopilot:Slack] Send failed:", error);
      throw error;
    }
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected,
      linkState: this.connected ? "linked" : "not-linked",
      detail: this.connected ? "Connected via Socket Mode" : "Disconnected",
      accounts: [],
    };
  }

  onInbound(handler: (message: InboundMessage) => void): void {
    this.messageHandlers.add(handler);
  }

  onConnectionChange(handler: (connected: boolean, detail?: string) => void): void {
    this.connectionHandlers.add(handler);
  }

  validateConfig(config: Record<string, unknown>): { valid: boolean; errors: string[] } {
    return super.validateConfig(config);
  }

  getDefaultConfig(): Record<string, unknown> {
    return {
      ...super.getDefaultConfig(),
      respondToDms: true,
      mentionOnly: false,
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }

  private async handleMessage(rawEvent: unknown, isMention: boolean): Promise<void> {
    const event = rawEvent as SlackMessageEventLike;
    if (event.bot_id) return; // Skip bot messages
    if (event.subtype) return;

    const allowedChannels = (this.config.allowedChannels as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedChannels.length > 0 && !allowedChannels.includes(event.channel)) return;

    const isDM = event.channel_type === "im";
    if (isDM && !(this.config.respondToDms as boolean)) return;

    const mentionOnly = this.config.mentionOnly as boolean;
    if (mentionOnly && !isMention && !isDM) return;

    const inbound = this.buildInboundMessage(
      "slack",
      event.team_id ?? "unknown",
      {
        kind: isDM ? "direct" : "channel",
        id: event.channel,
      },
      event.text ?? "",
      event.files?.map((f) => ({ name: f.name, mime: f.mimetype }))
    );

    for (const handler of this.messageHandlers) {
      try {
        handler(inbound);
      } catch (error) {
        console.error("[Autopilot:Slack] Inbound handler error:", error);
      }
    }
  }

  private handleReaction(): void {
    // Handle reactions if needed
  }
}




