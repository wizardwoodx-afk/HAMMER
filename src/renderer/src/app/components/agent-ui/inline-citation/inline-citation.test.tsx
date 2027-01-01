import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InlineCitation, type InlineCitationSource } from "./inline-citation";

/* The marker sits inside prose: it must stay a real button with a spoken
   name, open on click AND on Enter, and close on Escape. */

afterEach(cleanup);

const SOURCE: InlineCitationSource = {
  id: "kernel",
  index: 2,
  title: "Harness kernel: the seven-wall act pipeline",
  locator: "src/main/services/harnessKernel.ts:211",
  snippet: "The Policy Gateway evaluates before dispatch and fails closed if unavailable.",
};

describe("inline citation", () => {
  it("is a named button showing its marker number", () => {
    render(<InlineCitation source={SOURCE} />);
    const marker = screen.getByRole("button", {
      name: "Source 2: Harness kernel: the seven-wall act pipeline",
    });
    expect(marker.textContent).toBe("2");
  });

  it("opens the source card with locator, passage and the claim it supports", async () => {
    const user = userEvent.setup();
    render(<InlineCitation source={SOURCE} claim="A gateway outage denies the call." />);
    await user.click(screen.getByRole("button", { name: /^Source 2:/ }));

    expect(screen.getByLabelText("Source 2 details")).toBeTruthy();
    expect(screen.getByText("Source 2")).toBeTruthy();
    expect(screen.getByText(SOURCE.title)).toBeTruthy();
    expect(screen.getByText(SOURCE.locator!)).toBeTruthy();
    expect(screen.getByText(SOURCE.snippet!)).toBeTruthy();
    expect(screen.getByText("A gateway outage denies the call.")).toBeTruthy();
  });

  it("opens from the keyboard and closes on Escape", async () => {
    const user = userEvent.setup();
    render(<InlineCitation source={SOURCE} />);
    await user.tab();
    expect(screen.getByRole("button", { name: /^Source 2:/ })).toBe(document.activeElement);
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText("Source 2 details")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByLabelText("Source 2 details")).toBeNull();
    expect(screen.getByRole("button", { name: /^Source 2:/ })).toBe(document.activeElement);
  });

  it("renders an Open link only for a real href", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<InlineCitation source={SOURCE} />);
    await user.click(screen.getByRole("button", { name: /^Source 2:/ }));
    expect(screen.queryByRole("link")).toBeNull();
    rerender(<InlineCitation source={{ ...SOURCE, href: "https://example.com/source" }} />);
    const link = screen.getByRole("link", { name: `Open source: ${SOURCE.title}` });
    expect(link.getAttribute("href")).toBe("https://example.com/source");
  });

  it("routes Open through the host when it can open the source itself", async () => {
    const user = userEvent.setup();
    const onOpenSource = vi.fn();
    render(<InlineCitation source={SOURCE} onOpenSource={onOpenSource} />);
    await user.click(screen.getByRole("button", { name: /^Source 2:/ }));
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpenSource).toHaveBeenCalledWith(SOURCE);
  });
});
