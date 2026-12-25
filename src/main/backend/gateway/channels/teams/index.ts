/**
 * Microsoft Teams Channel Plugin â€” native Teams integration for Autopilot.
 *
 * Uses Microsoft Graph API with Azure AD authentication.
 * SelfImpulse Autopilot â€” fully native, no external gateway dependency.
 */
import { ClientSecretCredential } from "@azure/identity";
import { Client as GraphClient } from "@microsoft/microsoft-graph-client";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, commonChannelFields, oauth2Fields } from "../../plugins";

/** Fields of a Microsoft Graph webhook notification read by this channel. */
interface TeamsWebhookAttachment {
  name: string;
  contentType?: string;
}

interface TeamsWebhookResource {
  body: { content: string };
  chatId?: string;
  channelId?: string;
  teamId?: string;
  id: string;
  attachments?: TeamsWebhookAttachment[];
}

interface TeamsWebhookNotification {
  resourceData: TeamsWebhookResource;
}

interface TeamsWebhookRequest {
  body?: TeamsWebhookNotification;
}

export class TeamsChannelPlugin extends BaseChannelPlugin {
  private graphClient: GraphClient | null = null;
  private credential: ClientSecretCredential | null = null;
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();
  private subscriptionId: string | null = null;

  readonly manifest: ChannelConfigSchema = {
    id: "teams",
    name: "Microsoft Teams",
    description: "Connect Autopilot to Microsoft Teams channels and chats",
    icon: "teams",
    category: "collaboration",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      ...oauth2Fields,
      {
        key: "tenantId",
        label: "Azure AD Tenant ID",
        type: "string",
        required: true,
        placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
        help: "Azure Active Directory tenant ID",
      },
      {
        key: "allowedTeams",
        label: "Allowed Team IDs",
        type: "textarea",
        required: false,
        placeholder: "team-id-1\nteam-id-2",
        help: "Comma or newline separated team IDs (optional)",
      },
      {
        key: "allowedChannels",
        label: "Allowed Channel IDs",
        type: "textarea",
        required: false,
        placeholder: "channel-id-1\nchannel-id-2",
        help: "Comma or newline separated channel IDs (optional)",
      },
      {
        key: "respondToChats",
        label: "Respond to 1:1 Chats",
        type: "boolean",
        required: false,
        default: true,
        help: "Allow Autopilot to respond in private chats",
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

    const tenantId = this.config.tenantId as string;
    const clientId = this.config.clientId as string;
    const clientSecret = this.config.clientSecret as string;

    if (!tenantId || !clientId || !clientSecret) {
      throw new Error("Teams tenant ID, client ID, and client secret required");
    }

    try {
      this.credential = new ClientSecretCredential(tenantId, clientId, clientSecret);
      this.graphClient = GraphClient.initWithMiddleware({
        authProvider: {
          getAccessToken: async () => {
            const token = await this.credential!.getToken("https://graph.microsoft.com/.default");
            return token.token;
          },
        },
      });

      // Test connection
      await this.graphClient.api("/me").get();

      this.connected = true;
      this.emitConnectionChange(true, "Connected to Microsoft Graph");

      // Note: For real-time messages, you'd need to set up a webhook subscription
      // to receive events from Microsoft Graph. This is a simplified version.
      console.log("[Autopilot:Teams] Connected (outbound only - inbound requires webhook subscription)");
    } catch (error) {
      this.connecting = false;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.graphClient = null;
    this.credential = null;
    this.connected = false;
    this.connecting = false;
    this.emitConnectionChange(false, "Disconnected");
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.graphClient || !this.connected) {
      throw new Error("Teams Graph client not connected");
    }

    const channelId = message.peer?.id;
    if (!channelId) {
      throw new Error("No channel ID in outbound message");
    }

    try {
      await this.graphClient
        .api(`/teams/${channelId.split(":")[0]}/channels/${channelId.split(":")[1]}/messages`)
        .post({ body: { content: message.text } });
    } catch (error) {
      console.error("[Autopilot:Teams] Send failed:", error);
      throw error;
    }
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected,
      linkState: this.connected ? "linked" : "not-linked",
      detail: this.connected ? "Graph API connected" : "Disconnected",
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
      respondToChats: true,
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }

  /** Handle incoming webhook from Teams (requires subscription setup). */
  async handleWebhook(req: unknown): Promise<void> {
    const notification = (req as TeamsWebhookRequest).body;
    if (!notification || !notification.resourceData) return;

    const resource = notification.resourceData;
    if (!resource.body?.content) return;

    const isChat = resource.chatId !== undefined;
    const channelId = resource.channelId;
    const teamId = resource.teamId;

    if (isChat && !(this.config.respondToChats as boolean)) return;

    const allowedTeams = (this.config.allowedTeams as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedTeams.length > 0 && teamId && !allowedTeams.includes(teamId)) return;

    const allowedChannels = (this.config.allowedChannels as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedChannels.length > 0 && channelId && !allowedChannels.includes(channelId)) return;

    const inbound = this.buildInboundMessage(
      "teams",
      teamId ?? "unknown",
      {
        kind: isChat ? "direct" : "channel",
        id: channelId ?? resource.id,
      },
      resource.body.content,
      resource.attachments?.map((a) => ({ name: a.name, mime: a.contentType }))
    );

    for (const handler of this.messageHandlers) {
      try {
        handler(inbound);
      } catch (error) {
        console.error("[Autopilot:Teams] Inbound handler error:", error);
      }
    }
  }
}




