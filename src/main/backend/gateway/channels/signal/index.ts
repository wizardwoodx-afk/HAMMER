/**
 * Signal Channel Plugin â€” native Signal integration for Autopilot.
 *
 * Uses signal-cli for Signal Desktop/CLI connection.
 * SelfImpulse Autopilot â€” fully native, no external gateway dependency.
 */
import { spawn, ChildProcess } from "node:child_process";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, commonChannelFields } from "../../plugins";

/** Fields of a signal-cli JSON-RPC receive envelope read by this channel. */
interface SignalAttachment {
  filename?: string;
  contentType?: string;
}

interface SignalEnvelope {
  source: string;
  groupInfo?: { groupId?: string };
  dataMessage?: { message?: string; attachments?: SignalAttachment[] };
}

interface SignalReceiveParams {
  envelope?: SignalEnvelope;
  account: string;
}

export class SignalChannelPlugin extends BaseChannelPlugin {
  private process: ChildProcess | null = null;
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();
  private registered = false;

  readonly manifest: ChannelConfigSchema = {
    id: "signal",
    name: "Signal",
    description: "Connect Autopilot to Signal private messenger",
    icon: "signal",
    category: "messaging",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      {
        key: "phoneNumber",
        label: "Phone Number",
        type: "string",
        required: true,
        placeholder: "+1234567890",
        help: "Signal-registered phone number with country code",
      },
      {
        key: "signalCliPath",
        label: "signal-cli Path",
        type: "string",
        required: false,
        default: "signal-cli",
        placeholder: "/usr/local/bin/signal-cli",
        help: "Path to signal-cli binary",
      },
      {
        key: "allowedGroups",
        label: "Allowed Group IDs",
        type: "textarea",
        required: false,
        placeholder: "GROUP_ID_1\nGROUP_ID_2",
        help: "Comma or newline separated group IDs (optional)",
      },
      {
        key: "dbusAddress",
        label: "D-Bus Address",
        type: "string",
        required: false,
        placeholder: "unix:path=/run/user/1000/bus",
        help: "D-Bus session address for signal-cli",
      },
      {
        key: "mode",
        label: "Connection Mode",
        type: "select",
        required: false,
        default: "json-rpc",
        options: [
          { value: "native", label: "Native (signal-cli daemon)" },
          { value: "json-rpc", label: "JSON-RPC (recommended)" },
        ],
        help: "How to connect to signal-cli",
      },
    ],
    capabilities: {
      inbound: true,
      outbound: true,
      media: true,
      threads: false,
      reactions: true,
      editing: false,
      deletion: false,
      typing: true,
      readReceipts: true,
    },
  };

  async connect(): Promise<void> {
    if (this.connected || this.connecting) return;
    this.connecting = true;

    const phoneNumber = this.config.phoneNumber as string;
    const signalCliPath = this.config.signalCliPath as string || "signal-cli";
    const mode = this.config.mode as string || "json-rpc";

    if (!phoneNumber) {
      throw new Error("Signal phone number not configured");
    }

    try {
      if (mode === "json-rpc") {
        await this.connectJsonRpc(signalCliPath, phoneNumber);
      } else if (mode === "native") {
        await this.connectNative(signalCliPath, phoneNumber);
      } else {
        throw new Error(`Unknown Signal connection mode "${mode}".`);
      }

      this.connected = true;
      this.emitConnectionChange(true, `Connected via ${mode}`);
    } catch (error) {
      this.connecting = false;
      throw error;
    }
  }

  private async connectJsonRpc(signalCliPath: string, phoneNumber: string): Promise<void> {
    this.process = spawn(signalCliPath, ["-u", phoneNumber, "jsonRpc"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: this.config.dbusAddress as string },
    });

    if (!this.process.stdout || !this.process.stdin) {
      throw new Error("Failed to start signal-cli JSON-RPC");
    }

    let buffer = "";
    this.process.stdout.on("data", (data) => {
      buffer += data.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) this.handleJsonRpcLine(line.trim());
      }
    });

    this.process.stderr?.on("data", (data) => {
      const msg = data.toString();
      if (msg.includes("Registered")) {
        this.registered = true;
        console.log("[Autopilot:Signal] Registered and listening");
        this.emitConnectionChange(true, "JSON-RPC connected");
      }
    });

    this.process.on("error", (error) => {
      console.error("[Autopilot:Signal] Process error:", error);
      this.emitConnectionChange(false, error.message);
    });

    this.process.on("exit", (code) => {
      console.log("[Autopilot:Signal] Process exited:", code);
      this.connected = false;
      this.emitConnectionChange(false, `Process exited: ${code}`);
    });

    // Send registration command if not registered
    if (!this.registered) {
      this.sendJsonRpc({ method: "register", params: { number: phoneNumber } });
    }
  }

  private async connectNative(signalCliPath: string, phoneNumber: string): Promise<void> {
    // Native daemon mode
    this.process = spawn(signalCliPath, ["-u", phoneNumber, "daemon", "--system"], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    this.process.stdout?.on("data", (data) => {
      console.log("[Autopilot:Signal]", data.toString().trim());
    });

    this.process.on("exit", (code) => {
      this.connected = false;
      this.emitConnectionChange(false, `Daemon exited: ${code}`);
    });

    this.connected = true;
  }

  private sendJsonRpc(request: { method: string; params?: unknown; id?: number }): void {
    if (this.process?.stdin) {
      this.process.stdin.write(JSON.stringify(request) + "\n");
    }
  }

  private handleJsonRpcLine(line: string): void {
    try {
      const response = JSON.parse(line);
      if (response.method === "receive") {
        this.handleIncomingMessage(response.params);
      }
    } catch (error) {
      console.error("[Autopilot:Signal] JSON-RPC parse error:", error);
    }
  }

  private handleIncomingMessage(params: unknown): void {
    const { envelope, account } = params as SignalReceiveParams;
    if (!envelope) return;

    const source = envelope.source;
    const groupId = envelope.groupInfo?.groupId;
    const message = envelope.dataMessage?.message ?? "";
    const attachments = envelope.dataMessage?.attachments ?? [];

    if (!message && attachments.length === 0) return;

    const isGroup = !!groupId;
    const chatId = groupId ?? source;

    const allowedGroups = (this.config.allowedGroups as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
    if (allowedGroups.length > 0 && isGroup && !allowedGroups.includes(groupId!)) return;

    const inbound = this.buildInboundMessage(
      "signal",
      account,
      {
        kind: isGroup ? "group" : "direct",
        id: chatId,
      },
      message,
      attachments.map((a) => ({ name: a.filename ?? "attachment", mime: a.contentType }))
    );

    for (const handler of this.messageHandlers) {
      try {
        handler(inbound);
      } catch (error) {
        console.error("[Autopilot:Signal] Inbound handler error:", error);
      }
    }
  }

  async disconnect(): Promise<void> {
    if (this.process) {
      this.process.kill();
      this.process = null;
    }
    this.connected = false;
    this.registered = false;
    this.emitConnectionChange(false, "Disconnected");
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.process || !this.connected) {
      throw new Error("Signal not connected");
    }

    const recipient = message.peer?.id;
    if (!recipient) {
      throw new Error("No recipient in outbound message");
    }

    const isGroup = message.peer?.kind === "group";

    if (message.peer?.kind === "channel") {
      throw new Error("Signal channels not supported");
    }

    this.sendJsonRpc({
      method: "send",
      params: {
        message: message.text,
        recipients: isGroup ? [] : [recipient],
        groupId: isGroup ? recipient : undefined,
      },
    });
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected && this.registered,
      linkState: this.connected && this.registered ? "linked" : "not-linked",
      detail: this.connected ? (this.registered ? "Registered and listening" : "Connecting...") : "Disconnected",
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
      signalCliPath: "signal-cli",
      mode: "json-rpc",
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }
}




