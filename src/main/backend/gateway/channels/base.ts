/**
 * Base Channel Plugin — common functionality for all Autopilot channels.
 */
import { EventEmitter } from "node:events";
import type {
  ChannelPlugin,
  ChannelConfigSchema,
  ChannelConfigField,
  InboundMessage,
  OutboundMessage,
  AutopilotChannelStatus,
} from "../plugins";

export abstract class BaseChannelPlugin extends EventEmitter implements ChannelPlugin {
  /** Current configuration. */
  public config: Record<string, unknown> = {};

  /** Whether the channel is currently connected. */
  public connected = false;

  /** Whether a connection attempt is in progress. */
  public connecting = false;

  abstract readonly manifest: ChannelConfigSchema;

  constructor() {
    super();
    this.setMaxListeners(100);
  }

  /** Initialize the plugin with configuration. Must be called before connect(). */
  async initialize(config: Record<string, unknown>): Promise<void> {
    const validation = this.validateConfig(config);
    if (!validation.valid) {
      throw new Error(`Invalid config: ${validation.errors.join(", ")}`);
    }
    this.config = { ...this.getDefaultConfig(), ...config };
  }

  abstract connect(): Promise<void>;

  abstract disconnect(): Promise<void>;

  abstract send(message: OutboundMessage): Promise<void>;

  /** Get current channel status. */
  async status(): Promise<AutopilotChannelStatus> {
    return {
      id: this.manifest.id,
      name: this.manifest.name,
      connected: this.connected,
      linkState: this.connected ? "linked" : "not-linked",
      accounts: [],
      pluginId: this.manifest.id,
      state: this.connected ? "connected" : "disconnected",
    };
  }

  /** Register handler for inbound messages. */
  onInbound(handler: (message: InboundMessage) => void): void {
    this.on("inbound", handler);
  }

  /** Register handler for connection state changes. */
  onConnectionChange(handler: (connected: boolean, detail?: string) => void): void {
    this.on("connectionChange", handler);
  }

  /** Emit an inbound message to all registered handlers. */
  protected emitInbound(message: InboundMessage): void {
    this.emit("inbound", message);
  }

  /** Emit a connection state change to all registered handlers. */
  protected emitConnectionChange(connected: boolean, detail?: string): void {
    this.connected = connected;
    this.emit("connectionChange", connected, detail);
  }

  /** Validate configuration against manifest schema. */
  validateConfig(config: Record<string, unknown>): { valid: boolean; errors: string[] } {
    const errors: string[] = [];
    for (const field of this.manifest.fields) {
      if (field.required && (config[field.key] === undefined || config[field.key] === "")) {
        errors.push(`${field.label} is required`);
      }
      if (config[field.key] !== undefined && field.pattern) {
        const regex = new RegExp(field.pattern);
        if (!regex.test(String(config[field.key]))) {
          errors.push(`${field.label} format is invalid`);
        }
      }
    }
    return { valid: errors.length === 0, errors };
  }

  /** Get default configuration from manifest. */
  getDefaultConfig(): Record<string, unknown> {
    const defaults: Record<string, unknown> = {};
    for (const field of this.manifest.fields) {
      if (field.default !== undefined) {
        defaults[field.key] = field.default;
      }
    }
    return defaults;
  }

  /** Cleanup and destroy the plugin. */
  async destroy(): Promise<void> {
    await this.disconnect();
    this.removeAllListeners();
  }

  /** Generate a session key for this channel/account/peer. */
  protected buildSessionKey(channel: string, accountId: string, peer: InboundMessage["peer"]): string {
    return `autopilot:${channel}:${accountId}:${peer.kind}:${peer.id}`;
  }

  /** Generate a unique message ID. */
  protected generateMessageId(): string {
    return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /** Build an inbound message from platform-specific data. */
  protected buildInboundMessage(
    channel: string,
    accountId: string,
    peer: InboundMessage["peer"],
    text: string,
    attachments?: InboundMessage["attachments"]
  ): InboundMessage {
    return {
      messageId: this.generateMessageId(),
      channel,
      accountId,
      peer,
      text,
      attachments,
      receivedAt: Date.now(),
    };
  }
}

/** Common configuration fields used by many channels. */
export const commonChannelFields: ChannelConfigField[] = [
  {
    key: "enabled",
    label: "Enabled",
    type: "boolean",
    required: false,
    default: true,
    help: "Enable or disable this channel",
  },
];

/** OAuth2 configuration fields. */
export const oauth2Fields: ChannelConfigField[] = [
  {
    key: "clientId",
    label: "Client ID",
    type: "string",
    required: true,
    placeholder: "Enter OAuth2 Client ID",
    help: "OAuth2 Client ID from the platform developer console",
  },
  {
    key: "clientSecret",
    label: "Client Secret",
    type: "password",
    required: true,
    placeholder: "Enter OAuth2 Client Secret",
    help: "OAuth2 Client Secret from the platform developer console",
  },
  {
    key: "redirectUri",
    label: "Redirect URI",
    type: "string",
    required: false,
    placeholder: "https://localhost:3000/oauth/callback",
    help: "OAuth2 redirect URI (must match platform configuration)",
  },
  {
    key: "scopes",
    label: "OAuth Scopes",
    type: "textarea",
    required: false,
    placeholder: "channels:read,chat:write,users:read",
    help: "Comma-separated OAuth scopes",
  },
];

/** Bot token configuration fields. */
export const botTokenFields: ChannelConfigField[] = [
  {
    key: "botToken",
    label: "Bot Token",
    type: "password",
    required: true,
    placeholder: "xoxb-... or Bot Token",
    help: "Bot user OAuth token from the platform",
  },
  {
    key: "signingSecret",
    label: "Signing Secret",
    type: "password",
    required: false,
    placeholder: "Signing secret for request verification",
    help: "Used to verify incoming webhook requests",
  },
];

/** Webhook URL configuration fields. */
export const webhookFields: ChannelConfigField[] = [
  {
    key: "webhookUrl",
    label: "Webhook URL",
    type: "string",
    required: true,
    placeholder: "https://your-domain.com/webhook/channel",
    help: "Publicly accessible URL for receiving webhooks",
  },
  {
    key: "verifyToken",
    label: "Verify Token",
    type: "password",
    required: false,
    placeholder: "Optional verification token",
    help: "Token to verify incoming webhook requests",
  },
];