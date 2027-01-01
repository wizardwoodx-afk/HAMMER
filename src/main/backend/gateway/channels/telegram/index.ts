/**
 * Telegram Channel Plugin — native Telegram integration for Autopilot.
 *
 * Uses Telegraf for bot connection and Telegram Bot API.
 * SelfImpulse Autopilot — fully native, no external gateway dependency.
 */
import { Telegraf, Context } from "telegraf";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, botTokenFields, commonChannelFields } from "../../plugins";

/** Media fields of a Telegraf message read by this channel. */
interface TelegramAttachmentMessage {
  photo?: Array<{ file_id: string }>;
  document?: { file_name?: string; mime_type?: string };
  video?: { file_id: string };
  audio?: { file_id: string };
  voice?: { file_id: string };
}

export class TelegramChannelPlugin extends BaseChannelPlugin {
  private bot: Telegraf<Context> | null = null;
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();

  readonly manifest: ChannelConfigSchema = {
    id: "telegram",
    name: "Telegram",
    description: "Connect Autopilot to Telegram chats and channels",
    icon: "telegram",
    category: "messaging",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      ...botTokenFields,
      {
        key: "allowedChats",
        label: "Allowed Chat IDs",
        type: "textarea",
        required: false,
        placeholder: "-1001234567890\n123456789",
        help: "Comma or newline separated chat IDs (negative for groups/channels)",
      },
      {
        key: "respondToGroups",
        label: "Respond in Groups",
        type: "boolean",
        required: false,
        default: true,
        help: "Allow Autopilot to respond in group chats",
      },
      {
        key: "respondToChannels",
        label: "Respond in Channels",
        type: "boolean",
        required: false,
        default: false,
        help: "Allow Autopilot to respond in channel posts",
      },
      {
        key: "webhookUrl",
        label: "Webhook URL",
        type: "string",
        required: false,
        placeholder: "https://your-domain.com/telegram/webhook",
        help: "Public URL for webhook mode (optional, uses long polling by default)",
      },
      {
        key: "secretToken",
        label: "Secret Token",
        type: "password",
        required: false,
        placeholder: "Optional secret for webhook verification",
        help: "Secret token to verify webhook requests",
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
      throw new Error("Telegram bot token not configured");
    }

    this.bot = new Telegraf<Context>(token);

    this.bot.on("message", (ctx) => this.handleMessage(ctx));
    this.bot.on("edited_message", () => this.handleMessageEdit());
    this.bot.on("channel_post", () => this.handleChannelPost());
    this.bot.on("edited_channel_post", () => this.handleChannelPostEdit());

    this.bot.catch((error: unknown, _ctx: Context) => {
      const err = error instanceof Error ? error : new Error(String(error));
      console.error("[Autopilot:Telegram] Error:", err);
      this.emitConnectionChange(false, err.message);
    });

    try {
      const webhookUrl = this.config.webhookUrl as string;
      if (webhookUrl) {
        await this.bot.telegram.setWebhook(webhookUrl, {
          secret_token: this.config.secretToken as string,
        });
        console.log("[Autopilot:Telegram] Webhook set");
      } else {
        await this.bot.launch({ dropPendingUpdates: true });
        console.log("[Autopilot:Telegram] Long polling started");
      }
      this.connected = true;
      this.emitConnectionChange(true, webhookUrl ? "Webhook active" : "Long polling active");
    } catch (error) {
      this.connecting = false;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    if (this.bot) {
      await this.bot.stop();
      this.bot = null;
    }
    this.connected = false;
    this.connecting = false;
    this.emitConnectionChange(false, "Disconnected");
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.bot || !this.connected) {
      throw new Error("Telegram bot not connected");
    }

    const chatId = message.peer?.id;
    if (!chatId) {
      throw new Error("No chat ID in outbound message");
    }

    try {
      await this.bot.telegram.sendMessage(chatId, message.text, {
        parse_mode: "HTML",
      });
    } catch (error) {
      console.error("[Autopilot:Telegram] Send failed:", error);
      throw error;
    }
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected,
      linkState: this.connected ? "linked" : "not-linked",
      detail: this.connected ? "Bot running" : "Disconnected",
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
      respondToGroups: true,
      respondToChannels: false,
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }

  private handleMessage(ctx: Context): void {
    const msg = ctx.message;
    if (!msg || "text" in msg === false) return;

    const chatId = msg.chat.id.toString();
    const allowedChats = (this.config.allowedChats as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedChats.length > 0 && !allowedChats.includes(chatId)) return;

const isGroup = msg.chat.type === "group" || msg.chat.type === "supergroup";
    const isChannel = (msg.chat as { type: string }).type === "channel";

    if (isGroup && !(this.config.respondToGroups as boolean)) return;
    // Channel posts are handled separately via channel_post event

    const inbound = this.buildInboundMessage(
      "telegram",
      chatId,
      {
        kind: isChannel ? "channel" : isGroup ? "group" : "direct",
        id: chatId,
      },
      msg.text ?? "",
      this.extractAttachments(msg)
    );

    for (const handler of this.messageHandlers) {
      try {
        handler(inbound);
      } catch (error) {
        console.error("[Autopilot:Telegram] Inbound handler error:", error);
      }
    }
  }

  private handleMessageEdit(): void {
    // Handle message edits
  }

  private handleChannelPost(): void {
    // Handle channel posts
  }

  private handleChannelPostEdit(): void {
    // Handle channel post edits
  }

  private extractAttachments(rawMsg: unknown): InboundMessage["attachments"] {
    const msg = rawMsg as TelegramAttachmentMessage;
    const attachments: InboundMessage["attachments"] = [];
    if (msg.photo) {
      const largest = msg.photo[msg.photo.length - 1];
      attachments.push({ name: `photo_${largest.file_id}.jpg`, mime: "image/jpeg" });
    }
    if (msg.document) {
      attachments.push({ name: msg.document.file_name ?? "document", mime: msg.document.mime_type });
    }
    if (msg.video) {
      attachments.push({ name: `video_${msg.video.file_id}.mp4`, mime: "video/mp4" });
    }
    if (msg.audio) {
      attachments.push({ name: `audio_${msg.audio.file_id}.mp3`, mime: "audio/mpeg" });
    }
    if (msg.voice) {
      attachments.push({ name: `voice_${msg.voice.file_id}.ogg`, mime: "audio/ogg" });
    }
    return attachments.length > 0 ? attachments : undefined;
  }
}

