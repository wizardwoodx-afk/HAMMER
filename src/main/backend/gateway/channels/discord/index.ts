/**
 * Discord Channel Plugin — native Discord integration for Autopilot.
 *
 * Uses Discord.js for bot connection and Discord REST API for webhooks.
 * SelfImpulse Autopilot — fully native, no external gateway dependency.
 */
import { Client, GatewayIntentBits, Events, Message, TextChannel, DMChannel, PartialMessage } from "discord.js";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, botTokenFields, commonChannelFields } from "../../plugins";

export class DiscordChannelPlugin extends BaseChannelPlugin {
  private client: Client | null = null;
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();

  readonly manifest: ChannelConfigSchema = {
    id: "discord",
    name: "Discord",
    description: "Connect Autopilot to Discord servers and DMs",
    icon: "discord",
    category: "messaging",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      ...botTokenFields,
      {
        key: "guildId",
        label: "Guild (Server) ID",
        type: "string",
        required: false,
        placeholder: "123456789012345678",
        help: "Limit bot to a specific server (optional)",
      },
      {
        key: "allowedChannels",
        label: "Allowed Channel IDs",
        type: "textarea",
        required: false,
        placeholder: "123456789012345678\n987654321098765432",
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
        key: "commandPrefix",
        label: "Command Prefix",
        type: "string",
        required: false,
        default: "!",
        help: "Prefix for slash commands (not used for mentions)",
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

    const token = this.config.botToken as string;
    if (!token) {
      throw new Error("Discord bot token not configured");
    }

    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
    });

    this.client.on(Events.ClientReady, () => {
      console.log(`[Autopilot:Discord] Connected as ${this.client?.user?.tag}`);
      this.emitConnectionChange(true, `Connected as ${this.client?.user?.tag}`);
    });

    this.client.on(Events.MessageCreate, (message: Message) => {
      this.handleMessage(message);
    });

    this.client.on(Events.MessageUpdate, (_oldMessage: Message | PartialMessage, newMessage: Message | PartialMessage) => {
      if (newMessage.partial) return;
      this.handleMessageUpdate();
    });

    this.client.on(Events.MessageDelete, () => {
      this.handleMessageDelete();
    });

    this.client.on(Events.MessageReactionAdd, () => {
      this.handleReaction();
    });

    this.client.on(Events.MessageReactionRemove, () => {
      this.handleReaction();
    });

    this.client.on(Events.Error, (error: Error) => {
      console.error("[Autopilot:Discord] Error:", error);
      this.emitConnectionChange(false, error.message);
    });

    try {
      await this.client.login(token);
      this.connected = true;
    } catch (error) {
      this.connecting = false;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    if (this.client) {
      await this.client.destroy();
      this.client = null;
    }
    this.connected = false;
    this.connecting = false;
    this.emitConnectionChange(false, "Disconnected");
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.client || !this.connected) {
      throw new Error("Discord client not connected");
    }

    const channelId = message.peer?.id;
    if (!channelId) {
      throw new Error("No channel ID in outbound message");
    }

    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased()) {
        throw new Error(`Channel not found or not text-based: ${channelId}`);
      }

      if ("send" in channel) {
        await channel.send(message.text);
      }
    } catch (error) {
      console.error("[Autopilot:Discord] Send failed:", error);
      throw error;
    }
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected,
      linkState: this.connected ? "linked" : "not-linked",
      detail: this.connected ? `Logged in as ${this.client?.user?.tag}` : "Disconnected",
      accounts: this.client?.user ? [{
        id: this.client.user.id,
        name: this.client.user.tag,
        linked: true,
        label: this.client.user.tag,
      }] : [],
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
      commandPrefix: "!",
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }

  private handleMessage(message: Message): void {
    if (message.author.bot) return;
    if (message.system) return;

    const guildId = this.config.guildId as string | undefined;
    if (guildId && message.guildId !== guildId) return;

    const allowedChannels = (this.config.allowedChannels as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedChannels.length > 0 && !allowedChannels.includes(message.channelId)) return;

    const isDM = message.channel instanceof DMChannel;
    if (isDM && !(this.config.respondToDms as boolean)) return;

    const inbound = this.buildInboundMessage(
      "discord",
      message.guildId ?? "dm",
      {
        kind: isDM ? "direct" : message.channel instanceof TextChannel ? "channel" : "group",
        id: message.channelId,
      },
      message.content,
      message.attachments.size > 0 ? Array.from(message.attachments.values()).map(a => ({
        name: a.name,
        mime: a.contentType ?? undefined,
      })) : undefined
    );

    for (const handler of this.messageHandlers) {
      try {
        handler(inbound);
      } catch (error) {
        console.error("[Autopilot:Discord] Inbound handler error:", error);
      }
    }
  }

  private handleMessageUpdate(): void {
    // Handle message edits if needed
  }

  private handleMessageDelete(): void {
    // Handle message deletions if needed
  }

  private handleReaction(): void {
    // Handle reactions if needed
  }
}