/* ============================================================================
   CHANNELS module — model
   ----------------------------------------------------------------------------
   Pure readings of the channel service's public records: what a row's status
   really is, where its endpoint lives, which pairing requests are pending, and
   which access-policy facts this build actually enforces. Nothing here invents
   a knob the backend does not have.
   ========================================================================= */

import type {
  ChannelAuditEntry,
  ChannelPairingRequestView,
  ChannelRecord,
  ChannelState,
} from "@shared/types";

export type ChannelTone = "running" | "stopped" | "error";

export interface ChannelStatusView {
  tone: ChannelTone;
  label: string;
  reason?: string;
}

export const CHANNEL_KIND_LABEL: Record<ChannelRecord["kind"], string> = {
  telegram: "Telegram",
  webhook: "Webhook",
  whatsapp: "WhatsApp",
  email: "Email",
};

/** One-line transport truth per kind — what this build really runs. */
export function channelTransportNote(kind: ChannelRecord["kind"]): string {
  switch (kind) {
    case "telegram":
      return "Direct bot polling";
    case "webhook":
      return "Local gateway webhook";
    case "whatsapp":
      return "Cloud API webhook";
    case "email":
      return "Gateway only";
  }
}

/** Kinds the channel service accepts on create. Email is refused by main. */
export const CREATABLE_KINDS: Array<ChannelRecord["kind"]> = [
  "telegram",
  "webhook",
  "whatsapp",
];

export function channelStatus(
  channel: ChannelRecord,
  state: ChannelState | null,
): ChannelStatusView {
  if (channel.error) return { tone: "error", label: "Error", reason: channel.error };
  if (!channel.enabled) return { tone: "stopped", label: "Stopped" };
  if (!channel.hasToken) {
    return {
      tone: "error",
      label: "Error",
      reason: "No sealed credential on this channel.",
    };
  }
  if (!state?.running) {
    return { tone: "stopped", label: "Stopped", reason: "The channel service is not running." };
  }
  if ((channel.kind === "webhook" || channel.kind === "whatsapp") && !channel.port) {
    return {
      tone: "stopped",
      label: "Starting",
      reason: "The local webhook has not bound a port yet.",
    };
  }
  return { tone: "running", label: "Running" };
}

/** Where messages arrive, or the honest reason there is no endpoint. */
export function channelEndpoint(
  channel: ChannelRecord,
  state: ChannelState | null,
): string | null {
  if (channel.kind === "webhook" || channel.kind === "whatsapp") {
    const port = channel.port ?? state?.port;
    return port ? `127.0.0.1:${port}/inbound/${channel.id}` : `/inbound/${channel.id} (no port)`;
  }
  if (channel.kind === "telegram") return "Long polling — no endpoint";
  if (channel.kind === "email") {
    if (channel.emailHost) return `${channel.emailUser ?? "inbox"}@${channel.emailHost}`;
    return null;
  }
  return null;
}

export function pendingPairingsFor(
  state: ChannelState | null,
  channelId: string,
): ChannelPairingRequestView[] {
  return (state?.pairingRequests ?? []).filter((request) => request.channelId === channelId);
}

export function pendingCountByChannel(state: ChannelState | null): Record<string, number> {
  const out: Record<string, number> = {};
  for (const request of state?.pairingRequests ?? []) {
    out[request.channelId] = (out[request.channelId] ?? 0) + 1;
  }
  return out;
}

const AUDIT_LABELS: Record<ChannelAuditEntry["event"], string> = {
  admitted: "Admitted",
  refused: "Refused",
  duplicate: "Duplicate",
  "queue-full": "Queue full",
  "pairing-issued": "Pairing code issued",
  "pairing-approved": "Pairing approved",
  "pairing-rejected": "Pairing rejected",
  "delivery-failed": "Delivery failed",
};

export function auditLabel(event: ChannelAuditEntry["event"]): string {
  return AUDIT_LABELS[event] ?? event;
}

export function auditTone(event: ChannelAuditEntry["event"]): "neutral" | "good" | "bad" {
  if (event === "admitted" || event === "pairing-approved") return "good";
  if (
    event === "refused" ||
    event === "delivery-failed" ||
    event === "pairing-rejected" ||
    event === "queue-full"
  ) {
    return "bad";
  }
  return "neutral";
}

export interface ChannelPolicyFact {
  label: string;
  value: string;
  note: string;
}

/**
 * The access policy this build really enforces, stated as facts instead of
 * switches that would do nothing. Deny-by-default where the transport is
 * unauthenticated; authenticated transports rely on their credential.
 */
export function channelPolicyFacts(kind: ChannelRecord["kind"]): ChannelPolicyFact[] {
  switch (kind) {
    case "telegram":
      return [
        {
          label: "DM policy",
          value: "Pairing, then allowlist",
          note: "An unknown chat gets a pairing code; only approved chats are admitted.",
        },
        {
          label: "Allowed senders",
          value: "Explicit list",
          note: "Deny by default — an empty list admits nobody.",
        },
        {
          label: "Group chats",
          value: "Same allowlist",
          note: "Groups are authorized like DMs; there is no separate group policy in this build.",
        },
        {
          label: "Mention requirement",
          value: "Not enforced",
          note: "This build does not require an @mention in groups.",
        },
      ];
    case "webhook":
      return [
        {
          label: "DM policy",
          value: "Authenticated transport",
          note: "The bearer token is the credential; this plane has no pairing flow.",
        },
        {
          label: "Allowed senders",
          value: "Token holders",
          note: "Only Telegram has a persisted sender allowlist in this build.",
        },
        {
          label: "Group chats",
          value: "One conversation id",
          note: "The payload's conversation id becomes the session key.",
        },
        {
          label: "Mention requirement",
          value: "Not enforced",
          note: "The webhook payload is machine-shaped; there is no mention concept.",
        },
      ];
    case "whatsapp":
      return [
        {
          label: "DM policy",
          value: "Signature-verified",
          note: "WhatsApp signs each delivery; the app secret is the credential.",
        },
        {
          label: "Allowed senders",
          value: "Not configured",
          note: "Only Telegram has a persisted sender allowlist in this build.",
        },
        {
          label: "Group chats",
          value: "Not modeled",
          note: "Inbound text messages are normalized as direct chats.",
        },
        {
          label: "Mention requirement",
          value: "Not enforced",
          note: "Not applicable to the Cloud API webhook.",
        },
      ];
    case "email":
      return [
        {
          label: "DM policy",
          value: "Gateway only",
          note: "Email arrives as a webhook payload from your gateway; there is no direct transport.",
        },
      ];
  }
}

/** Telegram chat ids are numeric (group ids may start with -). */
export function isValidChatId(value: string): boolean {
  return /^-?\d{1,20}$/.test(value.trim());
}

/** Plain-language setup/pairing steps per kind, in the order they happen. */
export function channelSetupSteps(kind: ChannelRecord["kind"]): string[] {
  switch (kind) {
    case "telegram":
      return [
        "Create the bot with BotFather (/newbot) and paste its token here.",
        "Message the bot from the chat you want to pair.",
        "It replies with an 8-character pairing code.",
        "Approve that code under Access policy, and only then is the chat admitted.",
      ];
    case "webhook":
      return [
        "The webhook token is generated and sealed in the main process.",
        'Send JSON such as { "text": "hello" } to /inbound/<channel id> with the token in x-selfimpulse-token.',
        "There is no pairing flow on this plane: the token is the credential.",
      ];
    case "whatsapp":
      return [
        "Fill in the phone number id, a verify token you invent, and both WhatsApp secrets.",
        "Expose this machine over public HTTPS and point WhatsApp callback at /inbound/<channel id>.",
        "Paste the same verify token into WhatsApp webhook configuration and subscribe to messages.",
      ];
    case "email":
      return [
        "Email has no direct transport in this build. Route it through a gateway that posts to a webhook channel.",
      ];
  }
}
