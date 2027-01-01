/**
 * Google Chat Channel Plugin â€” native Google Chat integration for Autopilot.
 *
 * Uses Google Chat API with service account authentication.
 * SelfImpulse Autopilot â€” fully native, no external gateway dependency.
 */
import type { Auth, chat_v1 } from "googleapis";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, commonChannelFields, oauth2Fields } from "../../plugins";

/** Fields of a Google Chat webhook payload read by this channel. */
interface GoogleChatWebhookAttachment {
  filename: string;
  contentType?: string;
}

interface GoogleChatWebhookMessage {
  text?: string;
  attachment?: GoogleChatWebhookAttachment[];
}

interface GoogleChatWebhookSpace {
  type?: string;
  name: string;
}

interface GoogleChatWebhookEvent {
  message: GoogleChatWebhookMessage;
  space: GoogleChatWebhookSpace;
}

interface GoogleChatWebhookRequest {
  body?: GoogleChatWebhookEvent;
}

export class GoogleChatChannelPlugin extends BaseChannelPlugin {
  private chat: chat_v1.Chat | null = null;
  private auth: Auth.GoogleAuth | null = null;
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();
  private pubsubSubscription: string | null = null;

  readonly manifest: ChannelConfigSchema = {
    id: "googlechat",
    name: "Google Chat",
    description: "Connect Autopilot to Google Chat spaces and DMs",
    icon: "googlechat",
    category: "collaboration",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      ...oauth2Fields,
      {
        key: "serviceAccountKey",
        label: "Service Account Key (JSON)",
        type: "textarea",
        required: true,
        placeholder: '{"type":"service_account","project_id":"...","private_key":"...","client_email":"..."}',
        help: "Service account JSON key with Google Chat API access",
      },
      {
        key: "projectId",
        label: "Google Cloud Project ID",
        type: "string",
        required: true,
        placeholder: "my-project-123",
        help: "Google Cloud project ID",
      },
      {
        key: "allowedSpaces",
        label: "Allowed Space Names",
        type: "textarea",
        required: false,
        placeholder: "spaces/AAAA...BBBB\nspaces/CCCC...DDDD",
        help: "Comma or newline separated space resource names (optional)",
      },
      {
        key: "respondToDms",
        label: "Respond to DMs",
        type: "boolean",
        required: false,
        default: true,
        help: "Allow Autopilot to respond in direct messages",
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
      typing: false,
      readReceipts: false,
    },
  };

  async connect(): Promise<void> {
    if (this.connected || this.connecting) return;
    this.connecting = true;

    const serviceAccountKey = this.config.serviceAccountKey as string;
    const projectId = this.config.projectId as string;

    if (!serviceAccountKey || !projectId) {
      throw new Error("Google Chat service account key and project ID required");
    }

    try {
      const { google } = await import("googleapis");
      const key = JSON.parse(serviceAccountKey);
      const auth = new google.auth.GoogleAuth({
        credentials: key,
        scopes: ["https://www.googleapis.com/auth/chat.bot"],
      });
      this.auth = auth;

      this.chat = google.chat({ version: "v1", auth });

      // Test connection
      await this.chat.spaces.list({ pageSize: 1 });

      this.connected = true;
      this.emitConnectionChange(true, "Connected to Google Chat API");

      // Note: For real-time messages, you'd need to set up a Pub/Sub subscription
      // to receive events from Google Chat. This is a simplified version.
      console.log("[Autopilot:GoogleChat] Connected (outbound only - inbound requires Pub/Sub setup)");
    } catch (error) {
      this.connecting = false;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.chat = null;
    this.auth = null;
    this.connected = false;
    this.connecting = false;
    this.emitConnectionChange(false, "Disconnected");
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.chat || !this.connected) {
      throw new Error("Google Chat client not connected");
    }

    const spaceName = message.peer?.id;
    if (!spaceName) {
      throw new Error("No space name in outbound message");
    }

    try {
      await this.chat.spaces.messages.create({
        parent: spaceName,
        requestBody: {
          text: message.text,
        },
      });
    } catch (error) {
      console.error("[Autopilot:GoogleChat] Send failed:", error);
      throw error;
    }
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected,
      linkState: this.connected ? "linked" : "not-linked",
      detail: this.connected ? "API connected (outbound)" : "Disconnected",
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
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }

  /** Handle incoming webhook from Google Chat (requires Pub/Sub setup). */
  async handleWebhook(req: unknown): Promise<void> {
    const event = (req as GoogleChatWebhookRequest).body;
    if (!event || !event.message) return;

    const message = event.message;
    const space = event.space;

    const isDM = space.type === "DM";
    if (isDM && !(this.config.respondToDms as boolean)) return;

    const allowedSpaces = (this.config.allowedSpaces as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedSpaces.length > 0 && !allowedSpaces.includes(space.name)) return;

    const inbound = this.buildInboundMessage(
      "googlechat",
      space.name,
      {
        kind: isDM ? "direct" : "channel",
        id: space.name,
      },
      message.text ?? "",
      message.attachment?.map((a) => ({ name: a.filename, mime: a.contentType }))
    );

    for (const handler of this.messageHandlers) {
      try {
        handler(inbound);
      } catch (error) {
        console.error("[Autopilot:GoogleChat] Inbound handler error:", error);
      }
    }
  }
}




