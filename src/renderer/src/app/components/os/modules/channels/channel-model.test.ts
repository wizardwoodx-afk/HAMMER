import { describe, expect, it } from "vitest";
import type { ChannelRecord, ChannelState } from "@shared/types";
import {
  auditLabel,
  auditTone,
  channelEndpoint,
  channelPolicyFacts,
  channelSetupSteps,
  channelStatus,
  channelTransportNote,
  isValidChatId,
  pendingCountByChannel,
  pendingPairingsFor,
} from "./channel-model";

function channel(overrides: Partial<ChannelRecord> = {}): ChannelRecord {
  return {
    id: "chan_1",
    kind: "telegram",
    name: "Support bot",
    enabled: true,
    hasToken: true,
    messagesIn: 2,
    messagesOut: 1,
    allowedChatIds: [],
    ...overrides,
  };
}

function state(overrides: Partial<ChannelState> = {}): ChannelState {
  return { channels: [], running: true, port: 47821, pairingRequests: [], ...overrides };
}

describe("channelStatus", () => {
  it("surfaces the record's error with its reason first", () => {
    const view = channelStatus(channel({ error: "Telegram rejected this bot token" }), state());
    expect(view).toEqual({
      tone: "error",
      label: "Error",
      reason: "Telegram rejected this bot token",
    });
  });

  it("reports a disabled channel as stopped", () => {
    expect(channelStatus(channel({ enabled: false }), state()).tone).toBe("stopped");
  });

  it("never calls an enabled channel without a sealed credential running", () => {
    const view = channelStatus(channel({ hasToken: false }), state());
    expect(view.tone).toBe("error");
    expect(view.reason).toMatch(/sealed credential/i);
  });

  it("says the service is stopped when nothing is running", () => {
    const view = channelStatus(channel(), state({ running: false }));
    expect(view).toMatchObject({ tone: "stopped", reason: expect.stringMatching(/not running/i) });
  });

  it("waits for a port on an enabled webhook instead of claiming it is live", () => {
    const view = channelStatus(channel({ kind: "webhook" }), state({ port: null }));
    expect(view.label).toBe("Starting");
  });

  it("is running when enabled, credentialed, and bound", () => {
    expect(
      channelStatus(channel({ kind: "webhook", port: 47821 }), state()),
    ).toMatchObject({ tone: "running", label: "Running" });
    expect(channelStatus(channel(), state())).toMatchObject({ tone: "running" });
  });
});

describe("channelEndpoint", () => {
  it("builds the local inbound path from the channel port", () => {
    expect(
      channelEndpoint(channel({ kind: "webhook", id: "chan_9", port: 4100 }), state()),
    ).toBe("127.0.0.1:4100/inbound/chan_9");
  });

  it("falls back to the service port and says when none is bound", () => {
    expect(channelEndpoint(channel({ kind: "webhook" }), state({ port: 5000 }))).toBe(
      "127.0.0.1:5000/inbound/chan_1",
    );
    expect(channelEndpoint(channel({ kind: "webhook" }), state({ port: null }))).toMatch(
      /no port/,
    );
  });

  it("is honest about polling and gateway-only transports", () => {
    expect(channelEndpoint(channel(), state())).toMatch(/Long polling/);
    expect(
      channelEndpoint(
        channel({ kind: "email", emailHost: "mail.example", emailUser: "agent" }),
        state(),
      ),
    ).toBe("agent@mail.example");
    expect(channelEndpoint(channel({ kind: "email" }), state())).toBeNull();
  });
});

describe("pairing views", () => {
  it("filters pending requests per channel and counts them", () => {
    const view = state({
      pairingRequests: [
        { channelId: "chan_1", senderKey: "42", requestedAt: "a", expiresAt: "b" },
        { channelId: "chan_1", senderKey: "43", requestedAt: "a", expiresAt: "b" },
        { channelId: "chan_2", senderKey: "44", requestedAt: "a", expiresAt: "b" },
      ],
    });
    expect(pendingPairingsFor(view, "chan_1")).toHaveLength(2);
    expect(pendingPairingsFor(view, "chan_2")).toHaveLength(1);
    expect(pendingPairingsFor(view, "chan_3")).toEqual([]);
    expect(pendingCountByChannel(view)).toEqual({ chan_1: 2, chan_2: 1 });
  });

  it("handles a null state", () => {
    expect(pendingPairingsFor(null, "chan_1")).toEqual([]);
    expect(pendingCountByChannel(null)).toEqual({});
  });
});

describe("audit labels", () => {
  it("names every event and tones the negative ones", () => {
    expect(auditLabel("admitted")).toBe("Admitted");
    expect(auditLabel("pairing-approved")).toBe("Pairing approved");
    expect(auditTone("admitted")).toBe("good");
    expect(auditTone("refused")).toBe("bad");
    expect(auditTone("pairing-rejected")).toBe("bad");
    expect(auditTone("pairing-issued")).toBe("neutral");
  });
});

describe("policy facts and chat ids", () => {
  it("states deny-by-default for Telegram and a fact for every kind", () => {
    const telegram = channelPolicyFacts("telegram");
    expect(telegram.some((fact) => /deny by default/i.test(fact.note))).toBe(true);
    for (const kind of ["telegram", "webhook", "whatsapp", "email"] as const) {
      expect(channelPolicyFacts(kind).length).toBeGreaterThan(0);
      expect(channelTransportNote(kind).length).toBeGreaterThan(0);
    }
  });

  it("walks the pairing steps in order for Telegram", () => {
    const steps = channelSetupSteps("telegram");
    expect(steps.length).toBeGreaterThanOrEqual(3);
    expect(steps[0]).toMatch(/BotFather/);
    expect(steps[steps.length - 1]).toMatch(/Approve/);
    for (const kind of ["webhook", "whatsapp", "email"] as const) {
      expect(channelSetupSteps(kind).length).toBeGreaterThan(0);
    }
  });

  it("accepts numeric Telegram chat ids only", () => {
    expect(isValidChatId("123456789")).toBe(true);
    expect(isValidChatId("-100200300")).toBe(true);
    expect(isValidChatId("abc")).toBe(false);
    expect(isValidChatId("12 34")).toBe(false);
    expect(isValidChatId("")).toBe(false);
  });
});
