import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AuthProviderInfo, AuthState } from "@shared/types";
import { SignInAccountsPanel } from "./sign-in-accounts";

vi.mock("@/lib/orbit-toast", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

const github: AuthProviderInfo = {
  id: "github",
  name: "GitHub",
  description: "Sync pull requests, issues, commits, and personal repositories.",
  icon: "github",
  connected: true,
  username: "Ada Lovelace",
  email: "ada@example.com",
  lastAuthenticated: new Date().toISOString(),
};

const google: AuthProviderInfo = {
  id: "google",
  name: "Google Identity",
  description: "Access Google Docs, Drive, Gmail messages, and calendar agendas.",
  icon: "google",
  connected: false,
};

function authState(overrides: Partial<AuthState> = {}): AuthState {
  return {
    enabled: true,
    encryptionAvailable: true,
    providers: [github, google],
    activeUser: {
      name: github.username ?? "",
      email: github.email ?? "",
      provider: "github",
    },
    ...overrides,
  };
}

function setBridge(bridge: unknown): void {
  (window as unknown as { selfimpulse?: unknown }).selfimpulse = bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("SignInAccountsPanel", () => {
  it("says so honestly when the bridge lacks the auth calls", async () => {
    setBridge({});
    render(<SignInAccountsPanel />);
    expect(await screen.findByText("Sign-in accounts unavailable")).toBeTruthy();
  });

  it("lists providers and connects with a personal access token", async () => {
    const connected = authState({
      providers: [github, { ...google, connected: true, username: "Ada", email: "ada@gmail.com" }],
    });
    const authStatus = vi.fn(async () => authState());
    const authConnect = vi.fn(async () => connected);
    const authDisconnect = vi.fn(async () => authState());
    setBridge({ authStatus, authConnect, authDisconnect });

    render(<SignInAccountsPanel />);
    const title = await screen.findByText("Google Identity");
    const row = title.closest("li")!;

    expect(within(row).queryByRole("button", { name: "Connect" })).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));

    const token = within(row).getByLabelText("Access token");
    fireEvent.change(token, { target: { value: "ghp_example_token" } });
    fireEvent.click(within(row).getByRole("button", { name: "Connect with token" }));

    await waitFor(() =>
      expect(authConnect).toHaveBeenCalledWith({
        providerId: "google",
        manualToken: "ghp_example_token",
      }),
    );
    await waitFor(() => expect(within(row).getByText("connected")).toBeTruthy());
  });

  it("shows the provider's refusal inside the connect form", async () => {
    setBridge({
      authStatus: vi.fn(async () => authState()),
      authConnect: vi.fn(async () => {
        throw new Error("Error invoking remote method 'auth:connect': Error: Failed to verify token");
      }),
      authDisconnect: vi.fn(async () => authState()),
    });

    render(<SignInAccountsPanel />);
    const row = (await screen.findByText("Google Identity")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Connect" }));
    fireEvent.change(within(row).getByLabelText("Access token"), {
      target: { value: "bad-token" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Connect with token" }));

    const alert = await within(row).findByRole("alert");
    expect(alert.textContent).toContain("Failed to verify token");
  });

  it("disconnects only after the confirmation dialog", async () => {
    const afterDisconnect = authState({ providers: [{ ...github, connected: false }] });
    const authDisconnect = vi.fn(async () => afterDisconnect);
    setBridge({
      authStatus: vi.fn(async () => authState()),
      authConnect: vi.fn(async () => authState()),
      authDisconnect,
    });

    render(<SignInAccountsPanel />);
    const row = (await screen.findByText("GitHub")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Disconnect" }));

    const confirm = await screen.findByRole("button", { name: "Disconnect account" });
    expect(authDisconnect).not.toHaveBeenCalled();
    fireEvent.click(confirm);

    await waitFor(() => expect(authDisconnect).toHaveBeenCalledWith("github"));
  });

  it("blocks connecting when OS secure storage is unavailable", async () => {
    setBridge({
      authStatus: vi.fn(async () => authState({ encryptionAvailable: false })),
      authConnect: vi.fn(async () => authState()),
      authDisconnect: vi.fn(async () => authState()),
    });

    render(<SignInAccountsPanel />);
    expect(await screen.findByText(/Secure storage is unavailable/)).toBeTruthy();
    const row = screen.getByText("Google Identity").closest("li")!;
    expect(within(row).getByRole("button", { name: "Connect" })).toHaveProperty("disabled", true);
  });
});
