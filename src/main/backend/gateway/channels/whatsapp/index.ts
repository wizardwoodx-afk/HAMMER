/**
 * WhatsApp Channel Plugin â€” native WhatsApp integration for Autopilot.
 *
 * Uses whatsapp-web.js for WhatsApp Web connection.
 * SelfImpulse Autopilot â€” fully native, no external gateway dependency.
 */
import type { Client, Message } from "whatsapp-web.js";
import qrcode from "qrcode-terminal";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, commonChannelFields } from "../../plugins";

export class WhatsAppChannelPlugin extends BaseChannelPlugin {
  private client: Client | null = null;
  private qrCode: string | null = null;
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();

  readonly manifest: ChannelConfigSchema = {
    id: "whatsapp",
    name: "WhatsApp",
    description: "Connect Autopilot to WhatsApp chats and groups",
    icon: "whatsapp",
    category: "messaging",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      {
        key: "sessionName",
        label: "Session Name",
        type: "string",
        required: false,
        default: "autopilot-whatsapp",
        placeholder: "autopilot-whatsapp",
        help: "Name for the WhatsApp Web session",
      },
      {
        key: "allowedChats",
        label: "Allowed Chat IDs",
        type: "textarea",
        required: false,
        placeholder: "123456789012345678@c.us\n123456789012345678@g.us",
        help: "Comma or newline separated chat IDs (optional)",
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
        key: "headless",
        label: "Headless Mode",
        type: "boolean",
        required: false,
        default: true,
        help: "Run Puppeteer in headless mode",
      },
      {
        key: "puppeteerArgs",
        label: "Puppeteer Args",
        type: "textarea",
        required: false,
        placeholder: "--no-sandbox\n--disable-setuid-sandbox",
        help: "Additional Puppeteer launch arguments (one per line)",
      },
    ],
    capabilities: {
      inbound: true,
      outbound: true,
      media: true,
      threads: false,
      reactions: true,
      editing: false,
      deletion: true,
      typing: true,
      readReceipts: true,
    },
  };

  async connect(): Promise<void> {
    if (this.connected || this.connecting) return;
    this.connecting = true;

    // The SDK is loaded only when the user actually enables WhatsApp. Importing
    // this module must not pull puppeteer, archiver and their transitive
    // dependencies into the startup graph; the manifest is all the registry
    // needs before a connection is attempted.
    let WhatsAppClient: typeof import("whatsapp-web.js").Client;
    let WhatsAppLocalAuth: typeof import("whatsapp-web.js").LocalAuth;
    try {
      ({ Client: WhatsAppClient, LocalAuth: WhatsAppLocalAuth } = await import("whatsapp-web.js"));
    } catch (error) {
      this.connecting = false;
      throw error;
    }

    const sessionName = this.config.sessionName as string || "autopilot-whatsapp";
    const headless = this.config.headless as boolean !== false;
    const puppeteerArgs = (this.config.puppeteerArgs as string)?.split("\n").map(s => s.trim()).filter(Boolean) ?? [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-accelerated-2d-canvas",
      "--no-first-run",
      "--no-zygote",
      "--single-process",
      "--disable-gpu",
    ];

    this.client = new WhatsAppClient({
      authStrategy: new WhatsAppLocalAuth({ clientId: sessionName, dataPath: "./.whatsapp-sessions" }),
      puppeteer: {
        headless,
        args: puppeteerArgs,
      },
      webVersionCache: { type: "remote", remotePath: "https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.2412.54.html" },
    });

    this.client.on("qr", (qr: string) => {
      this.qrCode = qr;
      qrcode.generate(qr, { small: true });
      console.log("[Autopilot:WhatsApp] QR Code generated - scan with WhatsApp mobile app");
      this.emitConnectionChange(false, "QR code generated - scan with WhatsApp");
    });

    this.client.on("ready", () => {
      console.log("[Autopilot:WhatsApp] Client ready");
      this.connected = true;
      this.qrCode = null;
      this.emitConnectionChange(true, "Connected to WhatsApp");
    });

    this.client.on("authenticated", () => {
      console.log("[Autopilot:WhatsApp] Authenticated");
    });

    this.client.on("auth_failure", (msg: string) => {
      console.error("[Autopilot:WhatsApp] Authentication failed:", msg);
      this.emitConnectionChange(false, `Auth failed: ${msg}`);
    });

    this.client.on("disconnected", (reason: string) => {
      console.log("[Autopilot:WhatsApp] Disconnected:", reason);
      this.connected = false;
      this.emitConnectionChange(false, `Disconnected: ${reason}`);
    });

    this.client.on("message", (msg: Message) => this.handleMessage(msg));
    this.client.on("message_revoke_everyone", () => this.handleMessageRevoked());
    this.client.on("message_ack", () => this.handleMessageAck());

    try {
      await this.client.initialize();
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
      throw new Error("WhatsApp client not connected");
    }

    const chatId = message.peer?.id;
    if (!chatId) {
      throw new Error("No chat ID in outbound message");
    }

    try {
      const chat = await this.client.getChatById(chatId);
      await chat.sendMessage(message.text);
    } catch (error) {
      console.error("[Autopilot:WhatsApp] Send failed:", error);
      throw error;
    }
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected,
      linkState: this.connected ? "linked" : this.qrCode ? "unknown" : "not-linked",
      detail: this.connected
        ? "Connected"
        : this.qrCode
          ? "Waiting for QR scan"
          : "Disconnected",
accounts: this.client?.info ? [{
        id: this.client.info.wid._serialized,
        name: this.client.info.pushname ?? "WhatsApp",
        linked: true,
        label: this.client.info.pushname ?? "WhatsApp",
      }] : [],
    };
  }

  getQRCode(): string | null {
    return this.qrCode;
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
      sessionName: "autopilot-whatsapp",
      respondToGroups: true,
      headless: true,
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }

  private handleMessage(msg: Message): void {
    if (msg.fromMe) return;

    const chatId = msg.from;
    const allowedChats = (this.config.allowedChats as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedChats.length > 0 && !allowedChats.includes(chatId)) return;

    const isGroup = chatId.endsWith("@g.us");
    if (isGroup && !(this.config.respondToGroups as boolean)) return;

    const inbound = this.buildInboundMessage(
      "whatsapp",
      chatId,
      {
        kind: isGroup ? "group" : "direct",
        id: chatId,
      },
      msg.body ?? "",
      this.extractAttachments(msg)
    );

    for (const handler of this.messageHandlers) {
      try {
        handler(inbound);
      } catch (error) {
        console.error("[Autopilot:WhatsApp] Inbound handler error:", error);
      }
    }
  }

  private handleMessageRevoked(): void {
    // Handle deleted messages
  }

  private handleMessageAck(): void {
    // Handle message acknowledgments
  }

  private extractAttachments(msg: Message): InboundMessage["attachments"] {
    if (!msg.hasMedia) return undefined;
    return [{
      name: `media_${msg.id.id}`,
      mime: msg.type,
    }];
  }
}




