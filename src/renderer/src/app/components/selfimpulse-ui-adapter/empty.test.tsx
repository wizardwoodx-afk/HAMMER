import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Inbox } from "@/components/ui/icons";
import { SiEmpty } from "./empty";

afterEach(cleanup);

describe("SiEmpty", () => {
  it("renders the catalog empty state inside the selfimpulse-ui scope", () => {
    render(<SiEmpty icon={Inbox} title="Nothing here yet" description="Create the first item." />);
    const empty = screen.getByTestId("empty-state");
    expect(empty.closest(".si-ui-scope")).not.toBeNull();
    expect(screen.getByText("Nothing here yet")).toBeTruthy();
    expect(screen.getByText("Create the first item.")).toBeTruthy();
  });

  it("renders the icon as decoration", () => {
    render(<SiEmpty icon={Inbox} title="Empty" />);
    const glyph = screen.getByTestId("empty-state-glyph");
    expect(glyph.getAttribute("aria-hidden")).toBe("true");
  });

  it("maps actionLabel + onAction onto a real house action button", async () => {
    const onAction = vi.fn();
    render(<SiEmpty icon={Inbox} title="Empty" actionLabel="Add item" onAction={onAction} />);
    const button = screen.getByRole("button", { name: "Add item" });
    await userEvent.click(button);
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("lets a custom action win over actionLabel/onAction", () => {
    render(
      <SiEmpty
        icon={Inbox}
        title="Empty"
        action={<a href="#invite">Invite</a>}
        actionLabel="Ignored"
        onAction={vi.fn()}
      />,
    );
    expect(screen.getByRole("link", { name: "Invite" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ignored" })).toBeNull();
  });

  it("tightens the catalog frame for the compact size", () => {
    render(<SiEmpty icon={Inbox} title="Empty" size="compact" />);
    const scope = document.querySelector("[data-si-ui-scope]") as HTMLElement;
    expect(scope.className).toContain("[&>*]:p-6");
  });

  it("keeps the action keyboard-reachable", async () => {
    const onAction = vi.fn();
    render(<SiEmpty icon={Inbox} title="Empty" actionLabel="Retry" onAction={onAction} />);
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry" }));
    await userEvent.keyboard("{Enter}");
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
