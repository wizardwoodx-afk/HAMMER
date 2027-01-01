/**
 * Matrix Channel Plugin — native Matrix integration for Autopilot.
 *
 * Uses matrix-js-sdk for Matrix homeserver connection.
 * SelfImpulse Autopilot — fully native, no external gateway dependency.
 */
import { ClientEvent, MatrixClient, MsgType, RoomEvent, RoomMemberEvent, SyncState } from "matrix-js-sdk";
import type { IRoomTimelineData, MatrixEvent, Room } from "matrix-js-sdk";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, commonChannelFields } from "../../plugins";

/** Fields of a matrix room-message event content read by this channel. */
interface MatrixMessageContent {
  msgtype?: string;
  body?: string;
  url?: string;
  info?: { mimetype?: string };
}

export class MatrixChannelPlugin extends BaseChannelPlugin {
  private client: MatrixClient | null = null;
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();

  readonly manifest: ChannelConfigSchema = {
    id: "matrix",
    name: "Matrix",
    description: "Connect Autopilot to Matrix rooms and DMs",
    icon: "matrix",
    category: "messaging",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      {
        key: "homeserverUrl",
        label: "Homeserver URL",
        type: "string",
        required: true,
        placeholder: "https://matrix.org",
        help: "Matrix homeserver URL (e.g., https://matrix.org)",
      },
      {
        key: "userId",
        label: "User ID",
        type: "string",
        required: true,
        placeholder: "@autopilot:matrix.org",
        help: "Your Matrix user ID (@name:server)",
      },
      {
        key: "accessToken",
        label: "Access Token",
        type: "password",
        required: true,
        placeholder: "syt_...",
        help: "Access token from Element or matrix-cli",
      },
      {
        key: "allowedRooms",
        label: "Allowed Room IDs",
        type: "textarea",
        required: false,
        placeholder: "!roomid:matrix.org\n!another:server.com",
        help: "Comma or newline separated room IDs (optional)",
      },
      {
        key: "autoJoinInvites",
        label: "Auto-Join Invites",
        type: "boolean",
        required: false,
        default: true,
        help: "Automatically join room invites",
      },
      {
        key: "syncTimeout",
        label: "Sync Timeout (ms)",
        type: "number",
        required: false,
        default: 30000,
        help: "Timeout for sync requests",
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
      readReceipts: true,
    },
  };

  async connect(): Promise<void> {
    if (this.connected || this.connecting) return;
    this.connecting = true;

    const homeserverUrl = this.config.homeserverUrl as string;
    const userId = this.config.userId as string;
    const accessToken = this.config.accessToken as string;

    if (!homeserverUrl || !userId || !accessToken) {
      throw new Error("Matrix homeserver URL, user ID, and access token required");
    }

    this.client = new MatrixClient({
      baseUrl: homeserverUrl,
      userId,
      accessToken,
    });

    // Auto-join invites
    this.client.on(RoomMemberEvent.Membership, (event, member) => {
      if (member.membership === "invite" && member.userId === userId && this.config.autoJoinInvites) {
        this.client?.joinRoom(member.roomId).catch(console.error);
      }
    });

    // Timeline events
    this.client.on(RoomEvent.Timeline, (event, room, _toStartOfTimeline, _removed, data) => {
      if (data && (data as IRoomTimelineData & { live?: boolean }).live) {
        this.handleTimelineEvent(event, room!);
      }
    });

    // Sync state
    this.client.on(ClientEvent.Sync, (state, _prevState, _data) => {
      if (state === SyncState.Prepared) {
        this.connected = true;
        this.emitConnectionChange(true, "Synced");
      } else if (state === SyncState.Error) {
        this.emitConnectionChange(false, "Sync error");
      }
    });

    try {
      await this.client.startClient({
        initialSyncLimit: 10,
        resolveInvitesToProfiles: true,
      });
      console.log("[Autopilot:Matrix] Client started");
    } catch (error) {
      this.connecting = false;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    if (this.client) {
      await this.client.stopClient();
      this.client = null;
    }
    this.connected = false;
    this.connecting = false;
    this.emitConnectionChange(false, "Disconnected");
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.client || !this.connected) {
      throw new Error("Matrix client not connected");
    }

    const roomId = message.peer?.id;
    if (!roomId) {
      throw new Error("No room ID in outbound message");
    }

    try {
      await this.client.sendMessage(roomId, {
        msgtype: MsgType.Text,
        body: message.text,
      });
    } catch (error) {
      console.error("[Autopilot:Matrix] Send failed:", error);
      throw error;
    }
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected,
      linkState: this.connected ? "linked" : "not-linked",
      detail: this.connected ? "Synced" : "Disconnected",
      accounts: this.client?.getUserId() ? [{
        id: this.client.getUserId()!,
        name: this.client.getUserId()!,
        linked: true,
        label: this.client.getUserId()!,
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
      autoJoinInvites: true,
      syncTimeout: 30000,
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }

  private handleTimelineEvent(event: MatrixEvent, room: Room): void {
    if (event.getType() !== "m.room.message") return;
    if (event.getSender() === this.client?.getUserId()) return;

    const allowedRooms = (this.config.allowedRooms as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedRooms.length > 0 && !allowedRooms.includes(room.roomId)) return;

    const content = event.getContent();
    if (!content.body) return;

    const inbound = this.buildInboundMessage(
      "matrix",
      room.roomId,
      {
        kind: "channel",
        id: room.roomId,
      },
      content.body,
      this.extractAttachments(content)
    );

    for (const handler of this.messageHandlers) {
      try {
        handler(inbound);
      } catch (error) {
        console.error("[Autopilot:Matrix] Inbound handler error:", error);
      }
    }
  }

  private extractAttachments(content: MatrixMessageContent): InboundMessage["attachments"] {
    const attachments: InboundMessage["attachments"] = [];
    if (content.msgtype === "m.image" && content.url) {
      attachments.push({ name: "image", mime: "image/" });
    }
    if (content.msgtype === "m.file" && content.url) {
      attachments.push({ name: content.body ?? "file", mime: content.info?.mimetype });
    }
    if (content.msgtype === "m.video" && content.url) {
      attachments.push({ name: "video", mime: "video/" });
    }
    if (content.msgtype === "m.audio" && content.url) {
      attachments.push({ name: "audio", mime: "audio/" });
    }
    return attachments.length > 0 ? attachments : undefined;
  }
}