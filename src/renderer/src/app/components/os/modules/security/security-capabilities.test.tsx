import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { VaultPanel } from "./vault-panel";
import { EgressGatewayCard } from "./egress-gateway-card";
import { SecurityShellCard } from "./security-shell-card";

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

function stub(partial: Record<string, unknown>): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = partial;
}

type LoginSummary = {
  id: string;
  website: string;
  username: string;
  notes?: string;
  updatedAt: string;
  hasPassword: true;
};

describe("credential vault panel", () => {
  it("lists logins, saves a new one without echoing the password, and deletes after confirmation", async () => {
    let logins: LoginSummary[] = [
      {
        id: "login_1",
        website: "example.com",
        username: "ada",
        updatedAt: "2026-01-01T00:00:00.000Z",
        hasPassword: true,
      },
    ];
    const list = vi.fn(async () => logins);
    const save = vi.fn(async (input: { website: string; username: string; password?: string; notes?: string }) => {
      const created: LoginSummary = {
        id: "login_2",
        website: input.website,
        username: input.username,
        notes: input.notes,
        updatedAt: "2026-01-02T00:00:00.000Z",
        hasPassword: true,
      };
      logins = [...logins, created];
      return created;
    });
    const remove = vi.fn(async (id: string) => {
      logins = logins.filter((item) => item.id !== id);
      return true;
    });
    stub({
      vaultListLogins: list,
      vaultSaveLogin: save,
      vaultDeleteLogin: remove,
      vaultListApiKeys: vi.fn(async () => []),
    });

    render(<VaultPanel />);
    expect(await screen.findByText("example.com")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add login" }));
    fireEvent.change(screen.getByLabelText("Website"), { target: { value: "tools.example.org" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "grace" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "s3cret-value" } });
    fireEvent.click(screen.getByRole("button", { name: "Save login" }));

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        website: "tools.example.org",
        username: "grace",
        password: "s3cret-value",
      }),
    );
    expect(await screen.findByText("tools.example.org")).toBeTruthy();
    expect(screen.queryByDisplayValue("s3cret-value")).toBeNull();
    expect(screen.queryByText("s3cret-value")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Delete login for example.com" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Delete this login?")).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete login" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("login_1"));
    await waitFor(() => expect(screen.queryByText("example.com")).toBeNull());
  });

  it("shows an honest state when the vault bridge is missing", () => {
    render(<VaultPanel />);
    expect(screen.getByText("No service keys here")).toBeTruthy();
    expect(screen.getByText(/credential vault bridge is not available/i)).toBeTruthy();
  });

  it("lists and deletes API keys using the secret-free preview", async () => {
    let keys = [
      {
        id: "key_1",
        provider: "openai",
        label: "work",
        keyPreview: "…abcd",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const remove = vi.fn(async (id: string) => {
      keys = keys.filter((item) => item.id !== id);
      return true;
    });
    stub({
      vaultListLogins: vi.fn(async () => []),
      vaultListApiKeys: vi.fn(async () => keys),
      vaultSaveApiKey: vi.fn(),
      vaultDeleteApiKey: remove,
    });

    render(<VaultPanel />);
    fireEvent.click(screen.getByRole("button", { name: "API keys" }));
    expect(await screen.findByText(/…abcd/)).toBeTruthy();
    expect(screen.getByText(/openai/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Delete API key for openai" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete API key" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("key_1"));
  });
});

describe("egress gateway card", () => {
  it("loads status and receipts, then toggles through the bridge", async () => {
    const status = {
      enabled: true,
      running: true,
      port: 0,
      baseUrl: "",
      totalRedactionsCount: 2,
      disclaimer: "Covers LLM provider egress traffic only, never arbitrary subprocess HTTPS.",
    };
    const toggle = vi.fn(async (enabled: boolean) => ({ ...status, enabled, running: enabled }));
    stub({
      egressGatewayStatus: vi.fn(async () => status),
      egressGatewayToggle: toggle,
      egressGatewayReceipts: vi.fn(async () => [
        {
          id: "rcpt_1",
          timestamp: "2026-01-01T00:00:00.000Z",
          promptHashBefore: "before",
          promptHashAfter: "after",
          tokensMasked: 2,
          endpoint: "provider:streamCompletion",
          disclaimer: status.disclaimer,
        },
      ]),
    });

    render(<EgressGatewayCard />);
    expect(await screen.findByText("Redaction on")).toBeTruthy();
    expect(await screen.findByText(/rcpt_1/)).toBeTruthy();
    expect(screen.getByText(/2 redactions so far/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Turn off egress redaction" }));
    await waitFor(() => expect(toggle).toHaveBeenCalledWith(false));
    expect(await screen.findByText("Redaction off")).toBeTruthy();
  });

  it("keeps the previous state and reports an error when the toggle rejects", async () => {
    stub({
      egressGatewayStatus: vi.fn(async () => ({
        enabled: true,
        running: true,
        port: 0,
        baseUrl: "",
        totalRedactionsCount: 0,
        disclaimer: "Disclaimer",
      })),
      egressGatewayToggle: vi.fn(async () => {
        throw new Error("gateway refused");
      }),
      egressGatewayReceipts: vi.fn(async () => []),
    });

    render(<EgressGatewayCard />);
    expect(await screen.findByText("Redaction on")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn off egress redaction" }));
    expect(await screen.findByText("gateway refused")).toBeTruthy();
    expect(screen.getByText("Redaction on")).toBeTruthy();
  });
});

describe("security shell card", () => {
  it("unlocks with a passphrase and cleans up the lock-change listener", async () => {
    const off = vi.fn();
    const listeners: Array<(event: { locked: boolean; reason: string | null; at: number }) => void> = [];
    let locked = true;
    const shell = {
      status: vi.fn(async () => ({
        locked,
        lockedReason: locked ? "idle-timeout" : null,
        services: [{ name: "vault", unlocked: !locked, lockCapability: "full" as const }],
        auditHead: 7,
      })),
      unlock: vi.fn(async () => {
        locked = false;
        return { ok: true as const, unlockedAt: 1 };
      }),
      lock: vi.fn(async () => {
        locked = true;
        return { ok: true as const, at: 1 };
      }),
      activity: vi.fn(async () => ({ ok: true as const })),
      onLockChanged: vi.fn((cb: (event: { locked: boolean; reason: string | null; at: number }) => void) => {
        listeners.push(cb);
        return off;
      }),
    };
    stub({ securityShell: shell });

    const { unmount } = render(<SecurityShellCard />);
    expect(await screen.findByText("Locked")).toBeTruthy();
    expect(screen.getByText("Reason: idle-timeout")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Passphrase"), { target: { value: "open-sesame" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(shell.unlock).toHaveBeenCalledWith("open-sesame"));
    expect(await screen.findByText("Unlocked")).toBeTruthy();

    listeners[0]?.({ locked: true, reason: "user", at: 2 });
    await waitFor(() => expect(shell.status).toHaveBeenCalledTimes(3));

    unmount();
    expect(off).toHaveBeenCalledTimes(1);
  });
});
