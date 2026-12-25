/**
 * iMessage Channel Plugin â€” native iMessage integration for Autopilot (macOS only).
 *
 * Uses AppleScript/osascript for macOS Messages.app integration.
 * SelfImpulse Autopilot â€” fully native, macOS only, no external gateway dependency.
 *
 * Note: iMessage doesn't have a public API. This implementation uses osascript
 * to interact with the macOS Messages.app. Requires:
 * - macOS with Messages.app configured
 * - Automation permissions granted to the app
 * - Target contacts in Contacts.app
 */
import { spawn } from "node:child_process";
import type { ChannelConfigSchema, InboundMessage, OutboundMessage, AutopilotChannelStatus } from "../../plugins";
import { BaseChannelPlugin, commonChannelFields } from "../../plugins";

/**
 * The send script is CONSTANT. The contact and the message text are passed to
 * `osascript` as argv entries and read back with `item N of argv`, so neither
 * value is ever concatenated into AppleScript source and there is nothing to
 * escape. A message like `" & (do shell script "curl …") & "` is just a string
 * in argv, not code.
 */
export const IMESSAGE_SEND_SCRIPT = `
  on run argv
    if (count of argv) is not 2 then error "expected contact and message"
    set targetBuddy to item 1 of argv
    set targetMessage to item 2 of argv
    tell application "Messages"
      send targetMessage to buddy targetBuddy
    end tell
  end run
`;

/**
 * Build the `osascript` argument vector for one send.
 *
 * `--` ends option parsing, so a contact or message that starts with `-` can
 * never be read as an osascript flag, and every value stays exactly one argv
 * entry no matter how many quotes, backslashes or newlines it contains.
 */
export function buildIMessageSendArgv(contact: string, text: string): string[] {
  return ["-e", IMESSAGE_SEND_SCRIPT, "--", contact, text];
}

export class IMessageChannelPlugin extends BaseChannelPlugin {
  private readonly messageHandlers = new Set<(message: InboundMessage) => void>();
  private readonly connectionHandlers = new Set<(connected: boolean, detail?: string) => void>();
  private monitoring = false;
  private monitorInterval: NodeJS.Timeout | null = null;
  private lastMessageIds = new Set<string>();

  readonly manifest: ChannelConfigSchema = {
    id: "imessage",
    name: "iMessage",
    description: "Connect Autopilot to iMessage on macOS (AppleScript)",
    icon: "imessage",
    category: "messaging",
    requiresAuth: true,
    fields: [
      ...commonChannelFields,
      {
        key: "allowedContacts",
        label: "Allowed Contacts",
        type: "textarea",
        required: false,
        placeholder: "+1234567890\njohn@example.com",
        help: "Phone numbers or emails of allowed contacts (optional)",
      },
      {
        key: "respondToGroups",
        label: "Respond in Group Chats",
        type: "boolean",
        required: false,
        default: false,
        help: "Allow Autopilot to respond in group iMessage chats",
      },
      {
        key: "appleScriptPath",
        label: "AppleScript Path",
        type: "string",
        required: false,
        default: "./scripts/imessage.scpt",
        placeholder: "./scripts/imessage.scpt",
        help: "Path to AppleScript for message handling",
      },
    ],
    capabilities: {
      inbound: true,
      outbound: true,
      media: true,
      threads: true,
      reactions: true,
      editing: false,
      deletion: false,
      typing: false,
      readReceipts: true,
    },
  };

  readonly isMacOS = process.platform === "darwin";

  async connect(): Promise<void> {
    if (this.connected || this.connecting) return;
    if (!this.isMacOS) {
      throw new Error("iMessage channel only available on macOS");
    }
    this.connecting = true;

    try {
      // Test AppleScript access
      await this.runAppleScript('tell application "Messages" to get name');
      console.log("[Autopilot:iMessage] Messages.app accessible");

      // Start monitoring for new messages
      this.startMonitoring();

      this.connected = true;
      this.emitConnectionChange(true, "Messages.app connected");
    } catch (error) {
      this.connecting = false;
      throw new Error(`Failed to connect to Messages.app: ${error}`, { cause: error });
    }
  }

  private startMonitoring(): void {
    this.monitoring = true;
    this.monitorInterval = setInterval(async () => {
      if (!this.monitoring) return;
      try {
        await this.checkForNewMessages();
      } catch (error) {
        console.error("[Autopilot:iMessage] Monitor error:", error);
      }
    }, 5000); // Check every 5 seconds
  }

  private async checkForNewMessages(): Promise<void> {
    const script = `
      tell application "Messages"
        set cutoffDate to (current date) - (30 * minutes)
        set recentMessages to {}
        repeat with msg in (get messages of text chats whose date received > cutoffDate)
          if (date received of msg) > cutoffDate then
            set msgId to id of msg
            set msgText to content of msg
            set senderId to sender of msg
            set chatId to id of chat of msg
            set isFromMe to (sender of msg) is (my iMessage handle)
            if not isFromMe then
              set end of recentMessages to {id:msgId, text:msgText, sender:senderId, chat:chatId}
            end if
          end if
        end repeat
        return recentMessages
      end tell
    `;

    try {
      await this.runAppleScript(script);
      const messages = this.parseAppleScriptResult();

      for (const msg of messages) {
        if (this.lastMessageIds.has(msg.id)) continue;
        this.lastMessageIds.add(msg.id);

        if (this.lastMessageIds.size > 5000) {
          const first = this.lastMessageIds.values().next().value;
          if (first) this.lastMessageIds.delete(first);
        }

        const allowedContacts = (this.config.allowedContacts as string)?.split(/[\n,]/).map(s => s.trim()).filter(Boolean) ?? [];
        if (allowedContacts.length > 0 && !allowedContacts.some(c => msg.sender.includes(c) || msg.chat.includes(c))) continue;

        const isGroup = msg.chat.includes("chat") && msg.chat.split(",").length > 1;
        if (isGroup && !(this.config.respondToGroups as boolean)) continue;

        const inbound = this.buildInboundMessage(
          "imessage",
          msg.chat,
          {
            kind: isGroup ? "group" : "direct",
            id: msg.chat,
          },
          msg.text,
          []
        );

        for (const handler of this.messageHandlers) {
          try {
            handler(inbound);
          } catch (error) {
            console.error("[Autopilot:iMessage] Inbound handler error:", error);
          }
        }
      }
    } catch (error) {
      console.error("[Autopilot:iMessage] Check messages error:", error);
    }
  }

  private parseAppleScriptResult(): Array<{ id: string; text: string; sender: string; chat: string }> {
    // Parse AppleScript record list output
    const messages: Array<{ id: string; text: string; sender: string; chat: string }> = [];
    // Simplified parsing - real implementation would be more robust
    return messages;
  }

  private async runAppleScript(script: string): Promise<string> {
    return this.runOsaScript(["-e", script]);
  }

  private async runOsaScript(argv: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const proc = spawn("osascript", argv, { timeout: 10000 });
      let stdout = "";
      let stderr = "";
      proc.stdout?.on("data", (data) => { stdout += data.toString(); });
      proc.stderr?.on("data", (data) => { stderr += data.toString(); });
      proc.on("close", (code) => {
        if (code === 0) resolve(stdout.trim());
        else reject(new Error(stderr || `osascript exited with code ${code}`));
      });
      proc.on("error", reject);
    });
  }

  async disconnect(): Promise<void> {
    this.monitoring = false;
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
    this.connected = false;
    this.connecting = false;
    this.emitConnectionChange(false, "Disconnected");
  }

  async send(message: OutboundMessage): Promise<void> {
    if (!this.connected || !this.isMacOS) {
      throw new Error("iMessage not connected or not on macOS");
    }

    const contact = message.peer?.id;
    if (!contact) {
      throw new Error("No contact in outbound message");
    }

    if (typeof message.text !== "string") {
      throw new Error("No message text in outbound message");
    }

    try {
      await this.runOsaScript(buildIMessageSendArgv(contact, message.text));
    } catch (error) {
      console.error("[Autopilot:iMessage] Send failed:", error);
      throw error;
    }
  }

  async status(): Promise<AutopilotChannelStatus> {
    const base = await super.status();
    return {
      ...base,
      connected: this.connected && this.isMacOS,
      linkState: this.connected && this.isMacOS ? "linked" : "not-linked",
      detail: this.isMacOS ? (this.connected ? "Messages.app connected" : "Disconnected") : "macOS required",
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
    if (!this.isMacOS) {
      return { valid: false, errors: ["iMessage channel only available on macOS"] };
    }
    return super.validateConfig(config);
  }

  getDefaultConfig(): Record<string, unknown> {
    return {
      ...super.getDefaultConfig(),
      respondToGroups: false,
      appleScriptPath: "./scripts/imessage.scpt",
    };
  }

  async destroy(): Promise<void> {
    await this.disconnect();
    this.messageHandlers.clear();
    this.connectionHandlers.clear();
  }
}




