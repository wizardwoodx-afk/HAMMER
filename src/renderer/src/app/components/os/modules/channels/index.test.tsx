import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ChannelRecord, ChannelState } from "@shared/types";
import { ChannelsModule } from "./index";

type Bridge = Record<string, unknown>;

function setBridge(value: Bridge | null): void {
  const win = window as unknown as { selfimpulse?: Bridge };
  if (value) win.selfimpulse = value;
  else delete win.selfimpulse;
}

function channelState(overrides: Partial<ChannelState> = {}): ChannelState {
  return { channels: [], running: false, port: null, pairingRequests: [], ...overrides };
}

function record(overrides: Partial<ChannelRecord> = {}): ChannelRecord {
  return {
    id: "chan_tg",
    kind: "telegram",
    name: "Support bot",
    enabled: true,
    hasToken: true,
    messagesIn: 2,
    messagesOut: 1,
    allowedChatIds: ["42"],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  setBridge(null);
});

describe("ChannelsModule", () => {
  it("shows static loading bones while the service answers", () => {
    setBridge({ channelState: vi.fn(() => new Promise(() => undefined)) });
    render(<ChannelsModule />);
    expect(screen.getByText(/Reading channels from the main process/i)).toBeTruthy();
  });

  it("says the bridge is unavailable when the preload surface is missing", async () => {
    render(<ChannelsModule />);
    await waitFor(() =>
      expect(screen.getByText(/does not expose the channel bridge/i)).toBeTruthy(),
    );
  });

  it("renders the honest empty state when no channel is configured", async () => {
    setBridge({
      channelState: vi.fn(async () => channelState()),
      channelAuditTrail: vi.fn(async () => []),
    });
    render(<ChannelsModule />);
    await waitFor(() => expect(screen.getByText("No channels yet")).toBeTruthy());
    expect(screen.getByText("Add your first channel")).toBeTruthy();
  });

  it("renders a channel's real status, endpoint, activity and pairing count", async () => {
    setBridge({
      channelState: vi.fn(async () =>
        channelState({
          running: true,
          pairingRequests: [
            { channelId: "chan_tg", senderKey: "77", requestedAt: "2026-12-22T09:00:00Z", expiresAt: "2026-12-22T09:10:00Z" },
          ],
          channels: [record({ lastMessageAt: new Date().toISOString() })],
        }),
      ),
      channelAuditTrail: vi.fn(async () => [
        {
          at: new Date().toISOString(),
          channelId: "chan_tg",
          event: "admitted" as const,
          chatId: "42",
          trust: "paired" as const,
        },
      ]),
    });
    render(<ChannelsModule />);
    await waitFor(() => expect(screen.getByText("Support bot")).toBeTruthy());
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("1 pairing")).toBeTruthy();
    expect(screen.getByText(/Long polling/)).toBeTruthy();
    expect(screen.getByText(/2 in \/ 1 out/)).toBeTruthy();
    expect(screen.getByText(/last activity/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText("Admitted")).toBeTruthy());
  });

  it("shows the backend's error reason on the row", async () => {
    setBridge({
      channelState: vi.fn(async () =>
        channelState({
          channels: [
            record({ error: "Telegram rejected this bot token (unauthorized)." }),
          ],
        }),
      ),
      channelAuditTrail: vi.fn(async () => []),
    });
    render(<ChannelsModule />);
    await waitFor(() =>
      expect(
        screen.getByText("Telegram rejected this bot token (unauthorized)."),
      ).toBeTruthy(),
    );
    expect(screen.getByText("Error")).toBeTruthy();
  });

  it("renders an error state with a retry when the service rejects the read", async () => {
    setBridge({
      channelState: vi.fn(async () => {
        throw new Error("channel service offline");
      }),
      channelAuditTrail: vi.fn(async () => []),
    });
    render(<ChannelsModule />);
    await waitFor(() => expect(screen.getByText("Channels could not be read")).toBeTruthy());
    expect(screen.getByText("channel service offline")).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
  });
});
