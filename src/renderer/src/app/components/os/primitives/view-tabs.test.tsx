/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewTabs } from "./view-tabs";

afterEach(cleanup);
const TABS = [
  { id: "now", label: "Now", count: 0 },
  { id: "old", label: "History", count: 3 },
] as const;

describe("ViewTabs", () => {
  it("says which view is on, and shows a count only when there is one", () => {
    render(<ViewTabs label="Inbox views" tabs={TABS} value="now" onChange={() => {}} />);
    expect(screen.getByRole("group", { name: "Inbox views" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Now" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /History/ }).textContent).toBe("History3");
  });
  it("tells the page which word was pressed", () => {
    const onChange = vi.fn();
    render(<ViewTabs label="v" tabs={TABS} value="now" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /History/ }));
    expect(onChange).toHaveBeenCalledWith("old");
  });
  it("is a real tab list when each word owns a panel", () => {
    render(<ViewTabs panels idPrefix="t-" label="v" tabs={TABS} value="old" onChange={() => {}} />);
    const on = screen.getByRole("tab", { selected: true });
    expect([on.id, on.tabIndex]).toEqual(["t-old", 0]);
    expect(screen.getByRole("tab", { selected: false }).tabIndex).toBe(-1);
  });
});
